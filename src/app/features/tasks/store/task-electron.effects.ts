import { inject, Injectable } from '@angular/core';
import { createEffect, ofType } from '@ngrx/effects';
import { selectTaskSchedulingSnapshot } from './task.selectors';
import {
  selectTodayStr,
  selectStartOfNextDayDiffMs,
} from '../../../root-store/app-state/app-state.selectors';
import { createDueTaskBadgeIcon } from '../util/create-due-task-badge-icon';
import { DueTaskBadgeLocalSettingsService } from '../../config/due-task-badge-local-settings.service';
import { createDueTaskBadgeCount$ } from '../util/due-task-badge-count$';
import { IS_ELECTRON_TOKEN } from '../../../app.constants';
import { HydrationStateService } from '../../../op-log/apply/hydration-state.service';
import { SyncTriggerService } from '../../../imex/sync/sync-trigger.service';
import { setCurrentTask, unsetCurrentTask } from './task.actions';
import { createSelector, select, Store } from '@ngrx/store';
import {
  distinctUntilChanged,
  filter,
  map,
  skipWhile,
  startWith,
  take,
  tap,
  throttleTime,
  withLatestFrom,
} from 'rxjs/operators';
import {
  selectCurrentTask,
  selectCurrentTaskId,
  selectTaskEntities,
} from './task.selectors';
import { selectTodayTaskIds } from '../../work-context/store/work-context.selectors';
import { GlobalConfigService } from '../../config/global-config.service';
import {
  selectIsOsProgressBarOwnedBySession,
  selectIsOverlayShown,
  selectProgress,
  selectTimer,
} from '../../focus-mode/store/focus-mode.selectors';
import { TimeTrackingActions } from '../../time-tracking/store/time-tracking.actions';
import { FocusModeService } from '../../focus-mode/focus-mode.service';
import {
  adjustRemainingTime,
  cancelFocusSession,
  completeBreak,
  completeFocusSession,
  endFlowtimeSession,
  hideFocusOverlay,
  pauseFocusSession,
  restoreFocusSession,
  selectFocusTask,
  setFocusModeMode,
  setFocusSessionDuration,
  setOvertimeEnabled,
  showFocusOverlay,
  skipBreak,
  startBreak,
  startFocusSession,
  tick,
  unPauseFocusSession,
} from '../../focus-mode/store/focus-mode.actions';
import { IPC } from '../../../../../electron/shared-with-frontend/ipc-events.const';
import { TaskService } from '../task.service';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import { Task } from '../task.model';
import { DataInitStateService } from '../../../core/data-init/data-init-state.service';

const selectTrayFocusTimer = createSelector(
  selectTimer,
  selectIsOverlayShown,
  selectProgress,
  (timer, isOverlayShown, progress) => {
    const hasTimer = timer.purpose !== null;
    const isTimed = hasTimer && timer.duration > 0;
    return {
      isShown: isTimed || (hasTimer && isOverlayShown),
      progress: isTimed ? progress / 100 : undefined,
      isRunning: timer.isRunning,
    };
  },
);

type TrayTask = Pick<Task, 'id' | 'title' | 'timeEstimate' | 'timeSpent'>;

/** Undone Today tasks in Today's order, as the tray menu receives them. */
const selectTodayTrayTasks = createSelector(
  selectTodayTaskIds,
  selectTaskEntities,
  (ids, entities): TrayTask[] =>
    ids
      .map((id) => entities[id])
      .filter((t): t is Task => !!t && !t.isDone)
      .map(({ id, title, timeEstimate, timeSpent }) => ({
        id,
        title,
        timeEstimate,
        timeSpent,
      })),
);

const isSameTrayList = (a: TrayTask[], b: TrayTask[]): boolean =>
  a.length === b.length && a.every((t, i) => t.id === b[i].id && t.title === b[i].title);

// TODO send message to electron when current task changes here

@Injectable()
export class TaskElectronEffects {
  private _actions$ = inject(LOCAL_ACTIONS);
  private _store$ = inject<Store<any>>(Store);
  private _configService = inject(GlobalConfigService);
  private _focusModeService = inject(FocusModeService);
  private _taskService = inject(TaskService);
  private _hydrationState = inject(HydrationStateService);
  private _syncTrigger = inject(SyncTriggerService);
  private _isElectron = inject(IS_ELECTRON_TOKEN);
  private _dueTaskBadgeSettings = inject(DueTaskBadgeLocalSettingsService);
  private _dataInitState = inject(DataInitStateService);

  // -----------------------------------------------------------------------------------
  // NOTE: IS_ELECTRON checks not necessary, since we check before importing this module
  // -----------------------------------------------------------------------------------

  constructor() {
    /**
     * SYNC-SAFE: This IPC listener is safe during sync/hydration because:
     * - Read-only operation - only reads current state and sends to Electron
     * - No store mutations or action dispatches
     * - Responds to explicit IPC request, not store-change driven
     * - take(1) ensures single response per request
     */
    window.ea.on(IPC.REQUEST_CURRENT_TASK_FOR_TASK_WIDGET, () => {
      this._store$
        .pipe(
          select(selectCurrentTask),
          withLatestFrom(
            this._store$.pipe(select(selectTrayFocusTimer)),
            this._focusModeService.displayedSessionTime$,
          ),
          // Only take the first value and complete
          take(1),
        )
        .subscribe(([current, focusTimer, currentFocusSessionTime]) => {
          window.ea.updateCurrentTask(
            current,
            false, // isPomodoroEnabled - legacy, always false
            0, // currentPomodoroSessionTime - legacy, always 0
            focusTimer.isShown,
            currentFocusSessionTime,
            this._focusModeService.mode(),
            focusTimer.progress,
            focusTimer.isRunning,
          );
        });
    });

    window.ea.onSwitchTask((taskId) => {
      this._taskService.setCurrentId(taskId);
    });
  }

  syncTodayTasksToElectron$ = createEffect(
    () =>
      this._store$.pipe(
        select(selectTodayTrayTasks),
        // The tray lists titles only, so time changes need not resend the list.
        distinctUntilChanged(isSameTrayList),
        tap((tasks) => window.ea.updateTodayTasks(tasks)),
      ),
    { dispatch: false },
  );

  migrateDueTaskBadgeSetting$ = createEffect(
    () =>
      this._dataInitState.isAllDataLoadedInitially$.pipe(
        filter(Boolean),
        take(1),
        withLatestFrom(this._configService.misc$),
        tap(([, misc]) =>
          this._dueTaskBadgeSettings.migrateLegacySetting(misc.isShowDueTaskBadge),
        ),
      ),
    { dispatch: false },
  );

  syncDueTaskBadge$ = createEffect(
    () =>
      createDueTaskBadgeCount$(
        this._store$.select(selectTaskSchedulingSnapshot),
        this._store$.select(selectTodayStr),
        this._store$.select(selectStartOfNextDayDiffMs),
        this._dueTaskBadgeSettings.isEnabled$,
        // Re-evaluate the latest count when the window opens, even if the
        // last task emission was suppressed during hydration/remote apply.
        this._hydrationState.isInSyncWindow$,
        this._syncTrigger.initialSyncGateOpen$,
      ).pipe(
        // Opt-in: the overlay/Dock badge vanishes on quit, so never touch
        // the platform until the badge was first non-zero.
        skipWhile((count) => count === 0),
        tap((count) => {
          if (this._isElectron) {
            const iconDataUrl =
              count && !window.ea.isMacOS() && !window.ea.isLinux()
                ? createDueTaskBadgeIcon(count)
                : undefined;
            window.ea.setDueTaskBadge(count, iconDataUrl);
          }
        }),
      ),
    { dispatch: false },
  );

  taskChangeElectron$ = createEffect(
    () =>
      this._actions$.pipe(
        ofType(
          setCurrentTask,
          unsetCurrentTask,
          TimeTrackingActions.addTimeSpent,
          showFocusOverlay,
          hideFocusOverlay,
          startFocusSession,
          cancelFocusSession,
          pauseFocusSession,
          unPauseFocusSession,
          completeFocusSession,
          endFlowtimeSession,
          selectFocusTask,
          adjustRemainingTime,
          setFocusSessionDuration,
          setFocusModeMode,
          setOvertimeEnabled,
          restoreFocusSession,
          startBreak,
          skipBreak,
          completeBreak,
          // Keep tray time in sync during focus-mode breaks and focus sessions
          // without an active task (addTimeSpent is gated on currentTask.id).
          tick,
        ),
        // addTimeSpent and tick both fire every 1s during an active-task focus
        // session (same shared globalInterval source), so collapse them into a
        // single IPC/sec. Leading+trailing preserves immediate feedback for the
        // non-tick actions (setCurrentTask, startFocusSession, ...).
        throttleTime(500, undefined, { leading: true, trailing: true }),
        withLatestFrom(
          this._store$.pipe(select(selectCurrentTask)),
          this._store$.pipe(select(selectTrayFocusTimer)),
          this._focusModeService.displayedSessionTime$.pipe(startWith(0)),
        ),
        tap(([action, current, focusTimer, currentFocusSessionTime]) => {
          window.ea.updateCurrentTask(
            current,
            false, // isPomodoroEnabled - legacy, always false
            0, // currentPomodoroSessionTime - legacy, always 0
            focusTimer.isShown,
            currentFocusSessionTime,
            this._focusModeService.mode(),
            focusTimer.progress,
            focusTimer.isRunning,
          );
        }),
      ),
    { dispatch: false },
  );

  setTaskBarNoProgress$ = createEffect(
    () =>
      this._actions$.pipe(
        ofType(setCurrentTask),
        tap(({ id }) => {
          if (!id) {
            window.ea.setProgressBar({
              progress: -1,
              progressBarMode: 'none',
            });
          }
        }),
      ),
    { dispatch: false },
  );

  clearTaskBarOnTaskDone$ = createEffect(
    () =>
      this._actions$.pipe(
        ofType(TaskSharedActions.updateTask),
        tap(({ task }) => {
          if (task.changes.isDone) {
            window.ea.setProgressBar({
              progress: -1,
              progressBarMode: 'none',
            });
          }
        }),
      ),
    { dispatch: false },
  );

  setTaskBarProgress$ = createEffect(
    () =>
      this._actions$.pipe(
        ofType(TimeTrackingActions.addTimeSpent),
        // The bar shows the tracked task's progress; time added to any other
        // task (e.g. back-filled via the Local REST API) must not drive it.
        withLatestFrom(this._store$.select(selectCurrentTaskId)),
        filter(([{ task }, currentTaskId]) => task.id === currentTaskId),
        map(([action]) => action),
        // The OS taskbar progress bar moves imperceptibly per second; throttling
        // collapses 1 IPC/sec into ~1 IPC/3s. Leading+trailing keeps the first
        // tick after start instant and the final value at the end of a window.
        throttleTime(3000, undefined, { leading: true, trailing: true }),
        withLatestFrom(this._store$.select(selectIsOsProgressBarOwnedBySession)),
        // Stand down while a timed focus session owns the OS progress bar, so
        // that surface only ever has one writer. Gating on the focus overlay
        // being *shown* instead left both writers active whenever the overlay
        // was hidden, and the bar cycled between the two values every second
        // (#9944). Open-ended (Flowtime) sessions own nothing, so the task
        // progress below keeps the bar meaningful there.
        filter(([a, isOwnedByFocusSession]) => !isOwnedByFocusSession),
        tap(([{ task }]) => {
          // Zero is the model default. Dividing by it is Infinity, which the
          // progress IPC clamp turns into a full OS bar.
          const progress = task.timeEstimate > 0 ? task.timeSpent / task.timeEstimate : 0;
          window.ea.setProgressBar({
            progress,
            progressBarMode: 'normal',
          });
        }),
      ),
    { dispatch: false },
  );
}
