import { inject, Injectable } from '@angular/core';
import { createEffect } from '@ngrx/effects';
import {
  concatMap,
  delay,
  exhaustMap,
  filter,
  first,
  map,
  pairwise,
  shareReplay,
  switchMap,
  take,
  tap,
  throttleTime,
  withLatestFrom,
} from 'rxjs/operators';
import { SyncTriggerService } from './sync-trigger.service';
import { BackgroundSyncSchedulerService } from './background-sync-scheduler.service';
import { OperationLogDownloadService } from '../../op-log/sync/operation-log-download.service';
import { OperationWriteFlushService } from '../../op-log/sync/operation-write-flush.service';
import {
  INITIAL_SYNC_DELAY_MS,
  SYNC_BEFORE_CLOSE_ID,
  SYNC_INITIAL_SYNC_TRIGGER,
} from '../../imex/sync/sync.const';
import { SyncProviderId } from '../../op-log/sync-exports';
import {
  asyncScheduler,
  combineLatest,
  defer,
  EMPTY,
  firstValueFrom,
  merge,
  Observable,
  of,
} from 'rxjs';
import { IS_ONLINE$ } from '../../util/is-online.token';
import { SnackService } from '../../core/snack/snack.service';
import { T } from '../../t.const';
import { AssistantConnectorService } from '../../features/tasks/assistant-connector/assistant-connector.service';
import { ExecBeforeCloseService } from '../../core/electron/exec-before-close.service';
import { IS_ELECTRON } from '../../app.constants';
import { TaskService } from '../../features/tasks/task.service';
import { SimpleCounterService } from '../../features/simple-counter/simple-counter.service';
import { SyncWrapperService } from './sync-wrapper.service';
import { getSyncErrorStr } from './get-sync-error-str';
import { InitialPwaUpdateCheckService } from '../../core/initial-pwa-update-check.service';
import { DataInitStateService } from '../../core/data-init/data-init-state.service';
import { SyncLog } from '../../core/log';
import { alertDialog } from '../../util/native-dialogs';
import { vectorClockPruned$ } from '../../core/util/vector-clock';
import { UiHelperService } from '../../features/ui-helper/ui-helper.service';

@Injectable()
export class SyncEffects {
  private _syncWrapperService = inject(SyncWrapperService);
  private _syncTriggerService = inject(SyncTriggerService);
  private _backgroundSyncScheduler = inject(BackgroundSyncSchedulerService);
  private _downloadService = inject(OperationLogDownloadService);
  private _isOnline$ = inject(IS_ONLINE$);
  private _snackService = inject(SnackService);
  private _taskService = inject(TaskService);
  private _simpleCounterService = inject(SimpleCounterService);
  private _dataInitStateService = inject(DataInitStateService);
  private _execBeforeCloseService = inject(ExecBeforeCloseService);
  private _assistantConnector = inject(AssistantConnectorService);
  private _uiHelperService = inject(UiHelperService);
  private _writeFlushService = inject(OperationWriteFlushService);
  private _isSyncBeforeQuitRunning = false;
  private readonly _initialPwaUpdateCheckService = inject(InitialPwaUpdateCheckService);

  syncBeforeQuit$ = createEffect(
    () =>
      !IS_ELECTRON
        ? // NOT the bare `EMPTY` singleton: createEffect stamps a
          // non-configurable marker onto whatever object it is handed, so
          // returning the module-wide instance brands it process-wide and every
          // later construction of this class dies with "Cannot redefine property
          // __@ngrx/effects_create__" — which is why this class had no
          // behavioural tests. `defer` hands over a fresh instance per
          // construction; the subscribed behaviour is unchanged.
          defer(() => EMPTY)
        : this._syncBeforeQuit$(),
    { dispatch: false },
  );

  /**
   * Holds the quit to persist tracked time and, when enabled, to sync.
   * Kept out of the Electron-only effect above so specs can drive it.
   */
  _syncBeforeQuit$(): Observable<void> {
    return this._dataInitStateService.isAllDataLoadedInitially$.pipe(
      take(1),
      // Scheduled with sync off and under "Only sync manually" too: the hold
      // also persists the task and counter time that is only written in
      // batches. Without it the main process quits at once and that time is
      // lost; the sync itself is skipped on request instead (#11831).
      tap(() => this._execBeforeCloseService.schedule(SYNC_BEFORE_CLOSE_ID)),
      switchMap(() =>
        this._syncBeforeQuitOnRequest$(this._execBeforeCloseService.onBeforeClose$),
      ),
    );
  }

  /**
   * Runs the sync before close for each quit request carrying its id. Kept out
   * of the Electron-only effect above so specs can drive it.
   */
  _syncBeforeQuitOnRequest$(requests$: Observable<string[]>): Observable<void> {
    return requests$.pipe(
      // Runs only once every other hold is done: the finish-day prompt can
      // still cancel the quit, and stopping tracking (and releasing this hold)
      // before that answer would leave a cancelled quit with tracking stopped
      // and no hold for the next quit. The main process re-notifies the ids
      // still pending whenever a hold finishes.
      filter(
        (ids) =>
          ids.includes(SYNC_BEFORE_CLOSE_ID) &&
          ids.every((id) => id === SYNC_BEFORE_CLOSE_ID),
      ),
      tap(() => {
        // The running sync may wait on a dialog (conflict, confirm) that
        // a window hidden in the tray hides; a repeated Quit shows it.
        if (this._isSyncBeforeQuitRunning) {
          this._uiHelperService.focusApp();
        }
      }),
      // A repeated Quit while this runs must not start a second sync: it
      // returns at once (one is in progress) and would mark the work done
      // before the first sync finished.
      exhaustMap(async () => {
        this._isSyncBeforeQuitRunning = true;
        try {
          this._taskService.setCurrentId(null);
          this._simpleCounterService.flushAccumulatedTime();
          this._simpleCounterService.turnOffAll();
          // Yield to the event loop so NgRx effects triggered by the above
          // dispatches (e.g. persistence writes to IndexedDB) get a chance to
          // run before we start the sync.  A single macrotask tick is enough
          // because the op-log persistence effects schedule their writes in
          // the same tick; we just need to let them execute.
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          const isEnabled = await firstValueFrom(
            this._syncWrapperService.isEnabledAndReady$,
          );
          const syncCfg = await firstValueFrom(this._syncWrapperService.syncCfg$);
          // Skipped when sync is off or "Only sync manually" (#11831).
          if (isEnabled && !syncCfg?.isManualSyncOnly) {
            try {
              await this._syncWrapperService.sync();
              await this._assistantConnector.sendBeforeClosing();
            } catch (e: unknown) {
              SyncLog.err(e);
              this._snackService.open({
                msg: T.F.SYNC.S.SYNC_BEFORE_CLOSE_FAILED,
                type: 'ERROR',
              });
              // Quit from the tray can leave the window hidden; the alert
              // blocks until dismissed, so it must be visible.
              this._uiHelperService.focusApp();
              // Inform user but always allow close - sync already failed
              alertDialog('Sync failed. The app will close.');
            }
          }
          // Whether or not a sync ran, wait until the time flushed above is
          // written, or the quit drops it. sync() returns at once without
          // waiting for anything when another cycle is already running.
          await this._writeFlushService.flushPendingWrites().catch((e: unknown) => {
            SyncLog.err(e);
          });
        } finally {
          this._isSyncBeforeQuitRunning = false;
          // Whatever happened, never leave the quit waiting on this id.
          this._execBeforeCloseService.setDone(SYNC_BEFORE_CLOSE_ID);
        }
      }),
    );
  }
  vectorClockPruningNotification$ = createEffect(
    () =>
      vectorClockPruned$.pipe(
        // Pruning fires on essentially every download-merge once a user has
        // accumulated >20 client IDs (see #8696). Show a calm breadcrumb at
        // most once per app session — enough to recognise it is happening,
        // without nagging. The durable record lives in the (WARN-level) log.
        take(1),
        tap(({ originalSize, maxSize }) => {
          this._snackService.open({
            msg: T.F.SYNC.S.VECTOR_CLOCK_LIMIT_REACHED,
            // CUSTOM (not WARNING): this is a benign, self-healing cleanup, not
            // an alert the user must act on. Neutral icon, auto-dismiss — long
            // enough to read the optional clear-for-good remedy (#9105).
            type: 'CUSTOM',
            ico: 'sync',
            translateParams: {
              originalSize,
              maxSize,
            },
            config: { duration: 8000 },
          });
        }),
      ),
    { dispatch: false },
  );

  // private _wasJustEnabled$: Observable<boolean> = of(false);
  private _wasJustEnabled$: Observable<boolean> =
    this._dataInitStateService.isAllDataLoadedInitially$.pipe(
      // NOTE: it is important that we don't use distinct until changed here
      switchMap(() => this._syncWrapperService.isEnabledAndReady$),
      pairwise(),
      map(([a, b]) => !a && !!b),
      filter((wasJustEnabled) => wasJustEnabled),
      shareReplay(),
    );

  /**
   * The dynamic background branch — interval, resume, visibility, idle/activity,
   * online-regained, and the trailing settle timer.
   *
   * Split out of {@link triggerSync$} and routed through the scheduler, which
   * defers a trigger that arrives while other sync work is running instead of
   * dropping it. Under the old shared `exhaustMap` these triggers were silently
   * discarded whenever a sync was already in flight, so the work they asked for
   * was lost until something else happened to trigger again.
   *
   * The gate is NOT checked here: the scheduler owns it, so a trigger arriving
   * before the initial sync completes marks dirty and drains afterwards rather
   * than being dropped or starting a shadow initial sync.
   */
  scheduleBackgroundSync$ = createEffect(
    () =>
      this._dataInitStateService.isAllDataLoadedInitially$.pipe(
        switchMap(() =>
          combineLatest([
            this._syncWrapperService.isEnabledAndReady$,
            this._syncWrapperService.syncInterval$,
            this._syncWrapperService.syncProviderId$,
          ]).pipe(
            switchMap(([isEnabledAndReady, syncInterval, providerId]) =>
              isEnabledAndReady && syncInterval
                ? this._syncTriggerService.getSyncTrigger$(
                    syncInterval,
                    providerId !== SyncProviderId.SuperSync,
                  )
                : EMPTY,
            ),
          ),
        ),
        // eslint-disable-next-line local-rules/no-user-content-in-logs -- grandfathered log baseline (2026-09), not yet triaged
        tap((x) => SyncLog.log('sync(effect) background trigger.....', x)),
        // Unchanged frequency limit. The scheduler collapses a burst into one
        // rerun anyway, but this keeps the pre-existing rate ceiling rather than
        // quietly raising it as a side effect of the split.
        throttleTime(2000, asyncScheduler, { leading: true, trailing: false }),
        // E2E tests set this flag after setup to prevent auto-sync from interfering
        // with controlled, sequential sync via the sync button click
        filter(() => !(globalThis as any).__SP_E2E_BLOCK_AUTO_SYNC),
        withLatestFrom(this._isOnline$),
        // Offline background triggers were already no-ops; requesting here would
        // only queue work that fails. I_IS_ONLINE re-triggers on reconnect.
        filter(([, isOnline]) => !!isOnline),
        tap(() => this._backgroundSyncScheduler.request()),
      ),
    { dispatch: false },
  );

  /**
   * A download pass stopped at its in-memory cap with ops left on the server
   * (#8763). The scheduler runs the follow-up once the current sync work
   * settles, so the backlog drains without waiting for an unrelated trigger.
   */
  continueRemoteBacklog$ = createEffect(
    () =>
      this._downloadService.remoteBacklogRemains$.pipe(
        tap(() => this._backgroundSyncScheduler.request()),
      ),
    { dispatch: false },
  );

  /**
   * The two directly-awaited gate-openers: initial sync and after-enable.
   *
   * These deliberately do NOT go through the scheduler. They own opening the
   * initial gate — the scheduler refuses to run until they have — and they are
   * the only sync callers here whose completion other code waits on.
   *
   * Both are one-shot, so the retained `exhaustMap` now only guards these two
   * against each other. Background triggers used to share it; their exclusion
   * against a running sync is now the scheduler's busy check plus
   * `SyncCycleGuard.tryBegin()`, which is the authority either way.
   */
  triggerSync$ = createEffect(
    () =>
      this._dataInitStateService.isAllDataLoadedInitially$.pipe(
        switchMap(() =>
          merge(
            // initial after starting app — wait for provider to actually be ready
            this._initialPwaUpdateCheckService.afterInitialUpdateCheck$.pipe(
              concatMap(() =>
                this._syncWrapperService.isEnabledAndReady$.pipe(
                  filter((v) => v),
                  first(),
                ),
              ),
              withLatestFrom(this._syncWrapperService.syncProviderId$),
              switchMap(([_, providerId]) => {
                // SuperSync can be delayed - data is already local, just needs upload/download
                // Other providers (Dropbox, WebDAV, LocalFile) need sync first to download data
                if (providerId === SyncProviderId.SuperSync) {
                  return of(SYNC_INITIAL_SYNC_TRIGGER).pipe(delay(INITIAL_SYNC_DELAY_MS));
                }
                return of(SYNC_INITIAL_SYNC_TRIGGER);
              }),
            ),

            // initial after enabling it
            this._wasJustEnabled$.pipe(
              take(1),
              map(() => 'SYNC_AFTER_ENABLE'),
            ),
          ),
        ),
        // eslint-disable-next-line local-rules/no-user-content-in-logs -- grandfathered log baseline (2026-09), not yet triaged
        tap((x) => SyncLog.log('sync(effect).....', x)),
        // Limit sync frequency to prevent rapid consecutive syncs (e.g., blur event right after initial sync)
        throttleTime(2000, asyncScheduler, { leading: true, trailing: false }),
        // E2E tests set this flag after setup to prevent auto-sync from interfering
        // with controlled, sequential sync via the sync button click
        filter(() => !(globalThis as any).__SP_E2E_BLOCK_AUTO_SYNC),
        withLatestFrom(this._isOnline$, this._syncWrapperService.syncCfg$),
        // don't run multiple after each other when dialog is open
        exhaustMap(([trigger, isOnline, cfg]) => {
          // "Only sync manually" skips both startup triggers (#4565). The
          // after-enable trigger also fires on every cold start, when
          // isEnabledAndReady$ flips false -> true.
          if (cfg.isManualSyncOnly) {
            this._syncTriggerService.setInitialSyncDone(true);
            return of(null);
          }
          if (!isOnline) {
            // this._snackService.open({msg: T.F.DROPBOX.S.OFFLINE, type: 'ERROR'});
            if (
              trigger === SYNC_INITIAL_SYNC_TRIGGER ||
              trigger === 'SYNC_AFTER_ENABLE'
            ) {
              this._syncTriggerService.setInitialSyncDone(true);
            }
            // we need to return something
            return of(null);
          }
          return this._syncWrapperService
            .sync()
            .then(() => {
              if (
                trigger === SYNC_INITIAL_SYNC_TRIGGER ||
                trigger === 'SYNC_AFTER_ENABLE'
              ) {
                this._syncTriggerService.setInitialSyncDone(true);
              }
            })
            .catch((err: unknown) => {
              this._syncTriggerService.setInitialSyncDone(true);
              this._snackService.open({
                msg: T.F.SYNC.S.UNKNOWN_ERROR,
                translateParams: {
                  err: getSyncErrorStr(err),
                },
                type: 'ERROR',
              });
            });
        }),
      ),
    { dispatch: false },
  );
}
