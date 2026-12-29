import { inject, Injectable, Injector } from '@angular/core';
import { Action, Store } from '@ngrx/store';
import { first } from 'rxjs/operators';
import { OpLog } from '../core/log';
import { ArchiveDbAdapter } from '../core/persistence/archive-db-adapter.service';
import { remoteArchiveDataApplied } from '../features/archive/store/archive.actions';
import { ArchiveOperationHandler } from '../op-log/apply/archive-operation-handler.service';
import { HydrationStateService } from '../op-log/apply/hydration-state.service';
import { LOCK_NAMES } from '../op-log/core/operation-log.const';
import { AppDataComplete } from '../op-log/model/model-config';
import type { AppStateSnapshot } from '../op-log/core/types/backup.types';
import { LockService } from '../op-log/sync/lock.service';
import { loadAllData } from '../root-store/meta/load-all-data.action';
import { ArchivePart, archivePartOf, Archives } from './archive-of-actions';
import { capture, Meaning } from './core/capture';
import { DEFECT } from './core/defect';
import { Adapter, defaultRows, Flat, flatten, INBOX, TTMap } from './core/flatten';
import { differences } from './core/jumps';
import {
  Answer,
  Clock,
  isArchived,
  isDeleted,
  LocalStore,
  Question,
  Row,
  Stamp,
  SyncOptions,
  syncSteps,
} from './core/kernel';
import { RecentlyDeletedService } from '../features/tasks/recently-deleted/recently-deleted.service';
import { Task, TaskState } from '../features/tasks/task.model';
import { TaskSharedActions } from '../root-store/meta/task-shared.actions';
import { project } from './core/project';
import { FieldSyncDiary } from './field-sync-diary';
import { FieldRows, parentRowOf } from './field-sync-rows';
import {
  followTasks,
  liveStateOf,
  NO_ARCHIVE,
  Observer,
  observeStore,
  reuse,
  showNews,
  StoreState,
  todayOf,
} from './field-sync-state';
import { LiveState } from './field-sync.db';
import { FIELD_DB_NAME } from './is-field-sync.const';
import { meaningOf } from './meaning-of-actions';
import { getAppVersionStr } from '../util/get-app-version-str';
import { StateSnapshotService } from '../op-log/backup/state-snapshot.service';
import { NOTEBOOK } from './own-test/keeps-notebook';
import { BeginsWith, Notebook } from './own-test/notebook';

/** Writing the whole state takes a moment with thousands of tasks, so it waits for a pause. */
const SAVE_STATE_AFTER_MS = 4000;

interface Change {
  before: LiveState;
  after: LiveState;
  meaning: Meaning;
  archive?: ArchivePart;
  /** The archive as the app has it now, where that is needed. */
  onDisk?: Archives;
}

/** A title or a note that this device or another one wrote, and that nobody sees any more. */
export interface LostText {
  taskId: string;
  title: string;
  /** Set if it was the title. */
  discardedTitle?: string;
}

export interface SyncResult {
  sent: number;
  received: number;
  lost: LostText[];
}

export interface EngineSyncOptions extends SyncOptions {
  /** Set when the account is another one than last time. */
  isOtherAccount?: boolean;
  /**
   * This device meets an account that is in use. Throws if a person has to say first which
   * of the two sides to keep. Example tasks that nobody touched do not count.
   */
  onMeeting?: (exampleTaskIds: ReadonlySet<string>) => Promise<void>;
  /** Another device restored a backup, and its data is about to appear. */
  beforeReplacement?: () => Promise<void>;
}

/** What one answer did to the rows. */
interface Taken {
  before: ReadonlyMap<string, Row | undefined>;
  changed: string[];
  /** Not even a mark of these is left. */
  gone: string[];
}

/** One row says when all data was last replaced, by a backup for example. */
const REPLACEMENT_ROW = 'app:replaced';

/**
 * Something a person made, unlike the defaults that every account has. What the app wrote by
 * itself has no time in its stamp.
 */
const isInUse = (id: string, row: Row): boolean =>
  /^(task|note|project|tag|repeat|habit|section|board|provider|metric):/.test(id) &&
  Object.values(row).some(([stamp]) => parseInt(stamp.slice(0, 9), 36) > 0);

/** When it was deleted. */
const timeOf = (row: Row): number => parseInt(row['deleted'][0].slice(0, 9), 36);

/** Resolves when no other tab has the engine running, and keeps it until this one closes. */
const onlyOne = (): Promise<void> =>
  new Promise((resolve) => {
    // Not there on a page without HTTPS, such as a phone's that opens a server at home.
    if (!navigator.locks) return resolve();
    void navigator.locks.request(FIELD_DB_NAME, () => {
      resolve();
      return new Promise(() => undefined);
    });
  });

const NO_ARCHIVES: Archives = { archiveYoung: NO_ARCHIVE, archiveOld: NO_ARCHIVE };
const archiveWith = (tasks: Adapter): Archives => ({
  ...NO_ARCHIVES,
  archiveYoung: { ...NO_ARCHIVE, task: tasks as unknown as typeof NO_ARCHIVE.task },
});
const idsIn = ({ archiveYoung, archiveOld }: Archives): string[] =>
  [archiveYoung, archiveOld].flatMap(({ task, timeTracking }) => [
    ...Object.keys(task.entities).map((id) => `task:${id}`),
    ...Object.entries(timeTracking as unknown as Record<string, TTMap>).flatMap(
      ([type, all]) =>
        Object.entries(all).flatMap(([ctx, days]) =>
          Object.keys(days).map((day) => `tt:${type}:${ctx}:${day}`),
        ),
    ),
  ]);
/** If one of these goes or comes back, archived tasks that point to it look different. */
const isWide = (id: string): boolean => /^(project|tag|repeat|provider):/.test(id);

/**
 * Field sync in the running app: notes every change as cells, keeps the rows on disk, and
 * shows what other devices wrote. How rows are merged and read is in `core/`.
 */
@Injectable({ providedIn: 'root' })
export class FieldSyncEngineService implements Observer {
  private readonly _ngrx = inject(Store);
  private readonly _hydrationState = inject(HydrationStateService);
  private readonly _archiveDb = inject(ArchiveDbAdapter);
  private readonly _locks = inject(LockService);
  private readonly _injector = inject(Injector);
  private readonly _rows = new FieldRows();

  /** The state as the rows have it. Undefined until the app has started. */
  private _known?: LiveState;
  /** What was done and is not in the rows yet. */
  private readonly _changes: Change[] = [];
  /** Rows are being read for the first of them. */
  private _loading?: Promise<void>;
  /** The rows are read after the app has started. */
  private _rowsReady!: Promise<void>;
  private _isReady = false;
  private _isWriteQueued = false;
  private _saveStateTimer?: ReturnType<typeof setTimeout>;
  private _saved?: { version: number; state: LiveState };
  /** False while rows from another device are in, but not on the screen yet. */
  private _isShown = true;
  private _isSyncing = false;
  private _isChecking = false;
  /** How often `_show` is running: it needs the rows that it has loaded. */
  private _showing = 0;
  /** How far this device's clock is behind the server's. */
  private _clockError = 0;
  /** Tests plant a fault here, to see that they notice it. */
  readonly defect = DEFECT;

  private _tellIfNew!: (isNew: boolean) => void;
  /** Whether nothing was here when the app started: a new install, or its data was cleared. */
  readonly isNew = new Promise<boolean>((resolve) => (this._tellIfNew = resolve));

  // ------------------------------------------------------------------------- start

  /** Fills the app from the saved state, or from the rows if that is older than they are. */
  async start(): Promise<void> {
    if (this._known) await this.flush();
    else {
      // The page in a second tab only says that the app is open already. What runs behind it
      // must not write to the same rows.
      await onlyOne();
      observeStore(this);
      addEventListener('pagehide', this._saveState);
      document.addEventListener('visibilitychange', this._saveState);
      (globalThis as unknown as { fieldSync: unknown }).fieldSync = this;
    }
    this._known = undefined;
    this._isReady = false;
    this._saved = undefined;
    this._silentAt = Date.now();
    this._rows.isLiveSession = (id) => {
      const [type, ctx, day] = id.split(':');
      if (day >= todayOf(this._root())[0]) return true;
      const sessions = this._known?.timeTracking as Record<string, TTMap> | undefined;
      return !!sessions?.[type]?.[ctx]?.[day];
    };
    const { isNew, saved } = await this._rows.open(() => Date.now() + this._clockError);
    this._tellIfNew(isNew);
    // Until the server says it again. A clock that was wrong mostly still is.
    this._clockError = this._rows.clockError;
    if (isNew) {
      this._known = liveStateOf(this._root());
      const { store } = this._rows;
      for (const [id, row] of defaultRows({ ...this._known, ...NO_ARCHIVES })) {
        store.rows.set(id, row);
        store.unsaved.add(id);
        store.dirty.add(id);
      }
      this._rowsReady = this._rows.write(this._known, true);
      this._isReady = true;
      this.notebook?.shows(this._known);
      await this._rowsReady;
      await this._openNotebook();
      return;
    }
    let state = saved;
    if (state) this._rowsReady = this._rows.readLive();
    else {
      OpLog.normal('FieldSync: The saved state is behind, starting from the rows');
      await (this._rowsReady = this._rows.readLive());
      const root = this._root();
      const old = { ...liveStateOf(root), ...(await this._rows.oldState()) };
      state = this._project({ ...old, ...NO_ARCHIVES }, root);
      // Work sessions of a day that has ended meanwhile, and that the old state did not
      // have yet: they go to the archive, or nobody would show them.
      const today = todayOf(root)[0];
      const sessions = state.timeTracking as Record<string, TTMap>;
      for (const id of this._rows.store.rows.keys()) {
        const [type, kind, ctx, day] = id.split(':');
        if (type === 'tt' && day < today && !sessions[kind]?.[ctx]?.[day])
          this._rows.toArchive.add(id);
      }
    }
    this._ngrx.dispatch(
      loadAllData({
        appDataComplete: { ...state, ...NO_ARCHIVES } as unknown as AppDataComplete,
      }),
    );
    this._known = liveStateOf(this._root());
    this.notebook?.shows(this._known);
    if (saved) this._saved = { version: this._rows.version, state: this._known };
    this._rowsReady = this._rowsReady.then(async () => {
      this._isReady = true;
      this._noteChanges();
      if (!saved) this._saveStateSoon();
      // The app was closed between "it is here" and "it is in the archive".
      if (this._rows.toArchive.size) await this._show();
      await this._openNotebook();
    });
    this._rowsReady.catch((e) => OpLog.err('FieldSync: Could not read the rows', e));
  }

  /** Undefined except in the self-test. */
  readonly notebook = NOTEBOOK.isKept
    ? new Notebook({
        now: () => Date.now() + this._clockError,
        isClockSure: () => this._isClockSure,
        put: (key, value) => {
          this._rows.notes.set(key, value);
          this._writeSoon();
        },
        clear: () => {
          this._rows.notes.clear();
          this._rows.areNotesNew = true;
        },
        version: getAppVersionStr(),
      })
    : undefined;
  /** The clock was compared with the server's since the app was opened. */
  private _isClockSure = false;
  private _isNotebookOpen = false;

  private async _openNotebook(): Promise<void> {
    if (!this.notebook || this._isNotebookOpen) return;
    this._isNotebookOpen = true;
    if (this.notebook.open(await this._rows.readNotes()))
      await this._beginNotebook('new');
  }

  /** Everything is replaced: what was noted before says nothing about it any more. */
  private async _beginNotebook(why: BeginsWith): Promise<void> {
    if (!this.notebook) return;
    const at = Date.now() + this._clockError;
    this.notebook.forgetAll();
    // The app is still writing the archive.
    await new Promise((resolve) => setTimeout(resolve));
    await this._injector.get(ArchiveOperationHandler).whenLocalOperationsSettled();
    const state = await this._injector.get(StateSnapshotService).getStateSnapshotAsync();
    this.notebook.begin(why, state, at);
    // The screen shows a backup as it was written until the next news are read.
    if (why === 'replaced') this.notebook.startsWith(await this.check());
  }

  private _root(): StoreState {
    let root: StoreState = {};
    this._ngrx.pipe(first()).subscribe((state) => (root = state as StoreState));
    return root;
  }

  private _project(base: AppStateSnapshot, root: StoreState): AppStateSnapshot {
    return project(this._rows.store.rows, base, ...todayOf(root));
  }

  // ----------------------------------------------------------------- noting changes

  changed(action: Action, before: StoreState, after: StoreState): void {
    if (!this._known) return;
    this._keepInDiary(action, after);
    const [was, now] = [before, after].map(liveStateOf);
    const meaning = meaningOf(action);
    this.notebook?.changed(action, was, now, meaning);
    this._add({
      before: was,
      after: now,
      meaning,
      archive: archivePartOf(action, was),
    });
  }

  /** Such as another second that is being tracked. It is only noted later. */
  changedSilently(): void {
    this._silentAt = Date.now();
  }
  private _silentAt = 0;

  replaced(action: Action, after: StoreState): void {
    if (!this._known) return;
    this._keepInDiary(action, after);
    const state = liveStateOf(after);
    this.notebook?.shows(state);
    void this._beginNotebook('replaced');
    this._add({
      before: state,
      after: state,
      meaning: { isReplacement: true },
      archive: archivePartOf(action, state),
    });
  }

  private _keepInDiary(action: Action, root: StoreState): void {
    if (!this.diary.isOn) return;
    this._rows.diary.push({
      at: Date.now() + this._clockError,
      day: todayOf(root)[0],
      action,
    });
  }
  /** Off until `fieldSync.diary.start()`. */
  readonly diary = new FieldSyncDiary(this._injector, {
    flush: () => this.flush(),
    readDiary: async () => {
      await this.flush();
      return this._rows.readDiary();
    },
    note: (action) => {
      this._keepInDiary(action, this._root());
      this._writeSoon();
    },
  });

  private _add(change: Change): void {
    this._changes.push(change);
    // After the reducers, but before anything else can happen.
    if (this._changes.length === 1) queueMicrotask(() => this._noteChanges());
  }

  /** Puts into the rows what was done. False if some of them have to be read first. */
  private _noteChanges(): boolean {
    if (!this._isReady || !this._known) return !this._changes.length;
    const was = this._known;
    while (this._changes.length && !this._loading) {
      if (this._note(this._changes[0])) this._changes.shift();
    }
    if (this._rows.store.unsaved.size) this._writeSoon();
    // Such as which server to use: that stays on the device and is in no row.
    else if (this._known !== was) this._saveState();
    if (this._isScreenBehind && !this._changes.length) {
      this._isScreenBehind = false;
      void this._show().catch((e) => OpLog.err('FieldSync: Could not show the rows', e));
    }
    return !this._changes.length;
  }

  /**
   * What changed without a command and waits for the next one: the seconds that are being
   * tracked. The rows need it before they are shown, or it would be gone.
   */
  private _noteSilent(): boolean {
    const now = liveStateOf(this._root());
    this.notebook?.silent(now);
    this._add({ before: now, after: now, meaning: { isSilent: true } });
    return this._noteChanges();
  }

  private _note(change: Change): boolean {
    const { store } = this._rows;
    const { archive } = change;
    let { meaning } = change;
    const known = this._known!;
    // What changed without a command, such as the seconds that are being tracked.
    if (!meaning.isReplacement && change.before !== known) {
      const [was, now] = [known, change.before].map((s) => ({ ...s, ...NO_ARCHIVES }));
      const flats = [flatten(was, now), flatten(now, was)] as const;
      if (this._isLoading([...flats[1].cells.keys()])) return false;
      const silentFor = Math.max(0, Date.now() - this._silentAt);
      capture(store, ...flats, { isSilent: true, silentFor });
      this._known = change.before;
    }
    if (archive && this._isLoading(archive.needs)) return false;
    if (archive?.whole === 'on disk' && !change.onDisk) {
      this._loadFor(async () => {
        // The app is still writing it.
        await new Promise((resolve) => setTimeout(resolve));
        await this._injector.get(ArchiveOperationHandler).whenLocalOperationsSettled();
        change.onDisk = await this._readArchives();
      });
      return false;
    }
    let [was, now] = [this._known!, change.after].map(
      (s): AppStateSnapshot => ({ ...s, ...NO_ARCHIVES }),
    );
    if (archive) {
      const after =
        archive.whole === 'on disk' ? change.onDisk! : (archive.whole ?? undefined);
      const fromRows = archive.needs.length ? this._project(was, this._root()) : was;
      if (after) {
        was = { ...was, archiveYoung: fromRows.archiveYoung };
        now = {
          ...now,
          archiveYoung: after.archiveYoung ?? NO_ARCHIVE,
          archiveOld: after.archiveOld ?? NO_ARCHIVE,
        };
      } else {
        const { entities } = fromRows.archiveYoung.task as unknown as Adapter;
        const ids = (archive.needs as string[]).filter((id) => entities[id]);
        const before = {
          ids,
          entities: Object.fromEntries(ids.map((id) => [id, entities[id]])),
        };
        was = { ...was, ...archiveWith(before) };
        now = { ...now, ...archiveWith(archive.after(before)) };
      }
    }
    if (archive?.whole === 'on disk') {
      const missing = this._missingOnDisk(flatten(was), flatten(now), meaning);
      meaning = { ...meaning, missing };
      for (const id of missing) this._rows.toArchive.add(id);
      this._isScreenBehind ||= missing.size > 0;
    }
    if (meaning.isReplacement) {
      capture(store, flatten(was), flatten(now), meaning);
      store.write(REPLACEMENT_ROW, { at: store.clock.device });
    } else if (archive || change.after !== this._known) {
      const flats = [flatten(was, now), flatten(now, was)] as const;
      if (this._isLoading([...flats[1].cells.keys()])) return false;
      if (!meaning.isAutomatic)
        this._isScreenBehind ||= this._rowsKnowMore(flats, meaning);
      capture(store, ...flats, meaning);
      // An earlier day edited here: the archive may have the rest of it.
      const today = todayOf(this._root())[0];
      for (const id of flats[1].sessions.keys())
        if (id.slice(id.lastIndexOf(':') + 1) < today) this._rows.toArchive.add(id);
    }
    this._known = change.after;
    return true;
  }

  /**
   * What the rows have and the app's archive has not, although nobody deleted it: writing the
   * archive was cut off, for example. Compressing removes subtasks, but never a main task.
   */
  private _missingOnDisk(was: Flat, now: Flat, { isReplacement }: Meaning): Set<string> {
    return new Set(
      [...was.cells.keys(), ...was.sessions.keys()].filter((id) => {
        if (now.has(id)) return false;
        if (isReplacement) return /^(task|tt):/.test(id);
        const parent = was.cells.get(id)?.['parentId'];
        return id.startsWith('task:') && !(parent && now.has(`task:${parent}`));
      }),
    );
  }

  /**
   * After most commands, the rows say what the app shows. But a task that comes back, by
   * undoing or out of the archive, still has its section or a plan from elsewhere in its row.
   * And an estimate typed for a task with subtasks counts nowhere: there it is their sum.
   */
  private _rowsKnowMore([was, now]: readonly [Flat, Flat], { writes }: Meaning): boolean {
    const isBack = [...now.cells].some(([id, cells]) => {
      const before = was.cells.get(id);
      return (
        id.startsWith('task:') &&
        (before
          ? before['archived'] && !cells['archived']
          : this._rows.store.rows.has(id) && !cells['archived'])
      );
    });
    const isSum = writes?.some(
      ({ entity, field }) =>
        field === 'timeEstimate' && now.silent.get(entity)?.includes(field),
    );
    return isBack || !!isSum;
  }
  private _isScreenBehind = false;

  /** Whether some of these are only on disk. Then they are fetched, and noting goes on. */
  private _isLoading(ids: readonly string[] | 'all'): boolean {
    const isMissing =
      ids === 'all'
        ? !this._isAllLoaded
        : ids.some((id) => this._rows.isOnDisk(id.includes(':') ? id : `task:${id}`));
    if (isMissing)
      this._loadFor(async () => {
        await this._rows.load(
          ids === 'all' ? ids : ids.map((id) => (id.includes(':') ? id : `task:${id}`)),
        );
        this._isAllLoaded ||= ids === 'all';
      });
    return isMissing;
  }
  private _isAllLoaded = false;

  private _loadFor(load: () => Promise<void>): void {
    this._loading = load()
      .catch((e) => OpLog.err('FieldSync: Could not read archived rows', e))
      .then(() => {
        this._loading = undefined;
        this._noteChanges();
      });
  }

  private async _whenNoted(): Promise<void> {
    while (!this._noteChanges()) await (this._loading ?? this._rowsReady);
  }

  // ----------------------------------------------------------------------- the disk

  private _writeSoon(): void {
    if (this._isWriteQueued) return;
    this._isWriteQueued = true;
    queueMicrotask(() => {
      this._isWriteQueued = false;
      if (this._rows.hasNews)
        void this._rows.write().then(
          () => this._rest(),
          () => undefined,
        );
      this._saveStateSoon();
    });
  }

  private _rest(): void {
    if (this._isSyncing || this._isChecking || this._showing) return;
    if (this._loading || this._changes.length) return;
    this._isAllLoaded = false;
    this._rows.rest();
  }

  private _saveStateSoon(): void {
    clearTimeout(this._saveStateTimer);
    this._saveStateTimer = setTimeout(this._saveState, SAVE_STATE_AFTER_MS);
  }

  private readonly _saveState = (event?: Event): void => {
    if (event?.type === 'visibilitychange' && !document.hidden) return;
    if (!this._isReady || !this._known) return;
    if (!this._noteChanges() || !this._isShown) return this._saveStateSoon();
    const { store, version } = this._rows;
    const isSaved = this._saved?.version === version && this._saved.state === this._known;
    if (isSaved && !store.unsaved.size) return;
    clearTimeout(this._saveStateTimer);
    const state = this._known;
    const write = this._rows.write(state);
    const saved = { version: this._rows.version, state };
    void write.then(
      () => {
        this._saved = saved;
        this._rest();
      },
      () => undefined,
    );
  };

  /** Now, by the clock of the server. */
  serverNow(): number {
    return Date.now() + this._clockError;
  }

  /** Resolves when everything done so far is safely on disk. */
  async flush(): Promise<void> {
    await this._rowsReady;
    await this._whenNoted();
    await this._rows.written();
  }

  // -------------------------------------------------------------------------- sync

  get hasUnsent(): boolean {
    return this.unsentCount > 0;
  }
  get unsentCount(): number {
    return this._changes.length + (this._rows.store?.dirty.size ?? 0);
  }
  /** Whether this device has met an account. */
  get hasSynced(): boolean {
    return this._rows.store?.life !== undefined;
  }

  /**
   * Asks the server until nothing is left to send or to get. Every answer is on disk
   * before the next question. Returns how many rows went out and came in.
   */
  async sync(
    ask: (question: Question) => Promise<Answer>,
    options: EngineSyncOptions = {},
  ): Promise<SyncResult> {
    await this.flush();
    // The app can be closed before the answer is there.
    this._noteSilent();
    await this.flush();
    const { store } = this._rows;
    this._isSyncing = true;
    const askedAt = Date.now();
    let sent = 0;
    let isNews = false;
    let isReplaced = false;
    // Also if this device has only ever seen the account empty: then somebody else has set it
    // up meanwhile, and the two have not met.
    const isFirstTime = store.life === undefined || !store.base.size;
    let isMeeting = !options.isReplacing && (isFirstTime || !!options.isOtherAccount);
    const lost: LostText[] = [];
    const meet = async (page: Answer['page']): Promise<void> => {
      if (!isMeeting || !page.some(({ id, row }) => isInUse(id, row))) return;
      isMeeting = false;
      await this._whenNoted();
      const examples = this._untouchedExamples();
      await options.onMeeting?.(new Set(examples.map((id) => id.slice(5))));
      // A new install starts with a few of them. Nobody wants them in a used account.
      if (examples.length) await this._rows.forget(examples);
      this.notebook?.forget(examples);
    };
    try {
      if (options.isReplacing) await this._rows.load('all');
      const steps = syncSteps(store, options);
      let step = steps.next();
      while (!step.done) {
        let answer = await ask(step.value);
        // The account was filled anew since this device was last here.
        const isNewLife =
          answer.life !== store.life && !isFirstTime && !options.isReplacing;
        if (isNewLife) {
          await meet(answer.page);
          answer = await this._allOf(answer, ask);
        }
        if (answer.versions) sent += answer.versions.length;
        const { page } = answer;
        const ids = page.map(({ id }) => id);
        const isStale = step.value.rows.length > 0 && !answer.versions;
        // Everything is compared: the archive too.
        const isAll =
          answer.isFromStart || answer.life !== store.life || (isStale && !ids.length);
        await this._rows.load(isAll ? 'all' : ids);
        // A change made while the question was on its way belongs before the answer.
        await this._whenNoted();
        await meet(page);
        const hasReplacement = (): boolean =>
          !isFirstTime &&
          page.some(
            ({ id, row }) =>
              id === REPLACEMENT_ROW &&
              row['at'][0] > (store.rows.get(id)?.['at']?.[0] ?? ''),
          );
        const takeIn = (): Taken => {
          const before = new Map(ids.map((id) => [id, store.rows.get(id)]));
          for (const { id, row } of page)
            lost.push(...this._lostTexts(id, before.get(id), row));
          const isReplacement = hasReplacement();
          isReplaced ||= isReplacement;
          const gone = isReplacement && isNewLife ? this._takeAsItIs(page) : [];
          step = steps.next(answer);
          const changed = ids.filter((id) => store.rows.get(id) !== before.get(id));
          isNews ||= gone.length + changed.length > 0;
          return { before, changed, gone };
        };
        if (isNewLife) {
          if (hasReplacement()) await options.beforeReplacement?.();
          let written: Promise<void> | undefined;
          // Rows can go here that are still on the screen. A change in between would write
          // them again, so nothing can come in between.
          await this._show(() => {
            const taken = takeIn();
            this._noteForArchive(taken);
            this._isShown = false;
            written = this._rows.write(undefined, false, taken.gone);
          });
          await written;
          isNews = false;
          continue;
        }
        const taken = takeIn();
        if (this._isWideGone(taken)) await this._rows.load('all');
        this._noteForArchive(taken);
        this._isShown = !isNews;
        await this._rows.write();
      }
      if (!store.dirty.size) this._rows.sentUpTo = store.clock.next();
      this.notebook?.synced(askedAt + this._clockError, !store.dirty.size);
      return { sent, received: step.value.size, lost };
    } finally {
      // Also after a broken connection: what has arrived is there to be seen.
      if (isReplaced) await options.beforeReplacement?.();
      if (isNews) await this._show();
      this._isSyncing = false;
      this._rest();
    }
  }

  /**
   * All that the account has. Nothing is taken in before the last page is here: closed in
   * between, the next sync starts again and still knows what nobody else has seen.
   */
  private async _allOf(
    answer: Answer,
    ask: (question: Question) => Promise<Answer>,
  ): Promise<Answer> {
    const rows = new Map(answer.page.map((r) => [r.id, r]));
    while (answer.more) {
      const { life, cursor } = answer;
      answer = await ask({ life, cursor, rows: [] });
      if (answer.isFromStart || answer.life !== life) rows.clear();
      for (const r of answer.page) rows.set(r.id, r);
    }
    return { ...answer, isFromStart: true, versions: null, page: [...rows.values()] };
  }

  /**
   * Somebody chose to keep the data of another device. What the account had before and
   * has no longer goes here too. What nobody else has seen yet stays. Returns what went.
   */
  private _takeAsItIs(page: Answer['page']): string[] {
    const { store } = this._rows;
    const news = new Map(page.map(({ id, row }) => [id, row]));
    const gone: string[] = [];
    for (const id of [...store.rows.keys()]) {
      if (store.dirty.has(id)) continue;
      const row = news.get(id);
      if (row) store.rows.set(id, row);
      else gone.push(id);
    }
    store.hasNewContent = true;
    this._rows.drop(gone);
    return gone;
  }

  /** A project or a tag went or came back: archived tasks that point to it look different. */
  private _isWideGone({ before, changed }: Taken): boolean {
    return changed.some((id) => {
      const [a, b] = [before.get(id), this._rows.store.rows.get(id)];
      return isWide(id) && !!a && (!b || isDeleted(a) !== isDeleted(b));
    });
  }

  /** What the app's archive has to be told. If `_isWideGone`, all rows have to be loaded. */
  private _noteForArchive(taken: Taken): void {
    const { before, changed, gone } = taken;
    const { store, toArchive } = this._rows;
    for (const id of gone) if (/^(task|tt):/.test(id)) toArchive.add(id);
    if (this._isWideGone(taken))
      for (const [id, row] of store.rows)
        if (id.startsWith('task:') && isArchived(row)) toArchive.add(id);
    const today = todayOf(this._root())[0];
    for (const id of changed) {
      const isOld = id.startsWith('tt:') && id.slice(id.lastIndexOf(':') + 1) < today;
      if (id.startsWith('task:') || isOld) toArchive.add(id);
      // The archive names a subtask in its parent and the other way round, and what
      // was moved out has to leave both.
      for (const row of [before.get(id), store.rows.get(id)]) {
        const parent = parentRowOf(id, row);
        if (parent) toArchive.add(parent);
      }
    }
    if (changed.length)
      for (const [id, row] of store.rows)
        if (toArchive.has(parentRowOf(id, row) ?? '')) toArchive.add(id);
  }

  /**
   * What a newer title or note of another device hid of what this one wrote and nobody has
   * seen, or the other way round. Fields add up by themselves; two texts cannot.
   */
  private _lostTexts(id: string, mine: Row | undefined, theirs: Row): LostText[] {
    if (!mine || !id.startsWith('task:') || !this._rows.store.dirty.has(id)) return [];
    const isUnseen = (stamp?: Stamp): boolean =>
      !!stamp && !stamp.includes('!') && stamp > this._rows.sentUpTo;
    for (const field of ['title', 'notes']) {
      const [a, b] = [mine[field], theirs[field]];
      if (!isUnseen(a?.[0]) || !isUnseen(b?.[0]) || (a[1] ?? '') === (b[1] ?? ''))
        continue;
      const isMineGone = b[0] > a[0];
      const newestTitle = [mine['title'], theirs['title']]
        .filter(Boolean)
        .sort((x, y) => (x[0] < y[0] ? 1 : -1))[0]?.[1];
      return [
        {
          taskId: id.slice(5),
          title: String(newestTitle ?? ''),
          ...(field === 'title'
            ? { discardedTitle: String((isMineGone ? a : b)[1] ?? '') }
            : {}),
        },
      ];
    }
    return [];
  }

  private _untouchedExamples(): string[] {
    return [...this._rows.store.rows].flatMap(([id, row]) => {
      const at = row['example']?.[0];
      return at && Object.values(row).every(([stamp]) => stamp <= at) ? [id] : [];
    });
  }

  /** Forgets what is here and takes what the server has, as if this device were new. */
  async takeRemote(ask: (question: Question) => Promise<Answer>): Promise<void> {
    await this.flush();
    const { clock } = this._rows.store;
    const fresh = new LocalStore(
      new Clock(clock.device, () => Date.now() + this._clockError),
    );
    fresh.clock.position = clock.position;
    const steps = syncSteps(fresh, { isPullOnly: true });
    for (let step = steps.next(); !step.done; ) step = steps.next(await ask(step.value));
    if (!fresh.rows.has(`project:${INBOX}`))
      throw new Error('There is nothing on the server that could replace this data');
    await this._whenNoted();
    this._isSyncing = true;
    try {
      const today = todayOf(this._root())[0];
      let written: Promise<void> | undefined;
      await this._show((archives) => {
        // What the archive here has goes, and what the account has comes, in one write. If
        // the app is closed before that, the next start does it.
        const ids = [...idsIn(archives), ...fresh.rows.keys()].filter(
          (id) => id.startsWith('task:') || (id.startsWith('tt:') && !id.endsWith(today)),
        );
        this._isShown = false;
        written = this._rows.replaceBy(fresh, ids, this._known);
      });
      await written;
      await this._beginNotebook('joined');
    } finally {
      this._isSyncing = false;
      this._rest();
    }
  }

  /** This device's data is written again as a whole, and wins over everything older. */
  async claimAll(): Promise<void> {
    // What was done a moment ago belongs to it.
    await this.flush();
    if (!this._known) return;
    void this._beginNotebook('replaced');
    this._add({
      before: this._known,
      after: this._known,
      meaning: { isReplacement: true },
      archive: { needs: 'all', after: (all) => all, whole: 'on disk' },
    });
    await this.flush();
  }

  private async _readArchives(): Promise<Archives> {
    const [young, old] = await Promise.all([
      this._archiveDb.loadArchiveYoung(),
      this._archiveDb.loadArchiveOld(),
    ]);
    return { archiveYoung: young ?? NO_ARCHIVE, archiveOld: old ?? NO_ARCHIVE };
  }

  /**
   * Puts what the rows say on the screen, and into the archive if that is concerned.
   * `takeIn` changes the rows in the same moment.
   */
  private async _show(takeIn?: (archives: Archives) => void): Promise<void> {
    this._showing++;
    try {
      await this._showNow(takeIn);
    } finally {
      this._showing--;
      this._rest();
    }
  }

  private async _showNow(takeIn?: (archives: Archives) => void): Promise<void> {
    const { toArchive } = this._rows;
    await this._rows.load(toArchive);
    const show = async (): Promise<boolean> => {
      const archives =
        takeIn || toArchive.size ? await this._readArchives() : NO_ARCHIVES;
      // To wait in here could be for somebody who waits for the archive.
      if (!this._noteChanges() || !this._noteSilent()) return false;
      // Nothing else can run from here on, so no change can fall in between.
      takeIn?.(archives);
      takeIn = undefined;
      const root = this._root();
      const now = liveStateOf(root);
      const all = this._project({ ...now, ...archives }, root);
      const next = followTasks(now, reuse(now, all));
      this._isShown = true;
      if (next !== now) {
        this._hydrationState.startApplyingRemoteOps();
        try {
          this._ngrx.dispatch(showNews(now, next));
        } finally {
          this._hydrationState.endApplyingRemoteOps();
        }
        this._known = next;
        this.notebook?.shows(next);
        this._keepDeleted(now, next);
        this._saveStateSoon();
      }
      if (!toArchive.size) return true;
      const ids = [...toArchive];
      if (await this._writeArchives(archives, all, ids))
        this._ngrx.dispatch(remoteArchiveDataApplied());
      for (const id of ids) toArchive.delete(id);
      await this._rows.write();
      return true;
    };
    for (let isDone = false; !isDone; ) {
      await this._whenNoted();
      isDone = await (takeIn || toArchive.size
        ? this._locks.request(LOCK_NAMES.TASK_ARCHIVE, show)
        : show());
    }
  }

  /** "Recently deleted" also holds what was deleted elsewhere, and lets go of what is back. */
  private _keepDeleted(was: LiveState, next: LiveState): void {
    if (was.task === next.task) return;
    const [before, after] = [was, next].map((s) => (s.task as TaskState).entities);
    const { rows } = this._rows.store;
    const trash = this._injector.get(RecentlyDeletedService);
    const gone = Object.values(before).filter((t): t is Task => !!t && !after[t.id]);
    const deleted = gone.filter(({ id }) => isDeleted(rows.get(`task:${id}`) ?? {}));
    if (deleted.length) {
      const taskIds = deleted.map(({ id }) => id);
      const at = Math.max(...taskIds.map((id) => timeOf(rows.get(`task:${id}`)!)));
      void trash.recordAction(
        TaskSharedActions.deleteTasks({ taskIds, tasks: gone }),
        at,
      );
    }
    for (const task of Object.values(after))
      if (task && !before[task.id] && rows.get(`task:${task.id}`)?.['deleted'])
        void trash.recordAction(
          TaskSharedActions.restoreTask({ task, subTasks: [] }),
          Date.now(),
        );
  }

  /** Only these entries: everything else in the archive stays as the app wrote it. */
  private async _writeArchives(
    was: Archives,
    all: Archives,
    ids: string[],
  ): Promise<boolean> {
    let isChanged = false;
    const next = (['archiveYoung', 'archiveOld'] as const).map((part) => {
      const old = was[part].task as unknown as Adapter;
      const from = all[part].task as unknown as Adapter;
      const entities = { ...old.entities };
      const sessions = structuredClone(was[part].timeTracking) as unknown as Record<
        string,
        TTMap
      >;
      const news = all[part].timeTracking as unknown as Record<string, TTMap>;
      for (const id of ids) {
        const [type, ...rest] = id.split(':');
        if (type === 'task') {
          const taskId = rest.join(':');
          const entity = from.entities[taskId];
          if (!entity && !entities[taskId]) continue;
          isChanged = true;
          if (entity) entities[taskId] = entity;
          else delete entities[taskId];
        } else {
          const [kind, ctx, day] = rest;
          const data = news[kind]?.[ctx]?.[day];
          if (!data && (this._rows.store.rows.has(id) || !sessions[kind]?.[ctx]?.[day]))
            continue;
          isChanged = true;
          if (!data) {
            delete sessions[kind][ctx][day];
            continue;
          }
          ((sessions[kind] ??= {})[ctx] ??= {})[day] = data;
        }
      }
      return {
        ...was[part],
        task: { ...was[part].task, ids: Object.keys(entities).sort(), entities },
        timeTracking: sessions,
      } as unknown as typeof NO_ARCHIVE;
    });
    if (isChanged) await this._archiveDb.saveArchivesAtomic(next[0], next[1]);
    return isChanged;
  }

  /** Sets the clock by the server's, so that a wrong one does not win for days. */
  setServerTime(serverNow: number, askedAt: number, answeredAt: number): void {
    // All it says is that it was this time somewhere between the question and the answer. That
    // can be hours, if a phone stops the app in between. So what is known stays, if it fits.
    const [least, most] = [serverNow - answeredAt, serverNow - askedAt];
    const error = Math.round(Math.min(Math.max(this._clockError, least), most));
    // A few seconds are the network's.
    this._clockError = Math.abs(error) > 5000 ? error : 0;
    if (Math.abs(this._clockError - this._rows.clockError) > 5000) {
      this._rows.clockError = this._clockError;
      void this._rows.write().catch(() => undefined);
    }
    this._isClockSure = true;
  }

  /** For tests and the console: what would look different if it were read from the rows. */
  async check(): Promise<string[]> {
    await this.flush();
    this._isChecking = true;
    try {
      await this._rows.load('all');
      this._noteSilent();
      const root = this._root();
      const now = { ...liveStateOf(root), ...(await this._readArchives()) };
      return differences(now, this._project(now, root));
    } finally {
      this._isChecking = false;
      this._rest();
    }
  }
}
