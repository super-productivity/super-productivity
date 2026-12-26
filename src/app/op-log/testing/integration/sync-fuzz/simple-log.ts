import { TestBed } from '@angular/core/testing';
import { ArchiveDbAdapter } from '../../../../core/persistence/archive-db-adapter.service';
import {
  incrementVectorClock,
  mergeVectorClocks,
} from '../../../../core/util/vector-clock';
import { Task } from '../../../../features/tasks/task.model';
import { TaskTimeSyncService } from '../../../../features/tasks/task-time-sync.service';
import { TaskSharedActions } from '../../../../root-store/meta/task-shared.actions';
import { OperationApplierService } from '../../../apply/operation-applier.service';
import {
  ActionType,
  EntityType,
  Operation,
  OperationLogEntry,
  OpType,
} from '../../../core/operation.types';
import { OperationLogStoreService } from '../../../persistence/operation-log-store.service';
import { CURRENT_SCHEMA_VERSION } from '../../../persistence/schema-migration.service';
import { OperationSyncCapable } from '../../../sync-providers/provider.interface';
import { createLWWUpdateOp } from '../../../sync/lww-update-op.util';
import { syncOpToOperation } from '../../../sync/operation-sync.util';
import { getOpEntityIds } from '../../../util/get-op-entity-ids.util';

/**
 * Experiment: the op log without conflict handling. The server's order decides. A device
 * keeps the state that this order gives (its base), applies what is new, and does its own
 * unsent changes again on top. No winners and no compensating ops. The vector clock is only
 * filled in for the server and for older app versions; nothing here reads it.
 */
type Root = Record<string, unknown>;
type Entity = Record<string, unknown>;
type Archives = Parameters<ArchiveDbAdapter['saveArchivesAtomic']>;
export interface Base {
  state: Root;
  archives: Archives;
  seq: number;
}
export interface SimpleDevice {
  readonly name: string;
  clientId: string;
  client: OperationSyncCapable;
}
export interface SimpleHost {
  state(): Promise<Root>;
  setState(state: object): void;
  report(device: string, what: string): void;
}

/** Parts of the store that belong to one device and never sync. */
const LOCAL_PARTS = ['appState', 'workContext'];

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
};
/** Orders and sums: doing the change again gives the right result already. */
const REDONE_FIELDS = new Set([
  'taskIds',
  'backlogTaskIds',
  'noteIds',
  'subTaskIds',
  'timeSpent',
  'timeSpentOnDay',
]);
/** Fields that only make sense together. */
const TOGETHER = [
  ['dueDay', 'dueWithTime', 'remindAt', 'reminderId'],
  ['isDone', 'doneOn'],
];
const groupOf = (field: string): string[] =>
  TOGETHER.find((group) => group.includes(field)) ?? [field];

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);
const changedFields = (before: Entity, after: Entity): string[] =>
  before === after
    ? []
    : [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
        (key) => !REDONE_FIELDS.has(key) && !same(before[key], after[key]),
      );

/** What one own change did to the entries it names, when it was made. */
type Did = Map<string, { before?: Entity; after?: Entity }>;

export class SimpleLog {
  private readonly _bases = new Map<string, Base>();

  constructor(
    private readonly _host: SimpleHost,
    private readonly _pristine: Root,
    private readonly _emptyArchives: Archives,
    /** Rules under test. */
    readonly rules: ReadonlySet<string>,
    /** The devices that use it. The others run today's sync. */
    private readonly _isIn: (device: string) => boolean,
  ) {}

  has(device: string): boolean {
    return this._isIn(device);
  }

  base(device: string): Base {
    return (
      this._bases.get(device) ?? {
        state: this._pristine,
        archives: this._emptyArchives,
        seq: 0,
      }
    );
  }

  /** `isPushing`: false when the server only told the device that there is something new. */
  async sync(device: SimpleDevice, isPushing: boolean): Promise<void> {
    const store = TestBed.inject(OperationLogStoreService);
    for (let i = 0; ; i++) {
      if (i === 5) return this._host.report(device.name, 'gave up after 5 rounds');
      const base = this.base(device.name);
      const { news, seq } = await this._download(device, base.seq);
      const unsent = await store.getUnsynced();
      if (!news.length && !(isPushing && unsent.length)) return;

      // An answer that got lost: the server has the change already.
      const landed = new Set(news.map((op) => op.id));
      const mine = unsent.filter((e) => !landed.has(e.op.id));
      const did =
        this.rules.has('merge') && news.length ? await this._did(base, mine) : [];
      await this._goTo(base);
      const changedAt = await this._applyNews(news);
      await this._keep(device.name, seq);
      await store.markSynced(unsent.filter((e) => landed.has(e.op.id)).map((e) => e.seq));
      let clock = (await store.getVectorClock()) ?? {};
      for (const op of news) clock = mergeVectorClocks(clock, op.vectorClock);
      const redone = await this._redo(device, mine, did, changedAt);
      if (!isPushing || !mine.length) {
        await store.setVectorClock(clock);
        break;
      }

      const sent = redone.map((op) => {
        clock = incrementVectorClock(clock, device.clientId);
        return { ...op, vectorClock: clock };
      });
      await store.setVectorClock(clock);
      const results = sent.length
        ? (await device.client.uploadOps(sent, device.clientId, seq)).results
        : [];
      const isAlone = results.every((r, n) => r.accepted && r.serverSeq === seq + n + 1);
      if (isAlone) {
        await store.markSynced(mine.map((e) => e.seq));
        await this._keep(device.name, seq + results.length);
        break;
      }
      const refused = results.filter(
        (r) =>
          !r.accepted &&
          !r.errorCode?.startsWith('CONFLICT') &&
          r.errorCode !== 'DUPLICATE_OPERATION',
      );
      for (const r of refused) this._host.report(device.name, `refused ${r.errorCode}`);
      if (refused.length) return;
      // Somebody else was faster. Their change is in the log now: once more.
    }
    await this._showUnflushedTime();
  }

  /** After a restart: the base and what was not sent yet. */
  async show(device: SimpleDevice): Promise<void> {
    const unsent = await TestBed.inject(OperationLogStoreService).getUnsynced();
    await this._goTo(this.base(device.name));
    for (const e of unsent) await this._apply([e.op]);
    await this._showUnflushedTime();
  }

  private async _download(
    device: SimpleDevice,
    from: number,
  ): Promise<{ news: Operation[]; seq: number }> {
    const news: Operation[] = [];
    for (let seq = from; ; ) {
      const page = await device.client.downloadOps(seq);
      if (page.gapDetected) this._host.report(device.name, 'gap');
      news.push(...page.ops.map((o) => syncOpToOperation(o.op)));
      seq = page.ops.at(-1)?.serverSeq ?? Math.max(seq, page.latestSeq);
      if (!page.hasMore) return { news, seq };
    }
  }

  private async _goTo(base: Base): Promise<void> {
    const now = await this._host.state();
    const local = Object.fromEntries(LOCAL_PARTS.map((k) => [k, now[k]]));
    this._host.setState({ ...base.state, ...local });
    await TestBed.inject(ArchiveDbAdapter).saveArchivesAtomic(
      ...(structuredClone(base.archives) as Archives),
    );
  }

  private async _keep(device: string, seq: number): Promise<void> {
    const db = TestBed.inject(ArchiveDbAdapter);
    this._bases.set(device, {
      state: await this._host.state(),
      archives: [
        (await db.loadArchiveYoung()) ?? this._emptyArchives[0],
        (await db.loadArchiveOld()) ?? this._emptyArchives[1],
      ],
      seq,
    });
  }

  private async _apply(ops: Operation[]): Promise<void> {
    if (ops.length) await TestBed.inject(OperationApplierService).applyOperations(ops);
  }

  /** Applies what others did. Returns when each field got its value, for `merge`. */
  private async _applyNews(news: Operation[]): Promise<Map<string, number>> {
    const changedAt = new Map<string, number>();
    // The first download is long, and there is nothing to compare it with.
    if (!this.rules.has('merge') || news.length > 300) {
      await this._apply(news);
      return changedAt;
    }
    for (const op of news) {
      const before = await this._entries(op);
      await this._apply([op]);
      const after = await this._entries(op);
      for (const [key, was] of before) {
        const is = after.get(key);
        if (!was || !is) continue;
        for (const field of changedFields(was, is)) {
          for (const f of groupOf(field)) changedAt.set(`${key}.${f}`, op.timestamp);
        }
      }
    }
    return changedAt;
  }

  private async _entries(op: Operation): Promise<Map<string, Entity | undefined>> {
    const feature = FEATURE[op.entityType];
    if (!feature) return new Map();
    const root = (await this._host.state()) as Record<
      string,
      { entities: Record<string, Entity | undefined> }
    >;
    return new Map(getOpEntityIds(op).map((id) => [id, root[feature].entities[id]]));
  }

  /** What each own unsent change did when it was made. */
  private async _did(base: Base, mine: OperationLogEntry[]): Promise<Did[]> {
    const result: Did[] = [];
    await this._goTo(base);
    for (const { op } of mine) {
      const before = await this._entries(op);
      await this._apply([op]);
      const after = await this._entries(op);
      result.push(
        new Map([...before].map(([id, b]) => [id, { before: b, after: after.get(id) }])),
      );
    }
    return result;
  }

  /** Own changes again, one by one, so that each sees what the ones before it did. */
  private async _redo(
    device: SimpleDevice,
    mine: OperationLogEntry[],
    did: Did[],
    changedAt: Map<string, number>,
  ): Promise<Operation[]> {
    const done: Operation[] = [];
    for (const [i, { op }] of mine.entries()) {
      const again = await this._refresh(op);
      if (!again) continue;
      const now = await this._entries(op);
      await this._apply([again]);
      done.push(again);
      for (const [id, { before, after }] of did[i] ?? []) {
        const theirs = now.get(id);
        const result = (await this._entries(op)).get(id);
        if (!before || !after || !theirs || !result) continue;
        const fix = this._merge(
          id,
          op.timestamp,
          before,
          after,
          theirs,
          result,
          changedAt,
        );
        if (!Object.keys(fix.fields).length) continue;
        const patch = createLWWUpdateOp(
          op.entityType,
          id,
          fix.fields,
          device.clientId,
          {},
          fix.at,
          'patch',
          undefined,
          true,
        );
        await this._apply([patch]);
        done.push(patch);
      }
    }
    return done;
  }

  /** Fields that both sides changed since the base, where doing it again isn't enough. */
  private _merge(
    id: string,
    at: number,
    before: Entity,
    after: Entity,
    theirs: Entity,
    result: Entity,
    changedAt: Map<string, number>,
  ): { fields: Entity; at: number } {
    const fields: Entity = {};
    let newest = at;
    for (const field of changedFields(before, after)) {
      if (field === 'countOnDay') {
        // Counts of two devices add up.
        const [b, a, t] = [before, after, theirs].map(
          (e) => (e[field] ?? {}) as Record<string, number>,
        );
        const sum = { ...t };
        for (const day of new Set([...Object.keys(b), ...Object.keys(a)])) {
          const more = (a[day] ?? 0) - (b[day] ?? 0);
          if (more) sum[day] = Math.max(0, (t[day] ?? 0) + more);
        }
        if (!same(sum, result[field])) fields[field] = sum;
        continue;
      }
      if (field === 'tagIds') {
        const [b, a, t] = [before, after, theirs].map(
          (e) => (e[field] ?? []) as string[],
        );
        const list = [
          ...t.filter((x) => a.includes(x) || !b.includes(x)),
          ...a.filter((x) => !b.includes(x) && !t.includes(x)),
        ];
        if (!same(list, result[field])) fields[field] = list;
        continue;
      }
      // Newer wins, also when the older change arrives later.
      const theirsAt = changedAt.get(`${id}.${field}`) ?? 0;
      if (theirsAt <= at) continue;
      newest = Math.max(newest, theirsAt);
      for (const f of groupOf(field)) {
        if (!same(theirs[f], result[f])) fields[f] = theirs[f];
      }
    }
    return { fields, at: newest };
  }

  /** An archive op carries whole tasks. Done again, it takes them as they are now. */
  private async _refresh(op: Operation): Promise<Operation | undefined> {
    if (
      !this.rules.has('fresh') ||
      op.actionType !== TaskSharedActions.moveToArchive.type
    )
      return op;
    const { tasks } = (await this._host.state()) as {
      tasks: { entities: Record<string, Task | undefined> };
    };
    const payload = op.payload as {
      actionPayload: { tasks: (Task & { subTasks?: Task[] })[] };
    };
    const db = TestBed.inject(ArchiveDbAdapter);
    const [young, old] = [await db.loadArchiveYoung(), await db.loadArchiveOld()];
    const fresh = payload.actionPayload.tasks
      // Somebody else archived it already: theirs holds everything up to then.
      .filter(({ id }) => !young?.task.entities[id] && !old?.task.entities[id])
      .map((sent) => {
        const t = tasks.entities[sent.id];
        if (!t) return sent;
        const subTasks = t.subTaskIds
          .map((id) => tasks.entities[id])
          .filter((x): x is Task => !!x);
        return { ...t, subTasks };
      });
    if (!fresh.length) return undefined;
    return {
      ...op,
      payload: { ...payload, actionPayload: { ...payload.actionPayload, tasks: fresh } },
    } as Operation;
  }

  /** Tracked time that is not an op yet: on the screen, not in the base. */
  private async _showUnflushedTime(): Promise<void> {
    const { _accumulator } = TestBed.inject(TaskTimeSyncService) as unknown as {
      _accumulator: {
        getPendingEntries(): { id: string; duration: number; date: string }[];
      };
    };
    await this._apply(
      _accumulator.getPendingEntries().map(
        (e, i) =>
          ({
            id: `unflushed-${i}`,
            actionType: ActionType.TIME_TRACKING_SYNC_TIME_SPENT,
            opType: OpType.Update,
            entityType: 'TASK',
            entityId: e.id,
            payload: {
              actionPayload: { taskId: e.id, date: e.date, duration: e.duration },
              entityChanges: [],
            },
            clientId: 'unflushed',
            vectorClock: {},
            timestamp: Date.now(),
            schemaVersion: CURRENT_SCHEMA_VERSION,
          }) as unknown as Operation,
      ),
    );
  }
}
