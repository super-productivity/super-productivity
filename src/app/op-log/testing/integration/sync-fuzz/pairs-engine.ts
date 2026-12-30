/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
import { TestBed } from '@angular/core/testing';
import { Action } from '@ngrx/store';
import { AppStateActions } from '../../../../root-store/app-state/app-state.actions';
import {
  AppStateSnapshot,
  StateSnapshotService,
} from '../../../backup/state-snapshot.service';
import { ValidateStateService } from '../../../validation/validate-state.service';
import { meaningOf } from '../../../../field-sync/meaning-of-actions';
import { compressArchive } from '../../../../features/archive/store/archive.actions';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { Meaning } from '../../../../field-sync/core/capture';
import { CellCore, CellWrite } from './cells-bridge';
import { EngineName, Player, playerHost, withSimDate } from './days-engine';
import { ACTS as FIRST_ACTS, makeWorld, PairCtx, PairRoot } from './pairs-acts';
import { MORE_ACTS } from './pairs-acts-more';
import { typedIn } from './pairs-typed';
import {
  ALWAYS_THERE,
  differences,
  Facts,
  factsOf,
  Finding,
  judge,
  OWN_LIST,
  SOFT,
} from './pairs-view';
import { RecordServer } from './cells-transports';
import { FuzzDevice, SyncFuzzHarness } from './sync-fuzz-harness';

const H = 3_600_000;
const ACTS = { ...FIRST_ACTS, ...MORE_ACTS };

export interface PairResult {
  e: string;
  pair: [string, string];
  /** Which device sent its change first. */
  sent: 'first' | 'second';
  findings: Finding[];
  /** Devices that do not agree in the end. */
  split: string[];
  /** Dialogs, stops and errors of the sync. */
  events: string[];
  isValid: boolean;
  problems: string[];
  /** The act could not be done, so there is nothing to judge. */
  isIdle?: boolean;
  /** How many facts each of the two changed on its own device, places in lists included. */
  changed?: [number, number];
  ms: number;
}

export interface Side {
  player: Player;
  harness: SyncFuzzHarness;
  cells?: CellCore;
  today: string;
  dayStart: number;
  /** What the last command was about, also if it wrote the value that was already there. */
  touched: string[];
  /** What it typed a number into. */
  typed: string[];
  /** What it deleted and brought back. */
  undone: string[];
  /** Nobody asked for any of it. */
  isAutomatic: boolean;
}

export const world = async (engine: EngineName): Promise<Side> => {
  const cells = engine.startsWith('new server')
    ? new CellCore(false)
    : engine.startsWith('new file')
      ? new CellCore('file')
      : engine.startsWith('new folder')
        ? new CellCore(true)
        : undefined;
  CellCore.isCheckingJumps = !!cells;
  RecordServer.pageSize = 500;
  const harness = await SyncFuzzHarness.create(undefined, cells);
  const next = new Date();
  next.setHours(0, 0, 0, 0);
  next.setDate(next.getDate() + 1);
  const dayStart = next.getTime();
  const player = new Player(playerHost(harness), engine, dayStart);
  return {
    player,
    harness,
    cells,
    today: player.dayStr(0),
    dayStart,
    touched: [],
    typed: [],
    undone: [],
    isAutomatic: false,
  };
};

/** One command on one device, and what the prototype writes for it. */
export const act = async (
  side: Side,
  device: FuzzDevice,
  who: 'a' | 'b',
  run: (c: PairCtx) => Action[] | Promise<Action[] | void> | void,
): Promise<boolean> => {
  const { player, harness, cells, today, dayStart } = side;
  side.touched = [];
  side.typed = [];
  side.undone = [];
  side.isAutomatic = true;
  let isIdle = true;
  await player.as(device, async () => {
    const root = async (): Promise<PairRoot> =>
      (await harness.state()) as unknown as PairRoot;
    const names: CellWrite[] = [];
    const capture = async (meaning: Meaning = {}): Promise<void> =>
      cells?.captureIntent(
        device.name,
        device.clientId,
        await TestBed.inject(StateSnapshotService).getStateSnapshotAsync(),
        false,
        names.splice(0),
        today,
        meaning,
      );
    // The app notes each command by itself, with what it means. The first world is one.
    const isWorld = run === makeWorld;
    const c: PairCtx = {
      s: await root(),
      who,
      day: (offset) => player.dayStr(offset),
      at: (hour, offset = 0) => {
        const d = new Date(dayStart + (player.day + offset) * 24 * H + 12 * H);
        d.setHours(hour, 0, 0, 0);
        return d.getTime();
      },
      dispatch: async (...actions) => {
        for (const action of actions) {
          isIdle = false;
          const meaning = meaningOf(action);
          side.isAutomatic &&=
            !!meaning.isAutomatic || action.type === compressArchive.type;
          const named = [...(meaning.writes ?? [])];
          names.push(...named);
          for (const { entity, number } of named) {
            const [type, id] = entity.split(':');
            const thing = `${type[0].toUpperCase()}${type.slice(1)} ${id}`;
            side.touched.push(thing);
            if (number === 'set') side.typed.push(thing);
          }
          if (action.type === TaskSharedActions.restoreDeletedTask.type) {
            const { deletedTaskEntities } = action as unknown as {
              deletedTaskEntities: object;
            };
            side.undone.push(
              ...Object.keys(deletedTaskEntities).map((id) => `Task ${id}`),
            );
          }
          side.typed.push(...typedIn(action, (await root()) as PairRoot));
          await harness.dispatch(action);
          if (!isWorld)
            await capture({
              isAutomatic: meaning.isAutomatic || action.type === compressArchive.type,
              notes: meaning.notes,
            });
        }
        c.s = await root();
      },
      track: async (id, ms) => {
        if (id && c.s.tasks.entities[id]) {
          isIdle = false;
          side.isAutomatic = false;
          await player.act({ k: 'tick', id, ms });
          await player.act({ k: 'flush' });
          if (!isWorld) await capture({ isSilent: true });
        }
        c.s = await root();
      },
    };
    const actions = await run(c);
    if (actions?.length) await c.dispatch(...actions);
    await player.repairToday();
    await capture({ isAutomatic: !isWorld });
  });
  return isIdle;
};

export const syncAs = async (side: Side, device: FuzzDevice): Promise<void> => {
  const { harness, player } = side;
  const original = harness.as.bind(harness);
  harness.as = (async (d: FuzzDevice, fn: () => Promise<unknown>) => {
    harness.as = original;
    return player.as(d, fn);
  }) as typeof harness.as;
  try {
    await harness.sync(device);
  } finally {
    harness.as = original;
  }
};

const NOON = 12 * H;

/** Makes the world, does both changes and returns what every step looked like. */
const play = async (
  engineName: string,
  pair: [string, string],
  sent: 'first' | 'second',
  isOtherWay = false,
): Promise<
  Pick<PairResult, 'events' | 'isValid' | 'problems' | 'isIdle'> & {
    before: Facts;
    a: Facts;
    b: Facts;
    touched: [string[], string[]];
    typed: [string[], string[]];
    undone: [string[], string[]];
    automatic: [boolean, boolean];
    ends: Facts[];
    side: Side;
    /** Which of the two could not be done. */
    skipped: number;
  }
> => {
  const engine = engineName as EngineName;
  const side = await world(engine);
  const { harness, player, today, dayStart, cells } = side;
  const view = async (device: FuzzDevice): Promise<[AppStateSnapshot, Facts]> => {
    const state = await harness.syncedState(device);
    return [state, factsOf(state, today)];
  };
  const isOne = engine === 'ideal';
  const newDay = (device: FuzzDevice): Promise<unknown> =>
    player.as(device, () =>
      harness.dispatch(
        AppStateActions.setTodayString({ todayStr: today, startOfNextDayDiffMs: 0 }),
      ),
    );
  harness.setTime(dayStart + 8 * H, 0);
  harness.setPristineToday(today);
  const A = await harness.addDevice('A');
  await newDay(A);
  await act(side, A, 'a', makeWorld);
  let B = A;
  if (!isOne) {
    B = await harness.addDevice('B');
    await newDay(B);
    for (const d of [A, B, A, B]) await syncAs(side, d);
  }
  const [, before] = await view(B);
  harness.events.length = 0;
  const touched: [string[], string[]] = [[], []];
  const typed: [string[], string[]] = [[], []];
  const undone: [string[], string[]] = [[], []];
  const automatic: [boolean, boolean] = [false, false];
  const first = async (): Promise<[boolean, Facts]> => {
    harness.setTime(dayStart + NOON, 0);
    const isIdle = await act(side, A, 'a', ACTS[pair[0]].run);
    touched[0] = side.touched;
    typed[0] = side.typed;
    undone[0] = side.undone;
    automatic[0] = side.isAutomatic;
    return [isIdle, (await view(A))[1]];
  };
  const second = async (): Promise<[boolean, Facts]> => {
    harness.setTime(dayStart + NOON + 5 * 60_000, 0);
    const isIdle = pair[1] ? await act(side, B, 'b', ACTS[pair[1]].run) : false;
    touched[1] = side.touched;
    typed[1] = side.typed;
    undone[1] = side.undone;
    automatic[1] = side.isAutomatic;
    return [isIdle, (await view(B))[1]];
  };
  const later = isOtherWay ? await second() : undefined;
  const [isIdleA, a] = await first();
  const [isIdleB, b] = later ?? (await second());
  harness.setTime(dayStart + NOON + 10 * 60_000, 0);
  const devices = [A];
  if (!isOne) {
    const order = sent === 'first' ? [A, B] : [B, A];
    for (const d of [...order, ...order, ...order]) await syncAs(side, d);
    const F = await harness.addDevice('F');
    await newDay(F);
    await syncAs(side, F);
    devices.push(B, F);
  }
  const ends: Facts[] = [];
  let isValid = true;
  const problems: string[] = [];
  for (const device of devices) {
    const [state, facts] = await view(device);
    ends.push(facts);
    const validation = await player.as(device, () =>
      TestBed.inject(ValidateStateService).validateState(
        state as unknown as Record<string, unknown>,
      ),
    );
    if (!validation.isValid) {
      isValid = false;
      problems.push(
        `${device.name}: ${(validation.typiaErrors ?? [])
          .slice(0, 3)
          .map((e) => {
            const { path, expected } = e as { path: string; expected: string };
            return `${path} ${expected}`;
          })
          .join('; ')} ${validation.crossModelError ?? ''}`.slice(0, 300),
      );
    }
  }
  if (cells) {
    for (const [name, n] of Object.entries(cells.stats))
      if (name.startsWith('jump')) problems.push(`${name} x${n}`);
  }
  return {
    before,
    a,
    b,
    touched,
    typed,
    undone,
    automatic,
    ends,
    side,
    isIdle: isIdleA || isIdleB,
    skipped: isIdleA ? 0 : isIdleB ? 1 : -1,
    isValid,
    problems,
    events: harness.events.map((e) => `${e.device} ${e.kind}: ${e.detail.slice(0, 160)}`),
  };
};

/**
 * Whether the judge can fail: takes back each thing that an action changed, as if the sync
 * had lost it, and returns what the judge says nothing about. The engine `lost`, with `--solo`.
 */
const unnoticed = (
  e: string,
  pair: [string, string],
  { before, a, ends, touched, typed, undone }: Awaited<ReturnType<typeof play>>,
): PairResult => {
  const step = {
    who: 'first',
    name: pair[0],
    before,
    after: a,
    touched: touched[0],
    typed: typed[0],
    undone: undone[0],
  };
  const [one] = ends;
  // A field of something that is gone says nothing, and other lists follow from the facts.
  const isTold = (name: string): boolean => {
    const thing = /^(\w+ [^.#@ ]+)[.#@]/.exec(name)?.[1];
    if (before.lists.has(name) || one.lists.has(name)) return OWN_LIST.test(name);
    return !thing || one.values.has(thing) || ALWAYS_THERE.test(thing);
  };
  const names = differences(before, a)
    .map((x) => x.replace(/^order: /, ''))
    .filter(isTold);
  const findings: Finding[] = [];
  for (const name of names) {
    const lost: Facts = {
      values: new Map(one.values),
      lists: new Map(one.lists),
      odd: one.odd,
    };
    for (const [now, was] of [
      [lost.values, before.values],
      [lost.lists, before.lists],
    ] as [Map<string, unknown>, Map<string, unknown>][]) {
      if (was.has(name)) now.set(name, was.get(name));
      else now.delete(name);
    }
    const found = judge(lost, before, [step], one).map(([kind]) => kind);
    if (!found.length) findings.push(['not noticed', name]);
    else if (found.every((kind) => SOFT.test(kind)))
      findings.push(['only soft', `${name}: ${found[0]}`]);
  }
  return {
    e,
    pair,
    sent: 'first',
    findings,
    split: [],
    events: [],
    isValid: true,
    problems: [],
    ms: names.length,
  };
};

export const runPair = (
  engines: string[],
  pair: [string, string],
  setDefect: (defect?: string) => void,
): Promise<PairResult[]> =>
  withSimDate(async () => {
    const out: PairResult[] = [];
    const one = await play('ideal', pair, 'first');
    let other: Awaited<ReturnType<typeof play>> | undefined;
    await SyncFuzzHarness.dispose();
    for (const name of engines) {
      if (name === 'lost') {
        out.push(unnoticed(name, pair, one));
        continue;
      }
      const [spec, defect] = name.split('!');
      const [engine, order] = spec.split('@') as [string, 'first' | 'second' | undefined];
      for (const sent of order ? [order] : (['first', 'second'] as const)) {
        const started = performance.now();
        setDefect(defect);
        try {
          const r = await play(engine, pair, sent);
          const [first, ...others] = r.ends;
          const judged = (swapped?: Facts): Finding[] =>
            judge(
              r.ends[r.ends.length - 1],
              r.before,
              [
                {
                  who: 'first',
                  name: pair[0],
                  before: r.before,
                  after: r.a,
                  touched: r.touched[0],
                  typed: r.typed[0],
                  undone: r.undone[0],
                  isAutomatic: r.automatic[0],
                },
                {
                  who: 'second',
                  name: pair[1],
                  before: r.before,
                  after: r.b,
                  touched: r.touched[1],
                  typed: r.typed[1],
                  undone: r.undone[1],
                  isAutomatic: r.automatic[1],
                },
              ],
              one.ends[0],
              swapped,
              one.skipped,
            );
          let findings = judged();
          if (pair[1] && findings.some(([kind]) => !SOFT.test(kind))) {
            await SyncFuzzHarness.dispose();
            other ??= await play('ideal', pair, 'first', true);
            findings = judged(other.isIdle ? undefined : other.ends[0]);
          }
          out.push({
            e: name,
            pair,
            sent,
            findings,
            split: [
              ...new Set(others.flatMap((x) => differences(first, x, r.typed.flat()))),
            ].slice(0, 12),
            events: r.events.slice(0, 6),
            isValid: r.isValid,
            problems: r.problems.slice(0, 8),
            isIdle: r.isIdle,
            changed: [
              differences(r.before, r.a).length,
              differences(r.before, r.b).length,
            ],
            ms: Math.round(performance.now() - started),
          });
        } catch (e) {
          out.push({
            e: name,
            pair,
            sent,
            findings: [['error', String((e as Error)?.stack ?? e).slice(0, 500)]],
            split: [],
            events: [],
            isValid: true,
            problems: [],
            ms: Math.round(performance.now() - started),
          });
        }
        setDefect(undefined);
        await SyncFuzzHarness.dispose();
      }
    }
    return out;
  });
