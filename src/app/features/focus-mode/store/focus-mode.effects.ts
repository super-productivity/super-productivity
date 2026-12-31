import { inject, Injectable } from '@angular/core';
import { createEffect, ofType } from '@ngrx/effects';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import { Action, Store } from '@ngrx/store';
import { combineLatest, EMPTY, of } from 'rxjs';
import { skipWhileApplyingRemoteOps } from '../../../util/skip-during-sync.operator';
import {
  distinctUntilChanged,
  filter,
  map,
  pairwise,
  startWith,
  switchMap,
  take,
  tap,
  throttleTime,
  withLatestFrom,
} from 'rxjs/operators';
import * as actions from './focus-mode.actions';
import * as selectors from './focus-mode.selectors';
import { FocusModeStrategyFactory } from '../focus-mode-strategies';
import { GlobalConfigService } from '../../config/global-config.service';
import { TaskService } from '../../tasks/task.service';
import { playSound } from '../../../util/play-sound';
import {
  setWhiteNoiseVolume,
  startWhiteNoise,
  stopWhiteNoise,
} from '../../../util/white-noise';
import { startLoopingAlarm, stopLoopingAlarm } from '../../../util/looping-alarm';
import { FocusModeLocalSettingsService } from '../../config/focus-mode-local-settings.service';
import { UiHelperService } from '../../ui-helper/ui-helper.service';
import { IS_ELECTRON, IS_ELECTRON_TOKEN } from '../../../app.constants';
import { setCurrentTask, unsetCurrentTask } from '../../tasks/store/task.actions';
import {
  selectLastCurrentTask,
  selectTaskById,
  selectTaskEntities,
} from '../../tasks/store/task.selectors';
import { openIdleDialog } from '../../idle/store/idle.actions';
import { LS } from '../../../core/persistence/storage-keys.const';
import {
  selectFocusModeConfig,
  selectSoundConfig,
  selectIsFocusModeEnabled,
  selectPomodoroConfig,
} from '../../config/store/global-config.reducer';
import { updateGlobalConfigSection } from '../../config/store/global-config.actions';
import {
  FocusModeMode,
  FocusScreen,
  getBreakCycle,
  getFocusModeSoundVolume,
} from '../focus-mode.model';
import { MetricService } from '../../metric/metric.service';
import { FocusModeStorageService } from '../focus-mode-storage.service';
import { TakeABreakService } from '../../take-a-break/take-a-break.service';
import { NotifyService } from '../../../core/notify/notify.service';
import { msToString } from '../../../ui/duration/ms-to-string.pipe';
import { T } from '../../../t.const';
import { IS_ANDROID_WEB_VIEW_TOKEN } from '../../../util/is-android-web-view';
import { CapacitorPlatformService } from '../../../core/platform/capacitor-platform.service';
import { BannerService } from '../../../core/banner/banner.service';
import { BannerId } from '../../../core/banner/banner.model';

const SESSION_DONE_SOUND = 'positive.mp3';
const TICK_SOUND = 'tick.mp3';

@Injectable()
export class FocusModeEffects {
  private actions$ = inject(LOCAL_ACTIONS);
  private store = inject(Store);
  private _isElectron = inject(IS_ELECTRON_TOKEN);
  private strategyFactory = inject(FocusModeStrategyFactory);
  private globalConfigService = inject(GlobalConfigService);
  private taskService = inject(TaskService);
  private metricService = inject(MetricService);
  private storageService = inject(FocusModeStorageService);
  private takeABreakService = inject(TakeABreakService);
  private notifyService = inject(NotifyService);
  private bannerService = inject(BannerService);
  private isAndroidWebView = inject(IS_ANDROID_WEB_VIEW_TOKEN);
  private isIosNative = inject(CapacitorPlatformService).isIOS();
  private focusModeLocalSettingsService = inject(FocusModeLocalSettingsService);
  private _uiHelperService = inject(UiHelperService);
  private _breakEndAlarm: Promise<number> | null = null;

  // Sync: When tracking starts → resume/skip-break or auto-spawn a new session.
  //
  // Sync (always): if a session/break is in progress, keep it in lockstep with
  // tracking — resume paused work, skip a stale break, etc.
  //
  // Auto-spawn (opt-in via `autoStartFocusOnPlay`): if no session is active and
  // the user has opted in, start a new session quietly. The overlay is NOT
  // dispatched — surface comes from the existing banner / future indicator.
  // Inside the overlay we still respect `isShowPreparation` so #7384's
  // rocket-prep flow keeps working for users who opted into the prep screen.
  syncTrackingStartToSession$ = createEffect(() =>
    this.taskService.currentTaskId$.pipe(
      skipWhileApplyingRemoteOps(),
      // currentTaskId$ is local UI state (not synced), so distinctUntilChanged is sufficient
      distinctUntilChanged(),
      filter((taskId) => !!taskId),
      withLatestFrom(
        this.store.select(selectFocusModeConfig),
        this.store.select(selectIsFocusModeEnabled),
      ),
      filter(([_taskId, _cfg, isFocusModeEnabled]) => isFocusModeEnabled),
      withLatestFrom(
        this.store.select(selectors.selectTimer),
        this.store.select(selectors.selectMode),
        this.store.select(selectors.selectCurrentScreen),
        this.store.select(selectors.selectIsOverlayShown),
        // Bug #5995 Fix: Get the LATEST value of isResumingBreak here
        // to avoid using stale value from outer closure
        this.store.select(selectors.selectIsResumingBreak),
      ),
      switchMap(
        ([
          [_taskId, cfg],
          timer,
          mode,
          currentScreen,
          isOverlayShown,
          isResumingBreak,
        ]) => {
          // If session is paused (purpose is 'work' but not running), resume it
          if (timer.purpose === 'work' && !timer.isRunning) {
            return of(actions.unPauseFocusSession());
          }
          // If break is active, handle based on state and cause
          // Bug #5995 Fix: Don't skip breaks that were just resumed
          if (timer.purpose === 'break') {
            // Check store flag to distinguish between break resume and manual tracking start
            if (isResumingBreak) {
              // Clear flag after processing to prevent false positives
              // Don't skip the break - just clear the flag
              return of(actions.clearResumingBreakFlag());
            }
            // User manually started tracking during break
            // Skip the break to sync with tracking (bug #5875 fix)
            // Bug #6726 fix: Don't pass pausedTaskId — the user already chose a new task
            return of(actions.skipBreak({ pausedTaskId: undefined }));
          }
          // No session active: auto-spawn only when the user opted in.
          if (timer.purpose === null && currentScreen === FocusScreen.Main) {
            if (!cfg?.autoStartFocusOnPlay) {
              return EMPTY;
            }
            // Bug #7384: respect isShowPreparation only inside the overlay
            // (preparation screen is overlay-bound). When the user opted into the
            // prep screen, let the manual Start click drive it; the quiet
            // auto-spawn path (no overlay) has no rocket and bypasses the gate.
            if (isOverlayShown && cfg?.isShowPreparation) {
              return EMPTY;
            }
            const strategy = this.strategyFactory.getStrategy(mode);
            const duration = strategy.initialSessionDuration;
            return of(
              actions.startFocusSession({
                duration,
              }),
            );
          }
          return EMPTY;
        },
      ),
    ),
  );

  // Sync: When tracking stops → pause focus session (both work and break)
  // Uses pairwise to capture the previous task ID before it's lost
  // Only triggers when focus mode feature is enabled
  // Bug #5954 fix: Also pause breaks when tracking stops
  syncTrackingStopToSession$ = createEffect(() =>
    this.taskService.currentTaskId$.pipe(
      // CRITICAL: Prevent cascading dispatches during sync that cause app freeze.
      // Without this, rapid currentTaskId changes from remote ops trigger pairwise()
      // which dispatches pauseFocusSession repeatedly, overwhelming the store.
      skipWhileApplyingRemoteOps(),
      pairwise(),
      withLatestFrom(
        this.store.select(selectors.selectTimer),
        this.store.select(selectIsFocusModeEnabled),
        this.store.select(selectFocusModeConfig),
      ),
      filter(
        ([[prevTaskId, currTaskId], timer, isFocusModeEnabled, config]) =>
          isFocusModeEnabled &&
          (timer.purpose === 'work' ||
            (timer.purpose === 'break' && !config?.isPauseTrackingDuringBreak)) &&
          timer.isRunning &&
          !!prevTaskId &&
          !currTaskId, // Was tracking (prevTaskId exists) and now stopped (currTaskId is null)
      ),
      map(([[prevTaskId]]) => actions.pauseFocusSession({ pausedTaskId: prevTaskId })),
    ),
  );

  // Sync: When focus session pauses → stop tracking
  // Skip when currentTaskId is already null (pause originated from tracking stop,
  // which already cleared it); redundant dispatch would clobber lastCurrentTaskId.
  syncSessionPauseToTracking$ = createEffect(() =>
    this.actions$.pipe(
      ofType(actions.pauseFocusSession),
      withLatestFrom(
        this.store.select(selectors.selectTimer),
        this.taskService.currentTaskId$,
      ),
      filter(
        ([action, timer, currentTaskId]) =>
          (timer.purpose === 'work' || timer.purpose === 'break') &&
          !!action.pausedTaskId &&
          !!currentTaskId,
      ),
      map(() => unsetCurrentTask()),
    ),
  );

  // Sync: When focus session resumes → start tracking
  // Checks that the paused task still exists before resuming tracking
  syncSessionResumeToTracking$ = createEffect(() =>
    this.actions$.pipe(
      ofType(actions.unPauseFocusSession),
      withLatestFrom(
        this.store.select(selectFocusModeConfig),
        this.store.select(selectors.selectTimer),
        this.store.select(selectors.selectPausedTaskId),
        this.taskService.currentTaskId$,
      ),
      switchMap(([_action, cfg, timer, pausedTaskId, currentTaskId]) => {
        if (timer.purpose !== 'work' && timer.purpose !== 'break') {
          return EMPTY;
        }
        // Bug #6534 Fix: Clear _isResumingBreak flag when not resuming tracking during break.
        // Without this, the flag stays stale and causes syncTrackingStartToSession$
        // to treat the next manual tracking start as a break resume.
        if (timer.purpose === 'break' && cfg?.isPauseTrackingDuringBreak) {
          return of(actions.clearResumingBreakFlag());
        }
        if (currentTaskId || !pausedTaskId) {
          return EMPTY;
        }
        return this.store.select(selectTaskById, { id: pausedTaskId }).pipe(
          take(1),
          switchMap((task) => {
            if (!task) return EMPTY;
            if (!task.isDone) return of(setCurrentTask({ id: pausedTaskId }));
            // Resume already restarted the timer; completed work needs task selection.
            return timer.purpose === 'work'
              ? of(actions.selectFocusTask(), actions.showFocusOverlay())
              : EMPTY;
          }),
        );
      }),
    ),
  );

  // Sync: When focus session starts → start or switch tracking
  // An explicitly selected task takes precedence over existing and resumable tasks.
  // Checks that the paused task still exists before starting tracking
  // Bug #5954 fix: Falls back to lastCurrentTask if no pausedTaskId (e.g., after app restart)
  // Bug #5954 fix: Shows focus overlay if no valid (undone) task is available
  syncSessionStartToTracking$ = createEffect(() =>
    this.actions$.pipe(
      ofType(actions.startFocusSession),
      withLatestFrom(
        this.store.select(selectors.selectPausedTaskId),
        this.taskService.currentTaskId$,
        this.store.select(selectLastCurrentTask),
      ),
      filter(([action, pausedTaskId, currentTaskId, lastCurrentTask]) =>
        action.taskId
          ? action.taskId !== currentTaskId
          : !currentTaskId && (!!pausedTaskId || !!lastCurrentTask),
      ),
      switchMap(([action, pausedTaskId, _currentTaskId, lastCurrentTask]) => {
        // Prefer an explicit selection, then pausedTaskId, then lastCurrentTask.
        const taskIdToResume = action.taskId || pausedTaskId || lastCurrentTask?.id;
        if (!taskIdToResume) return EMPTY;

        return this.store.select(selectTaskById, { id: taskIdToResume }).pipe(
          take(1),
          switchMap((task) =>
            task && !task.isDone
              ? of(setCurrentTask({ id: taskIdToResume }))
              : action.taskId
                ? of(actions.selectFocusTask())
                : of(actions.selectFocusTask(), actions.showFocusOverlay()),
          ),
        );
      }),
    ),
  );

  // Detect when work session timer completes and dispatch completeFocusSession
  // Only triggers when timer STOPS (isRunning becomes false) with elapsed >= duration
  // Guard: skip auto-completion when overtime is enabled (user pausing during overtime
  // should not trigger session completion)
  detectSessionCompletion$ = createEffect(() =>
    this.store.select(selectors.selectTimer).pipe(
      skipWhileApplyingRemoteOps(),
      withLatestFrom(
        this.store.select(selectors.selectMode),
        this.store.select(selectors.selectIsOvertimeEnabled),
      ),
      // Only consider emissions where timer just stopped running
      distinctUntilChanged(
        ([prevTimer], [currTimer]) => prevTimer.isRunning === currTimer.isRunning,
      ),
      filter(
        ([timer, mode, _isOvertimeEnabled]) =>
          timer.purpose === 'work' &&
          !timer.isRunning &&
          timer.elapsed >= timer.duration &&
          mode !== FocusModeMode.Flowtime &&
          !_isOvertimeEnabled,
      ),
      // Raise here, not in notifyOnSessionComplete$: completeFocusSession is
      // also dispatched by user actions (manual complete, Flowtime end, idle
      // dialog), where the window is already in front (#11094).
      tap(() => this._raiseWindowIfEnabled()),
      map(() => actions.completeFocusSession({ isManual: false })),
    ),
  );

  // Detect when break timer completes and show notification (no auto-complete)
  detectBreakTimeUp$ = createEffect(
    () =>
      this.store.select(selectors.selectTimer).pipe(
        skipWhileApplyingRemoteOps(),
        filter((timer) => selectors.selectIsBreakTimeUp.projector(timer)),
        distinctUntilChanged(
          (prev, curr) =>
            prev.elapsed === curr.elapsed && prev.startedAt === curr.startedAt,
        ),
        tap(() => {
          // When the looping break-end alarm is enabled it owns the break-end
          // sound (breakEndAlarmSound$); skip the one-shot here so they don't
          // double up. The window flash still fires.
          this._notifyUser(false, this._isLoopBreakEndAlarmOn());
          this._raiseWindowIfEnabled();
        }),
      ),
    { dispatch: false },
  );

  // Loop the break-end sound until the break is dismissed, when the user has
  // opted in (per-device setting — see FocusModeLocalSettingsService / #8593).
  // Mirrors whiteNoiseSound$: a single selector-based effect owns the loop
  // lifecycle, so any leave-break transition (completeBreak / skipBreak /
  // starting the next session — all of which flip timer.purpose away from
  // 'break' or set it running again) naturally stops the loop via
  // distinctUntilChanged. A hard safety ceiling inside startLoopingAlarm()
  // stops it regardless if the user truly walked away.
  breakEndAlarmSound$ = createEffect(
    () =>
      this.store.select(selectors.selectTimer).pipe(
        skipWhileApplyingRemoteOps(),
        map(
          (timer) =>
            selectors.selectIsBreakTimeUp.projector(timer) &&
            this._isLoopBreakEndAlarmOn(),
        ),
        distinctUntilChanged(),
        tap((shouldAlarm) => {
          if (shouldAlarm) {
            const soundVolume = this.globalConfigService.sound()?.volume || 0;
            this._breakEndAlarm = startLoopingAlarm(SESSION_DONE_SOUND, soundVolume);
          } else {
            this._breakEndAlarm?.then(stopLoopingAlarm);
            this._breakEndAlarm = null;
          }
        }),
      ),
    { dispatch: false },
  );

  // Session completion effects - split into separate concerns for better maintainability

  // Effect 1: Increment cycle for Pomodoro mode
  incrementCycleOnSessionComplete$ = createEffect(() =>
    this.actions$.pipe(
      ofType(actions.completeFocusSession),
      withLatestFrom(this.store.select(selectors.selectMode)),
      filter(([_, mode]) => mode === FocusModeMode.Pomodoro),
      map(() => actions.incrementCycle()),
    ),
  );

  // Effect 2: Stop tracking on session end when no break auto-starts
  // Bug #5875 fix: Stop tracking on manual session end
  // Bug #5954 fix: Only stop tracking if isPauseTrackingDuringBreak is enabled
  // Bug #5996 fix: Also stop tracking on automatic completion for modes without auto-break
  // Bug #5737 fix: Store pausedTaskId before unsetting to avoid race condition
  stopTrackingOnSessionEnd$ = createEffect(() =>
    this.actions$.pipe(
      ofType(actions.completeFocusSession),
      withLatestFrom(
        this.store.select(selectFocusModeConfig),
        this.store.select(selectors.selectMode),
        this.taskService.currentTaskId$,
      ),
      filter(([action, config, mode, taskId]) => {
        if (!config?.isPauseTrackingDuringBreak) {
          return false;
        }
        if (!taskId) {
          return false;
        }
        // For manual completion, always stop tracking
        if (action.isManual) {
          return true;
        }
        // Bug #6510 fix: For automatic completion, only stop tracking if no break will start.
        // When a break will start, tracking pause is deferred to break-start (autoStartBreakOnSessionComplete$).
        const strategy = this.strategyFactory.getStrategy(mode);
        const breakWillStart = strategy.shouldStartBreakAfterSession;
        return !breakWillStart;
      }),
      // Bug #5737 fix: Store pausedTaskId before unsetting current task
      // This ensures the task can be resumed after break even with manual "End Session"
      switchMap(([_action, _config, _mode, taskId]) =>
        of(actions.setPausedTaskId({ pausedTaskId: taskId }), unsetCurrentTask()),
      ),
    ),
  );

  // Effect 3: Auto-start break after session completion
  // Bug #6044 fix: Listen to incrementCycle instead of completeFocusSession to eliminate race condition
  // This ensures the cycle value is already incremented when we calculate break type
  autoStartBreakOnSessionComplete$ = createEffect(() =>
    this.actions$.pipe(
      ofType(actions.incrementCycle),
      withLatestFrom(
        this.store.select(selectors.selectMode),
        this.store.select(selectors.selectCurrentCycle),
        this.store.select(selectFocusModeConfig),
        this.taskService.currentTaskId$,
      ),
      filter(([_, mode, __, config]) => {
        // Only for Pomodoro mode (since only Pomodoro increments cycles)
        if (mode !== FocusModeMode.Pomodoro) return false;
        const strategy = this.strategyFactory.getStrategy(mode);
        return strategy.shouldStartBreakAfterSession;
      }),
      switchMap(([_, mode, cycle, config, currentTaskId]) => {
        const strategy = this.strategyFactory.getStrategy(mode);
        // Cycle Adjustment needed, Cycle is 1 too high after incrementCycle
        // we want to get the last session's cycle
        const breakInfo = strategy.getBreakDuration(getBreakCycle(cycle));
        const shouldPauseTracking = config?.isPauseTrackingDuringBreak && currentTaskId;
        const actionsArr: Action[] = [];

        // Pause tracking during break if configured
        if (shouldPauseTracking) {
          actionsArr.push(unsetCurrentTask());
        }

        // Start break with appropriate duration
        if (breakInfo) {
          actionsArr.push(
            actions.startBreak({
              duration: breakInfo.duration,
              isLongBreak: breakInfo.isLong,
              pausedTaskId: shouldPauseTracking ? currentTaskId : undefined,
            }),
          );
        } else {
          // Fallback if no break info
          actionsArr.push(
            actions.startBreak({
              pausedTaskId: shouldPauseTracking ? currentTaskId : undefined,
            }),
          );
        }

        return of(...actionsArr);
      }),
    ),
  );

  // Effect 3b: Auto-start the Flowtime break when the user explicitly ends their
  // session. Triggers on endFlowtimeSession — NOT pauseFocusSession (which is
  // fired by sync-stop, idle, and the regular pause button).
  //
  // Mirrors autoStartBreakOnSessionComplete$ (Pomodoro). The action ORDER matters:
  // completeFocusSession (isManual:FALSE) → [unsetCurrentTask] → startBreak.
  //  - isManual:false keeps stopTrackingOnSessionEnd$ out of it (it defers the
  //    tracking-pause to break-start). If we used isManual:true, that effect would
  //    enqueue its own unsetCurrentTask AFTER startBreak, and syncTrackingStopToSession$
  //    would then pause the just-started break.
  //  - We unset the task HERE, explicitly before startBreak, so the tracking-stop is
  //    seen while the timer is still idle (syncTrackingStopToSession$ only pauses a
  //    RUNNING timer), not after the break is running.
  // completeFocusSession also logs the session (logFocusSession$). When no break is
  // due we complete with isManual:true (stops tracking) and show the SessionDone screen.
  autoStartFlowtimeBreakOnSessionEnd$ = createEffect(() =>
    this.actions$.pipe(
      ofType(actions.endFlowtimeSession),
      withLatestFrom(
        this.store.select(selectors.selectMode),
        this.store.select(selectors.selectTimer),
        this.store.select(selectFocusModeConfig),
        this.taskService.currentTaskId$,
      ),
      filter(([_action, mode, timer]) => {
        if (mode !== FocusModeMode.Flowtime) return false;
        if (timer.purpose !== 'work') return false;
        return true;
      }),
      switchMap(([action, mode, timer, config, currentTaskId]) => {
        const strategy = this.strategyFactory.getStrategy(mode);
        const breakInfo = strategy.getBreakDuration(timer.elapsed);

        if (!strategy.shouldStartBreakAfterSession || !breakInfo) {
          return [actions.completeFocusSession({ isManual: true })];
        }

        const pausedTaskId = action.pausedTaskId ?? currentTaskId;
        const shouldPauseTracking =
          !!config?.isPauseTrackingDuringBreak && !!pausedTaskId;
        const actionsArr: Action[] = [actions.completeFocusSession({ isManual: false })];
        if (shouldPauseTracking) {
          actionsArr.push(unsetCurrentTask());
        }
        actionsArr.push(
          actions.startBreak({
            duration: breakInfo.duration,
            isLongBreak: breakInfo.isLong,
            pausedTaskId: shouldPauseTracking ? pausedTaskId : undefined,
          }),
        );
        return actionsArr;
      }),
    ),
  );

  // Effect 4: Notification side effect (non-dispatching)
  notifyOnSessionComplete$ = createEffect(
    () =>
      this.actions$.pipe(
        ofType(actions.completeFocusSession),
        tap(() => this._notifyUser()),
      ),
    { dispatch: false },
  );

  // Effect 4b: Don't let a Countdown session end silently. Countdown is the only
  // mode that auto-stops with no follow-up: Pomodoro transitions straight into a
  // break (its own surfaced screen) and Flowtime only ever stops on an explicit
  // user action — neither is a silent stop. Manual end (isManual) is excluded.
  //
  // The reducer already routes completeFocusSession to the SessionDone screen, so
  // if the overlay is open the user sees it. We only intervene when the overlay
  // is hidden (user working elsewhere): rather than seize the whole screen, we
  // surface a non-modal banner that points back to the SessionDone screen and
  // self-dismisses once the overlay opens. We also raise an OS notification, but
  // only when it adds something — skipped while the app is focused (the surfaced
  // banner/overlay + desktop window flash are alert enough, and it would fire
  // spuriously on idle-resume) and on Android, where the native foreground
  // service already posts its own completion notification (see
  // FocusModeForegroundService.onTimerComplete), so this would duplicate. iOS
  // is skipped for the same reason: FocusModeIosNotificationEffects schedules
  // the completion notification up front, and this effect only runs once the
  // app is open again.
  surfaceSessionDoneOnCompletion$ = createEffect(
    () =>
      this.actions$.pipe(
        ofType(actions.completeFocusSession),
        withLatestFrom(
          this.store.select(selectors.selectMode),
          this.store.select(selectors.selectLastSessionDuration),
          this.store.select(selectors.selectIsOverlayShown),
        ),
        filter(([action, mode]) => mode === FocusModeMode.Countdown && !action.isManual),
        tap(([_action, _mode, duration, isOverlayShown]) => {
          if (!document.hasFocus() && !this.isAndroidWebView && !this.isIosNative) {
            this.notifyService.notify({
              title: T.F.FOCUS_MODE.SESSION_COMPLETED,
              body: T.F.FOCUS_MODE.SESSION_COMPLETED_NOTIFICATION_BODY,
              translateParams: { duration: msToString(duration, true) },
            });
          }
          if (!isOverlayShown) {
            this.bannerService.open({
              id: BannerId.FocusModeSessionDone,
              ico: 'celebration',
              msg: T.F.FOCUS_MODE.SESSION_COMPLETED_BANNER,
              translateParams: { duration: msToString(duration, true) },
              action: {
                // Opens the overlay onto the SessionDone screen (where the user
                // picks start-next vs back-to-planning) — it does not itself
                // start a session, so the label must not promise that.
                label: T.F.FOCUS_MODE.SESSION_COMPLETED_BANNER_ACTION,
                fn: () => this.store.dispatch(actions.showFocusOverlay()),
              },
              // Self-dismiss once the overlay opens (via the action above, the
              // idle-resume flow, or the user opening focus mode manually).
              hideWhen$: this.store
                .select(selectors.selectIsOverlayShown)
                .pipe(filter((isShown) => isShown)),
            });
          }
        }),
      ),
    { dispatch: false },
  );

  // Overtime: set _isOvertimeEnabled when a Pomodoro session starts with isManualBreakStart
  setOvertimeOnSessionStart$ = createEffect(() =>
    this.actions$.pipe(
      ofType(actions.startFocusSession),
      withLatestFrom(
        this.store.select(selectors.selectMode),
        this.store.select(selectFocusModeConfig),
      ),
      map(([_, mode, config]) =>
        actions.setOvertimeEnabled({
          enabled: mode === FocusModeMode.Pomodoro && !!config?.isManualBreakStart,
        }),
      ),
    ),
  );

  // Sync overtime flag when focusMode settings change during an active Pomodoro work session (#13068)
  syncOvertimeWithFocusModeConfig$ = createEffect(() =>
    this.actions$.pipe(
      ofType(updateGlobalConfigSection),
      filter(({ sectionKey }) => sectionKey === 'focusMode'),
      withLatestFrom(
        this.store.select(selectors.selectTimer),
        this.store.select(selectors.selectMode),
        this.store.select(selectFocusModeConfig),
        this.store.select(selectors.selectIsOvertimeEnabled),
      ),
      switchMap(([_action, timer, mode, config, isOvertimeEnabled]) => {
        if (timer.purpose !== 'work' || mode !== FocusModeMode.Pomodoro) {
          return EMPTY;
        }
        const shouldEnableOvertime = !!config?.isManualBreakStart;
        if (shouldEnableOvertime === isOvertimeEnabled) {
          return EMPTY;
        }
        return of(actions.setOvertimeEnabled({ enabled: shouldEnableOvertime }));
      }),
    ),
  );

  // Sync task tracking when isPauseTrackingDuringBreak changes during an active break (#13068)
  syncBreakTrackingWithFocusModeConfig$ = createEffect(() =>
    this.actions$.pipe(
      ofType(updateGlobalConfigSection),
      filter(({ sectionKey }) => sectionKey === 'focusMode'),
      withLatestFrom(
        this.store.select(selectors.selectTimer),
        this.store.select(selectFocusModeConfig),
        this.store.select(selectors.selectPausedTaskId),
        this.taskService.currentTaskId$,
        this.store.select(selectTaskEntities),
      ),
      switchMap(([_action, timer, config, pausedTaskId, currentTaskId, entities]) => {
        if (timer.purpose !== 'break') {
          return EMPTY;
        }
        if (config?.isPauseTrackingDuringBreak) {
          if (!currentTaskId) {
            return EMPTY;
          }
          return of(
            actions.setPausedTaskId({ pausedTaskId: currentTaskId }),
            unsetCurrentTask(),
          );
        }
        if (!timer.isRunning || currentTaskId || !pausedTaskId) {
          return EMPTY;
        }
        const task = entities[pausedTaskId];
        if (!task || task.isDone) {
          return EMPTY;
        }
        return of(
          actions.setResumingBreakFlag(),
          actions.setPausedTaskId({ pausedTaskId: null }),
          setCurrentTask({ id: pausedTaskId }),
        );
      }),
    ),
  );

  // Overtime: one-shot notification when timer first crosses the duration mark
  notifyOnOvertimeStart$ = createEffect(
    () =>
      this.actions$.pipe(
        ofType(actions.startFocusSession),
        switchMap(() =>
          this.store.select(selectors.selectTimer).pipe(
            filter(
              (timer) =>
                timer.isRunning &&
                timer.purpose === 'work' &&
                timer.duration > 0 &&
                timer.elapsed >= timer.duration,
            ),
            take(1),
            tap(() => {
              this._notifyUser();
              // With overtime the session never auto-completes; this is its end.
              this._raiseWindowIfEnabled();
            }),
          ),
        ),
      ),
    { dispatch: false },
  );

  // Break completion effects - split into separate concerns for better maintainability
  // Note: pausedTaskId is passed in action payload to avoid race condition
  // (reducer clears pausedTaskId before effect reads state)

  // Effect 1: Resume tracking after break
  // Bug #6726 fix: Don't override if user is already tracking a different task
  resumeTrackingOnBreakComplete$ = createEffect(() =>
    this.actions$.pipe(
      ofType(actions.completeBreak),
      filter((action) => !!action.pausedTaskId),
      withLatestFrom(
        this.taskService.currentTaskId$,
        this.store.select(selectTaskEntities),
      ),
      filter(
        ([action, currentTaskId, entities]) =>
          !currentTaskId &&
          !!entities[action.pausedTaskId!] &&
          !entities[action.pausedTaskId!]!.isDone,
      ),
      map(([action]) => setCurrentTask({ id: action.pausedTaskId! })),
    ),
  );

  // Effect 2: Auto-start next session after break
  autoStartSessionOnBreakComplete$ = createEffect(() =>
    this.actions$.pipe(
      ofType(actions.completeBreak),
      withLatestFrom(
        this.store.select(selectors.selectMode),
        this.store.select(selectFocusModeConfig),
      ),
      filter(([_, mode]) => {
        const strategy = this.strategyFactory.getStrategy(mode);
        return strategy.shouldAutoStartNextSession;
      }),
      map(([_, mode, config]) => {
        const strategy = this.strategyFactory.getStrategy(mode);
        return actions.startFocusSession({
          duration: strategy.initialSessionDuration,
        });
      }),
    ),
  );

  // Effect 3: Notification side effect (non-dispatching)
  notifyOnBreakComplete$ = createEffect(
    () =>
      this.actions$.pipe(
        ofType(actions.completeBreak),
        tap(() => this._notifyUser()),
      ),
    { dispatch: false },
  );

  // Handle skip break
  // Note: pausedTaskId is passed in action payload to avoid race condition
  skipBreak$ = createEffect(() =>
    this.actions$.pipe(
      ofType(actions.skipBreak),
      withLatestFrom(
        this.store.select(selectors.selectMode),
        this.store.select(selectFocusModeConfig),
        this.taskService.currentTaskId$,
        this.store.select(selectTaskEntities),
      ),
      switchMap(([action, mode, config, currentTaskId, entities]) => {
        const strategy = this.strategyFactory.getStrategy(mode);
        const actionsToDispatch: any[] = [];

        // Resume task tracking if we paused it during break
        // Bug #6726 fix: Don't override if user is already tracking a different task
        const pausedTask = action.pausedTaskId
          ? entities[action.pausedTaskId]
          : undefined;
        if (pausedTask && !pausedTask.isDone && !currentTaskId) {
          actionsToDispatch.push(setCurrentTask({ id: pausedTask.id }));
        }

        // Auto-start next session if configured
        if (strategy.shouldAutoStartNextSession) {
          const duration = strategy.initialSessionDuration;
          actionsToDispatch.push(
            actions.startFocusSession({
              duration,
            }),
          );
        }

        return actionsToDispatch.length > 0 ? of(...actionsToDispatch) : EMPTY;
      }),
    ),
  );

  // Bug #6064 fix: Reset "without break" timer when focus mode break starts
  // This ensures Pomodoro breaks are correctly recognized as rest periods regardless of
  // whether task tracking is paused during breaks (isPauseTrackingDuringBreak setting)
  resetBreakTimerOnBreakStart$ = createEffect(
    () =>
      this.actions$.pipe(
        ofType(actions.startBreak),
        tap(() => {
          // Signal TakeABreakService to reset its timer. Must be resetTimer()
          // rather than otherNoBreakTIme$.next(0): the latter only zeroes the
          // counter and skips the reminder teardown, leaving a stale banner up.
          this.takeABreakService.resetTimer();
        }),
      ),
    { dispatch: false },
  );

  // Handle session cancellation
  cancelSession$ = createEffect(() =>
    this.actions$.pipe(
      ofType(actions.cancelFocusSession),
      map(() => unsetCurrentTask()),
    ),
  );

  // Pause on idle
  pauseOnIdle$ = createEffect(() =>
    this.actions$.pipe(
      ofType(openIdleDialog),
      withLatestFrom(this.taskService.currentTaskId$),
      map(([_, currentTaskId]) =>
        actions.pauseFocusSession({ pausedTaskId: currentTaskId }),
      ),
    ),
  );

  logFocusSession$ = createEffect(
    () =>
      this.actions$.pipe(
        // Every completed session (including Flowtime, which dispatches
        // completeFocusSession before auto-starting its break) is logged here.
        ofType(actions.completeFocusSession),
        withLatestFrom(this.store.select(selectors.selectLastSessionDuration)),
        tap(([, duration]) => {
          if (duration > 0) {
            this.metricService.logFocusSession(duration);
          }
        }),
      ),
    { dispatch: false },
  );

  // Persist mode to localStorage
  persistMode$ = createEffect(
    () =>
      this.actions$.pipe(
        ofType(actions.setFocusModeMode),
        tap(({ mode }) => {
          localStorage.setItem(LS.FOCUS_MODE_MODE, mode);
        }),
      ),
    { dispatch: false },
  );

  persistCountdownDuration$ = createEffect(
    () =>
      this.actions$.pipe(
        ofType(actions.setFocusSessionDuration),
        withLatestFrom(this.store.select(selectors.selectMode)),
        tap(([{ focusSessionDuration }, mode]) => {
          if (mode === FocusModeMode.Countdown && focusSessionDuration > 0) {
            this.storageService.setLastCountdownDuration(focusSessionDuration);
          }
        }),
      ),
    { dispatch: false },
  );

  syncDurationWithMode$ = createEffect(() =>
    this.actions$.pipe(
      ofType(actions.setFocusModeMode, actions.focusModeLoaded),
      withLatestFrom(
        this.store.select(selectors.selectTimer),
        this.store.select(selectors.selectMode),
      ),
      switchMap(([action, timer, storeMode]) => {
        const mode =
          action.type === actions.setFocusModeMode.type
            ? (action as ReturnType<typeof actions.setFocusModeMode>).mode
            : storeMode;

        if (timer.purpose !== null) {
          return EMPTY;
        }

        // Only sync on load if duration is not set (0) to avoid overwriting manual changes
        if (action.type === actions.focusModeLoaded.type && timer.duration > 0) {
          return EMPTY;
        }

        if (mode === FocusModeMode.Flowtime) {
          return EMPTY;
        }

        const strategy = this.strategyFactory.getStrategy(mode);
        const duration = strategy.initialSessionDuration;

        if (
          typeof duration !== 'number' ||
          duration <= 0 ||
          duration === timer.duration
        ) {
          return EMPTY;
        }

        return of(actions.setFocusSessionDuration({ focusSessionDuration: duration }));
      }),
    ),
  );

  // Sync duration when Pomodoro settings change (only for unstarted sessions)
  syncDurationWithPomodoroConfig$ = createEffect(() =>
    this.actions$.pipe(
      ofType(updateGlobalConfigSection),
      filter(({ sectionKey }) => sectionKey === 'pomodoro'),
      withLatestFrom(
        this.store.select(selectors.selectTimer),
        this.store.select(selectors.selectMode),
        this.store.select(selectPomodoroConfig),
      ),
      switchMap(([_action, timer, mode, pomodoroConfig]) => {
        // Only sync if session hasn't started yet
        if (timer.purpose !== null) {
          return EMPTY;
        }

        // Only sync for Pomodoro mode
        if (mode !== FocusModeMode.Pomodoro) {
          return EMPTY;
        }

        const newDuration = pomodoroConfig?.duration;

        // Only sync if duration is valid and divisible by 1000 (whole seconds)
        if (
          typeof newDuration !== 'number' ||
          newDuration <= 0 ||
          newDuration % 1000 !== 0 ||
          newDuration === timer.duration
        ) {
          return EMPTY;
        }

        return of(actions.setFocusSessionDuration({ focusSessionDuration: newDuration }));
      }),
    ),
  );

  // Electron-specific effects
  // Action-based effect to update Windows taskbar progress (fixes #6061)
  // Throttled to prevent excessive IPC calls (timer ticks every 1s)
  // Follows action-based pattern (CLAUDE.md Section 8) instead of selector-based
  setTaskBarProgress$ = createEffect(
    () =>
      // Gated inside the pipe, not by returning a shared EMPTY: createEffect
      // tags the returned observable, and a singleton cannot be tagged twice.
      this.actions$.pipe(
        filter(() => this._isElectron),
        ofType(
          actions.tick,
          actions.startFocusSession,
          actions.pauseFocusSession,
          actions.unPauseFocusSession,
          actions.startBreak,
          actions.skipBreak,
          actions.completeBreak,
          actions.completeFocusSession,
          actions.cancelFocusSession,
          actions.selectFocusTask,
        ),
        // Throttle to prevent excessive IPC calls (timer ticks every 1s)
        // Use leading + trailing to ensure immediate feedback and final state
        throttleTime(500, undefined, { leading: true, trailing: true }),
        withLatestFrom(this.store.select(selectors.selectOsProgressBar)),
        map(([_action, osProgressBar]) => osProgressBar),
        // null = the session owns nothing (open-ended Flowtime, or a timed
        // session that was paused/cancelled) and task-electron.effects
        // publishes the task's own progress instead. Clear the bar exactly
        // once on the owned -> null handoff, else it stays frozen at the last
        // session value; nothing else clears it since focus mode dispatches
        // unsetCurrentTask, not the setCurrentTask that setTaskBarNoProgress$
        // listens for. Consecutive nulls (Flowtime ticks) send nothing so we
        // don't fight the task writer every 500ms.
        startWith(null),
        pairwise(),
        filter(([prev, curr]) => curr !== null || prev !== null),
        tap(([_prev, curr]) => {
          window.ea.setProgressBar(curr ?? { progress: -1, progressBarMode: 'none' });
        }),
      ),
    { dispatch: false },
  );

  notifyOnBreakStart$ =
    IS_ELECTRON &&
    createEffect(
      () =>
        this.actions$.pipe(
          ofType(actions.startBreak),
          tap(() => {
            this._notifyUser(true);
          }),
        ),
      { dispatch: false },
    );

  // Play ticking sound during focus sessions if enabled
  playTickSound$ = createEffect(
    () =>
      this.store.select(selectors.selectTimer).pipe(
        skipWhileApplyingRemoteOps(),
        filter(
          (timer) => timer.isRunning && timer.purpose === 'work' && timer.elapsed > 0,
        ),
        // Only emit when we cross a second boundary
        distinctUntilChanged(
          (prev, curr) =>
            Math.floor(prev.elapsed / 1000) === Math.floor(curr.elapsed / 1000),
        ),
        withLatestFrom(this.store.select(selectFocusModeConfig)),
        tap(([, focusModeConfig]) => {
          const volume = getFocusModeSoundVolume(
            this.globalConfigService.sound()?.volume,
            focusModeConfig?.focusModeSoundVolume,
          );
          if (focusModeConfig?.focusModeSound === 'tick' && volume > 0) {
            playSound(TICK_SOUND, volume);
          }
        }),
      ),
    { dispatch: false },
  );

  // Manage white noise loop during focus sessions
  whiteNoiseSound$ = createEffect(
    () =>
      combineLatest([
        this.store.select(selectors.selectTimer),
        this.store.select(selectFocusModeConfig),
        this.store.select(selectSoundConfig),
      ]).pipe(
        skipWhileApplyingRemoteOps(),
        // 0 = not playing; a changed non-zero value only adjusts the running loop
        map(([timer, focusModeConfig, soundConfig]) => {
          const isActive =
            focusModeConfig?.focusModeSound === 'whiteNoise' &&
            timer.isRunning &&
            timer.purpose === 'work' &&
            timer.elapsed > 0;
          return isActive
            ? getFocusModeSoundVolume(
                soundConfig?.volume,
                focusModeConfig?.focusModeSoundVolume,
              )
            : 0;
        }),
        distinctUntilChanged(),
        startWith(0),
        pairwise(),
        tap(([prevVolume, volume]) => {
          if (volume === 0) {
            stopWhiteNoise();
          } else if (prevVolume === 0) {
            startWhiteNoise(volume);
          } else {
            setWhiteNoiseVolume(volume);
          }
        }),
      ),
    { dispatch: false },
  );

  private _isLoopBreakEndAlarmOn(): boolean {
    return (
      this.focusModeLocalSettingsService.settings().isLoopBreakEndAlarm &&
      (this.globalConfigService.sound()?.volume || 0) > 0
    );
  }

  /**
   * Opt-in raise for users who miss the flash (#11094). Called only where the
   * timer itself ends a session or break, once per end: not on the startBreak
   * that follows a session end, and not on user-dispatched completions, where
   * the window is already in front and the delayed blur would kick the user
   * out of the field they just started typing in. The delay keeps keystrokes
   * typed in another app out of SP (#5762); isReminder gets past Windows'
   * focus-stealing prevention (#10410).
   */
  private _raiseWindowIfEnabled(): void {
    if (
      this._isElectron &&
      this.focusModeLocalSettingsService.settings().isFocusWindowOnSessionEnd
    ) {
      this._uiHelperService.focusAppAfterNotification({ isReminder: true });
    }
  }

  private _notifyUser(isHideBar = false, isSkipSound = false): void {
    const soundVolume = this.globalConfigService.sound()?.volume || 0;

    // Play sound if enabled (skipped when the looping break-end alarm owns it)
    if (!isSkipSound && soundVolume > 0) {
      playSound(SESSION_DONE_SOUND, soundVolume);
    }

    // Flash instead of focusing the window so a session or break end doesn't
    // steal keyboard focus from whatever the user is working in (#10476).
    // The opt-in raise is _raiseWindowIfEnabled(); the flash stays on as a
    // fallback where the OS refuses it.
    if (this._isElectron) {
      window.ea.flashFrame();
      window.ea.setProgressBar({
        progress: 1,
        progressBarMode: isHideBar ? 'none' : 'normal',
      });
    }
  }
}
