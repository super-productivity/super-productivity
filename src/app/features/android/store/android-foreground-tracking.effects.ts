import { inject, Injectable } from '@angular/core';
import { createEffect } from '@ngrx/effects';
import { Store } from '@ngrx/store';
import {
  concatMap,
  distinctUntilChanged,
  exhaustMap,
  filter,
  map,
  pairwise,
  startWith,
  take,
  tap,
  withLatestFrom,
} from 'rxjs/operators';
import { IS_ANDROID_WEB_VIEW } from '../../../util/is-android-web-view';
import { androidInterface } from '../android-interface';
import { TaskService } from '../../tasks/task.service';
import {
  selectCurrentTask,
  selectIsTaskDataLoaded,
} from '../../tasks/store/task.selectors';
import { DroidLog } from '../../../core/log';
import { Task } from '../../tasks/task.model';
import * as focusModeActions from '../../focus-mode/store/focus-mode.actions';
import {
  selectIsOvertimeEnabled,
  selectTimer,
} from '../../focus-mode/store/focus-mode.selectors';
import {
  creditResumeGap,
  getFocusAutoCompleteCapMs,
} from '../../focus-mode/resume-gap-credit';
import { combineLatest, firstValueFrom, merge, Subject } from 'rxjs';
import { ANDROID_BACKGROUND_TICK_CAP_MS } from '../../../app.constants';
import { HydrationStateService } from '../../../op-log/apply/hydration-state.service';
import { SnackService } from '../../../core/snack/snack.service';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { OperationWriteFlushService } from '../../../op-log/sync/operation-write-flush.service';
import { BackgroundExitSyncService } from '../../../imex/sync/background-exit-sync.service';
import { AssistantConnectorService } from '../../tasks/assistant-connector/assistant-connector.service';
import { CapacitorReminderService } from '../../../core/platform/capacitor-reminder.service';
import { AndroidNotificationActionService } from '../android-notification-action.service';
import { DataInitStateService } from '../../../core/data-init/data-init-state.service';
import { T } from '../../../t.const';

export type NativeTrackingData = {
  taskId: string;
  elapsedMs: number;
  // false after a deliberate force-stop (Android 14+): credit the time but
  // don't resume. Older native builds omit it and always resume (#7390).
  resume?: false;
};

type RecoveryRequest = {
  // Diagnostic label for issue #7390 field triage; kept narrow so callers
  // can't accidentally pass user-derived data into the log.
  source: 'cold-start' | 'resume';
};

/**
 * Parse the JSON string returned by `androidInterface.getTrackingElapsed()`.
 * Returns null for any falsy/`'null'` input or shape mismatch — the caller
 * treats null as "native is not tracking anything".
 *
 * Exported so unit tests can exercise it without instantiating the effect
 * (which is gated behind IS_ANDROID_WEB_VIEW).
 */
export const parseNativeTrackingData = (
  elapsedJson: string | null | undefined,
): NativeTrackingData | null => {
  if (!elapsedJson || elapsedJson === 'null') {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(elapsedJson);
  } catch (e) {
    DroidLog.err('Failed to parse native tracking data', e);
    return null;
  }

  // Log a length-only fingerprint instead of the raw payload — the native
  // contract today is shape-only (taskId/elapsedMs), but we don't want to
  // burn user content into the exportable log if that ever changes.
  if (!parsed || typeof parsed !== 'object') {
    DroidLog.warn('Native service returned non-object tracking data', {
      length: elapsedJson.length,
    });
    return null;
  }

  const { taskId, elapsedMs, resume } = parsed as Partial<NativeTrackingData>;
  if (
    typeof taskId !== 'string' ||
    typeof elapsedMs !== 'number' ||
    !Number.isFinite(elapsedMs)
  ) {
    DroidLog.warn('Native service returned invalid tracking data', {
      length: elapsedJson.length,
    });
    return null;
  }

  return resume === false ? { taskId, elapsedMs, resume } : { taskId, elapsedMs };
};

export type NativeRecoveryDeps = {
  syncElapsedTime: (taskId: string, nativeData: NativeTrackingData) => Promise<boolean>;
  setCurrentId: (taskId: string) => void;
  flushPendingOps: () => Promise<void>;
  stopTrackingService: () => void;
};

/**
 * Credits the native session to its task, then resumes it — or stops the
 * native service when the credit failed or native says not to resume.
 * Exported so unit tests can exercise it without instantiating the effect.
 */
export const recoverNativeTracking = async (
  nativeData: NativeTrackingData,
  deps: NativeRecoveryDeps,
): Promise<void> => {
  const didSync = await deps.syncElapsedTime(nativeData.taskId, nativeData);
  if (!didSync) {
    DroidLog.warn('Stopping stale native tracking service after failed recovery', {
      taskId: nativeData.taskId,
    });
    deps.stopTrackingService();
    return;
  }

  if (nativeData.resume === false) {
    // The user force-stopped the app: keep the credited time, leave tracking
    // stopped. Flush first: stopping clears the persisted native session, so
    // if the flush fails the session must still be there for the next recovery.
    DroidLog.log('Not resuming tracking after a user-requested stop', {
      taskId: nativeData.taskId,
    });
    await deps.flushPendingOps();
    deps.stopTrackingService();
    return;
  }

  // setCurrentId synchronously re-runs the syncTrackingToService$ tap.
  // The null → task transition there checks native data and calls
  // updateTrackingService instead of startTrackingService when native is
  // already tracking this task — so the native counter is preserved.
  deps.setCurrentId(nativeData.taskId);
  await deps.flushPendingOps();
};

/**
 * Whether a timeSpent change must be pushed to the native tracking notification.
 * While tracking, timeSpent grows by ~one tick (1s) at a time and the
 * notification's chronometer advances on its own — pushing every tick would
 * re-post the notification once per second (battery drain, #8243). Only jumps
 * (manual edits, remote sync merges, idle/recovery corrections) need to
 * propagate; those show up as a decrease or a step larger than any tick.
 * Accepted gap: a manual edit that ADDS <= 5s is indistinguishable from a tick
 * and stays suppressed — the notification (display-only; persistence happens
 * elsewhere) re-anchors on the next jump or task switch. The threshold is 5x
 * TRACKING_INTERVAL as headroom for janky/coalesced ticks; a sibling 5000 in
 * android-focus-mode.effects.ts has different semantics (abs), don't unify.
 *
 * Exported so unit tests can exercise it without instantiating the effect
 * (which is gated behind IS_ANDROID_WEB_VIEW).
 */
export const TIME_SPENT_JUMP_THRESHOLD_MS = 5000;
export const isTimeSpentJumpForNotification = (
  prevTimeSpent: number,
  currTimeSpent: number,
): boolean =>
  currTimeSpent < prevTimeSpent ||
  currTimeSpent - prevTimeSpent > TIME_SPENT_JUMP_THRESHOLD_MS;

export type AndroidResumeDeps = {
  store: Store;
  globalTracking: GlobalTrackingIntervalService;
  taskService: TaskService;
  syncElapsedTimeForTask: (taskId: string) => Promise<boolean>;
  getNativeTrackingData: () => NativeTrackingData | null;
  requestRecovery: () => void;
};

/**
 * Body of syncOnResume$, effect-independent so the spec can pin the
 * load-bearing ordering (see the effect comment): the gap credit must run
 * synchronously BEFORE syncElapsedTimeForTask samples the task, else the
 * native reconcile re-emits the same gap as a second syncTimeSpent op and
 * remote devices double-count it on op-log replay. For the current task the
 * native reconcile adds any over-cap remainder from the authoritative counter.
 */
export const handleAndroidResume = async (
  deps: AndroidResumeDeps,
  currentTask: Task | null,
  focusAutoCompleteCapMs: number | null = null,
): Promise<void> => {
  creditResumeGap(
    {
      globalTracking: deps.globalTracking,
      taskService: deps.taskService,
      tickFocus: () => deps.store.dispatch(focusModeActions.tick()),
    },
    ANDROID_BACKGROUND_TICK_CAP_MS,
    focusAutoCompleteCapMs,
  );
  if (currentTask) {
    await deps.syncElapsedTimeForTask(currentTask.id);
  } else {
    if (deps.getNativeTrackingData()) {
      deps.requestRecovery();
    }
  }
};

export type AndroidPauseDeps = {
  syncElapsedTimeForTask: (taskId: string) => Promise<boolean>;
  flushAccumulatedTimeSpent: () => void;
  flushPendingOperations: () => Promise<void>;
  pushPendingOps: () => Promise<void>;
};

/**
 * Persists tracked time, then pushes pending ops before the WebView freezes.
 * The push runs last so it includes the time-spent op, and runs even when a
 * flush step fails: ops persisted earlier are still worth sending.
 */
export const handleAndroidPause = async (
  deps: AndroidPauseDeps,
  currentTask: Task | null,
): Promise<void> => {
  try {
    if (currentTask) {
      await deps.syncElapsedTimeForTask(currentTask.id);
    }
    // dispatches syncTimeSpent
    deps.flushAccumulatedTimeSpent();
    await deps.flushPendingOperations();
  } finally {
    await deps.pushPendingOps();
  }
};

export type NativeElapsedSyncDeps = {
  getNativeTrackingData: () => NativeTrackingData | null;
  getTaskOnce: (taskId: string) => Promise<Task | undefined>;
  addTimeSpentAndSync: (task: Task, duration: number) => void;
  resetTrackingStart: () => void;
  updateTrackingService: (timeSpentMs: number) => void;
  showWarning: (msg: string) => void;
};

/**
 * Reconcile the native foreground-service counter into the task. Native
 * reports the task's absolute total, so only the difference to the task's
 * current timeSpent is credited: whether that total comes from the live
 * service or from the session it persisted across a process kill (#7390), and
 * however often this runs, the same time is credited exactly once.
 *
 * The difference is booked on the logical day of the reconcile
 * (`addTimeSpentAndSync` → `DateService.todayStr()`), not the day it was
 * tracked: a session recovered after midnight lands on the new day.
 *
 * Effect-independent so the spec exercises the production code.
 */
export const syncNativeElapsedTimeForTask = async (
  deps: NativeElapsedSyncDeps,
  taskId: string,
  nativeTrackingData?: NativeTrackingData,
  // Set where the task just stopped being the current one: if it is gone now,
  // it was deleted (here or by a synced op), not lost, so there is nothing to
  // credit and nothing to warn about.
  { isTaskDeletionExpected = false }: { isTaskDeletionExpected?: boolean } = {},
): Promise<boolean> => {
  const nativeData = nativeTrackingData ?? deps.getNativeTrackingData();
  // eslint-disable-next-line local-rules/no-user-content-in-logs -- grandfathered log baseline (2026-09), not yet triaged
  DroidLog.log('Syncing elapsed time for task', { taskId, nativeData });

  if (!nativeData) {
    DroidLog.warn('Native service has no tracking data', { taskId });
    return false;
  }

  try {
    // Only sync if native is tracking the same task
    if (nativeData.taskId !== taskId) {
      DroidLog.warn('Native tracking different task, skipping sync', {
        nativeTaskId: nativeData.taskId,
        expectedTaskId: taskId,
      });
      return false;
    }

    // Get the task to find its current timeSpent
    const task = await deps.getTaskOnce(taskId);
    if (!task && isTaskDeletionExpected) {
      DroidLog.log('Task was deleted, nothing to sync', { taskId });
      return false;
    }
    if (!task) {
      DroidLog.err('Task not found for sync - data may be corrupted', { taskId });
      deps.showWarning(T.F.ANDROID.TIME_RECOVERY_FAILED);
      return false;
    }

    const currentTimeSpent = task.timeSpent || 0;
    const duration = nativeData.elapsedMs - currentTimeSpent;

    DroidLog.log('Calculated sync duration', {
      taskId,
      nativeElapsed: nativeData.elapsedMs,
      // eslint-disable-next-line local-rules/no-user-content-in-logs -- grandfathered log baseline (2026-09), not yet triaged
      currentTimeSpent,
      duration,
    });

    // Handle negative duration (clock skew or service crash)
    // When native has less time than app, keep the app's value to prevent data loss.
    // This can happen if the native service crashed and restarted.
    if (duration < 0) {
      DroidLog.warn(
        'Native time less than app time - keeping app value to prevent data loss',
        {
          taskId,
          nativeElapsed: nativeData.elapsedMs,
          // eslint-disable-next-line local-rules/no-user-content-in-logs -- grandfathered log baseline (2026-09), not yet triaged
          currentTimeSpent,
          duration,
        },
      );
      // Don't update time - app has more accurate/higher value
      // Update native service to show correct time in notification
      deps.updateTrackingService(currentTimeSpent);
      // Reset tracking interval to prevent double-counting
      deps.resetTrackingStart();
      return true;
    }

    if (duration > 0) {
      deps.addTimeSpentAndSync(task, duration);
      // Reset the tracking interval to prevent double-counting
      // The native service has the authoritative time, so we reset the app's
      // interval timer to avoid adding the same time again from tick$
      deps.resetTrackingStart();
    }

    return true;
  } catch (e) {
    DroidLog.err('Failed to sync elapsed time', e);
    deps.showWarning(T.F.ANDROID.TIME_RECOVERY_FAILED);
    return false;
  }
};

@Injectable()
export class AndroidForegroundTrackingEffects {
  private _store = inject(Store);
  private _taskService = inject(TaskService);
  private _hydrationState = inject(HydrationStateService);
  private _snackService = inject(SnackService);
  private _reminderService = inject(CapacitorReminderService);
  private _globalTrackingIntervalService = inject(GlobalTrackingIntervalService);
  private _operationWriteFlush = inject(OperationWriteFlushService);
  private _backgroundExitSync = inject(BackgroundExitSyncService);
  private _assistantConnector = inject(AssistantConnectorService);
  private _notificationActions = inject(AndroidNotificationActionService);
  private _dataInitState = inject(DataInitStateService);

  // Recovery requests funnel through this Subject for the cold-start path.
  //   Producers: syncTrackingToService$ tap (cold-start), syncOnResume$ tap.
  //   Consumer:  processRecovery$ (with exhaustMap → coalescing).
  // exhaustMap intentionally drops concurrent requests while one is in-flight;
  // this is safe because the native counter is the source of truth and any
  // in-flight recovery will reconcile it. A dropped trigger represents at
  // most a few-hundred-ms staleness which self-heals on the next user action.
  private _recoveryRequest$ = new Subject<RecoveryRequest>();

  /**
   * Start/stop the native foreground service when the current task changes.
   * Also handles syncing time when switching tasks directly.
   * NOTE: When focus mode is active, we hide the tracking notification
   * to avoid showing two notifications (focus mode notification takes priority).
   */
  syncTrackingToService$ =
    IS_ANDROID_WEB_VIEW &&
    createEffect(
      () =>
        combineLatest([
          this._store.select(selectCurrentTask),
          this._store.select(selectTimer),
          this._store.select(selectIsTaskDataLoaded),
        ]).pipe(
          // PERF: Skip during hydration/sync to avoid unnecessary processing
          filter(
            ([, , isTaskDataLoaded]) =>
              isTaskDataLoaded && !this._hydrationState.isApplyingRemoteOps(),
          ),
          map(([currentTask, timer]) => ({
            currentTask,
            isFocusModeActive: timer.purpose !== null,
          })),
          distinctUntilChanged(
            (a, b) =>
              a.currentTask?.id === b.currentTask?.id &&
              a.isFocusModeActive === b.isFocusModeActive,
          ),
          startWith({ currentTask: null as Task | null, isFocusModeActive: false }),
          pairwise(),
          tap(([prev, curr]) => {
            const { currentTask, isFocusModeActive } = curr;
            const prevTask = prev.currentTask;
            const wasFocusModeActive = prev.isFocusModeActive;

            // If switching from one task to another (or stopping), sync the previous task's time first
            // Also sync when focus mode just started (to capture time tracked before focus mode)
            const focusModeJustStarted = isFocusModeActive && !wasFocusModeActive;
            if (prevTask && (!wasFocusModeActive || focusModeJustStarted)) {
              // Deleting the tracked task also unsets it as current, so the task
              // may be gone: a warning here would replace the delete's Undo snack.
              this._syncElapsedTimeForTask(prevTask.id, undefined, {
                isTaskDeletionExpected: true,
              });
            }

            // Don't show tracking notification when focus mode is active
            // (focus mode notification takes priority)
            if (isFocusModeActive) {
              DroidLog.log(
                'Focus mode active, stopping tracking service to avoid duplicate notification',
              );
              this._safeNativeCall(
                () => androidInterface.stopTrackingService?.(),
                'Failed to stop tracking service',
              );
              return;
            }

            if (currentTask) {
              // null → task transition can be either a fresh user start or
              // the post-recovery setCurrentId re-emission. If native is
              // already tracking the same task, just push the synced
              // timeSpent via update — calling startTrackingService here
              // would reset accumulatedMs and clobber the native counter
              // recovery just reconciled.
              if (!prevTask) {
                const nativeData = this._getNativeTrackingData();
                if (nativeData?.taskId === currentTask.id) {
                  DroidLog.log(
                    'Native already tracking this task; updating notification only',
                    { taskId: currentTask.id },
                  );
                  this._safeNativeCall(
                    () =>
                      androidInterface.updateTrackingService?.(
                        currentTask.timeSpent || 0,
                      ),
                    'Failed to update tracking service',
                  );
                  return;
                }
              }

              DroidLog.log('Starting tracking service', {
                taskId: currentTask.id,
                timeSpent: currentTask.timeSpent,
              });
              // The tracking notification is the user's first contact with
              // notifications on many fresh installs; without this nothing ever
              // requests POST_NOTIFICATIONS here and the notification is
              // silently suppressed (#9648). Not awaited — this tap is
              // synchronous and must not stall the service start — so the
              // notification posted below is lost when the grant arrives late,
              // and we re-post on grant.
              void this._reminderService
                .requestPermissionsInBackground()
                .then((isNewlyGranted) => {
                  if (isNewlyGranted) {
                    void this._repostTrackingNotificationAfterGrant();
                  }
                });
              this._safeNativeCall(
                () =>
                  androidInterface.startTrackingService?.(
                    currentTask.id,
                    currentTask.title,
                    currentTask.timeSpent || 0,
                  ),
                'Failed to start tracking notification',
                true,
              );
            } else {
              if (!prevTask) {
                const nativeData = this._getNativeTrackingData();
                if (nativeData) {
                  this._recoveryRequest$.next({ source: 'cold-start' });
                  return;
                }
              }

              DroidLog.log('Stopping tracking service');
              this._safeNativeCall(
                () => androidInterface.stopTrackingService?.(),
                'Failed to stop tracking service',
              );
            }
          }),
        ),
      { dispatch: false },
    );

  /**
   * Drains recovery requests with exhaustMap so concurrent triggers coalesce
   * onto a single in-flight recovery. The inner promise has its own catch so
   * a rejected recovery resolves the inner observable cleanly — exhaustMap
   * stays subscribed and ready for the next request.
   *
   * Startup marks tasks loaded as soon as the snapshot is in the store, before
   * the op-log tail after it replays. Recovery credits "native total minus task
   * time", so crediting against the snapshot would count the tail's tracked
   * time again once it replays. Requests therefore wait for the full hydration
   * (immediate after startup), then re-read the native counter so the wait
   * itself is credited too.
   *
   * A session that ended natively during the wait is not recovered: a
   * notification Pause/Done tap ends it and queues its own credit (#10683), so
   * recovering the stale request would credit that time twice and resume the
   * task the user paused.
   */
  processRecovery$ =
    IS_ANDROID_WEB_VIEW &&
    createEffect(
      () =>
        this._recoveryRequest$.pipe(
          exhaustMap(({ source }) =>
            this._dataInitState.isAllDataLoadedInitially$.pipe(
              take(1),
              concatMap(async () => {
                const nativeData = this._getNativeTrackingData();
                if (!nativeData) {
                  DroidLog.log('Native session ended before recovery', {
                    isColdStart: source === 'cold-start',
                  });
                  return;
                }
                await this._doRecover(nativeData, source).catch((e) => {
                  DroidLog.err('Recovery failed', e);
                });
              }),
            ),
          ),
        ),
      { dispatch: false },
    );

  /**
   * When the app resumes from background, first credit the backgrounded gap
   * to generic tick$ consumers (the 1s interval was paused, #8243), then sync
   * the current task's elapsed time from the native service.
   *
   * ORDER IS LOAD-BEARING: creditResumeGap must run synchronously
   * BEFORE _syncElapsedTimeForTask subscribes its task snapshot. That way the
   * native reconcile sees the already-credited timeSpent and computes only
   * the uncredited remainder (cap overflow / sub-second jitter). If the
   * reconcile sampled first — e.g. were the credit a separate onResume$
   * effect — both paths would emit a syncTimeSpent op for the SAME gap, and
   * remote devices would double-count it on op-log replay (ops apply
   * state-relative there, unlike the snapshot-based local reducer).
   * The focus-mode resume tick may complete a Pomodoro and unset the task, so
   * the task is credited only up to the session end before it (see
   * handleAndroidResume).
   * Notification actions tapped while backgrounded are applied FIRST, for the
   * same reason: a task paused from the notification must be credited only up
   * to the tap, not the whole gap (#10683). The samples below see the result.
   */
  syncOnResume$ =
    IS_ANDROID_WEB_VIEW &&
    createEffect(
      () =>
        androidInterface.onResume$.pipe(
          tap(() => void this._notificationActions.drain()),
          withLatestFrom(
            this._store.select(selectCurrentTask),
            this._store.select(selectIsTaskDataLoaded),
            this._store.select(selectTimer),
            this._store.select(selectIsOvertimeEnabled),
          ),
          // Also gates the focus tick: before data load the focus timer is still
          // idle (tick is a no-op) and the 1s interval catches up afterwards.
          filter(([, , isTaskDataLoaded]) => isTaskDataLoaded),
          tap(([, currentTask, , timer, isOvertimeEnabled]) =>
            handleAndroidResume(
              {
                store: this._store,
                globalTracking: this._globalTrackingIntervalService,
                taskService: this._taskService,
                syncElapsedTimeForTask: (taskId) => this._syncElapsedTimeForTask(taskId),
                getNativeTrackingData: () => this._getNativeTrackingData(),
                requestRecovery: () => this._recoveryRequest$.next({ source: 'resume' }),
              },
              currentTask,
              getFocusAutoCompleteCapMs(timer, isOvertimeEnabled),
            ),
          ),
        ),
      { dispatch: false },
    );

  /**
   * Apply tracking/focus notification actions (#10683) queued while the app
   * was not running (startup) or tapped while it is alive (drain signal).
   * Resume drains inside syncOnResume$, where the ordering matters.
   */
  drainNotificationActions$ =
    IS_ANDROID_WEB_VIEW &&
    createEffect(
      () =>
        merge(
          this._dataInitState.isAllDataLoadedInitially$.pipe(filter(Boolean)),
          androidInterface.onNotificationActionDrainRequest$,
        ).pipe(tap(() => void this._notificationActions.drain())),
      { dispatch: false },
    );

  /**
   * When the app goes to background, flush accumulated time to prevent data loss,
   * then push pending ops. This ensures all tracked time is persisted to IndexedDB
   * and reaches other devices before the OS freezes or terminates the app.
   */
  flushOnPause$ =
    IS_ANDROID_WEB_VIEW &&
    createEffect(
      () =>
        androidInterface.onPause$.pipe(
          withLatestFrom(this._store.select(selectCurrentTask)),
          tap(async ([, currentTask]) => {
            DroidLog.log('App going to background, flushing time tracking data');
            // Pushes here, not on a separate onPause$ subscriber, so the push
            // follows the time flush. Android's beforeExit grants no extra time.
            // Caught here: a rejection from an async tap is unhandled. The
            // push already ran (handleAndroidPause's finally).
            await handleAndroidPause(
              {
                syncElapsedTimeForTask: (taskId) => this._syncElapsedTimeForTask(taskId),
                flushAccumulatedTimeSpent: () =>
                  this._taskService.flushAccumulatedTimeSpent(),
                flushPendingOperations: () => this._flushPendingOperations(),
                pushPendingOps: () =>
                  this._backgroundExitSync
                    .flushAndPush()
                    .then(() => this._assistantConnector.sendBeforeClosing()),
              },
              currentTask,
            ).then(
              () => DroidLog.log('Time tracking data flushed successfully'),
              (e) => DroidLog.err('Pause flush failed', e),
            );
          }),
        ),
      { dispatch: false },
    );

  /**
   * Update the native service when timeSpent changes for the current task.
   * This handles the case where the user manually edits the time spent.
   */
  syncTimeSpentChanges$ =
    IS_ANDROID_WEB_VIEW &&
    createEffect(
      () =>
        combineLatest([
          this._store.select(selectCurrentTask),
          this._store.select(selectTimer),
        ]).pipe(
          // PERF: Skip during hydration/sync to avoid unnecessary processing
          filter(() => !this._hydrationState.isApplyingRemoteOps()),
          map(([currentTask, timer]) => ({
            taskId: currentTask?.id || null,
            timeSpent: currentTask?.timeSpent || 0,
            isFocusModeActive: timer.purpose !== null,
          })),
          // Only react when timeSpent changes for the same task
          distinctUntilChanged(
            (a, b) =>
              a.taskId === b.taskId &&
              a.timeSpent === b.timeSpent &&
              a.isFocusModeActive === b.isFocusModeActive,
          ),
          // Provide initial state so pairwise can emit on first actual change
          startWith({ taskId: null, timeSpent: 0, isFocusModeActive: false }),
          pairwise(),
          filter(([prev, curr]) => {
            // Only update if:
            // 1. Same task (not switching tasks - that's handled by syncTrackingToService$)
            // 2. Task exists
            // 3. Focus mode is not active (notification is hidden during focus mode)
            // 4. timeSpent jumped (per-tick increments are rendered by the
            //    notification chronometer natively — no push needed, #8243)
            return (
              prev.taskId === curr.taskId &&
              curr.taskId !== null &&
              !curr.isFocusModeActive &&
              isTimeSpentJumpForNotification(prev.timeSpent, curr.timeSpent)
            );
          }),
          tap(([, curr]) => {
            DroidLog.log('Time spent changed for current task, updating service', {
              taskId: curr.taskId,
              timeSpent: curr.timeSpent,
            });
            this._safeNativeCall(
              () => androidInterface.updateTrackingService?.(curr.timeSpent),
              'Failed to update tracking service',
            );
          }),
        ),
      { dispatch: false },
    );

  /**
   * Handle pause action from the notification.
   * Immediately saves to DB to prevent data loss if app is closed quickly.
   */
  handlePauseAction$ =
    IS_ANDROID_WEB_VIEW &&
    createEffect(
      () =>
        androidInterface.onPauseTracking$.pipe(
          withLatestFrom(this._store.select(selectCurrentTask)),
          filter(([, currentTask]) => !!currentTask),
          tap(async ([, currentTask]) => {
            DroidLog.log('Pause action from notification');
            // Sync elapsed time first and wait for completion
            await this._syncElapsedTimeForTask(currentTask!.id);
            this._taskService.pauseCurrent();
            // Flush pending operations to IndexedDB to prevent data loss
            await this._flushPendingOperations();
          }),
        ),
      { dispatch: false },
    );

  /**
   * Handle done action from the notification.
   * Immediately saves to DB to prevent data loss if app is closed quickly.
   */
  handleDoneAction$ =
    IS_ANDROID_WEB_VIEW &&
    createEffect(
      () =>
        androidInterface.onMarkTaskDone$.pipe(
          withLatestFrom(this._store.select(selectCurrentTask)),
          filter(([, currentTask]) => !!currentTask),
          tap(async ([, currentTask]) => {
            DroidLog.log('Done action from notification', { taskId: currentTask!.id });
            // Sync elapsed time and wait for completion
            await this._syncElapsedTimeForTask(currentTask!.id);
            this._taskService.setDone(currentTask!.id);
            this._taskService.pauseCurrent();
            // Flush pending operations to IndexedDB to prevent data loss
            await this._flushPendingOperations();
          }),
        ),
      { dispatch: false },
    );

  /**
   * Re-post the tracking notification after a late POST_NOTIFICATIONS grant.
   *
   * `startForeground()` already ran while the permission was denied, so Android
   * dropped that notification and does not replay it. Only ACTION_UPDATE
   * re-posts (TrackingForegroundService.updateNotification), and the regular
   * update path suppresses deltas under 5s (isTimeSpentJumpForNotification), so
   * a quick tap on Allow would otherwise leave the notification missing for the
   * whole session. Verified on an API 34 emulator (#9648).
   *
   * Reads the CURRENT timeSpent rather than the value captured at start:
   * updateTimeSpent() re-anchors startTimestamp/accumulatedMs, so pushing the
   * stale start value would rewind the native counter by the dialog duration.
   */
  private async _repostTrackingNotificationAfterGrant(): Promise<void> {
    const currentTask = await firstValueFrom(this._store.select(selectCurrentTask));
    if (!currentTask) {
      return;
    }
    DroidLog.log('Re-posting tracking notification after permission grant', {
      taskId: currentTask.id,
    });
    this._safeNativeCall(
      () => androidInterface.updateTrackingService?.(currentTask.timeSpent || 0),
      'Failed to re-post tracking notification after permission grant',
    );
  }

  private _safeNativeCall(fn: () => void, errorMsg: string, showSnackbar = false): void {
    try {
      fn();
    } catch (e) {
      DroidLog.err(errorMsg, e);
      if (showSnackbar) {
        this._snackService.open({ msg: errorMsg, type: 'ERROR' });
      }
    }
  }

  private _getNativeTrackingData(): NativeTrackingData | null {
    return parseNativeTrackingData(androidInterface.getTrackingElapsed?.());
  }

  /**
   * Recovery pipeline body. Must only be invoked via `_recoveryRequest$.next`
   * — calling directly bypasses the exhaustMap coalescing in processRecovery$
   * and would re-introduce the concurrent-recovery race.
   */
  private async _doRecover(
    nativeData: NativeTrackingData,
    source: RecoveryRequest['source'],
  ): Promise<void> {
    // Issue #7390 diagnostic: `source` distinguishes the cold-start path
    // (combineLatest fires before onResume) from the resume path. Used to
    // triage future re-reports — keep this log.
    DroidLog.log('Recovering active tracking from native service', {
      // eslint-disable-next-line local-rules/no-user-content-in-logs -- grandfathered log baseline (2026-09), not yet triaged
      source,
      // eslint-disable-next-line local-rules/no-user-content-in-logs -- grandfathered log baseline (2026-09), not yet triaged
      ...nativeData,
    });

    await recoverNativeTracking(nativeData, {
      syncElapsedTime: (taskId, data) => this._syncElapsedTimeForTask(taskId, data),
      setCurrentId: (taskId) => this._taskService.setCurrentId(taskId),
      flushPendingOps: () => this._flushPendingOperations(),
      stopTrackingService: () =>
        this._safeNativeCall(
          () => androidInterface.stopTrackingService?.(),
          'Failed to stop native tracking service',
        ),
    });
  }

  /**
   * Force immediate flush of pending operations to IndexedDB.
   * This ensures all dispatched NgRx actions are persisted to the operation log
   * before the app can be closed (e.g., after notification button clicks).
   * CRITICAL: Must be awaited to prevent data loss if app closes quickly.
   */
  private async _flushPendingOperations(): Promise<void> {
    try {
      DroidLog.log('Starting immediate flush of pending operations');
      await this._operationWriteFlush.flushPendingWrites();
      DroidLog.log('Successfully flushed pending operations');
    } catch (e) {
      DroidLog.err('Failed to flush pending operations', e);
      this._snackService.open({
        msg: T.F.ANDROID.TIME_SAVE_FAILED,
        type: 'ERROR',
      });
      throw e;
    }
  }

  /**
   * Sync elapsed time from native service to the task.
   * Only syncs if the native service is tracking the specified task.
   */
  private _syncElapsedTimeForTask(
    taskId: string,
    nativeTrackingData?: NativeTrackingData,
    opts?: { isTaskDeletionExpected?: boolean },
  ): Promise<boolean> {
    return syncNativeElapsedTimeForTask(
      {
        getNativeTrackingData: () => this._getNativeTrackingData(),
        getTaskOnce: (id) => firstValueFrom(this._taskService.getByIdOnce$(id)),
        addTimeSpentAndSync: (task, duration) =>
          this._taskService.addTimeSpentAndSync(task, duration),
        resetTrackingStart: () =>
          this._globalTrackingIntervalService.resetTrackingStart(),
        updateTrackingService: (timeSpentMs) =>
          this._safeNativeCall(
            () => androidInterface.updateTrackingService?.(timeSpentMs),
            'Failed to update tracking service after negative duration',
          ),
        showWarning: (msg) => this._snackService.open({ msg, type: 'WARNING' }),
      },
      taskId,
      nativeTrackingData,
      opts,
    );
  }
}
