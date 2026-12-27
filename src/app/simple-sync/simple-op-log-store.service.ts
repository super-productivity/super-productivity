import { inject, Injectable, Injector } from '@angular/core';
import { ArchiveModel } from '../features/archive/archive.model';
import { VectorClock } from '../core/util/vector-clock';
import {
  isFullStateOpType,
  Operation,
  OperationLogEntry,
} from '../op-log/core/operation.types';
import { buildFullStateOpsMeta } from '../op-log/persistence/full-state-ops-meta';
import {
  FULL_STATE_OPS_META_KEY,
  SINGLETON_KEY,
  STORE_NAMES,
} from '../op-log/persistence/db-keys.const';
import { OperationLogCompactionService } from '../op-log/persistence/operation-log-compaction.service';
import { OperationLogStoreService } from '../op-log/persistence/operation-log-store.service';
import { CURRENT_SCHEMA_VERSION } from '../op-log/persistence/schema-migration.service';
import { TabSeqFrontierService } from '../op-log/persistence/tab-seq-frontier.service';
import { Archives, Saved } from './simple-log';

/** Beside the app's own `current`, which is what is on the screen. */
const BASE_KEY = 'simple_base';
const BASE_ARCHIVES_KEY = 'simple_base_archives';
const SENDING_KEY = 'simple_sending';
/** So many sent changes may be done again when the app starts, before they are cleared. */
const MAX_SENT_ROWS = 200;

type StoredBase = Omit<Saved, 'queue' | 'archives'> & {
  id: typeof BASE_KEY;
  /** Which of the operations on disk are in the queue. The others are newer. */
  queued: string[];
};

/** What left last, and under which number of this device's clock. */
interface Sending {
  id: typeof SENDING_KEY;
  numbers: Record<string, number>;
  importId?: string;
  /** It came from another account, or from an emptied one: not all it has is in the queue. */
  hasLeft?: boolean;
}

/** What is on the screen, to start from. */
export interface Shown {
  /** Without the archives. */
  state: object;
  archives: Archives;
}

/**
 * Keeps the base beside what the app keeps anyway: the operations of this device, the state
 * on the screen and the archive. Everything that one step of a sync changes is written in
 * one transaction, so the app can be closed at any moment.
 */
@Injectable({ providedIn: 'root' })
export class SimpleOpLogStoreService extends OperationLogStoreService {
  private readonly _frontier = inject(TabSeqFrontierService);
  private _baseArchives?: Archives;
  private _sentRows = 0;
  private _sending?: Sending;
  /** Whether this device has met the account. */
  hasSynced = false;

  override async hasSyncedOps(): Promise<boolean> {
    return this.hasSynced;
  }

  /** A row that is written while these are read gets into the cache twice. */
  override async getUnsynced(): Promise<OperationLogEntry[]> {
    const rows = await super.getUnsynced();
    return [...new Map(rows.map((e) => [e.seq, e])).values()];
  }

  async loadBase(): Promise<Saved | undefined> {
    await this.init();
    const [base, archives, sending] = await Promise.all([
      this['_adapter'].get<StoredBase>(STORE_NAMES.STATE_CACHE, BASE_KEY),
      this['_adapter'].get<{ archives: Archives }>(
        STORE_NAMES.STATE_CACHE,
        BASE_ARCHIVES_KEY,
      ),
      this['_adapter'].get<Sending>(STORE_NAMES.STATE_CACHE, SENDING_KEY),
    ]);
    this._sending = sending;
    if (!base || !archives) return undefined;
    this._baseArchives = archives.archives;
    const queued = new Set(base.queued);
    const rows = await this.getUnsynced();
    const queue = rows
      .map(({ op }) => ({ ...op, vectorClock: this.sentAs(op, op.vectorClock) }))
      .filter((op) => queued.has(op.id));
    this.hasSynced = base.seq > 0;
    return { ...base, archives: archives.archives, queue };
  }

  get hasLeft(): boolean {
    return !!this._sending?.hasLeft;
  }
  get sentImport(): string | undefined {
    return this._sending?.importId;
  }
  sentAs(op: Operation, otherwise: VectorClock = {}): VectorClock {
    const number = this._sending?.numbers[op.id];
    return number ? { [op.clientId]: number } : otherwise;
  }
  /** Before they leave, so that it is known if the app is closed before the answer. */
  async saveSending(ops: Operation[], importId?: string): Promise<void> {
    const numbers = Object.fromEntries(
      ops.map((op) => [op.id, op.vectorClock[op.clientId]]),
    );
    const { hasLeft } = this;
    this._sending = { id: SENDING_KEY, numbers, importId, hasLeft };
    await this['_adapter'].put(STORE_NAMES.STATE_CACHE, this._sending);
  }

  /** Forgets the account. What is on the screen stays. */
  async clearBase(): Promise<void> {
    const left: Sending = { id: SENDING_KEY, numbers: {}, hasLeft: true };
    await this['_adapter'].transaction([STORE_NAMES.STATE_CACHE], 'readwrite', (tx) =>
      tx
        .delete(STORE_NAMES.STATE_CACHE, BASE_KEY)
        .then(() => tx.delete(STORE_NAMES.STATE_CACHE, BASE_ARCHIVES_KEY))
        .then(() => tx.put(STORE_NAMES.STATE_CACHE, left)),
    );
    this._sending = left;
    this._baseArchives = undefined;
    this.hasSynced = false;
  }

  /**
   * Others changed something: the new base, the queue as it was done again, and what is on
   * the screen now. Only while nothing else is written to the log.
   * `sent`: an import of this device that came back.
   */
  async saveNews(saved: Saved, shown: Shown, sent?: Operation): Promise<void> {
    const before = await this.getLastSeq();
    await this._write(saved, async (tx, now) => {
      const { OPS, STATE_CACHE, META, ARCHIVE_OLD, ARCHIVE_YOUNG } = STORE_NAMES;
      await tx.clear(OPS);
      const imports: { opId: string; seq: number }[] = [];
      let lastAppliedOpSeq = before;
      for (const op of sent ? [sent, ...saved.queue] : saved.queue) {
        const row = this['_buildStoredEntry'](op, 'local');
        if (op === sent) row.syncedAt = now;
        lastAppliedOpSeq = await tx.add(OPS, row);
        if (isFullStateOpType(op.opType))
          imports.push({ opId: op.id, seq: lastAppliedOpSeq });
      }
      await tx.put(META, buildFullStateOpsMeta(imports), FULL_STATE_OPS_META_KEY);
      await tx.put(STATE_CACHE, this._current(saved, shown, lastAppliedOpSeq, now));
      const [young, old] = shown.archives;
      for (const [store, data] of [
        [ARCHIVE_YOUNG, young],
        [ARCHIVE_OLD, old],
      ] as [typeof ARCHIVE_YOUNG, ArchiveModel][])
        await tx.put(store, { id: SINGLETON_KEY, data, lastModified: now });
      return lastAppliedOpSeq;
    });
    this._sentRows = 0;
  }

  /** The queue is in the log now: it became part of the base. The screen stays. */
  async saveSent(saved: Saved, sent: Operation[], shown: Shown): Promise<void> {
    const ids = new Set(sent.map((op) => op.id));
    const seqs = (await this.getUnsynced())
      .filter((e) => ids.has(e.op.id))
      .map((e) => e.seq);
    this._sentRows += seqs.length;
    const isClearing = this._sentRows > MAX_SENT_ROWS;
    const kept = new Set(saved.queue.map((op) => op.id));
    await this._write(saved, async (tx, now) => {
      const { OPS, STATE_CACHE } = STORE_NAMES;
      const last = Math.max(0, ...seqs);
      if (isClearing) {
        await tx.iterate(OPS, {}, ({ op }: OperationLogEntry, seq) =>
          Number(seq) > last ? 'stop' : kept.has(op.id) ? 'continue' : 'delete',
        );
        await tx.put(STATE_CACHE, this._current(saved, shown, last, now));
      } else
        for (const seq of seqs) {
          const row = await tx.get<OperationLogEntry>(OPS, seq);
          if (row) await tx.put(OPS, { ...row, syncedAt: now });
        }
      return undefined;
    });
    if (isClearing) this._sentRows = 0;
  }

  private _current(
    { clock }: Saved,
    shown: Shown,
    lastAppliedOpSeq: number,
    now: number,
  ): object {
    return {
      id: SINGLETON_KEY,
      state: shown.state,
      lastAppliedOpSeq,
      vectorClock: clock,
      compactedAt: now,
      schemaVersion: CURRENT_SCHEMA_VERSION,
    };
  }

  private async _write(
    { archives, queue, ...base }: Saved,
    more: (
      tx: Parameters<
        Parameters<OperationLogStoreService['_adapter']['transaction']>[2]
      >[0],
      now: number,
    ) => Promise<number | undefined>,
  ): Promise<void> {
    const { OPS, STATE_CACHE, VECTOR_CLOCK, META, ARCHIVE_OLD, ARCHIVE_YOUNG } =
      STORE_NAMES;
    const isNewArchive =
      archives[0] !== this._baseArchives?.[0] || archives[1] !== this._baseArchives[1];
    const now = Date.now();
    let clock: VectorClock = base.clock;
    let frontier: number | undefined;
    await this['_adapter'].transaction(
      [OPS, STATE_CACHE, VECTOR_CLOCK, META, ARCHIVE_OLD, ARCHIVE_YOUNG],
      'readwrite',
      async (tx) => {
        const known = await tx.get<{ clock: VectorClock }>(VECTOR_CLOCK, SINGLETON_KEY);
        clock = { ...base.clock };
        for (const [id, n] of Object.entries(known?.clock ?? {}))
          if (n > (clock[id] ?? 0) && id in clock) clock[id] = n;
        await tx.put(VECTOR_CLOCK, { clock, lastUpdate: now }, SINGLETON_KEY);
        await tx.put(STATE_CACHE, {
          id: BASE_KEY,
          ...base,
          queued: queue.map((op) => op.id),
        } satisfies StoredBase);
        if (isNewArchive) await tx.put(STATE_CACHE, { id: BASE_ARCHIVES_KEY, archives });
        frontier = await more(tx, now);
      },
    );
    this['_vectorClockCache'] = clock;
    this['_invalidateAppliedAndUnsyncedCaches']();
    if (frontier !== undefined) this._frontier.establishFrontier(frontier);
    this._baseArchives = archives;
    this.hasSynced = base.seq > 0;
  }

  /** Takes these out for good: a repair of what is shown, or a setting of this device. */
  async forget(ops: Operation[]): Promise<void> {
    const ids = new Set(ops.map((op) => op.id));
    if (ids.size) await this.deleteOpsWhere((e) => ids.has(e.op.id));
  }
}

/** The base replaces what compacting was for. */
@Injectable({ providedIn: 'root' })
export class SimpleCompactionService extends OperationLogCompactionService {
  private readonly _injector = inject(Injector);

  override async compact(): Promise<boolean> {
    const isConnected = this._injector.get(SimpleOpLogStoreService).hasSynced;
    return isConnected || super.compact();
  }
}
