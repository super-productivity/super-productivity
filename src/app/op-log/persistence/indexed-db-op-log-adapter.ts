/**
 * IndexedDB implementation of {@link OpLogDbAdapter} (Phase A of the SQLite
 * migration — see docs/sync-and-op-log/sqlite-migration.md).
 *
 * A faithful wrapper of the behavior `OperationLogStoreService` /
 * `ArchiveStoreService` get from `idb` today. It operates on the connection the
 * owning service opens and lends it via {@link IndexedDbOpLogAdapter.adoptConnection};
 * the shared versioned upgrade, open-retry and `versionchange`/`close` re-open
 * handling live in those services. It does NOT translate `ConstraintError` /
 * `QuotaExceededError` — those stay meaningful to callers, which already map
 * them to domain errors. This keeps the wrapper behavior-preserving: the store
 * sees the same exceptions whether it talks to `idb` directly or through this
 * adapter.
 */

import { IDBPDatabase } from 'idb';
import {
  assertIterateLimit,
  DbCursorDirection,
  DbCursorVisitor,
  DbIndexQuery,
  DbIterateOptions,
  DbKey,
  DbKeyRange,
  DbTxMode,
  OpLogDbAdapter,
  OpLogTx,
} from './op-log-db-adapter';
import { ArchiveStoreName } from './archive-write-notifier.service';
import { STORE_NAMES } from './db-keys.const';

const ARCHIVE_STORES: readonly ArchiveStoreName[] = [
  STORE_NAMES.ARCHIVE_YOUNG,
  STORE_NAMES.ARCHIVE_OLD,
];

const ADAPTER_NOT_INITIALIZED =
  'IndexedDbOpLogAdapter not initialized. Ensure adoptConnection() is called.';

/**
 * Minimal structural views over the `idb` cursor/store/index handles.
 *
 * `IDBPDatabase` opened without a compile-time schema (store names are dynamic
 * strings here) types `transaction(...).objectStore(name)` and the resulting
 * cursor as possibly-`undefined`, which the high-level `db.method(store, …)`
 * helpers avoid. We know the stores exist (created by `runDbUpgrade`), so we
 * narrow to these structural shapes instead of sprinkling non-null assertions
 * or `any`. They describe only the members this adapter calls.
 */
interface IdbCursorLike {
  readonly value: unknown;
  readonly primaryKey: IDBValidKey;
  delete(): Promise<void>;
  continue(): Promise<IdbCursorLike | null>;
}

interface IdbCursorSourceLike {
  openCursor(
    query?: IDBKeyRange | IDBValidKey | null,
    direction?: DbCursorDirection,
  ): Promise<IdbCursorLike | null>;
}

interface IdbIndexLike extends IdbCursorSourceLike {
  get(key: IDBValidKey): Promise<unknown>;
  getKey(key: IDBValidKey): Promise<IDBValidKey | undefined>;
  getAll(query?: IDBKeyRange): Promise<unknown[]>;
}

interface IdbStoreLike extends IdbCursorSourceLike {
  add(value: unknown, key?: IDBValidKey): Promise<IDBValidKey>;
  put(value: unknown, key?: IDBValidKey): Promise<IDBValidKey>;
  get(key: IDBValidKey): Promise<unknown>;
  getAll(query?: IDBKeyRange): Promise<unknown[]>;
  count(query?: IDBKeyRange): Promise<number>;
  delete(key: IDBValidKey): Promise<void>;
  clear(): Promise<void>;
  index(name: string): IdbIndexLike;
}

/** Minimal view of an `idb` transaction's `objectStore` accessor. */
interface IdbTxLike {
  objectStore(name: string): unknown;
}

/** Narrow a transaction's `objectStore(name)` to the members we use. */
const storeOf = (tx: IdbTxLike, store: string): IdbStoreLike =>
  tx.objectStore(store) as IdbStoreLike;

/**
 * Walk a store (or index) with cursor semantics, honoring
 * {@link DbCursorAction}. Shared by every cursor caller in this file so the
 * stop/delete handling lives in exactly one place. The visitor is synchronous
 * by contract, so no `await` happens between entries — the transaction stays
 * alive across the walk (see {@link DbCursorVisitor}).
 */
const walkCursor = async <T>(
  source: IdbCursorSourceLike,
  options: DbIterateOptions,
  visit: DbCursorVisitor<T>,
): Promise<void> => {
  assertIterateLimit(options.limit);
  const query = options.query !== undefined ? (options.query as IDBValidKey) : null;
  let cursor = await source.openCursor(query, options.direction ?? 'next');
  let visited = 0;
  while (cursor) {
    const action = visit(cursor.value as T, cursor.primaryKey as DbKey);
    if (action === 'delete' || action === 'delete-stop') {
      await cursor.delete();
    }
    if (action === 'stop' || action === 'delete-stop') {
      return;
    }
    // `limit` bounds the number of entries visited (see DbIterateOptions.limit).
    if (options.limit !== undefined && ++visited >= options.limit) {
      return;
    }
    cursor = await cursor.continue();
  }
};

/** Translate the engine-agnostic range into an IDBKeyRange (or undefined). */
const toIdbKeyRange = (range?: DbKeyRange): IDBKeyRange | undefined => {
  if (!range) {
    return undefined;
  }
  const { lower, upper, lowerOpen, upperOpen } = range;
  if (lower !== undefined && upper !== undefined) {
    return IDBKeyRange.bound(lower, upper, lowerOpen, upperOpen);
  }
  if (lower !== undefined) {
    return IDBKeyRange.lowerBound(lower, lowerOpen);
  }
  if (upper !== undefined) {
    return IDBKeyRange.upperBound(upper, upperOpen);
  }
  return undefined;
};

/** An exact compound-key tuple becomes `IDBKeyRange.only`; a range translates as usual. */
const toIdbIndexQuery = (query?: DbIndexQuery): IDBKeyRange | undefined =>
  Array.isArray(query) ? IDBKeyRange.only(query) : toIdbKeyRange(query);

export class IndexedDbOpLogAdapter implements OpLogDbAdapter {
  private _db?: IDBPDatabase;

  /** @param _onArchiveWritten called per archive store after a write is committed */
  constructor(private readonly _onArchiveWritten?: (store: ArchiveStoreName) => void) {}

  /**
   * Operate on a connection owned by someone else (the owning
   * `OperationLogStoreService` / `ArchiveStoreService`) instead of opening our
   * own.
   *
   * This is the seam for the incremental Phase A migration: the store keeps
   * owning/retrying/re-opening its single `IDBPDatabase`, and routes
   * already-migrated methods through this adapter so both share one connection.
   * It avoids a second connection to `SUP_OPS` (which would risk
   * `versionchange` deadlocks and doubled close/upgrade handling) during the
   * transition. Pass `undefined` when the owner drops its handle (close/
   * versionchange) so we don't operate on a dead connection.
   */
  adoptConnection(db: IDBPDatabase | undefined): void {
    this._db = db;
  }

  private get _database(): IDBPDatabase {
    if (!this._db) {
      throw new Error(ADAPTER_NOT_INITIALIZED);
    }
    return this._db;
  }

  /**
   * Close the adopted connection and drop the cached handle; operations throw
   * until a connection is adopted again. Primarily a testing/teardown hook; at
   * runtime the owning services release the connection via
   * `adoptConnection(undefined)` from their `close`/`versionchange` listeners.
   */
  close(): void {
    this._db?.close();
    this._db = undefined;
  }

  /** `stores` may name more than was written: an extra re-read is harmless. */
  private _announceArchiveWrites(stores: readonly string[]): void {
    for (const store of ARCHIVE_STORES) {
      if (stores.includes(store)) {
        this._onArchiveWritten?.(store);
      }
    }
  }

  // ── single-store convenience ops ──────────────────────────────────────────

  async add(store: string, value: unknown): Promise<number> {
    const key = (await this._database.add(store, value)) as number;
    this._announceArchiveWrites([store]);
    return key;
  }

  async put(store: string, value: unknown, key?: DbKey): Promise<void> {
    await this._database.put(store, value, key);
    this._announceArchiveWrites([store]);
  }

  async get<T>(store: string, key: DbKey): Promise<T | undefined> {
    return (await this._database.get(store, key)) as T | undefined;
  }

  async getAll<T>(store: string, range?: DbKeyRange): Promise<T[]> {
    return (await this._database.getAll(store, toIdbKeyRange(range))) as T[];
  }

  async delete(store: string, key: DbKey): Promise<void> {
    await this._database.delete(store, key);
    this._announceArchiveWrites([store]);
  }

  async clear(store: string): Promise<void> {
    await this._database.clear(store);
    this._announceArchiveWrites([store]);
  }

  async count(store: string, range?: DbKeyRange): Promise<number> {
    return this._database.count(store, toIdbKeyRange(range));
  }

  async getFromIndex<T>(
    store: string,
    index: string,
    key: DbKey | DbKey[],
  ): Promise<T | undefined> {
    return (await this._database.getFromIndex(store, index, key as IDBValidKey)) as
      | T
      | undefined;
  }

  async getKeyFromIndex(
    store: string,
    index: string,
    key: DbKey | DbKey[],
  ): Promise<DbKey | undefined> {
    return (await this._database.getKeyFromIndex(store, index, key as IDBValidKey)) as
      | DbKey
      | undefined;
  }

  async getAllFromIndex<T>(
    store: string,
    index: string,
    query?: DbIndexQuery,
  ): Promise<T[]> {
    return (await this._database.getAllFromIndex(
      store,
      index,
      toIdbIndexQuery(query),
    )) as T[];
  }

  async countFromIndex(
    store: string,
    index: string,
    query?: DbIndexQuery,
  ): Promise<number> {
    return this._database.countFromIndex(store, index, toIdbIndexQuery(query));
  }

  async iterate<T>(
    store: string,
    options: DbIterateOptions,
    visit: DbCursorVisitor<T>,
  ): Promise<void> {
    // Default 'readwrite' so a delete-walk works; callers pass mode:'readonly'
    // for pure reads to avoid a write lock (see DbIterateOptions.mode).
    const mode = options.mode ?? 'readwrite';
    const tx = this._database.transaction(store, mode);
    const objectStore = storeOf(tx, store);
    const source: IdbCursorSourceLike = options.index
      ? objectStore.index(options.index)
      : objectStore;
    await walkCursor(source, options, visit);
    await tx.done;
    if (mode === 'readwrite') {
      this._announceArchiveWrites([store]);
    }
  }

  // ── atomic transactions ───────────────────────────────────────────────────

  async transaction<T>(
    stores: string[],
    mode: DbTxMode,
    fn: (tx: OpLogTx) => Promise<T>,
  ): Promise<T> {
    const tx = this._database.transaction(stores, mode);
    const opLogTx = new IdbOpLogTx(tx);
    // Run the body and the implicit commit (`tx.done`) together. If the body
    // throws, abort the transaction so nothing partial commits, then rethrow.
    let result: T;
    try {
      result = await fn(opLogTx);
      await tx.done;
    } catch (e) {
      try {
        tx.abort();
      } catch {
        // Already aborted/committed — nothing to undo.
      }
      // Observe the abort rejection even when the body failed before awaiting
      // tx.done, while preserving the original error (e.g. QuotaExceededError).
      await tx.done.catch(() => undefined);
      throw e;
    }
    if (mode === 'readwrite') {
      this._announceArchiveWrites(stores);
    }
    return result;
  }
}

/**
 * {@link OpLogTx} backed by a live `idb` transaction. All calls go through the
 * single transaction `tx`, so they share one atomic unit.
 */
class IdbOpLogTx implements OpLogTx {
  constructor(private readonly _tx: IdbTxLike) {}

  async add(store: string, value: unknown): Promise<number> {
    return (await storeOf(this._tx, store).add(value)) as number;
  }

  async put(store: string, value: unknown, key?: DbKey): Promise<void> {
    await storeOf(this._tx, store).put(value, key as IDBValidKey | undefined);
  }

  async get<T>(store: string, key: DbKey): Promise<T | undefined> {
    return (await storeOf(this._tx, store).get(key as IDBValidKey)) as T | undefined;
  }

  async getAll<T>(store: string, range?: DbKeyRange): Promise<T[]> {
    return (await storeOf(this._tx, store).getAll(toIdbKeyRange(range))) as T[];
  }

  async delete(store: string, key: DbKey): Promise<void> {
    await storeOf(this._tx, store).delete(key as IDBValidKey);
  }

  async clear(store: string): Promise<void> {
    await storeOf(this._tx, store).clear();
  }

  async getFromIndex<T>(
    store: string,
    index: string,
    key: DbKey | DbKey[],
  ): Promise<T | undefined> {
    return (await storeOf(this._tx, store)
      .index(index)
      .get(key as IDBValidKey)) as T | undefined;
  }

  async getKeyFromIndex(
    store: string,
    index: string,
    key: DbKey | DbKey[],
  ): Promise<DbKey | undefined> {
    return (await storeOf(this._tx, store)
      .index(index)
      .getKey(key as IDBValidKey)) as DbKey | undefined;
  }

  async getAllFromIndex<T>(
    store: string,
    index: string,
    query?: DbIndexQuery,
  ): Promise<T[]> {
    return (await storeOf(this._tx, store)
      .index(index)
      .getAll(toIdbIndexQuery(query))) as T[];
  }

  async iterate<T>(
    store: string,
    options: DbIterateOptions,
    visit: DbCursorVisitor<T>,
  ): Promise<void> {
    const objectStore = storeOf(this._tx, store);
    const source: IdbCursorSourceLike = options.index
      ? objectStore.index(options.index)
      : objectStore;
    await walkCursor(source, options, visit);
  }
}
