import { DBSchema, IDBPDatabase, openDB } from 'idb';
import type { AppStateSnapshot } from '../op-log/core/types/backup.types';
import { FIELD_DB_NAME } from './is-field-sync.const';
import type { Row } from './core/kernel';

/** A row on disk: its content as text, and what this device noted about the server's copy. */
export interface StoredRow {
  row: string;
  /** The version the server had when this device last saw it. */
  base?: number;
  /** 1 while it holds something the server may not have. */
  dirty?: 1;
  /** The row of the task it is in, to find the subtasks of a task on disk. */
  parent?: string;
}

export interface FieldMeta {
  /** Counts the transactions on the rows. A saved state with the same number is up to date. */
  version: number;
  /** Ends every stamp of this device. */
  device: string;
  clock: [ms: number, count: number];
  life?: string;
  cursor?: unknown;
  /** The clock when this device last had nothing left to send. */
  sentUpTo?: string;
  /** Rows that still have to be put into the app's own archive. */
  toArchive?: string[];
  /**
   * Set on a device that has moved from today's sync: how far the changes in its old log
   * are in the rows. Later ones that were never sent still have to be done here.
   */
  replayedUpTo?: number;
  /** Also those that were sent, but only to the old files after everybody had moved. */
  isReplayingSent?: boolean;
  /** The account goes back to today's sync. What only this device has is in here. */
  wayBack?: {
    unsent: [id: string, row: Row][];
    isFirst?: boolean;
    /** Only this device: it syncs somewhere else now, where nobody has moved. */
    isAlone?: boolean;
  };
}

export type LiveState = Omit<AppStateSnapshot, 'archiveYoung' | 'archiveOld'>;

/** One thing that was done on this device, with everything needed to do it again. */
export interface DiaryEntry {
  /** When, by the server's clock. */
  at: number;
  day: string;
  action: object;
}

export interface SavedState {
  version: number;
  state: LiveState;
}

interface FieldDbSchema extends DBSchema {
  /** Everything that is in the app's memory. */
  live: { key: string; value: StoredRow };
  /** Archived tasks: thousands, and only read when something happens to one of them. */
  archive: { key: string; value: StoredRow; indexes: { parent: string } };
  meta: { key: 'meta'; value: FieldMeta };
  /** What the rows mean, for a fast start. */
  state: { key: 'state'; value: SavedState };
  /** Only filled when asked for: what should have come out, see `field-sync-diary.ts`. */
  diary: { key: number; value: DiaryEntry };
  /** What the self-test notes about each entry, see `own-test/notebook.ts`. */
  notes: { key: string; value: unknown };
}

export type FieldStore = 'live' | 'archive';

export interface FieldWrite {
  store: FieldStore;
  id: string;
  /** Undefined takes the row out of this store: it moved to the other one. */
  value?: StoredRow;
}

/** The rows, their notes and the saved state in one database, written together. */
export class FieldDb {
  private _db?: Promise<IDBPDatabase<FieldDbSchema>>;

  private _open(): Promise<IDBPDatabase<FieldDbSchema>> {
    return (this._db ??= openDB<FieldDbSchema>(FIELD_DB_NAME, 2, {
      upgrade: (db, from) => {
        db.createObjectStore('notes');
        if (from) return;
        for (const name of ['live', 'meta', 'state'] as const) db.createObjectStore(name);
        db.createObjectStore('archive').createIndex('parent', 'parent');
        db.createObjectStore('diary', { autoIncrement: true });
      },
      terminated: () => (this._db = undefined),
    }));
  }

  async start(): Promise<{ meta?: FieldMeta; saved?: SavedState }> {
    const tx = (await this._open()).transaction(['meta', 'state']);
    const [meta, saved] = await Promise.all([
      tx.objectStore('meta').get('meta'),
      tx.objectStore('state').get('state'),
    ]);
    return { meta, saved };
  }

  async all(store: FieldStore): Promise<[id: string, value: StoredRow][]> {
    const tx = (await this._open()).transaction(store);
    const [keys, values] = await Promise.all([tx.store.getAllKeys(), tx.store.getAll()]);
    return keys.map((id, i) => [id, values[i]]);
  }

  async diary(): Promise<DiaryEntry[]> {
    return (await this._open()).getAll('diary');
  }

  async notes(): Promise<Map<string, unknown>> {
    const { store } = (await this._open()).transaction('notes');
    const [keys, values] = await Promise.all([store.getAllKeys(), store.getAll()]);
    return new Map(keys.map((key, i) => [key, values[i]]));
  }

  async ids(store: FieldStore): Promise<string[]> {
    return (await this._open()).getAllKeys(store);
  }

  async get(store: FieldStore, ids: string[]): Promise<[string, StoredRow][]> {
    if (!ids.length) return [];
    const tx = (await this._open()).transaction(store);
    const values = await Promise.all(ids.map((id) => tx.store.get(id)));
    return ids.flatMap((id, i) => (values[i] ? [[id, values[i]]] : []));
  }

  /** Those of the archived subtasks of these tasks. */
  async subTasksOf(ids: string[]): Promise<string[]> {
    if (!ids.length) return [];
    const { store } = (await this._open()).transaction('archive');
    const parent = store.index('parent');
    return (await Promise.all(ids.map((id) => parent.getAllKeys(id)))).flat();
  }

  /** Everything goes: this device has gone back to today's sync. */
  async clear(): Promise<void> {
    const names = ['live', 'archive', 'meta', 'state', 'diary'] as const;
    const tx = (await this._open()).transaction(names, 'readwrite');
    for (const name of names) void tx.objectStore(name).clear();
    await tx.done;
  }

  /** One transaction. `isFirst` empties the database before. */
  async write(
    writes: FieldWrite[],
    meta: FieldMeta,
    saved?: SavedState,
    isFirst = false,
    diary: readonly DiaryEntry[] = [],
    notes: { put: readonly [string, unknown][]; isNew?: boolean } = { put: [] },
  ): Promise<void> {
    const tx = (await this._open()).transaction(
      ['live', 'archive', 'meta', 'state', 'diary', 'notes'],
      'readwrite',
    );
    if (isFirst)
      for (const name of ['live', 'archive', 'state'] as const)
        void tx.objectStore(name).clear();
    for (const { store, id, value } of writes)
      void (value
        ? tx.objectStore(store).put(value, id)
        : tx.objectStore(store).delete(id));
    void tx.objectStore('meta').put(meta, 'meta');
    if (saved) void tx.objectStore('state').put(saved, 'state');
    for (const entry of diary) void tx.objectStore('diary').add(entry);
    if (notes.isNew) void tx.objectStore('notes').clear();
    for (const [key, value] of notes.put) void tx.objectStore('notes').put(value, key);
    await tx.done;
  }
}
