import { inject, Injectable } from '@angular/core';
import { Action, Store } from '@ngrx/store';
import { nanoid } from 'nanoid';
import { first } from 'rxjs/operators';
import { OpLog } from '../core/log';
import { HydrationStateService } from '../op-log/apply/hydration-state.service';
import { AppDataComplete } from '../op-log/model/model-config';
import type { AppStateSnapshot } from '../op-log/core/types/backup.types';
import { loadAllData } from '../root-store/meta/load-all-data.action';
import { capture, Meaning } from './core/capture';
import { DEFECT } from './core/defect';
import { defaultRows, flatten } from './core/flatten';
import {
  Answer,
  Clock,
  LocalStore,
  Question,
  Row,
  SyncOptions,
  syncSteps,
} from './core/kernel';
import { jumps } from './core/jumps';
import { project } from './core/project';
import {
  liveStateOf,
  NO_ARCHIVE,
  Observer,
  observeStore,
  reuse,
  showNews,
  StoreState,
  todayOf,
} from './field-sync-state';
import { FieldDb, FieldWrite, LiveState, SavedState, StoredRow } from './field-sync.db';
import { meaningOf } from './meaning-of-actions';

/** Writing the whole state takes a moment with thousands of tasks, so it waits for a pause. */
const SAVE_STATE_AFTER_MS = 4000;

interface Change {
  before: LiveState;
  after: LiveState;
  meaning: Meaning;
}

const withoutArchive = (state: LiveState): AppStateSnapshot => ({
  ...state,
  archiveYoung: NO_ARCHIVE,
  archiveOld: NO_ARCHIVE,
});

/**
 * Field sync in the running app: notes every change as cells, keeps the rows on disk, and
 * shows what other devices wrote. How rows are merged and read is in `core/`.
 */
@Injectable({ providedIn: 'root' })
export class FieldSyncEngineService implements Observer {
  private readonly _ngrx = inject(Store);
  private readonly _hydrationState = inject(HydrationStateService);
  private readonly _db = new FieldDb();

  private _store!: LocalStore;
  /** The state as the rows have it. Undefined until the app has started. */
  private _known?: LiveState;
  /** The rows are read after the app has started; until then changes wait here. */
  private _changes: Change[] = [];
  private _isReady = false;
  private _rowsReady!: Promise<void>;
  private _version = 0;
  private _writing: Promise<void> = Promise.resolve();
  private _isWriteQueued = false;
  private _saveStateTimer?: ReturnType<typeof setTimeout>;
  private _savedVersion = -1;
  private _savedState?: LiveState;
  /** False while rows from another device are in, but not on the screen yet. */
  private _isShown = true;
  /** How far this device's clock is behind the server's. */
  private _clockError = 0;
  /** Tests plant a fault here, to see that they notice it. */
  readonly defect = DEFECT;

  // ------------------------------------------------------------------------- start

  /** Fills the app from the saved state, or from the rows if that is older than they are. */
  async start(): Promise<void> {
    if (this._store) await this.flush();
    else {
      observeStore(this);
      addEventListener('pagehide', this._saveStateNow);
      document.addEventListener('visibilitychange', this._saveStateNow);
      (globalThis as unknown as { fieldSync: unknown }).fieldSync = this;
    }
    this._known = undefined;
    this._isReady = false;
    const { meta, saved } = await this._db.start();
    const clock = new Clock(
      meta?.device ?? nanoid(6),
      () => Date.now() + this._clockError,
    );
    this._store = new LocalStore(clock);
    if (!meta) {
      const state = liveStateOf(this._root());
      for (const [id, row] of defaultRows(withoutArchive(state))) {
        this._store.rows.set(id, row);
        this._store.unsaved.add(id);
        this._store.dirty.add(id);
      }
      this._known = state;
      this._isReady = true;
      this._rowsReady = Promise.resolve();
      await this._write(true);
    } else {
      clock.position = meta.clock;
      this._version = meta.version;
      this._store.life = meta.life;
      this._store.cursor = meta.cursor;
      const readRows = async (): Promise<void> => {
        for (const [id, value] of await this._db.all('live')) this._remember(id, value);
      };
      let state = saved?.state;
      if (saved?.version === meta.version) {
        this._savedVersion = saved.version;
        this._rowsReady = readRows().then(() => this._becomeReady());
      } else {
        OpLog.normal('FieldSync: The saved state is behind, starting from the rows');
        await readRows();
        const base = withoutArchive({ ...liveStateOf(this._root()), ...saved?.state });
        state = project(this._store.rows, base, todayOf(this._root()));
        this._rowsReady = Promise.resolve();
      }
      this._ngrx.dispatch(
        loadAllData({
          appDataComplete: withoutArchive(state!) as unknown as AppDataComplete,
        }),
      );
      this._known = liveStateOf(this._root());
      if (saved?.version !== meta.version) {
        this._becomeReady();
        this._saveStateSoon();
      }
    }
  }

  private _remember(id: string, { row, base, dirty }: StoredRow): void {
    this._store.rows.set(id, JSON.parse(row) as Row);
    if (base) this._store.base.set(id, base);
    if (dirty) this._store.dirty.add(id);
  }

  private _becomeReady(): void {
    this._isReady = true;
    this._noteChanges();
  }

  private _root(): StoreState {
    let root: StoreState = {};
    this._ngrx.pipe(first()).subscribe((state) => (root = state as StoreState));
    return root;
  }

  // ----------------------------------------------------------------- noting changes

  changed(action: Action, before: StoreState, after: StoreState): void {
    if (!this._known) return;
    this._changes.push({
      before: liveStateOf(before),
      after: liveStateOf(after),
      meaning: meaningOf(action),
    });
    // After the reducers, but before anything else can happen.
    if (this._changes.length === 1) queueMicrotask(() => this._noteChanges());
  }

  replaced(_action: Action, after: StoreState): void {
    if (!this._known) return;
    const state = liveStateOf(after);
    this._changes.push({
      before: state,
      after: state,
      meaning: { isReplacement: true },
    });
    queueMicrotask(() => this._noteChanges());
  }

  private _noteChanges(): void {
    if (!this._isReady || !this._known || !this._changes.length) return;
    const was = this._known;
    for (const { before, after, meaning } of this._changes.splice(0)) {
      // What changed without a command, such as the seconds that are being tracked.
      if (!meaning.isReplacement) this._note(before, { isAutomatic: true });
      this._note(after, meaning);
    }
    if (this._store.unsaved.size) this._writeSoon();
    // Such as which server to use: that stays on the device and is in no row.
    else if (this._known !== was) this._saveStateNow();
  }

  private _note(state: LiveState, meaning: Meaning): void {
    const [was, now] = [withoutArchive(this._known!), withoutArchive(state)];
    if (meaning.isReplacement) capture(this._store, flatten(was), flatten(now), meaning);
    else if (state !== this._known)
      capture(this._store, flatten(was, now), flatten(now, was), meaning);
    this._known = state;
  }

  // ----------------------------------------------------------------------- the disk

  private _writeSoon(): void {
    if (this._isWriteQueued) return;
    this._isWriteQueued = true;
    queueMicrotask(() => {
      this._isWriteQueued = false;
      void this._write().catch(() => undefined);
    });
  }

  /** Everything that is not on disk yet, in one transaction. */
  private _write(isFirst = false, isWithState = isFirst): Promise<void> {
    const { rows, base, dirty, unsaved, clock, life, cursor } = this._store;
    if (unsaved.size) this._version++;
    const writes = [...unsaved].map(
      (id): FieldWrite => ({
        store: 'live',
        id,
        value: {
          row: JSON.stringify(rows.get(id)),
          ...(base.has(id) ? { base: base.get(id) } : {}),
          ...(dirty.has(id) ? { dirty: 1 as const } : {}),
        },
      }),
    );
    const ids = [...unsaved];
    unsaved.clear();
    const version = this._version;
    const meta = {
      version,
      device: clock.device,
      clock: clock.position,
      life,
      cursor,
    };
    const saved: SavedState | undefined = isWithState
      ? { version, state: this._known! }
      : undefined;
    // The browser copies the values when the transaction starts, and they start in order.
    const write = this._db.write(writes, meta, saved, isFirst).then(
      () => {
        if (!saved) return;
        this._savedVersion = version;
        this._savedState = saved.state;
      },
      (error) => {
        // Nothing is lost while the app is open: the next write takes these rows along.
        for (const id of ids) unsaved.add(id);
        OpLog.err('FieldSync: Could not write to the disk', {
          name: (error as Error)?.name,
        });
        throw error;
      },
    );
    this._writing = Promise.all([this._writing.catch(() => undefined), write]).then(
      () => undefined,
    );
    this._writing.catch(() => undefined);
    if (!isWithState) this._saveStateSoon();
    return this._writing;
  }

  private _saveStateSoon(): void {
    clearTimeout(this._saveStateTimer);
    this._saveStateTimer = setTimeout(this._saveStateNow, SAVE_STATE_AFTER_MS);
  }

  private readonly _saveStateNow = (event?: Event): void => {
    if (event?.type === 'visibilitychange' && !document.hidden) return;
    if (!this._isReady || !this._known) return;
    this._noteChanges();
    if (!this._isShown) return this._saveStateSoon();
    const isSaved =
      this._savedVersion === this._version && this._savedState === this._known;
    if (isSaved && !this._store.unsaved.size) return;
    clearTimeout(this._saveStateTimer);
    void this._write(false, true).catch(() => undefined);
  };

  /** Resolves when everything done so far is safely on disk. */
  async flush(): Promise<void> {
    await this._rowsReady;
    this._noteChanges();
    await (this._store.unsaved.size ? this._write() : this._writing);
  }

  // -------------------------------------------------------------------------- sync

  get hasUnsent(): boolean {
    return this._changes.length > 0 || this._store.dirty.size > 0;
  }
  /** Whether this device has met an account. */
  get hasSynced(): boolean {
    return this._store?.life !== undefined;
  }

  /**
   * Asks the server until nothing is left to send or to get. Every answer is on disk
   * before the next question. Returns how many rows went out and came in.
   */
  async sync(
    ask: (question: Question) => Promise<Answer>,
    options: SyncOptions = {},
  ): Promise<{ sent: number; received: number }> {
    await this.flush();
    if (options.isReplacing) this._store.join('');
    const steps = syncSteps(this._store, options);
    let sent = 0;
    let isNews = false;
    let step = steps.next();
    try {
      while (!step.done) {
        const answer = await ask(step.value);
        if (answer.versions) sent += answer.versions.length;
        // A change made while the question was on its way belongs before the answer.
        this._noteChanges();
        const before = new Map(
          answer.page.map(({ id }) => [id, this._store.rows.get(id)]),
        );
        step = steps.next(answer);
        isNews ||= [...before].some(([id, row]) => this._store.rows.get(id) !== row);
        this._isShown = !isNews;
        await this._write();
        this._noteChanges();
      }
    } finally {
      // Also after a broken connection: what has arrived is there to be seen.
      if (isNews) this._show();
    }
    return { sent, received: step.done ? step.value.size : 0 };
  }

  /** Puts what the rows say on the screen. */
  private _show(): void {
    // Nothing else can run in here, so no change can fall in between.
    this._noteChanges();
    const root = this._root();
    this._isShown = true;
    const now = liveStateOf(root);
    const next = reuse(
      now,
      project(this._store.rows, withoutArchive(now), todayOf(root)) as LiveState,
    );
    if (next === now) return;
    this._hydrationState.startApplyingRemoteOps();
    try {
      this._ngrx.dispatch(showNews({ state: next }));
    } finally {
      this._hydrationState.endApplyingRemoteOps();
    }
    this._known = next;
    this._saveStateSoon();
  }

  /** Sets the clock by the server's, so that a wrong one does not win for days. */
  setServerTime(serverNow: number, askedAt: number, answeredAt: number): void {
    const roundTrip = answeredAt - askedAt;
    const half = roundTrip / 2;
    const error = serverNow - (answeredAt - half);
    // A few seconds are the network's.
    this._clockError = Math.abs(error) > 5000 ? error : 0;
  }

  /** For tests and the console: what would look different if it were read from the rows. */
  async check(): Promise<string[]> {
    await this.flush();
    const root = this._root();
    const now = withoutArchive(liveStateOf(root));
    return jumps(now, project(this._store.rows, now, todayOf(root)));
  }
}
