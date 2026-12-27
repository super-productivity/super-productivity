import { TestBed } from '@angular/core/testing';
import { OpLog } from '../../../../core/log';
import { StateSnapshotService } from '../../../backup/state-snapshot.service';
import { SyncProviderId } from '../../../sync-providers/provider.const';
import { Player, PlayerHost, Seen, whatIsSeen, writesOf } from './days-player';
export { compare, Player } from './days-player';
export type { Seen } from './days-player';
import { CellCore } from './cells-bridge';
import { DEFECT } from '../../../../field-sync/core/defect';
import type { RemoteRow, Row } from '../../../../field-sync/core/kernel';
import { RecordServer, Transport } from './cells-transports';
import { createRandom, DayScript } from './days-script';
import { CLOCK_ERROR } from './days-jobs';
import { executeIntent } from './sync-fuzz-actions';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

/** The simulated app, as the player needs it. */
export const playerHost = (harness: SyncFuzzHarness): PlayerHost => ({
  get current() {
    return harness.current;
  },
  get isMarkingAutomatic() {
    return !!harness.simple?.has(harness.current!.name);
  },
  inject: (token) => TestBed.inject(token),
  state: () => harness.state(),
  dispatch: (action) => harness.dispatch(action),
  as: (device, fn) => harness.as(device as FuzzDevice, fn),
  backup: () => executeIntent(harness, ['exportBackup', 'morning']),
  restore: () => executeIntent(harness, ['importBackup', 'morning']),
});

/** A benchmark for the field sync trial: replays one scripted day on one engine. */
export type EngineName =
  | 'ideal'
  | 'today server'
  | 'today webdav'
  | 'today webdav split'
  | 'today dropbox'
  | 'new server'
  | 'new server+rules'
  | 'new folder+rules'
  | 'new file+rules'
  | 'new folder'
  | 'new file'
  // Experiment: `simple` = every device, `mixed` = one device beside today's version.
  | `simple ${Transports}${string}`
  | `mixed ${Transports}${string}`;
type Transports = 'server' | 'webdav' | 'dropbox';

const DAY_MS = 86_400_000;

// ------------------------------------------------------------------ the clock

const RealDate = globalThis.Date;
/** `new Date()` follows the harness clock too, so the simulated day can be another day. */
class SimDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length) super(...(args as []));
    else super(RealDate.now());
  }
}
export const withSimDate = async <T>(fn: () => Promise<T>): Promise<T> => {
  (globalThis as { Date: DateConstructor }).Date = SimDate as unknown as DateConstructor;
  try {
    return await fn();
  } finally {
    (globalThis as { Date: DateConstructor }).Date = RealDate;
  }
};

// ------------------------------------------------------------------ wire sizes

const TEXT = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
/** Base64 of ciphertext does not compress below its raw bytes; stand-in with the same property. */
const sealed = (plain: string): string => {
  const raw = new TextEncoder().encode(plain).length + 44; // salt, iv and tag
  const n = Math.ceil(raw / 3) * 4;
  let out = '';
  for (let i = 0; i < n; i++) out += TEXT[Math.floor(Math.random() * 64)];
  return out;
};
const gzip = async (text: string): Promise<number> => {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return (await new Response(stream).arrayBuffer()).byteLength;
};

export interface Cost {
  requests: number;
  up: number;
  down: number;
  /** Ops sent, or rows sent. */
  items: number;
  /** What one more day leaves on the server, payload and its own columns. */
  storedBytes: number;
  storedRows: number;
  /** New design only: the same pushes with nothing but the changed cells. */
  upChangedOnly?: number;
  downChangedOnly?: number;
  /** New design only: the same rows if tracked time had a row of its own. */
  upTimeApart?: number;
  downTimeApart?: number;
  stale?: number;
  /** Nothing to send and nothing new: not replayed, but the app would have asked. */
  idleChecks: number;
  /** What the server logs as OP_REJECTED, by code. */
  rejected: Record<string, number>;
  /** Uploaded ops that restore a local win after a conflict. */
  lwwOps: number;
  /** Files: the same transfers if the text were compressed. */
  upGzip?: number;
  downGzip?: number;
  /** Files: everything that lies on the provider at the end. */
  fileBytes?: number;
  /** Files: idle checks replayed for real, and what those read. */
  idleSample?: number;
  idleDown?: number;
  /** The values of the server report (regular-days.sql) for this one day. */
  report?: Record<string, number>;
}
const emptyCost = (): Cost => ({
  requests: 0,
  up: 0,
  down: 0,
  items: 0,
  storedBytes: 0,
  storedRows: 0,
  idleChecks: 0,
  rejected: {},
  lwwOps: 0,
});

// ----------------------------------------------------------------- a whole day

const filesSize = async (provider: object): Promise<number> => {
  const files = Object.values(provider).find((v) => v instanceof Map) as
    | Map<string, unknown>
    | undefined;
  return [...(files?.values() ?? [])].reduce<number>(
    (sum, f) => sum + (typeof f === 'string' ? f.length : JSON.stringify(f).length),
    0,
  );
};

export interface DayResult {
  engine: EngineName;
  final: Record<string, Seen>;
  /** Simple log only: every synced value in which two devices differ, however small. */
  strict: string[];
  faults: Record<string, number>;
  events: string[];
  cost: Cost;
  skipped: string[];
  ambiguous: string[];
  ms: { setUp: number; acts: number; syncs: number };
  errors: [string, number][];
  /** Ops or rows the setup left, for scale. */
  baseItems: number;
}

interface CountedClient {
  uploadOps: (...args: unknown[]) => Promise<unknown>;
  downloadOps: (...args: unknown[]) => Promise<unknown>;
}

/** What the app logged as an error, by message; content never matters here. */
let errors = new Map<string, number>();
const originalErr = OpLog.err;
OpLog.err = ((...args: unknown[]) => {
  const key = args
    .map((a) =>
      a instanceof Error ? `${a.name}: ${a.message}` : typeof a === 'string' ? a : '',
    )
    .join(' ')
    .slice(0, 260);
  errors.set(key, (errors.get(key) ?? 0) + 1);
  originalErr.apply(OpLog, args as never);
}) as typeof OpLog.err;

export const runDay = (script: DayScript, engine: EngineName): Promise<DayResult> =>
  withSimDate(async () => {
    errors = new Map();
    const cells = engine.startsWith('new server')
      ? new CellCore(false)
      : engine.startsWith('new folder')
        ? new CellCore(true)
        : engine.startsWith('new file')
          ? new CellCore('file')
          : undefined;
    /** What this benchmark showed to be missing from the design. */
    const isNewRules = engine.endsWith('+rules');
    CellCore.isCheckingJumps = false;
    RecordServer.pageSize = 500;
    const harness = await SyncFuzzHarness.create(
      /^(today|simple|mixed) (webdav|dropbox)/.test(engine)
        ? {
            // 'auto' is what a new folder gets today: one file with everything (v2).
            split: engine.includes(' split') ? true : 'auto',
            providerId: / dropbox/.test(engine)
              ? SyncProviderId.Dropbox
              : SyncProviderId.WebDAV,
          }
        : undefined,
      cells,
    );
    if (engine.startsWith('simple') || engine.startsWith('mixed')) {
      const one = script.seed % 2 ? 'A' : 'B';
      harness.useSimpleLog(new Set(engine.split('~')[0].split('+').slice(1)), (name) =>
        engine.startsWith('simple') ? true : name === one,
      );
    }
    // The harness starts at noon of the real day; that is the evening before.
    const midnight = new RealDate(RealDate.now());
    midnight.setHours(0, 0, 0, 0);
    const next = new RealDate(midnight.getTime());
    next.setDate(next.getDate() + 1);
    const dayStart = next.getTime();
    const player = new Player(playerHost(harness), engine, dayStart);
    const nDays = 1 + Math.floor(script.events[script.events.length - 1].t / DAY_MS);
    const allDays = Array.from({ length: nDays }, (_, day) => player.dayAt(day));
    const cost = emptyCost();
    let isCounting = false;
    let why: string | undefined;
    let seenOps = 0;

    const names =
      engine === 'ideal' ? ['A'] : [...new Set(script.events.map((e) => e.d))].sort();
    const devices = new Map<string, FuzzDevice>();
    const join = async (name: string): Promise<FuzzDevice> => {
      const device = await harness.addDevice(name);
      devices.set(name, device);
      if (/^(today|simple|mixed) server/.test(engine))
        countOps(device.client as unknown as CountedClient);
      if (engine.startsWith('new server')) countRows(cells!.of(name));
      return device;
    };

    // ---- counting
    const accepted: { by: string; action: string; entries: string[]; waited: number }[] =
      [];
    const opSize = (op: Record<string, unknown>): Record<string, unknown> => ({
      ...op,
      payload: sealed(JSON.stringify(op['payload'])),
      isPayloadEncrypted: true,
    });
    const countOps = (client: CountedClient): void => {
      const { uploadOps, downloadOps } = client;
      client.uploadOps = async (...args) => {
        const response = (await uploadOps.apply(client, args)) as {
          results: { accepted: boolean; errorCode?: string }[];
          newOps?: { op: Record<string, unknown> }[];
        };
        if (isCounting) {
          const ops = (args[0] as Record<string, unknown>[]).map(opSize);
          cost.requests++;
          cost.items += ops.length;
          cost.up += await gzip(JSON.stringify({ ops, clientId: args[1] }));
          cost.down += await gzip(
            JSON.stringify({
              ...response,
              newOps: (response.newOps ?? []).map((n) => ({ ...n, op: opSize(n.op) })),
            }),
          );
          ops.forEach((op, i) => {
            if (
              String((op as { actionType?: string }).actionType).endsWith('] LWW Update')
            ) {
              cost.lwwOps++;
            }
            const outcome = response.results[i];
            if (!outcome?.accepted) {
              const code = outcome?.errorCode ?? 'NONE';
              cost.rejected[code] = (cost.rejected[code] ?? 0) + 1;
              return;
            }
            cost.storedRows++;
            cost.storedBytes += JSON.stringify(op).length;
            const o = (args[0] as Record<string, unknown>[])[i];
            accepted.push({
              by: String(args[1]),
              action: String(o['actionType']),
              entries: ((o['entityIds'] as string[] | undefined)?.length
                ? (o['entityIds'] as string[])
                : [o['entityId'] as string]
              ).map((id) => `${o['entityType']}:${id}`),
              waited: Date.now() - Number(o['timestamp']),
            });
          });
        }
        return response;
      };
      client.downloadOps = async (...args) => {
        const response = (await downloadOps.apply(client, args)) as {
          ops: { op: Record<string, unknown> }[];
        };
        if (isCounting && DEFECT.is === ('dropOp' as never)) {
          response.ops = response.ops.filter(() => ++seenOps % 50 !== 0);
        }
        if (isCounting) {
          cost.requests++;
          cost.down += await gzip(
            JSON.stringify({
              ...response,
              ops: response.ops.map((n) => ({ ...n, op: opSize(n.op) })),
            }),
          );
        }
        return response;
      };
    };
    const pendingSizes: Promise<void>[] = [];
    const countRows = (device: { remote: Transport }): void => {
      const inner = device.remote;
      const sent = new Map<string, Row>();
      const wire = (rows: RemoteRow[]): string =>
        JSON.stringify(
          rows.map((r) => [
            r.id.padEnd(22, '0'),
            r.version,
            sealed(JSON.stringify(r.row)),
          ]),
        );
      const size = (text: string, add: (n: number) => void): void => {
        pendingSizes.push(gzip(text).then(add));
      };
      /** The cells this device's last copy of the row on the server did not have. */
      const changedOnly = (r: RemoteRow): RemoteRow => {
        const had = sent.get(r.id) ?? {};
        const row: Row = {};
        for (const c in r.row)
          if (!had[c] || had[c][0] !== r.row[c][0]) row[c] = r.row[c];
        return { ...r, row };
      };
      const timeApart = (r: RemoteRow): RemoteRow[] => {
        const changed = Object.keys(changedOnly(r).row);
        const part = (isTime: boolean): RemoteRow[] =>
          changed.some((c) => c.startsWith('time/') === isTime)
            ? [
                {
                  ...r,
                  row: Object.fromEntries(
                    Object.entries(r.row).filter(
                      ([c]) => c.startsWith('time/') === isTime,
                    ),
                  ),
                },
              ]
            : [];
        return [...part(false), ...part(true)];
      };
      device.remote = {
        isOneRowPerId: inner.isOneRowPerId,
        ask: (question) => {
          const { rows } = question;
          const before = new Map(
            rows.map((r) => [r.id, cells!.server.rows.get(r.id)?.blob.length ?? 0]),
          );
          const answer = inner.ask(question);
          if (isCounting) {
            cost.requests++;
            cost.items += rows.length;
            size(wire(rows), (n) => (cost.up += n));
            size(
              wire(rows.map(changedOnly)),
              (n) => (cost.upChangedOnly = (cost.upChangedOnly ?? 0) + n),
            );
            size(
              wire(rows.flatMap(timeApart)),
              (n) => (cost.upTimeApart = (cost.upTimeApart ?? 0) + n),
            );
            size(wire(answer.page), (n) => (cost.down += n));
            size(
              wire(answer.page.map(changedOnly)),
              (n) => (cost.downChangedOnly = (cost.downChangedOnly ?? 0) + n),
            );
            size(
              wire(answer.page.flatMap(timeApart)),
              (n) => (cost.downTimeApart = (cost.downTimeApart ?? 0) + n),
            );
            if (rows.length && !answer.versions) cost.stale = (cost.stale ?? 0) + 1;
            for (const r of answer.versions ? rows : []) {
              const old = before.get(r.id)!;
              const grown = cells!.server.rows.get(r.id)!.blob.length - old;
              if (!old) cost.storedRows++;
              // Base64 of the ciphertext, and an id, a version and an owner for a new row.
              cost.storedBytes += Math.ceil((grown * 4) / 3) + (old ? 0 : 60 + 59);
            }
          }
          for (const r of answer.page) sent.set(r.id, r.row);
          if (answer.versions) for (const r of rows) sent.set(r.id, r.row);
          return answer;
        },
      };
    };

    // ---- the evening before
    const t0 = performance.now();
    for (const name of names) await join(name);
    const capture = async (
      device: FuzzDevice,
      isAutomatic = false,
      writes: { entity: string; field: string }[] = [],
      isRestore = false,
    ): Promise<void> => {
      if (!cells) return;
      cells.captureIntent(
        device.name,
        device.clientId,
        await TestBed.inject(StateSnapshotService).getStateSnapshotAsync(),
        isRestore,
        writes,
        (await player.state()).appState.todayStr,
        isAutomatic && isNewRules,
      );
    };
    const first = devices.get('A')!;
    await player.as(first, async () => {
      await player.setUp();
      await capture(first);
    });
    if (engine !== 'ideal') {
      for (const name of [...names, ...names]) await harness.sync(devices.get(name)!);
    }
    const baseItems = cells ? cells.of('A').store.rows.size : harness.wire.rows.length;
    const eventsBefore = harness.events.length;
    const setUpMs = performance.now() - t0;

    // ---- the day
    isCounting = true;
    const upload = (text: string): void => {
      if (!isCounting) return;
      cost.requests++;
      cost.items++;
      cost.up += text.length;
      pendingSizes.push(
        gzip(text).then((n) => void (cost.upGzip = (cost.upGzip ?? 0) + n)),
      );
    };
    const download = (text: string): void => {
      if (!isCounting) return;
      cost.requests++;
      cost.down += text.length;
      pendingSizes.push(
        gzip(text).then((n) => void (cost.downGzip = (cost.downGzip ?? 0) + n)),
      );
    };
    for (const files of cells ? [cells.folder, cells.file] : []) {
      files.onUpload = upload;
      files.onDownload = download;
      files.onRequest = () => {
        if (isCounting) cost.requests++;
      };
    }
    const provider = harness.fileTransport?.provider;
    if (provider) {
      const { uploadFile, downloadFile, getFileRev } = provider;
      provider.uploadFile = async (...args) => {
        upload(args[1] as string);
        return uploadFile.apply(provider, args);
      };
      provider.downloadFile = async (...args) => {
        const file = await downloadFile.apply(provider, args);
        download(file.dataStr);
        return file;
      };
      provider.getFileRev = async (...args) => {
        if (isCounting) cost.requests++;
        return getFileRev.apply(provider, args);
      };
    }
    /** `~close`, `~lost`, `~late`: every third sync goes wrong like that, `~all` mixes. */
    const faultKind = engine.split('~')[1];
    const random = createRandom(script.seed);
    const setFault = (): void => {
      harness.fault = undefined;
      if (!faultKind || random() > 0.34) return;
      const kinds = ['close', 'lost', 'late'] as const;
      harness.fault = {
        kind: kinds.find((k) => k === faultKind) ?? kinds[Math.floor(random() * 3)],
        left: 1 + Math.floor(random() * 6),
      };
    };
    let isPristineMoved = false;
    // Somebody else restored a backup: "use the restored data".
    harness.importDialogAnswer = 'USE_REMOTE';
    const unrepaired = new Set<string>();
    let actMs = 0;
    let syncMs = 0;
    const clockErrorOf = (d: string): number =>
      engine === 'ideal' ? 0 : (CLOCK_ERROR[d] ?? 0) * 60_000;
    for (const event of script.events) {
      player.day = Math.max(0, Math.floor(event.t / DAY_MS));
      if (event.idle) {
        cost.idleChecks++;
        const isSample =
          harness.fileTransport && isPristineMoved && cost.idleChecks % 25 === 0;
        if (!isSample) continue;
        harness.setTime(Math.round(dayStart + event.t), clockErrorOf(event.d));
        const before = { ...cost };
        await syncAs(player, harness, devices.get(event.d)!);
        await Promise.all(pendingSizes);
        cost.idleSample = (before.idleSample ?? 0) + 1;
        cost.idleDown = (before.idleDown ?? 0) + cost.down - before.down;
        for (const k of [
          'requests',
          'up',
          'down',
          'upGzip',
          'downGzip',
          'items',
        ] as const) {
          cost[k] = before[k] as number;
        }
        continue;
      }
      if (engine === 'ideal' && event.sync) continue;
      harness.setTime(Math.round(dayStart + event.t), clockErrorOf(event.d));
      if (!isPristineMoved) {
        harness.setPristineToday(allDays[0]);
        isPristineMoved = true;
      }
      const device = devices.get(engine === 'ideal' ? 'A' : event.d)!;
      const started = performance.now();
      if (event.restart && engine !== 'ideal') await harness.restart(device);
      if ((event.day && engine !== 'ideal') || event.restart) {
        await player.as(device, () => player.newDay());
      } else if (engine === 'ideal' && event.day) {
        await player.as(device, async () => {
          await player.newDay();
          await player.repairToday();
        });
      }
      if (event.day) unrepaired.add(device.name);
      const { act } = event;
      if (act) {
        await player.as(device, async () => {
          await player.act(act);
          await player.repairToday();
          await capture(
            device,
            act.k === 'morning' || act.k === 'start',
            writesOf(act, player),
            act.k === 'restore',
          );
        });
        actMs += performance.now() - started;
      }
      if (event.sync) {
        // Un-flushed time must be on the device's accumulator while remote ops arrive.
        why = event.sync;
        setFault();
        await syncAs(
          player,
          harness,
          device,
          why === 'change' ? 'upload' : why === 'push' ? 'download' : 'full',
        );
        harness.fault = undefined;
        // The app only turns to the new day once the first sync is through.
        if (unrepaired.delete(device.name)) {
          await player.as(device, () => player.repairToday());
        }
        syncMs += performance.now() - started;
      }
    }
    isCounting = false;
    if (engine === 'today server') {
      const by = new Map<string, Set<string>>();
      for (const o of accepted) {
        for (const e of o.entries) by.set(e, (by.get(e) ?? new Set()).add(o.by));
      }
      const lww = accepted.filter((o) => o.action.endsWith('] LWW Update')).length;
      const late = accepted.filter((o) => o.waited > 60_000).length;
      cost.report = {
        changes: accepted.length,
        twoWrote: Number(new Set(accepted.map((o) => o.by)).size > 1),
        tracked: Number(
          accepted.some((o) => o.action === '[TimeTracking] Sync time spent'),
        ),
        sameEntry: Number([...by.values()].some((d) => d.size > 1)),
        conflict: Number(lww > 0),
        lww,
        late,
        lateDay: Number(late > 0),
      };
    }

    // ---- what everybody ends up with, a new device included
    const final: Record<string, Seen> = {};
    if (engine !== 'ideal') {
      for (const name of [...names, ...names])
        await syncAs(player, harness, devices.get(name)!);
      const fresh = await join('F');
      await player.as(fresh, () => player.newDay());
      await syncAs(player, harness, fresh);
    }
    const strict: string[] = [];
    if (harness.simple) {
      const ours = [...devices.keys()].filter((name) => harness.simple!.has(name));
      for (const name of ours.slice(1))
        strict.push(
          ...harness.simple
            .differences(ours[0], name)
            .map((d) => `${ours[0]}${name} ${d}`),
        );
    }
    for (const [name, device] of devices) {
      final[name] = whatIsSeen(
        await harness.syncedState(device),
        allDays[nDays - 1],
        allDays,
      );
    }
    await Promise.all(pendingSizes);
    if (cells && engine.startsWith('new file'))
      cost.fileBytes = cells.file.content.length;
    if (cells && engine.startsWith('new folder')) {
      cost.fileBytes = [...cells.folder.files.values()].reduce(
        (sum, f) => sum + f.length,
        0,
      );
    }
    if (provider) cost.fileBytes = await filesSize(provider);
    return {
      engine,
      final,
      strict,
      faults: harness.faults,
      events: harness.events
        .slice(eventsBefore)
        .map((e) => `${e.device} ${e.kind}: ${e.detail.slice(0, 200)}`),
      cost,
      skipped: player.skipped,
      errors: [...errors],
      ambiguous: [...player.ambiguous],
      ms: {
        setUp: Math.round(setUpMs),
        acts: Math.round(actMs),
        syncs: Math.round(syncMs),
      },
      baseItems,
    };
  });

/** One sync with the device's own un-flushed time in place, as in the running app. */
const syncAs = async (
  player: Player,
  harness: SyncFuzzHarness,
  device: FuzzDevice,
  path: 'full' | 'upload' | 'download' = 'full',
): Promise<void> => {
  const original = harness.as.bind(harness);
  // `harness.sync` enters the device itself; route that through the player once.
  harness.as = (async (d: FuzzDevice, fn: () => Promise<unknown>) => {
    harness.as = original;
    return player.as(d, fn);
  }) as typeof harness.as;
  try {
    await harness.sync(device, path);
  } finally {
    harness.as = original;
  }
};
