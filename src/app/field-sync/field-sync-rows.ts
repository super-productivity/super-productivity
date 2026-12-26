import { nanoid } from 'nanoid';
import { OpLog } from '../core/log';
import { typeOf } from './core/flatten';
import { Clock, isDeleted, LocalStore, read } from './core/kernel';
import { pack, unpack } from './core/pack';
import {
  DiaryEntry,
  FieldDb,
  FieldMeta,
  FieldWrite,
  LiveState,
  StoredRow,
} from './field-sync.db';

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
  /** Archived rows that came from elsewhere and are not in the app's own archive yet. */
  readonly toArchive = new Set<string>();
  /** Whether the app has this work session in its store or in its archive. */
  isLiveSession: (id: string) => boolean = () => true;

  /** What was done, if a diary is kept. */
  readonly diary: DiaryEntry[] = [];

  private readonly _db = new FieldDb();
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
    if (!meta) return { isNew: true };
    this.store.clock.position = meta.clock;
    this.store.life = meta.life;
    this.store.cursor = meta.cursor;
    for (const id of meta.toArchive ?? []) this.toArchive.add(id);
    return {
      isNew: false,
      saved: saved?.version === meta.version ? saved.state : undefined,
    };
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
    for (const id of ids) this._onDisk.add(id);
    for (const [id, value] of rows) this._remember(id, value);
    await this.load(this._parents(() => true));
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

  /** Brings rows into memory, a task together with its subtasks or its main task. */
  async load(ids: Iterable<string> | 'all'): Promise<void> {
    if (ids === 'all') {
      if (!this._onDisk.size) return;
      for (const [id, value] of await this._db.all('archive')) this._remember(id, value);
      return;
    }
    let next = [...ids];
    for (const seen = new Set<string>(); next.length; ) {
      const missing = next.filter((id) => this._onDisk.has(id));
      for (const [id, value] of await this._db.get('archive', missing))
        this._remember(id, value);
      const relatives: string[] = [];
      for (const id of next) {
        seen.add(id);
        relatives.push(...this.relativesOf(id));
      }
      next = relatives.filter((id) => !seen.has(id));
    }
  }

  /** The main task and the subtasks that the archive knows together with a task. */
  relativesOf(id: string): string[] {
    const row = typeOf(id) === 'task' ? this.store.rows.get(id) : undefined;
    if (!row) return [];
    const parent = read(row, 'parentId');
    const subTasks = Object.keys(row).filter((c) => /^(arch|gone)\/task:/.test(c));
    return [...(parent ? [`task:${parent}`] : []), ...subTasks.map((c) => c.slice(5))];
  }

  isArchivedTask(id: string): boolean {
    const row = this.store.rows.get(id);
    if (!row || typeOf(id) !== 'task') return false;
    const parentId = read(row, 'parentId');
    const parent = parentId ? this.store.rows.get(`task:${parentId}`) : undefined;
    return parent
      ? !!read(parent, 'archived') && !!read(parent, `arch/${id}`)
      : !!read(row, 'archived');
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
    return this.isArchivedTask(id);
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

  /** Everything here is replaced by what another store has. */
  async replaceBy(store: LocalStore): Promise<void> {
    for (const id of store.rows.keys()) store.unsaved.add(id);
    this.store = store;
    this._onDisk.clear();
    this._resting.clear();
    this.toArchive.clear();
    await this.write(undefined, true);
  }

  mayRest(id: string): void {
    if (this._isAtRest(id)) this._resting.add(id);
  }

  /** Lets go of everything that can stay on disk. */
  rest(): void {
    if (!this._resting.size) return;
    const { rows, base, unsaved } = this.store;
    // First ask, then let go: a subtask is only known to be archived beside its parent.
    const ids = new Set(
      [...this._resting].filter(
        (id) => !unsaved.has(id) && rows.has(id) && this._isAtRest(id),
      ),
    );
    if (ids.size)
      for (const id of this._parents((child) => !ids.has(child))) ids.delete(id);
    for (const id of ids) {
      rows.delete(id);
      base.delete(id);
      this._onDisk.add(id);
    }
    this._resting.clear();
  }
  private readonly _resting = new Set<string>();

  /** A subtask that is not archived with its parent still needs it, to know where it is. */
  private _parents(of: (child: string) => boolean): string[] {
    return [...this.store.rows].flatMap(([id, row]) => {
      const parent = typeOf(id) === 'task' && read(row, 'parentId');
      return parent && of(id) ? [`task:${parent}`] : [];
    });
  }

  /**
   * Everything that is not on disk yet, in one transaction. With a state, that is saved
   * too: it has to be what the rows say.
   */
  write(state?: LiveState, isFirst = false, gone: readonly string[] = []): Promise<void> {
    const { rows, base, dirty, unsaved, clock, life, cursor } = this.store;
    // A saved state stays good when only versions and "sent" were noted.
    if (this.store.hasNewContent || gone.length || isFirst) this.version++;
    this.store.hasNewContent = false;
    const ids = [...unsaved];
    const writes = ids.flatMap((id): FieldWrite[] => {
      const store = this._isAtRest(id) ? 'archive' : 'live';
      if (store === 'archive') this._resting.add(id);
      const value: StoredRow = {
        row: JSON.stringify(pack(rows.get(id)!)),
        ...(base.has(id) ? { base: base.get(id) } : {}),
        ...(dirty.has(id) ? { dirty: 1 as const } : {}),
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
      ...(this.toArchive.size ? { toArchive: [...this.toArchive] } : {}),
    };
    // The browser copies the values now, and transactions run in the order they start.
    const write = this._db
      .write(
        writes,
        meta,
        state && { version: this.version, state },
        isFirst,
        this.diary.splice(0),
      )
      .catch((error) => {
        // Nothing is lost while the app is open: the next write takes these rows along.
        for (const id of ids) unsaved.add(id);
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

  readDiary(): Promise<DiaryEntry[]> {
    return this._db.diary();
  }

  written(): Promise<void> {
    return this.store.unsaved.size || this.diary.length ? this.write() : this._writing;
  }
}
