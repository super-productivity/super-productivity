import { createEnvironmentInjector, EnvironmentInjector } from '@angular/core';
import { Action, ActionReducer, Store } from '@ngrx/store';
import { BehaviorSubject, Observable } from 'rxjs';
import { distinctUntilChanged, map } from 'rxjs/operators';
import { ArchiveDbAdapter } from '../core/persistence/archive-db-adapter.service';
import { ArchiveCompressionService } from '../features/archive/archive-compression.service';
import { ArchiveModel } from '../features/archive/archive.model';
import { ArchiveService } from '../features/archive/archive.service';
import { TaskArchiveService } from '../features/archive/task-archive.service';
import { TimeTrackingService } from '../features/time-tracking/time-tracking.service';
import {
  ArchiveOperationHandler,
  isArchiveAffectingAction,
} from '../op-log/apply/archive-operation-handler.service';
import { bulkApplyOperations } from '../op-log/apply/bulk-hydration.action';
import { runWithBulkReplayFailureCollector } from '../op-log/apply/bulk-replay-failure-collector';
import { convertOpToAction } from '../op-log/apply/operation-converter.util';
import { ActionType, Operation } from '../op-log/core/operation.types';
import { PersistentAction } from '../op-log/core/persistent-action.interface';
import { LockService } from '../op-log/sync/lock.service';
import { TaskSharedActions } from '../root-store/meta/task-shared.actions';
import { Archives, Root } from './simple-log';

/** How long the page may be busy before the screen gets a turn. */
const TURN_MS = 24;

/** Reducers read the clock: `new Date()` and `Date.now()` answer with the time of the change. */
const dateAt = (time: number, RealDate: DateConstructor): DateConstructor => {
  class ThenDate extends RealDate {
    constructor(...args: unknown[]) {
      if (args.length) super(...(args as []));
      else super(time);
    }
    static override now(): number {
      return time;
    }
  }
  return ThenDate as unknown as DateConstructor;
};

/** A store that nobody watches. It has the app's own reducers, but no effects. */
class ScratchStore extends BehaviorSubject<Root> {
  constructor(readonly reduce: () => ActionReducer<Root>) {
    super({});
  }
  select<T>(selector: (root: Root) => T): Observable<T> {
    return this.pipe(map(selector), distinctUntilChanged());
  }
  dispatch(action: Action): void {
    this.next(this.reduce()(this.value, action));
  }
}

/** The archive in memory. Loading hands out copies of the parts that the app edits in place. */
class ScratchArchive {
  now?: Archives;

  private _copy(archive?: ArchiveModel): ArchiveModel | undefined {
    if (!archive) return undefined;
    const { project, tag } = archive.timeTracking;
    return { ...archive, timeTracking: { project: { ...project }, tag: { ...tag } } };
  }
  async loadArchiveYoung(): Promise<ArchiveModel | undefined> {
    return this._copy(this.now?.[0]);
  }
  async loadArchiveOld(): Promise<ArchiveModel | undefined> {
    return this._copy(this.now?.[1]);
  }
  async saveArchiveYoung(young: ArchiveModel): Promise<void> {
    this.now = [young, this.now![1]];
  }
  async saveArchiveOld(old: ArchiveModel): Promise<void> {
    this.now = [this.now![0], old];
  }
  async saveArchivesAtomic(young: ArchiveModel, old: ArchiveModel): Promise<void> {
    this.now = [young, old];
  }
}

/**
 * A copy of the app's state and archive in which changes can be done again, any number of
 * times, while the real one stays as it is on the screen. The reducers and the archive code
 * are the app's own.
 */
export class SimpleScratch {
  private readonly _store: ScratchStore;
  private readonly _archive = new ScratchArchive();
  private readonly _handler: ArchiveOperationHandler;
  private _time?: number;
  private _turnEndsAt = 0;

  constructor(
    parent: EnvironmentInjector,
    reducer: () => ActionReducer<Root>,
    private readonly _clientId: () => string,
  ) {
    this._store = new ScratchStore(reducer);
    const injector = createEnvironmentInjector(
      [
        { provide: Store, useValue: this._store },
        { provide: ArchiveDbAdapter, useValue: this._archive },
        {
          provide: LockService,
          useValue: { request: <T>(_name: string, fn: () => Promise<T>) => fn() },
        },
        ArchiveCompressionService,
        ArchiveOperationHandler,
        ArchiveService,
        TaskArchiveService,
        TimeTrackingService,
      ],
      parent,
    );
    this._handler = injector.get(ArchiveOperationHandler);
  }

  get state(): Root {
    return this._store.value;
  }
  setState(state: Root): void {
    this._store.next(state);
  }
  get archives(): Archives | undefined {
    return this._archive.now;
  }
  setArchives(archives: Archives): void {
    this._archive.now = archives;
  }

  async atTime(time: number, fn: () => Promise<unknown>): Promise<unknown> {
    this._time = time;
    try {
      return await fn();
    } finally {
      this._time = undefined;
    }
  }

  /** Nothing else runs while the clock is wrong. */
  private _then<T>(fn: () => T): T {
    if (this._time === undefined) return fn();
    const { Date: now } = globalThis;
    globalThis.Date = dateAt(this._time, now);
    try {
      return fn();
    } finally {
      globalThis.Date = now;
    }
  }

  async apply(op: Operation): Promise<void> {
    if (performance.now() > this._turnEndsAt) {
      await new Promise((resolve) => setTimeout(resolve));
      this._turnEndsAt = performance.now() + TURN_MS;
    }
    let failure: unknown;
    this._then(() =>
      runWithBulkReplayFailureCollector(
        ({ error }) => (failure = error ?? new Error('unknown')),
        () =>
          this._store.dispatch(
            bulkApplyOperations({ operations: [op], localClientId: this._clientId() }),
          ),
      ),
    );
    // As with today's sync, a change that the reducers can't take is left out everywhere.
    if (failure) return;
    const action = convertOpToAction(op);
    if (isArchiveAffectingAction(action)) await this._handleArchive(action);
  }

  private async _handleArchive(action: PersistentAction): Promise<void> {
    // Archiving notes the time after a few promises, but never waits for anything outside.
    if (action.type !== TaskSharedActions.moveToArchive.type || this._time === undefined)
      return this._handler.handleOperation(action);
    const { Date: now } = globalThis;
    globalThis.Date = dateAt(this._time, now);
    try {
      await this._handler.handleOperation(action);
    } finally {
      globalThis.Date = now;
    }
  }

  /** Something the app did just now, on top of `state`. */
  applyAction(action: PersistentAction): void {
    this._store.dispatch({
      ...action,
      meta: { ...action.meta, isRemote: true },
    } as PersistentAction);
  }

  loadOp(id: string, data: Root): Operation {
    return {
      id,
      actionType: ActionType.LOAD_ALL_DATA,
      opType: 'BACKUP_IMPORT',
      entityType: 'ALL',
      payload: { appDataComplete: data },
      clientId: this._clientId(),
      vectorClock: {},
      timestamp: Date.now(),
      schemaVersion: 0,
    } as unknown as Operation;
  }
}
