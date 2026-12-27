import { Action } from '@ngrx/store';
import { classifyOpAgainstSyncImport } from '@sp/sync-core';
import type { ArchiveModel } from '../features/archive/archive.model';
import {
  incrementVectorClock,
  mergeVectorClocks,
  VectorClock,
} from '../core/util/vector-clock';
import { stripLocalOnlySyncSettingsFromAppData } from '../features/config/local-only-sync-settings.util';
import { INBOX_PROJECT } from '../features/project/project.const';
import { SimpleCounterType } from '../features/simple-counter/simple-counter.model';
import { Task } from '../features/tasks/task.model';
import {
  ActionType,
  EntityType,
  extractFullStateFromPayload,
  Operation,
  OpType,
} from '../op-log/core/operation.types';
import { OperationIntegrityError } from '../op-log/core/errors/sync-errors';
import { CURRENT_SCHEMA_VERSION } from '../op-log/persistence/schema-migration.service';
import {
  OperationSyncCapable,
  OpUploadResult,
} from '../op-log/sync-providers/provider.interface';
import { createLWWUpdateOp } from '../op-log/sync/lww-update-op.util';
import { syncOpToOperation } from '../op-log/sync/operation-sync.util';
import { TaskSharedActions } from '../root-store/meta/task-shared.actions';
import { getDbDateStr } from '../util/get-db-date-str';
import { uuidv7 } from '../util/uuid-v7';

/**
 * Experiment: the op log without conflict handling. The server's order decides. A device
 * keeps the state that this order gives (its base) and a queue of its own unsent changes.
 * To sync it goes back to the base, applies what is new, and does its own changes again on
 * top. No winners and no compensating ops. The vector clock is only filled in for the
 * server and for older app versions; nothing here reads it, except to recognise what a
 * file snapshot holds already.
 *
 * The rules, each for a kind of field or change (`-name` switches one off):
 *   clock     each change is replayed alone and at its own time, in the server's time
 *   newer     both changed the same field, or one deleted the entry: the newer change wins
 *   together  some fields only make sense as a group and win or lose together
 *   sum       counts and times of a day add up
 *   sets      tags: what one side added and what the other removed both hold
 *   exists    adding an entry that others added, archived or deleted changes nothing
 *   archived  an archived task stays archived, and what others changed goes along with it
 *             (`fresh`: the archive op done again takes the tasks as they are now)
 *   automatic what the app did by itself never beats what a person did
 *   import    an import drops unsent changes that are older than it, and like released
 *             versions all that were sent without knowing it
 *   unseen    a delete only takes what its device had seen
 */
export type Root = Record<string, unknown>;
type Entity = Record<string, unknown>;
type Entities = Record<string, Entity | undefined>;
export type Archives = [young: ArchiveModel, old: ArchiveModel];
interface Downloaded {
  news: Operation[];
  /** Ids that are in the log. */
  landed: Set<string>;
  /** A file's whole state, when its list of ops is not enough. */
  snapshot?: Root;
  clock: VectorClock;
  seq: number;
  /** How far this device's clock is ahead of the server's. */
  skew: number;
  /** Only what comes before it can be read. That counts, and then somebody has to know. */
  failure?: unknown;
}
type Upload = NonNullable<OperationSyncCapable['uploadSnapshot']>;
/** With one more argument: take it only if nothing has arrived since then. */
export type SendSnapshot = (
  ...args: [...Parameters<Upload>, ifSeq?: number]
) => ReturnType<Upload>;

/** The server knows less than this device has seen: it was emptied, or put back. */
export class LogWentBackError extends Error {}

/** Another device was faster than an upload that replaces everything. */
export class SomethingNewError extends Error {}

/** What a device stores, always in one write. */
export interface Saved {
  state: Root;
  archives: Archives;
  seq: number;
  clock: VectorClock;
  /** The last import in the log. */
  import?: Operation;
  /** Own changes that are not in the log yet, as far as we know. */
  queue: Operation[];
  /** Those of them that still have the time of this device's own clock. */
  untimed?: string[];
  /** Those of them that the server will never take. They stay on this device. */
  refused?: string[];
}
/** The base with the queue on top. */
interface Top {
  of: Saved;
  state: Root;
  archives: Archives;
}
export interface SimpleDevice {
  readonly name: string;
  clientId: string;
  client: OperationSyncCapable;
}
/**
 * Where the log works: a state and an archive that it can take back to any earlier point.
 * In the app this is a copy that nobody sees, in the simulation the app itself.
 */
export interface SimpleHost {
  state(): Promise<Root>;
  setState(state: object): void;
  archives(): Promise<Archives | undefined>;
  setArchives(archives: Archives): Promise<void>;
  /** Does it, also in the archive. Throws if that can't be written. */
  apply(op: Operation): Promise<void>;
  /** Runs `fn` as if it were `time`: a change done again must not see today's date. */
  atTime(time: number, fn: () => Promise<unknown>): Promise<unknown>;
  /** A place where the app can be closed, or an answer lost. Throws if so. */
  at(place: string): Promise<void>;
  /** What was done on this device and is not in the log yet, as far as the app knows. */
  captured(): Promise<Operation[]>;
  /** These are in the queue now. */
  taken(ops: Operation[]): Promise<void>;
  /** While `fn` runs, nothing new gets into what was `captured`. `isNews`: it will show. */
  exclusive<T>(isNews: boolean, fn: () => Promise<T>): Promise<T>;
  /** `news`: others changed something, `sent`: only own changes went into the log. */
  save(saved: Saved, why: 'queue' | 'news' | 'sent'): Promise<void>;
  /** The base with the own unsent changes on top is what a person should see now. */
  show(device: SimpleDevice): Promise<void>;
  shortClock(clock: VectorClock): Promise<VectorClock>;
  /**
   * An import would drop unsent changes that are older, or an own one what is new. Throws if
   * a person decides otherwise.
   */
  allowsNews(news: Operation[], theirImport?: Operation): Promise<void>;
  /**
   * These leave now, under these numbers, maybe as part of an import. Kept until the next
   * time: if the answer is lost, an import that holds them is recognised by the numbers.
   */
  sending(ops: Operation[], importId?: string): Promise<void>;
  sentAs(op: Operation): VectorClock;
  failed(replacement: Operation): Promise<void>;
  /** The last import that this device sent itself. */
  readonly sentImport?: string;
  /** The server will never take these. */
  refused(device: SimpleDevice, results: OpUploadResult[]): Promise<void>;
}

/** Parts of the store that belong to one device and never sync. */
const LOCAL_PARTS = ['appState', 'workContext'];

/** The same for the slice with the tasks: what is open or running here. */
export const LOCAL_TASK_FIELDS = [
  'currentTaskId',
  'selectedTaskId',
  'lastCurrentTaskId',
  'taskDetailTargetPanel',
  'isDataLoaded',
];

const FEATURE: Partial<Record<EntityType, string>> = {
  TASK: 'tasks',
  PROJECT: 'projects',
  TAG: 'tag',
  NOTE: 'note',
  SIMPLE_COUNTER: 'simpleCounter',
  TASK_REPEAT_CFG: 'taskRepeatCfg',
  SECTION: 'section',
  METRIC: 'metric',
  ISSUE_PROVIDER: 'issueProvider',
  BOARD: 'boards',
  PLUGIN_USER_DATA: 'pluginUserData',
  PLUGIN_METADATA: 'pluginMetadata',
  GLOBAL_CONFIG: 'globalConfig',
};
const FEATURES = Object.entries(FEATURE) as [EntityType, string][];
/** Orders, and times that are sent as "so much more": done again, they are right. */
const REDONE_FIELDS = new Set([
  'taskIds',
  'backlogTaskIds',
  'noteIds',
  'subTaskIds',
  'timeSpent',
  'timeSpentOnDay',
  'modified',
]);
/** Without the tasks in it, one that comes back is an empty shell (#9009, #11489). */
const STAYS_DELETED = new Set<string>(['PROJECT', 'TAG']);
/** Fields that only make sense together. */
const DUE = ['dueDay', 'dueWithTime', 'remindAt', 'reminderId'];
/** Which issue of which provider a task belongs to. */
const ISSUE = ['issueProviderId', 'issueId', 'issueType', 'issueLastSyncedValues'];
/** A new date brings its reminder. A reminder that is dismissed leaves the date alone. */
const TOGETHER: Record<string, string[]> = {
  dueDay: DUE,
  dueWithTime: DUE,
  remindAt: ['remindAt', 'reminderId'],
  reminderId: ['remindAt', 'reminderId'],
  issueProviderId: ISSUE,
  issueId: ISSUE,
  isDone: ['isDone', 'doneOn'],
  doneOn: ['isDone', 'doneOn'],
};
/** What an archived task keeps. The archive drops the schedule. */
const ARCHIVED_FIELDS = new Set([
  'title',
  'notes',
  'timeEstimate',
  'tagIds',
  'projectId',
  'attachments',
]);
const isImport = (op: Operation): boolean =>
  op.opType === OpType.SyncImport || op.opType === OpType.BackupImport;
const isTimeAdded = (op: Operation): boolean =>
  op.actionType === ActionType.TIME_TRACKING_SYNC_TIME_SPENT;
/** The day for which somebody typed a number, instead of counting one more. */
const typedDay = (op: Operation, counter?: Entity): string | undefined => {
  if (op.actionType !== ActionType.COUNTER_SET_FOR_DATE) return undefined;
  const { date, increaseBy } = payloadOf<{ date: string; increaseBy?: number }>(op);
  const isStopWatch = counter?.['type'] === SimpleCounterType.StopWatch;
  return increaseBy === undefined && !isStopWatch ? date : undefined;
};
/** Whatever the log holds, it goes. Maybe this device can't even read it. */
export const isReplacing = (reason?: string): boolean =>
  reason === 'FORCE_UPLOAD' || reason === 'PASSWORD_CHANGED';

/** The server stamps an import when it arrives. Its id says when it was made. */
const madeAt = (op: Operation): number =>
  op.id[14] === '7'
    ? Math.min(op.timestamp, parseInt(op.id.replace('-', '').slice(0, 12), 16))
    : op.timestamp;

const same = (a: unknown, b: unknown): boolean =>
  a === b || JSON.stringify(a) === JSON.stringify(b);
/** The cards of a board are an order too, inside of its panels. */
const withoutOrder = (key: string, value: unknown): unknown =>
  key === 'panels' && Array.isArray(value)
    ? value.map((panel: Entity) => ({ ...panel, taskIds: undefined }))
    : value;
export const changedFields = (before: Entity, after: Entity): string[] =>
  before === after
    ? []
    : [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
        (key) =>
          !REDONE_FIELDS.has(key) &&
          // The sum of its subtasks, which the reducers keep.
          !(key === 'timeEstimate' && (after['subTaskIds'] as unknown[])?.length) &&
          !same(withoutOrder(key, before[key]), withoutOrder(key, after[key])),
      );

/** Theirs, with what was added and without what was taken out. */
const mergedList = (before: unknown, after: unknown, theirs: unknown): string[] => {
  const [b, a, t] = [before, after, theirs].map((x) => (x ?? []) as string[]);
  return [
    ...t.filter((x) => a.includes(x) || !b.includes(x)),
    ...a.filter((x) => !b.includes(x) && !t.includes(x)),
  ];
};

/** An entry with own changes, and what others changed in it before they deleted it. */
const withTheirs = (own: Entity, base: Entity, was: Entity): Entity => {
  const result = { ...own };
  for (const field of changedFields(base, was))
    if (same(own[field], base[field])) result[field] = was[field];
  const [mine, first, theirs] = [own, base, was].map(
    (e) => e['timeSpentOnDay'] as Record<string, number> | undefined,
  );
  if (!mine || !theirs || (was['subTaskIds'] as string[])?.length) return result;
  const days = { ...mine };
  for (const [day, time] of Object.entries(theirs)) {
    const more = time - (first?.[day] ?? 0);
    if (more) days[day] = (days[day] ?? 0) + more;
  }
  result['timeSpentOnDay'] = days;
  result['timeSpent'] = Object.values(days).reduce((sum, time) => sum + time, 0);
  return result;
};

/** What others did since the base. */
interface Theirs {
  /** When each field got its value, by `TYPE:id.field`. */
  changedAt: Map<string, number>;
  /** Entries they removed, by `TYPE:id`: when, and how they were until then. */
  gone: Map<string, { goneAt: number; was: Entity }>;
}
export interface Change {
  type: EntityType;
  id: string;
  before?: Entity;
  after?: Entity;
}
const entitiesOf = (root: Root, feature: string): Entities => {
  const part = root[feature] as
    | (Entities & { entities?: Entities; boardCfgs?: Entity[] })
    | Entity[]
    | undefined;
  // A section of the settings counts as an entry.
  if (feature === 'globalConfig') return (part ?? {}) as Entities;
  const list = Array.isArray(part) ? part : part?.boardCfgs;
  if (list) return Object.fromEntries(list.map((e) => [e['id'] as string, e]));
  return (part as { entities?: Entities } | undefined)?.entities ?? {};
};
/** Which entries differ. Reducers keep what they don't change, so comparing is cheap. */
export const changesBetween = (a: Root, b: Root): Change[] => {
  const result: Change[] = [];
  for (const [type, feature] of FEATURES) {
    if (a[feature] === b[feature]) continue;
    const [x, y] = [entitiesOf(a, feature), entitiesOf(b, feature)];
    for (const id in y)
      if (x[id] !== y[id]) result.push({ type, id, before: x[id], after: y[id] });
    for (const id in x) if (!y[id]) result.push({ type, id, before: x[id] });
  }
  return result;
};

const isEmpty = (x: unknown): boolean =>
  x === undefined || x === null || x === '' || (Array.isArray(x) && !x.length);
/** Both sides may have made the entry, such as the evaluation of a day: what it was before. */
const withoutValues = (e: Entity): Entity =>
  Object.fromEntries(Object.entries(e).filter(([k, x]) => k === 'id' || isEmpty(x)));
const isUpsert = (op: Operation): boolean =>
  op.opType === OpType.Update && !op.actionType.endsWith('] LWW Update');

const payloadOf = <T>(op: Operation): T =>
  ((op.payload as { actionPayload?: unknown })?.actionPayload ?? op.payload) as T;
const withPayload = (op: Operation, actionPayload: object): Operation =>
  ({
    ...op,
    payload: { ...(op.payload as object), actionPayload },
  }) as Operation;

/** `+many`: an account that has seen 30 devices, so that clocks get pruned. */
const manyDevices = (name: string): VectorClock => {
  const clock: VectorClock = {};
  const from = name === 'A' ? 0 : name === 'B' ? 3 : 6;
  for (let i = from; i < from + 24; i++) clock[`old${i}`] = 100;
  return clock;
};

export class SimpleLog {
  private readonly _saved = new Map<string, Saved>();

  constructor(
    private readonly _host: SimpleHost,
    private _pristine: Root,
    private readonly _emptyArchives: Archives,
    /** `-name` switches a rule off. */
    readonly rules: ReadonlySet<string>,
    /** The devices that use it. The others run today's sync. */
    private readonly _isIn: (device: string) => boolean,
  ) {}

  has(device: string): boolean {
    return this._isIn(device);
  }
  private _is(rule: string): boolean {
    return !this.rules.has(`-${rule}`);
  }

  saved(device: string): Saved {
    return (
      this._saved.get(device) ?? {
        state: this._pristine,
        archives: this._emptyArchives,
        seq: 0,
        clock: {},
        queue: [],
      }
    );
  }
  /** What the app had stored when it started. */
  start(device: string, saved: Saved): void {
    this._saved.set(device, saved);
  }
  /** What an empty log means, from now on. */
  beginWith(change: (pristine: Root) => Root): void {
    this._pristine = change(this._pristine);
  }

  forget(device: string): void {
    this._saved.delete(device);
    this._top = this.before = undefined;
  }
  private async _save(
    device: string,
    saved: Saved,
    why: 'queue' | 'news' | 'sent',
  ): Promise<Saved> {
    // Ops go out with the whole clock and the server prunes it. Only the kept one is short.
    saved = { ...saved, clock: await this._host.shortClock(saved.clock) };
    await this._host.at('save');
    await this._host.save(saved, why);
    this._saved.set(device, saved);
    await this._host.at('saved');
    return saved;
  }

  /**
   * `isPushing`: false when the server only told the device that there is something new.
   * Returns how many changes came in and went out.
   */
  async sync(
    device: SimpleDevice,
    isPushing: boolean,
  ): Promise<{ received: number; sent: number }> {
    /** Entries that were pruned from our clock and that the server still compares. */
    const pruned: VectorClock = {};
    let received = 0;
    for (let i = 0; ; i++) {
      if (i === 5) throw new Error('gave up after 5 rounds');
      const got = await this._download(device, this.saved(device.name));
      const isNews = !!got.news.length || !!got.snapshot;
      if (got.news.length)
        await this._host.allowsNews(got.news, got.news.filter(isImport).pop());
      await this._host.exclusive(isNews, async () => {
        await this._takeFromCapture(device);
        const before = this._inServerTime(this.saved(device.name), got.skew);
        if (isNews) {
          await this._rebase(device, before, got);
          await this._host.show(device);
        } else if (got.seq !== before.seq || before !== this.saved(device.name))
          await this._save(device.name, { ...before, seq: got.seq }, 'queue');
      });
      received += got.news.length + (got.snapshot ? 1 : 0);
      await device.client.setLastServerSeq(got.seq);
      if (got.failure) throw got.failure;
      const sent = this._toSend(this.saved(device.name)).length;
      if (!isPushing || !sent) return { received, sent: 0 };
      if (await this._upload(device, pruned)) return { received, sent };
      // Somebody else was faster. Their change is in the log now: once more.
    }
  }

  private _toSend({ queue, refused }: Saved): Operation[] {
    return refused?.length ? queue.filter((op) => !refused.includes(op.id)) : queue;
  }

  /** So that a wrong clock neither wins nor loses, and all devices get the same time. */
  private _inServerTime(saved: Saved, skew: number): Saved {
    if (!saved.untimed?.length) return saved;
    const isNew = new Set(saved.untimed);
    const by = Math.abs(skew) > 30_000 && this._is('clock') ? skew : 0;
    return {
      ...saved,
      untimed: [],
      queue: saved.queue.map((op) =>
        isNew.has(op.id) ? { ...op, timestamp: op.timestamp - by } : op,
      ),
    };
  }

  /** The base with own unsent changes on top. */
  async withQueue(name: string, more: Operation[] = []): Promise<void> {
    const saved = this.saved(name);
    const isKnown = new Set(saved.queue.map((op) => op.id));
    if (this._top?.of === saved) await this._goTo(this._top);
    else {
      await this._goTo(saved);
      await this._apply(saved.queue);
      this._top = { of: saved, ...(await this._current()) };
    }
    await this._apply(more.filter((op) => !isKnown.has(op.id)));
  }
  /** What the log had for the screen before the news came, and the news. */
  before?: Root;
  news: Operation[] = [];
  /** The last result, so that sending doesn't have to do everything once more. */
  private _top?: Top;
  get top(): Top | undefined {
    return this._top;
  }

  /** New own changes, from where the app stores them, to the queue. */
  private async _takeFromCapture(device: SimpleDevice): Promise<void> {
    const captured = await this._host.captured();
    if (!captured.length) return;
    const saved = this.saved(device.name);
    const isKnown = new Set(saved.queue.map((op) => op.id));
    const fresh = captured.filter((op) => !isKnown.has(op.id));
    if (fresh.length) {
      // The clock of the capture counts differently. This one gets its own when it is
      // sent, and until then it can't be in the log.
      let queue = [
        ...saved.queue,
        ...fresh.map((op) => ({ ...op, vectorClock: this._host.sentAs(op) })),
      ];
      const untimed = [...(saved.untimed ?? []), ...fresh.map((op) => op.id)];
      // An own import replaces everything before it.
      const last = queue.map(isImport).lastIndexOf(true);
      if (last > 0) queue = queue.slice(last);
      await this._save(device.name, { ...saved, queue, untimed }, 'queue');
    }
    await this._host.taken(captured);
  }

  /** Where two devices differ in anything that is synced, by the path to it. */
  differences(a: string, b: string): string[] {
    const found = new Set<string>();
    const walk = (x: unknown, y: unknown, path: string): void => {
      if (x === y || found.size > 30) return;
      const isObject = (v: unknown): v is Root => !!v && typeof v === 'object';
      if (!isObject(x) || !isObject(y)) {
        // An undefined field and a missing one are the same on the wire.
        if ((x ?? null) !== (y ?? null))
          found.add(`${path}: ${JSON.stringify(x)} | ${JSON.stringify(y)}`.slice(0, 160));
        return;
      }
      for (const k of new Set([...Object.keys(x), ...Object.keys(y)]))
        walk(x[k], y[k], `${path}.${k}`);
    };
    const [x, y] = [this.saved(a), this.saved(b)];
    if (x.seq !== y.seq || x.queue.length || y.queue.length) found.add('not in sync');
    for (const k of Object.keys(x.state))
      if (!LOCAL_PARTS.includes(k)) walk(x.state[k], y.state[k], k);
    for (const d of [...found])
      if (LOCAL_TASK_FIELDS.some((f) => d.startsWith(`tasks.${f}`))) found.delete(d);
    walk(x.archives[0], y.archives[0], 'young');
    walk(x.archives[1], y.archives[1], 'old');
    return [...found];
  }

  // ------------------------------------------------------------------ the log

  private async _download(device: SimpleDevice, saved: Saved): Promise<Downloaded> {
    const { client } = device;
    const isFile = client.providerMode === 'fileSnapshotOps';
    const news: Operation[] = [];
    for (let seq = saved.seq; ; ) {
      const page = await client.downloadOps(seq).catch((failure: unknown) => {
        // Somebody put something in there: nothing of it is trusted.
        const isTampered = failure instanceof OperationIntegrityError;
        if (!news.length || isTampered) throw failure;
        return { failure };
      });
      if ('failure' in page)
        return {
          news,
          landed: new Set(news.map((op) => op.id)),
          clock: {},
          seq,
          skew: 0,
          failure: page.failure,
        };
      const file = page as typeof page & { snapshotState?: object };
      if (page.gapDetected && seq > 0) {
        if (!isFile) throw new LogWentBackError();
        // The file no longer holds everything since: start from its state.
        news.length = 0;
        seq = 0;
        continue;
      }
      if (file.snapshotState)
        return {
          news: [],
          snapshot: file.snapshotState as Root,
          landed: new Set(page.ops.map((o) => o.op.id)),
          clock: page.snapshotVectorClock ?? {},
          seq: page.latestSeq,
          skew: 0,
        };
      news.push(
        ...page.ops
          .filter(
            // Released versions send a change again if the answer got lost.
            (o, i) =>
              !isFile ||
              (o.serverSeq > saved.seq &&
                page.ops.findIndex((x) => x.op.id === o.op.id) === i),
          )
          .map((o) => syncOpToOperation(o.op)),
      );
      seq = isFile
        ? page.latestSeq
        : (page.ops.at(-1)?.serverSeq ?? Math.max(seq, page.latestSeq));
      if (!page.hasMore)
        return {
          news,
          landed: new Set(news.map((op) => op.id)),
          clock: {},
          seq,
          skew: isFile
            ? 0
            : Date.now() - ((page as { serverTime?: number }).serverTime ?? Date.now()),
        };
    }
  }

  /** Back to the base, apply what is new, own changes again on top. */
  private async _rebase(
    device: SimpleDevice,
    before: Saved,
    downloaded: Downloaded,
  ): Promise<void> {
    const { landed, snapshot, clock: snapshotClock, seq } = downloaded;
    let { news } = downloaded;
    let clock = mergeVectorClocks(before.clock, snapshotClock);
    for (const op of news) clock = mergeVectorClocks(clock, op.vectorClock);

    // An answer that got lost: the log has the change already.
    const theirImport = news.filter(isImport).pop();
    // Another password: the same data, encrypted again. Or this device sent it itself.
    const isReplaced =
      theirImport &&
      theirImport.syncImportReason !== 'PASSWORD_CHANGED' &&
      theirImport.id !== this._host.sentImport;
    const holds = snapshot ? snapshotClock : isReplaced ? {} : theirImport?.vectorClock;
    let mine = before.queue.filter(
      (op) =>
        !landed.has(op.id) &&
        !(
          op.clientId === device.clientId &&
          (op.vectorClock[device.clientId] ?? Infinity) <= (holds?.[device.clientId] ?? 0)
        ),
    );
    const lastImport = theirImport
      ? ({ ...theirImport, payload: {} } as Operation)
      : before.import;
    // Released versions drop what was sent without knowing the import. So does this one.
    if (lastImport)
      news = news.filter(
        (op, i) =>
          (theirImport && i <= news.indexOf(theirImport)) ||
          classifyOpAgainstSyncImport(op, lastImport).shouldKeep,
      );
    if (isReplaced && this._is('import'))
      mine = mine.filter((op) => op.timestamp > madeAt(theirImport));

    // The whole queue, also what landed: what a change did depends on those before it.
    const all = isReplaced ? [] : await this._did(before, before.queue);
    this.before = isReplaced ? undefined : await this._host.state();
    const did = mine.map((op) => all[before.queue.indexOf(op)] ?? []);
    let theirs: Theirs = { changedAt: new Map(), gone: new Map() };
    if (snapshot) {
      await this._load(snapshot);
    } else {
      await this._goTo(before);
      theirs = await this._applyNews(news);
      this.news = news;
    }
    const base = await this._current();
    const homes = this._homes(device, news, base.state);
    await this._apply(homes);
    const own = await this._redo(device, mine, did, theirs, before.state);
    const queue = [...homes, ...own];
    const top = await this._current();
    const saved: Saved = { ...base, seq, clock, queue, import: lastImport };
    if (before.refused) saved.refused = before.refused;
    // Set first: the app stores what is on the screen in the same write.
    this._top = { of: saved, ...top };
    this._top = { of: await this._save(device.name, saved, 'news'), ...top };
  }

  /** Returns whether the queue is in the log now, right after what we know. */
  private async _upload(device: SimpleDevice, pruned: VectorClock): Promise<boolean> {
    const saved = this.saved(device.name);
    let clock = mergeVectorClocks(saved.clock, pruned);
    if (this.rules.has('many'))
      clock = mergeVectorClocks(clock, manyDevices(device.name));
    const queue = this._toSend(saved).map((op) => {
      clock = incrementVectorClock(clock, device.clientId);
      return { ...op, clientId: device.clientId, vectorClock: clock };
    });
    await this._host.sending(queue, isImport(queue[0]) ? queue[0].id : undefined);
    // For a file, the state that goes along is the one of the log, without what
    // the queue does not hold.
    const left = saved.queue.filter((op) => saved.refused?.includes(op.id));
    if (left.length) {
      await this._goTo(saved);
      await this._apply(queue);
    } else await this.withQueue(device.name);
    const base = await this._current();
    // So that a file snapshot tells us later what it holds.
    await this._save(device.name, { ...saved, queue: [...queue, ...left] }, 'queue');
    this._top = undefined;

    const { client } = device;
    let isInLog = false;
    let { seq } = saved;
    await this._host.at('upload');
    try {
      let rest = queue;
      if (isImport(queue[0])) {
        const at = await this._sendImport(client, queue[0], seq);
        if (at === undefined) return false;
        seq = at || seq;
        rest = queue.slice(1);
      }
      const isFile = client.providerMode === 'fileSnapshotOps';
      const results: OpUploadResult[] = [];
      isInLog = true;
      // The server takes 100 at a time. If one is refused, the later ones wait for it.
      const size = isFile ? rest.length || 1 : 100;
      for (let i = 0; i < Math.max(1, rest.length) && isInLog; i += size) {
        const answer = await client.uploadOps(
          rest.slice(i, i + size),
          device.clientId,
          seq,
        );
        await this._host.at('answer');
        results.push(...answer.results);
        isInLog = answer.results.every(
          (r, n) => r.accepted && (isFile || r.serverSeq === seq + n + 1),
        );
        seq = isFile ? answer.latestSeq : seq + answer.results.length;
      }
      for (const { existingClock } of results)
        if (existingClock)
          Object.assign(pruned, mergeVectorClocks(pruned, existingClock));
      const refused = results.filter(
        (r) =>
          !r.accepted &&
          !r.errorCode?.startsWith('CONFLICT') &&
          r.errorCode !== 'DUPLICATE_OPERATION',
      );
      if (refused.length) {
        const now = this.saved(device.name);
        const ids = [...(now.refused ?? []), ...refused.map((r) => r.opId)];
        await this._save(device.name, { ...now, refused: ids }, 'queue');
        await this._host.refused(device, refused);
        return false;
      }
    } catch (e) {
      // The file changed since we read it.
      if ((e as Error).name === 'UploadRevToMatchMismatchAPIError') return false;
      throw e;
    }
    if (!isInLog) return false;
    const sent: Saved = {
      ...base,
      seq,
      clock,
      queue: left,
      refused: left.map((op) => op.id),
      import: isImport(queue[0])
        ? ({ ...queue[0], payload: {} } as Operation)
        : saved.import,
    };
    await this._apply(left);
    const top = await this._current();
    this._top = { of: sent, ...top };
    this._top = { of: await this._save(device.name, sent, 'sent'), ...top };
    await client.setLastServerSeq(seq);
    return true;
  }

  /**
   * Everything that is here takes the place of what the account has. It is not stored as a
   * change: if it fails, nothing has happened, and if the answer is lost, the next sync finds
   * it in the log like any other news. `ifSeq`: only if nothing has arrived since.
   */
  async replaceAll(
    device: SimpleDevice,
    syncImportReason: Operation['syncImportReason'],
    snapshot: () => Promise<object>,
    ifSeq?: number,
  ): Promise<void> {
    let op!: Operation;
    await this._host.exclusive(false, async () => {
      await this._takeFromCapture(device);
      const saved = this.saved(device.name);
      let { clock } = saved;
      const queue = saved.queue.map((own) => {
        clock = incrementVectorClock(clock, device.clientId);
        return { ...own, vectorClock: clock };
      });
      op = {
        id: uuidv7(),
        actionType: ActionType.LOAD_ALL_DATA,
        opType: OpType.SyncImport,
        entityType: 'ALL',
        payload: await snapshot(),
        clientId: device.clientId,
        vectorClock: incrementVectorClock(clock, device.clientId),
        timestamp: Date.now(),
        schemaVersion: CURRENT_SCHEMA_VERSION,
        syncImportReason,
      };
      await this._host.sending(queue, op.id);
      await this._save(device.name, { ...saved, queue }, 'queue');
    });
    const sending = this._sendImport(device.client, op, ifSeq);
    const at = await sending.catch(async (e: unknown) => {
      await this._host.failed(op);
      throw e;
    });
    if (at === undefined) throw new SomethingNewError('Something new has arrived');
  }

  /** Where it is in the log now, or nothing if another device was faster. */
  private async _sendImport(
    client: OperationSyncCapable,
    op: Operation,
    ifSeq?: number,
  ): Promise<number | undefined> {
    const upload = client.uploadSnapshot as SendSnapshot;
    const { accepted, serverSeq, error, errorCode } = await upload(
      stripLocalOnlySyncSettingsFromAppData(extractFullStateFromPayload(op.payload)),
      op.clientId,
      'recovery',
      op.vectorClock,
      op.schemaVersion,
      false,
      op.id,
      false,
      op.opType as Parameters<SendSnapshot>[8],
      op.syncImportReason,
      undefined,
      ifSeq,
    );
    if (accepted) return serverSeq ?? 0;
    if (errorCode === 'INTERNAL_ERROR') return undefined;
    throw new Error(`refused ${errorCode}: ${error}`);
  }

  // ---------------------------------------------------------------- the state

  private async _goTo(base: { state: Root; archives: Archives }): Promise<void> {
    const now = await this._host.state();
    const local = Object.fromEntries(LOCAL_PARTS.map((k) => [k, now[k]]));
    const tasks = {
      ...(base.state['tasks'] as object),
      ...Object.fromEntries(LOCAL_TASK_FIELDS.map((k) => [k, (now['tasks'] as Root)[k]])),
    };
    this._host.setState({ ...base.state, ...local, tasks });
    await this._host.setArchives(base.archives);
  }

  private async _load(snapshot: Root, isOnTop = false): Promise<void> {
    if (!isOnTop)
      await this._goTo({ state: this._pristine, archives: this._emptyArchives });
    await this._apply([
      {
        id: 'snapshot',
        actionType: ActionType.LOAD_ALL_DATA,
        opType: OpType.BackupImport,
        entityType: 'ALL',
        payload: { appDataComplete: snapshot },
        clientId: 'snapshot',
        vectorClock: {},
        timestamp: Date.now(),
        schemaVersion: CURRENT_SCHEMA_VERSION,
      } as Operation,
    ]);
  }

  private async _current(): Promise<{ state: Root; archives: Archives }> {
    return {
      state: await this._host.state(),
      archives: (await this._host.archives()) ?? this._emptyArchives,
    };
  }

  /**
   * One by one and each at its own time, so that every device gets the same result.
   * (The applier looks at a whole batch when it holds an archive, a delete or an LWW op,
   * and some reducers read the clock and the current day.)
   */
  private async _apply(ops: Operation[]): Promise<void> {
    if (!ops.length) return;
    const { appState } = await this._host.state();
    for (const op of ops)
      await this._host.atTime(this._is('clock') ? op.timestamp : Date.now(), async () => {
        const now = await this._host.state();
        // The day of the person: maybe it starts at four in the morning.
        const { startOfNextDayDiffMs = 0 } = appState as {
          startOfNextDayDiffMs?: number;
        };
        const todayStr = getDbDateStr(op.timestamp - startOfNextDayDiffMs);
        if (this._is('clock') && (now['appState'] as Entity)['todayStr'] !== todayStr)
          this._host.setState({
            ...now,
            appState: { ...(now['appState'] as object), todayStr },
          });
        // If it throws, nothing is saved, and the next sync does it again.
        await this._host.apply(op);
      });
    this._host.setState({ ...(await this._host.state()), appState });
  }

  /**
   * A released version sends a new task although its project is gone, and waits for a repair
   * from another device. Without one, only that device would never get to see it again.
   */
  private _homes(device: SimpleDevice, news: Operation[], now: Root): Operation[] {
    return news.flatMap((op) => {
      const isNew = op.opType === OpType.Create && op.entityType === 'TASK';
      const task = isNew ? entitiesOf(now, 'tasks')[op.entityId!] : undefined;
      const projectId = task?.['projectId'] as string | undefined;
      return projectId && !entitiesOf(now, 'projects')[projectId]
        ? [this._homeless(device, 'TASK', task!, now, op.timestamp)]
        : [];
    });
  }

  private async _applyNews(news: Operation[]): Promise<Theirs> {
    const changedAt = new Map<string, number>();
    const gone: Theirs['gone'] = new Map();
    for (const op of news) {
      const before = await this._host.state();
      await this._apply([op]);
      // It holds nothing that others have done.
      if (op.id === this._host.sentImport) continue;
      if (isTimeAdded(op))
        changedAt.set(`TASK:${op.entityId}.timeSpentOnDay`, op.timestamp);
      if (op.entityType === 'SIMPLE_COUNTER' && op.entityId) {
        const counter = entitiesOf(before, 'simpleCounter')[op.entityId];
        const { date, today } = payloadOf<Record<string, string>>(op) ?? {};
        const isTyped = !!typedDay(op, counter);
        changedAt.set(
          `SIMPLE_COUNTER:${op.entityId}.on.${date ?? today}`,
          isTyped ? op.timestamp : 0,
        );
      }
      if (op.entityType === 'MENU_TREE')
        changedAt.set(`MENU_TREE:${op.entityId}`, op.timestamp);
      for (const c of changesBetween(before, await this._host.state())) {
        const key = `${c.type}:${c.id}`;
        if (c.after) gone.delete(key);
        // An archived task is not gone. The rule `archived` takes care of it.
        else if (op.actionType !== TaskSharedActions.moveToArchive.type)
          gone.set(key, { goneAt: op.timestamp, was: c.before! });
        if (!c.after || this._isAutomatic(op)) continue;
        const was = c.before ?? (isUpsert(op) ? withoutValues(c.after) : undefined);
        if (!was) continue;
        for (const field of changedFields(was, c.after))
          for (const f of this._groupOf(field))
            changedAt.set(`${key}.${f}`, op.timestamp);
      }
    }
    return { changedAt, gone };
  }

  /** The app did it by itself. It only fills a gap and never beats a person. */
  private _isAutomatic(op: Operation): boolean {
    return (
      this._is('automatic') &&
      !!payloadOf<{ isAutomatic?: boolean } | undefined>(op)?.isAutomatic
    );
  }

  private _groupOf(field: string): string[] {
    return (this._is('together') && TOGETHER[field]) || [field];
  }

  /** What each own unsent change did when it was made. */
  private async _did(base: Saved, mine: Operation[]): Promise<Change[][]> {
    const result: Change[][] = [];
    await this._goTo(base);
    for (const op of mine) {
      const before = await this._host.state();
      await this._apply([op]);
      result.push(changesBetween(before, await this._host.state()));
    }
    return result;
  }

  // ------------------------------------------------------------ doing it again

  /** Own changes again, one by one, so that each sees what the ones before it did. */
  private async _redo(
    device: SimpleDevice,
    mine: Operation[],
    did: Change[][],
    theirs: Theirs,
    base: Root,
  ): Promise<Operation[]> {
    const done: Operation[] = [];
    /** Counters that a plugin created here and elsewhere: each has all counts of its device. */
    const twice = new Set<string>();
    const run = async (op: Operation): Promise<void> => {
      await this._apply([op]);
      done.push(op);
    };
    for (const [i, op] of mine.entries()) {
      const at = this._isAutomatic(op) ? 0 : op.timestamp;
      if (this._is('newer') && this._isLost(op, did[i] ?? [], at, theirs)) continue;
      for (const back of this._comesBack(
        device,
        op,
        did[i] ?? [],
        at,
        theirs,
        await this._host.state(),
        base,
      ))
        await run(back);
      const now = await this._host.state();
      for (const c of did[i] ?? [])
        if (
          c.type === 'SIMPLE_COUNTER' &&
          !c.before &&
          entitiesOf(now, 'simpleCounter')[c.id]
        )
          twice.add(c.id);
      const again = await this._again(device, op, did[i] ?? [], now, theirs);
      if (!again) continue;
      if (Array.isArray(again) || again.actionType !== op.actionType) {
        // It went to the archive.
        for (const x of [again].flat()) await run(x);
        continue;
      }
      await run(again);
      for (const kept of this._keepUnseen(
        device,
        op,
        did[i] ?? [],
        now,
        await this._host.state(),
        base,
      ))
        await run(kept);
      const result = await this._host.state();
      const own = did[i] ?? [];
      // Entries it did not change then, but does now: planned for a day it was already on.
      const others = changesBetween(now, result)
        .filter((c) => !own.some((o) => o.type === c.type && o.id === c.id))
        .map((c) => ({ ...c, after: c.after && c.before }));
      for (const { type, id, before: old, after } of [...own, ...others]) {
        if (type === 'GLOBAL_CONFIG') continue;
        const isWhole = isUpsert(op) || twice.has(id);
        const before = old ?? (after && isWhole ? withoutValues(after) : undefined);
        const was = entitiesOf(now, FEATURE[type]!)[id];
        const is = entitiesOf(result, FEATURE[type]!)[id];
        if (!before || !after || !was || !is) continue;
        const fixes = this._merge(
          `${type}:${id}`,
          at,
          before,
          after,
          was,
          is,
          theirs.changedAt,
          twice.has(id),
          typedDay(op, after),
        );
        // Rounded first, tracked elsewhere afterwards: that comes on top (#10215).
        const trackedAt = theirs.changedAt.get(`TASK:${id}.timeSpentOnDay`) ?? 0;
        if (op.actionType === ActionType.TASK_ROUND_TIME_SPENT && trackedAt > at) {
          const { timeSpentOnDay, timeSpent } = withTheirs(after, before, was);
          if (!(after['subTaskIds'] as string[]).length)
            fixes.set(trackedAt, { ...fixes.get(trackedAt), timeSpentOnDay, timeSpent });
        }
        // One patch per time: a field sent at another field's time could beat a newer one.
        for (const [time, fields] of fixes)
          await run(
            createLWWUpdateOp(
              type,
              id,
              fields,
              device.clientId,
              {},
              time,
              'patch',
              undefined,
              true,
            ),
          );
      }
    }
    return done;
  }

  /**
   * A delete only takes what its device had seen. What others put in there meanwhile stays:
   * a task goes to the Inbox, a subtask becomes a task.
   */
  private _keepUnseen(
    device: SimpleDevice,
    op: Operation,
    did: Change[],
    now: Root,
    result: Root,
    base: Root,
  ): Operation[] {
    if (op.opType !== OpType.Delete || !this._is('unseen')) return [];
    const seen = new Set(did.filter((c) => !c.after).map((c) => `${c.type}:${c.id}`));
    return changesBetween(now, result)
      .filter((c) => !c.after && c.before && !seen.has(`${c.type}:${c.id}`))
      .filter((c) => (c.type === 'TASK' || c.type === 'NOTE') && c.id !== op.entityId)
      .map((c) => {
        // A subtask goes back to where it came from, if it can.
        const from = entitiesOf(base, 'tasks')[c.id]?.['parentId'] as string | undefined;
        const isBack = c.before!['parentId'] && from && entitiesOf(result, 'tasks')[from];
        const entry = isBack ? { ...c.before!, parentId: from } : c.before!;
        return this._homeless(device, c.type, entry, result, op.timestamp);
      });
  }

  /** The entry again, without what it was in if that is gone. */
  private _homeless(
    device: SimpleDevice,
    type: EntityType,
    entry: Entity,
    now: Root,
    at: number,
    parentId?: string,
  ): Operation {
    const isThere = (feature: string, id: unknown): boolean =>
      !!entitiesOf(now, feature)[id as string];
    const fields = { ...entry };
    if (
      (type === 'TASK' || entry['projectId']) &&
      !isThere('projects', entry['projectId'])
    )
      fields['projectId'] = INBOX_PROJECT.id;
    if (entry['parentId'] && !parentId && !isThere('tasks', entry['parentId']))
      delete fields['parentId'];
    if (entry['tagIds'])
      fields['tagIds'] = (entry['tagIds'] as string[]).filter((x) => isThere('tag', x));
    const id = entry['id'] as string;
    const op = createLWWUpdateOp(type, id, fields, device.clientId, {}, at, 'replace');
    return {
      ...op,
      payload: { ...(op.payload as object), recreatesEntityAfterDelete: true },
    } as Operation;
  }

  /** The newer change also wins against a delete: the entry comes back for it. */
  private _comesBack(
    device: SimpleDevice,
    op: Operation,
    did: Change[],
    at: number,
    { gone }: Theirs,
    now: Root,
    base: Root,
  ): Operation[] {
    if (!this._is('newer')) return [];
    const isGone = (type: string, id: unknown): boolean =>
      gone.has(`${type}:${id}`) && !entitiesOf(now, FEATURE[type]!)[id as string];
    return did.flatMap(({ type, id, before, after }) => {
      const { goneAt, was } = gone.get(`${type}:${id}`) ?? {};
      if (!before || !after || !was || !isGone(type, id) || goneAt! >= at) return [];
      if (STAYS_DELETED.has(type)) return [];
      // Tracked time counts as well (#10380), a new place in a list does not.
      if (!changedFields(before, after).length && !isTimeAdded(op)) return [];
      if (isGone('PROJECT', before['projectId']) || isGone('TASK', before['parentId']))
        return [];
      const first = entitiesOf(base, FEATURE[type]!)[id] ?? before;
      const back = this._homeless(device, type, withTheirs(before, first, was), now, at);
      // With the subtasks that went with it.
      const subs = ((type === 'TASK' && before['subTaskIds']) || []) as string[];
      return [
        back,
        ...subs
          .filter((x) => isGone('TASK', x))
          .map((x) =>
            this._homeless(device, 'TASK', gone.get(`TASK:${x}`)!.was, now, at, id),
          ),
      ];
    });
  }

  /** Others have changed everything it changed, later. */
  private _isLost(
    op: Operation,
    did: Change[],
    at: number,
    { changedAt }: Theirs,
  ): boolean {
    let isLost = false;
    // Every change to the menu sends the whole tree.
    if (op.entityType === 'MENU_TREE')
      return (changedAt.get(`MENU_TREE:${op.entityId}`) ?? 0) > at;
    if (op.opType === OpType.Delete && op.entityId) {
      if (STAYS_DELETED.has(op.entityType)) return false;
      const key = `${op.entityType}:${op.entityId}.`;
      return [...changedAt].some(([field, time]) => time > at && field.startsWith(key));
    }
    for (const { type, id, before, after } of did) {
      if (!before || !after) return false;
      for (const field of changedFields(before, after)) {
        if (field === 'countOnDay' || field === 'tagIds' || field === 'focusSessions')
          return false;
        if ((changedAt.get(`${type}:${id}.${field}`) ?? 0) <= at) return false;
        isLost = true;
      }
    }
    return isLost;
  }

  /** Fields that both sides changed since the base, where doing it again isn't enough. */
  private _merge(
    key: string,
    at: number,
    before: Entity,
    after: Entity,
    theirs: Entity,
    result: Entity,
    changedAt: Map<string, number>,
    isTwice: boolean,
    typed?: string,
  ): Map<number, Entity> {
    const patches = new Map<number, Entity>();
    const set = (time: number, field: string, value: unknown): void => {
      patches.set(time, { ...patches.get(time), [field]: value });
    };
    for (const field of changedFields(before, after)) {
      if (field === 'countOnDay' && this._is('sum')) {
        const [b, a, t] = [before, after, theirs].map(
          (e) => (e[field] ?? {}) as Record<string, number>,
        );
        const sum = { ...t };
        for (const day of new Set([...Object.keys(b), ...Object.keys(a)])) {
          const more = (a[day] ?? 0) - (b[day] ?? 0);
          const isTyped = day === typed && !isTwice;
          const typedAt = isTyped && changedAt.get(`${key}.on.${day}`);
          // Both typed a number: the newer one. A zero can be where a habit starts.
          if (typedAt) sum[day] = typedAt > at ? (t[day] ?? 0) : (a[day] ?? 0);
          else if (more || (day in a && !(day in b)))
            sum[day] = isTwice
              ? Math.max(t[day] ?? 0, a[day] ?? 0)
              : Math.max(0, (t[day] ?? 0) + more);
        }
        if (!same(sum, result[field])) set(at, field, sum);
        continue;
      }
      if (field === 'focusSessions' && this._is('sum')) {
        const [b, a, t] = [before, after, theirs].map(
          (e) => (e[field] ?? []) as number[],
        );
        const list = [...t, ...a.slice(b.length)];
        if (!same(list, result[field])) set(at, field, list);
        continue;
      }
      if (field === 'tagIds' && this._is('sets')) {
        const list = mergedList(before[field], after[field], theirs[field]);
        if (!same(list, result[field])) set(at, field, list);
        continue;
      }
      if (!this._is('newer')) continue;
      // Newer wins, also when the older change arrives later.
      const theirsAt = changedAt.get(`${key}.${field}`) ?? 0;
      if (theirsAt <= at) continue;
      for (const f of this._groupOf(field))
        if (!same(theirs[f], result[f])) set(theirsAt, f, theirs[f]);
    }
    // The change carried a whole entry, but this field only they have changed.
    const own = new Set(changedFields(before, after).flatMap((f) => this._groupOf(f)));
    for (const field of this._is('newer') ? changedFields(theirs, result) : []) {
      const theirsAt = changedAt.get(`${key}.${field}`);
      if (own.has(field) || !theirsAt || (!own.size && theirsAt <= at)) continue;
      set(theirsAt, field, theirs[field]);
    }
    return patches;
  }

  /** The change as it has to be done now, or nothing if there is nothing left to do. */
  private async _again(
    device: SimpleDevice,
    op: Operation,
    did: Change[],
    now: Root,
    { changedAt, gone }: Theirs,
  ): Promise<Operation | Operation[] | undefined> {
    const tasks = entitiesOf(now, 'tasks') as Record<string, Task | undefined>;
    const archives = await this._current().then((c) => c.archives);
    const archived = (id: string): Task | undefined =>
      (archives[0].task.entities[id] ?? archives[1].task.entities[id]) as
        | Task
        | undefined;

    if (op.actionType === TaskSharedActions.moveToArchive.type && this._is('fresh')) {
      const payload = payloadOf<{
        tasks: (Task & { subTasks?: Task[] })[];
        isAsItShouldBe?: boolean;
      }>(op);
      if (payload.isAsItShouldBe) return op;
      const fresh = payload.tasks
        // Somebody else archived it already: theirs holds everything up to then.
        .filter(({ id }) => !archived(id))
        .map((sent) => {
          const t = tasks[sent.id];
          if (!t) return sent;
          const subTasks = t.subTaskIds
            .map((id) => tasks[id])
            .filter((x): x is Task => !!x);
          return { ...t, subTasks };
        });
      return fresh.length ? withPayload(op, { ...payload, tasks: fresh }) : undefined;
    }

    if (op.opType === OpType.Create && this._is('exists')) {
      const feature = FEATURE[op.entityType];
      const id = op.entityId;
      if (feature && id) {
        const isThere =
          entitiesOf(now, feature)[id] && op.entityType !== 'SIMPLE_COUNTER';
        if (isThere || gone.has(`${op.entityType}:${id}`)) return undefined;
        if (op.entityType === 'TASK' && archived(id)) return undefined;
      }
    }

    // A subtask for a task that is gone, not archived.
    const added = payloadOf<{ parentId?: string; task?: Task } | undefined>(op);
    if (
      this._is('unseen') &&
      op.opType === OpType.Create &&
      op.entityType === 'TASK' &&
      added?.task &&
      added.parentId &&
      !tasks[added.parentId] &&
      !archived(added.parentId)
    )
      return [
        this._homeless(
          device,
          'TASK',
          { ...added.task, parentId: added.parentId },
          now,
          op.timestamp,
        ),
      ];

    // A form sends its whole section. Only what was changed there goes in again.
    if (op.entityType === 'GLOBAL_CONFIG' && op.entityId && this._is('newer')) {
      const mine = did.find((c) => c.type === 'GLOBAL_CONFIG' && c.id === op.entityId);
      if (!mine?.before || !mine.after) return op;
      const { before, after } = mine;
      const fields = changedFields(before, after).filter(
        (f) => (changedAt.get(`GLOBAL_CONFIG:${op.entityId}.${f}`) ?? 0) <= op.timestamp,
      );
      if (!fields.length) return undefined;
      return withPayload(op, {
        ...payloadOf<object>(op),
        sectionCfg: Object.fromEntries(fields.map((f) => [f, after[f]])),
      });
    }

    // Taking a task out of the archive is not a change to the archived task.
    if (op.actionType === TaskSharedActions.restoreTask.type) return op;

    if (op.entityType === 'TASK' && op.entityId && this._is('archived')) {
      const sent = payloadOf<{ parentId?: string; task?: Task } | undefined>(op);
      const isNew = op.opType === OpType.Create;
      const child = isNew ? sent?.task : archived(op.entityId);
      const parentId = isNew ? sent?.parentId : child?.parentId;
      const parent = parentId && !tasks[parentId] ? archived(parentId) : undefined;
      if (child && parent && (isNew || op.opType === OpType.Delete)) {
        // A subtask of an archived task came or went: the task comes back and is
        // archived again as it should be. Released versions know both ops.
        const subs = parent.subTaskIds.map(archived).filter((x): x is Task => !!x);
        const others = subs.filter((x) => x.id !== child.id);
        const subTasks = isNew ? [...subs, { ...child, parentId: parent.id }] : others;
        const again = (action: Action & { meta?: object }, id: string): Operation => {
          const { type, meta, ...actionPayload } = action;
          return {
            ...op,
            entityIds: undefined,
            ...meta,
            id,
            actionType: type as ActionType,
            entityId: parent.id,
            payload: { actionPayload, entityChanges: [] },
          } as Operation;
        };
        return [
          again(
            TaskSharedActions.restoreTask({ task: parent, subTasks: subs }),
            uuidv7(),
          ),
          again(
            {
              ...TaskSharedActions.moveToArchive({
                tasks: [{ ...parent, subTaskIds: subTasks.map((x) => x.id), subTasks }],
              }),
              isAsItShouldBe: true,
            } as Action,
            op.id,
          ),
        ];
      }
    }

    if (this._is('archived')) {
      // Its place in a list no longer matters, and the list would get a task that is gone.
      const { taskId } = payloadOf<{ taskId?: string } | undefined>(op) ?? {};
      if (op.opType === OpType.Move && op.entityType !== 'TASK' && taskId)
        return tasks[taskId] ? op : undefined;
      if (op.entityType === 'TASK' && op.entityId && !tasks[op.entityId]) {
        const old = archived(op.entityId);
        if (old && op.actionType === ActionType.TIME_TRACKING_SYNC_TIME_SPENT)
          return this._timeInArchive(op, old);
        // It went to the archive the last time already, but could not be sent.
        if (old && !did.length) return op;
        if (old)
          return did.flatMap(({ type, id, before, after }) => {
            const t = type === 'TASK' && !tasks[id] ? archived(id) : undefined;
            return t && before && after
              ? this._inArchive(op, t, before, after, changedAt)
              : [];
          });
      }
    }
    return op;
  }

  private _timeInArchive(op: Operation, old: Task): Operation {
    const { date, duration } = payloadOf<{ date: string; duration: number }>(op);
    return this._updateInArchive(op, old.id, {
      timeSpentOnDay: {
        ...old.timeSpentOnDay,
        [date]: (old.timeSpentOnDay[date] ?? 0) + duration,
      },
      timeSpent: old.timeSpent + duration,
    });
  }

  /** What the change did to the task, as far as an archived task still has it. */
  private _inArchive(
    op: Operation,
    old: Task,
    before: Entity,
    after: Entity,
    changedAt: Map<string, number>,
  ): Operation[] {
    const changes: Entity = {};
    for (const field of changedFields(before, after)) {
      if (!ARCHIVED_FIELDS.has(field)) continue;
      if (field === 'tagIds' && this._is('sets'))
        changes[field] = mergedList(before[field], after[field], old.tagIds);
      else if ((changedAt.get(`TASK:${old.id}.${field}`) ?? 0) <= op.timestamp)
        changes[field] = after[field];
    }
    // A corrected time, with what others tracked before they archived it.
    if (
      !same(before['timeSpentOnDay'], after['timeSpentOnDay']) &&
      !old.subTaskIds.length
    ) {
      const { timeSpentOnDay, timeSpent } = withTheirs(after, before, old as Entity);
      Object.assign(changes, { timeSpentOnDay, timeSpent });
    }
    return Object.keys(changes).length
      ? [this._updateInArchive(op, old.id, changes)]
      : [];
  }

  private _updateInArchive(op: Operation, id: string, changes: object): Operation {
    return {
      ...op,
      id: id === op.entityId ? op.id : uuidv7(),
      entityId: id,
      entityIds: undefined,
      actionType: TaskSharedActions.updateTask.type as ActionType,
      opType: OpType.Update,
      payload: { actionPayload: { task: { id, changes } }, entityChanges: [] },
    } as Operation;
  }
}
