import { nanoid } from 'nanoid';
import { OpLog } from '../core/log';
import { SCHEMA } from './core/field-rules';
import { typeOf } from './core/flatten';
import { Clock, isArchived, isDeleted, LocalStore, read, Row } from './core/kernel';
import { pack, unpack } from './core/pack';
import {
  DiaryEntry,
  FieldDb,
  FieldMeta,
  FieldWrite,
  LiveState,
  StoredRow,
} from './field-sync.db';

/** A short sum of all fields that this app knows, and how it reads them. */
const MODEL = [...JSON.stringify(SCHEMA)]
  .reduce((sum, c) => (Math.imul(sum, 31) + c.charCodeAt(0)) | 0, 0)
  .toString(36);

/** The row of the task that a row says it is in. */
export const parentRowOf = (id: string, row?: Row): string | undefined => {
  const parent = row && typeOf(id) === 'task' && read(row, 'parentId');
  return parent ? `task:${parent}` : undefined;
};

/**
 * The rows in memory and on disk. Archived and deleted tasks and old work sessions stay on
 * disk: only their ids are known here, until something is about one of them.
 */
export class FieldRows {
  store!: LocalStore;
  /** Counts the transactions, see `FieldMeta.version`. */
  version = 0;
  /** The clock when nothing was left to send: a newer cell of this device is unseen. */
  sentUpTo = '';
  /** How far this device's clock was behind the server's, as far as is known. */
  clockError = 0;
  /** Archived rows that came from elsewhere and are not in the app's own archive yet. */
  readonly toArchive = new Set<string>();
  /** Whether the app has this work session in its store or in its archive. */
  isLiveSession: (id: string) => boolean = () => true;

  /** What was done, if a diary is kept. */
  readonly diary: DiaryEntry[] = [];
  /** Notes of the self-test that are not on disk yet. */
  readonly notes = new Map<string, unknown>();
  areNotesNew = false;

  private readonly _db = new FieldDb();
  private _isOtherModel = false;
  /** Ids of what is only on disk. */
  private readonly _onDisk = new Set<string>();
  private _writing: Promise<void> = Promise.resolve();

  /** What was saved last, or nothing on a new install. */
  async open(now: () => number): Promise<{ isNew: boolean; saved?: LiveState }> {
    const { meta, saved } = await this._db.start();
    this.store = new LocalStore(new Clock(meta?.device ?? nanoid(6), now));
    this._onDisk.clear();
    this.toArchive.clear();
    this.version = meta?.version ?? 0;
    this.sentUpTo = meta?.sentUpTo ?? '';
    this.clockError = meta?.clockError ?? 0;
    if (!meta) return { isNew: true };
    this.store.clock.position = meta.clock;
    this.store.life = meta.life;
    this.store.cursor = meta.cursor;
    for (const id of meta.toArchive ?? []) this.toArchive.add(id);
    // Another version of the app may show more of the rows, in the archive too.
    this._isOtherModel = !!saved && saved.model !== MODEL;
    const isGood = saved?.version === meta.version && !this._isOtherModel;
    return { isNew: false, saved: isGood ? saved.state : undefined };
  }

  /** The last saved state, however old. Only it has what belongs to this device alone. */
  async oldState(): Promise<LiveState | undefined> {
    return (await this._db.start()).saved?.state;
  }

  async readLive(): Promise<void> {
    const [rows, ids] = await Promise.all([
      this._db.all('live'),
      this._db.ids('archive'),
    ]);
    for (const id of ids) {
      this._onDisk.add(id);
      if (this._isOtherModel && typeOf(id) === 'task') this.toArchive.add(id);
    }
    for (const [id, value] of rows) this._remember(id, value);
    await this.load(this._neededFamilies());
  }

  private _remember(id: string, { row, base, dirty }: StoredRow): void {
    if (this._onDisk.delete(id)) this._resting.add(id);
    if (this.store.rows.has(id)) return;
    this.store.rows.set(id, unpack(JSON.parse(row)));
    if (base) this.store.base.set(id, base);
    if (dirty) this.store.dirty.add(id);
  }

  isOnDisk(id: string): boolean {
    return this._onDisk.has(id);
  }

  /** Brings rows into memory, a task together with its subtasks and its main task. */
  async load(ids: Iterable<string> | 'all'): Promise<void> {
    if (ids === 'all') {
      if (!this._onDisk.size) return;
      for (const [id, value] of await this._db.all('archive')) this._remember(id, value);
      return;
    }
    const seen = new Set<string>();
    for (let next = [...ids]; this._onDisk.size && next.length; ) {
      const missing = next.filter((id) => this._onDisk.has(id));
      for (const [id, value] of await this._db.get('archive', missing))
        this._remember(id, value);
      for (const id of next) seen.add(id);
      const parents = next.map((id) => parentRowOf(id, this.store.rows.get(id)));
      const subTasks = await this._db.subTasksOf(
        next.filter((id) => typeOf(id) === 'task'),
      );
      next = [...new Set([...parents, ...subTasks])].filter(
        (id): id is string => !!id && !seen.has(id),
      );
    }
  }

  /** Not needed to show the app, and safely on the server. */
  private _isAtRest(id: string): boolean {
    if (this.store.dirty.has(id)) return false;
    const type = typeOf(id);
    if (type === 'tt') return !this.isLiveSession(id.slice(3));
    if (type !== 'task') return false;
    const row = this.store.rows.get(id)!;
    // The mark of a deleted task also says what went with it.
    if (isDeleted(row)) return !Object.keys(row).some((c) => c.startsWith('gone/'));
    return isArchived(row);
  }

  /** Entries that never existed for anybody else. */
  async forget(ids: string[]): Promise<void> {
    this.drop(ids);
    await this.write(undefined, false, ids);
  }

  /** Only in memory: the next `write` has to be told. */
  drop(ids: string[]): void {
    for (const id of ids)
      for (const part of ['rows', 'base', 'dirty', 'unsaved'] as const)
        this.store[part].delete(id);
  }

  /**
   * Everything here is replaced by what another store has, at once. Of the last state, only
   * what belongs to this device alone is still good.
   */
  async replaceBy(
    store: LocalStore,
    toArchive: Iterable<string>,
    last?: LiveState,
  ): Promise<void> {
    for (const id of store.rows.keys()) store.unsaved.add(id);
    this.store = store;
    this._onDisk.clear();
    this._resting.clear();
    this.toArchive.clear();
    for (const id of toArchive) this.toArchive.add(id);
    await this.write(last, true, [], true);
  }

  /** Lets go of everything that can stay on disk. */
  rest(): void {
    if (!this._resting.size) return;
    const { rows, base, unsaved } = this.store;
    const needed = new Set(this._neededFamilies());
    for (const id of this._resting) {
      const row = rows.get(id);
      if (!row || needed.has(id) || unsaved.has(id) || !this._isAtRest(id)) continue;
      if (needed.has(parentRowOf(id, row) ?? '') && !isDeleted(row)) continue;
      rows.delete(id);
      base.delete(id);
      this._onDisk.add(id);
    }
    this._resting.clear();
  }
  /** In memory and also in the archive store. */
  private readonly _resting = new Set<string>();

  /**
   * The main tasks of all that is in use here. A task in the list still needs its archived
   * parent, to know its project. And an archived task is only read together with all its
   * subtasks: without the first one, their times would be worked out wrong.
   */
  private _neededFamilies(): string[] {
    return [...this.store.rows].flatMap(([id, row]) => {
      if (typeOf(id) !== 'task' || this._isAtRest(id)) return [];
      const parent = parentRowOf(id, row);
      return parent ? [parent] : isArchived(row) ? [id] : [];
    });
  }

  /**
   * Everything that is not on disk yet, in one transaction. With a state, that is saved
   * too: it has to be what the rows say, unless it is known to be behind.
   */
  write(
    state?: LiveState,
    isFirst = false,
    gone: readonly string[] = [],
    isBehind = false,
  ): Promise<void> {
    const { rows, base, dirty, unsaved, clock, life, cursor } = this.store;
    // A saved state stays good when only versions and "sent" were noted.
    if (this.store.hasNewContent || gone.length || isFirst) this.version++;
    this.store.hasNewContent = false;
    const ids = [...unsaved];
    const writes = ids.flatMap((id): FieldWrite[] => {
      const store = this._isAtRest(id) ? 'archive' : 'live';
      if (store === 'archive') this._resting.add(id);
      else this._resting.delete(id);
      const parent = parentRowOf(id, rows.get(id));
      const value: StoredRow = {
        row: JSON.stringify(pack(rows.get(id)!)),
        ...(base.has(id) ? { base: base.get(id) } : {}),
        ...(dirty.has(id) ? { dirty: 1 as const } : {}),
        ...(parent ? { parent } : {}),
      };
      const canMove = /^(task|tt)$/.test(typeOf(id));
      return [
        { store, id, value },
        ...(canMove
          ? [{ store: store === 'live' ? 'archive' : 'live', id } as const]
          : []),
      ];
    });
    for (const id of gone) writes.push({ store: 'live', id }, { store: 'archive', id });
    unsaved.clear();
    const meta: FieldMeta = {
      version: this.version,
      device: clock.device,
      clock: clock.position,
      life,
      cursor,
      ...(this.sentUpTo ? { sentUpTo: this.sentUpTo } : {}),
      ...(this.clockError ? { clockError: this.clockError } : {}),
      ...(this.toArchive.size ? { toArchive: [...this.toArchive] } : {}),
    };
    const notes = [...this.notes];
    this.notes.clear();
    const isNew = this.areNotesNew;
    this.areNotesNew = false;
    // The browser copies the values now, and transactions run in the order they start.
    const write = this._db
      .write(
        writes,
        meta,
        state && { version: isBehind ? -1 : this.version, model: MODEL, state },
        isFirst,
        this.diary.splice(0),
        { put: notes, isNew },
      )
      .catch((error) => {
        // Nothing is lost while the app is open: the next write takes these rows along.
        for (const id of ids) unsaved.add(id);
        this.areNotesNew ||= isNew;
        for (const [key, value] of notes)
          if (!this.notes.has(key)) this.notes.set(key, value);
        OpLog.err('FieldSync: Could not write to the disk', {
          name: (error as Error)?.name,
        });
        throw error;
      });
    this._writing = Promise.all([this._writing.catch(() => undefined), write]).then(
      () => undefined,
    );
    this._writing.catch(() => undefined);
    return this._writing;
  }

  readNotes(): Promise<Map<string, unknown>> {
    return this._db.notes();
  }

  readDiary(): Promise<DiaryEntry[]> {
    return this._db.diary();
  }

  /** Whether something is not on disk yet. */
  get hasNews(): boolean {
    return !!(this.store.unsaved.size || this.diary.length || this.notes.size);
  }

  written(): Promise<void> {
    return this.hasNews ? this.write() : this._writing;
  }
}
