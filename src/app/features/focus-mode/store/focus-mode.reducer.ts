import { createReducer, on } from '@ngrx/store';
import * as a from './focus-mode.actions';
import {
  FocusMainUIState,
  FocusModeMode,
  FocusModeState,
  FocusScreen,
  SessionTimeEntry,
  TimerState,
  FOCUS_MODE_DEFAULTS,
} from '../focus-mode.model';
import { LS } from '../../../core/persistence/storage-keys.const';
import { TimeTrackingActions } from '../../time-tracking/store/time-tracking.actions';

export const FOCUS_MODE_FEATURE_KEY = 'focusMode';

const focusModeModeFromLS = localStorage.getItem(LS.FOCUS_MODE_MODE);

const createIdleTimer = (): TimerState => ({
  isRunning: false,
  startedAt: null,
  elapsed: 0,
  duration: 0,
  purpose: null,
});

export const initialState: FocusModeState = {
  timer: createIdleTimer(),
  currentScreen: FocusScreen.Main,
  mainState: FocusMainUIState.Preparation,
  isOverlayShown: false,
  mode: Object.values(FocusModeMode).includes(focusModeModeFromLS as any)
    ? (focusModeModeFromLS as FocusModeMode)
    : FocusModeMode.Countdown,
  currentCycle: 1,
  lastCompletedDuration: 0,
  pausedTaskId: null,
  _isResumingBreak: false,
  _isOvertimeEnabled: false,
  sessionTimeEntries: [],
  discardedSessionTimeEntries: [],
};

const createWorkTimer = (duration: number): TimerState => ({
  isRunning: true,
  startedAt: Date.now(),
  elapsed: 0,
  duration,
  purpose: 'work',
});

const createBreakTimer = (duration: number, isLong = false): TimerState => ({
  isRunning: true,
  startedAt: Date.now(),
  elapsed: 0,
  duration,
  purpose: 'break',
  isLongBreak: isLong,
});

const updateTimer = (timer: TimerState): TimerState => {
  if (!timer.isRunning || !timer.startedAt) {
    return timer;
  }

  const now = Date.now();
  const elapsed = now - timer.startedAt;
  return { ...timer, elapsed };
};

// Session time ledger (#13052): while a work session is active, record the
// tracked time it actually credits, per task and day, so discarding the
// session can remove exactly that and nothing else. The session's elapsed
// timer time is not a substitute: switching tasks mid-session credits the
// new task only from the switch, a session crossing midnight credits two
// days, pauses credit nothing, and the idle correction may already have
// removed part of the credited time.
const creditSessionTime = (
  entries: SessionTimeEntry[],
  taskId: string,
  date: string,
  durationMs: number,
): SessionTimeEntry[] => {
  const existing = entries.find((e) => e.taskId === taskId && e.date === date);
  if (!existing) {
    return [...entries, { taskId, date, durationMs }];
  }
  return entries.map((e) =>
    e === existing ? { ...e, durationMs: e.durationMs + durationMs } : e,
  );
};

// Time already taken back off the task (idle correction, or a manual
// absolute edit lowering a day's total) shrinks the ledger by the amount
// that actually came off, so a later discard
// does not subtract it twice. Only the same task/day entry is debited, and
// never below zero. The idle removal is attributed to today and clamped by
// the task reducer to today's balance: if the session credited yesterday
// and today holds nothing, the removal applies nothing and yesterday's
// entry must stay whole for discard; if today holds unrelated pre-existing
// time, the removal eats into that (existing idle behaviour, not this
// ledger's to fix) and still must not drain yesterday's entry. A removal
// larger than the same-day session credit ate into pre-session time, which
// discard must not touch either.
const debitSessionTime = (
  entries: SessionTimeEntry[],
  taskId: string,
  date: string,
  appliedDurationMs: number,
): SessionTimeEntry[] =>
  entries
    .map((entry) =>
      entry.taskId === taskId && entry.date === date
        ? {
            ...entry,
            durationMs: Math.max(entry.durationMs - appliedDurationMs, 0),
          }
        : entry,
    )
    .filter((e) => e.durationMs > 0);

export const focusModeReducer = createReducer(
  initialState,

  // Mode changes
  on(a.setFocusModeMode, (state, { mode }) => ({
    ...state,
    mode,
    timer:
      mode === FocusModeMode.Flowtime
        ? {
            ...state.timer,
            duration: 0,
          }
        : state.timer,
    _isOvertimeEnabled:
      mode === FocusModeMode.Flowtime ? false : state._isOvertimeEnabled,
  })),

  // Overlay control
  on(a.showFocusOverlay, (state) => ({
    ...state,
    isOverlayShown: true,
  })),

  on(a.hideFocusOverlay, (state) => ({
    ...state,
    isOverlayShown: false,
    // The preparation task is local to the overlay. Closing before the session
    // starts cancels the countdown so reopening cannot continue without it.
    mainState:
      state.mainState === FocusMainUIState.Countdown && state.timer.purpose === null
        ? FocusMainUIState.Preparation
        : state.mainState,
  })),

  // Screen navigation
  on(a.selectFocusTask, (state) => ({
    ...state,
    timer: createIdleTimer(),
    currentScreen: FocusScreen.Main,
    mainState: FocusMainUIState.Preparation,
    _isOvertimeEnabled: false,
  })),

  on(a.selectFocusDuration, (state) => ({
    ...state,
    currentScreen: FocusScreen.Main,
    mainState: FocusMainUIState.Preparation,
  })),

  on(a.startFocusPreparation, (state) => ({
    ...state,
    currentScreen: FocusScreen.Main,
    mainState: FocusMainUIState.Countdown,
  })),

  on(a.navigateToMainScreen, (state) => ({
    ...state,
    currentScreen: FocusScreen.Main,
    mainState: FocusMainUIState.Preparation,
  })),

  on(a.startFocusSession, (state, { duration }) => {
    // important to use 0 for flowtime
    const timer = createWorkTimer(duration ?? FOCUS_MODE_DEFAULTS.SESSION_DURATION);
    return {
      ...state,
      timer,
      currentScreen: FocusScreen.Main,
      mainState: FocusMainUIState.InProgress,
      // A new session discards only its own tracked time. Time the task
      // already had, including tracking before this session started, is
      // not part of the ledger.
      sessionTimeEntries: [],
    };
  }),

  on(a.pauseFocusSession, (state, { pausedTaskId }) => {
    // Allow pausing both work sessions and breaks
    if (state.timer.purpose === null) return state;
    const timer = updateTimer(state.timer);

    return {
      ...state,
      timer: {
        ...timer,
        isRunning: false,
      },
      // Store paused task ID if provided (for sync feature)
      pausedTaskId: pausedTaskId ?? state.pausedTaskId,
    };
  }),

  on(a.unPauseFocusSession, (state) => {
    // Allow resuming both work sessions and breaks
    if (state.timer.purpose === null) return state;

    return {
      ...state,
      timer: {
        ...state.timer,
        isRunning: true,
        startedAt: Date.now() - state.timer.elapsed,
      },
      // Restore InProgress state (fixes UI showing preparation instead of active session)
      mainState: FocusMainUIState.InProgress,
      currentScreen:
        state.timer.purpose === 'work' ? FocusScreen.Main : FocusScreen.Break,
      // Set flag ONLY when resuming a break (not work sessions)
      _isResumingBreak: state.timer.purpose === 'break',
    };
  }),

  on(a.clearResumingBreakFlag, (state) => ({
    ...state,
    _isResumingBreak: false,
  })),

  on(a.completeFocusSession, (state, { completedDuration }) => {
    const duration = completedDuration ?? state.timer.elapsed;

    return {
      ...state,
      timer: createIdleTimer(),
      currentScreen: FocusScreen.SessionDone,
      mainState: FocusMainUIState.Preparation,
      lastCompletedDuration: duration,
      _isOvertimeEnabled: false,
      // Completed work keeps its tracked time; nothing left to discard.
      sessionTimeEntries: [],
    };
  }),

  on(a.cancelFocusSession, (state) => ({
    ...state,
    timer: createIdleTimer(),
    currentScreen: FocusScreen.Main,
    mainState: FocusMainUIState.Preparation,
    isOverlayShown: false,
    pausedTaskId: null,
    _isOvertimeEnabled: false,
    sessionTimeEntries: [],
    // Discarding a work session hands its ledger to the cancel effect,
    // which removes those amounts from their tasks (#13052). Cancelling a
    // break or the session-done screen discards no tracked time: the work
    // session already completed and cleared its ledger.
    discardedSessionTimeEntries:
      state.timer.purpose === 'work'
        ? (state.sessionTimeEntries ?? [])
        : (state.discardedSessionTimeEntries ?? []),
  })),

  on(a.clearDiscardedSessionTime, (state) => ({
    ...state,
    discardedSessionTimeEntries: [],
  })),

  // Tracked-time credits land on whichever task is current, on the day the
  // tick is attributed to. Record only credits with tracking-tick
  // provenance while a work session is active (running or paused): manual
  // entries through addTimeSpentAndSync (Local REST API, tracking
  // reminders, idle-dialog assignment, Android reconcile) use the same
  // action, including same-day entries while paused, and are never the
  // session's to discard. Credits during a break or with no session are
  // not recorded either.
  on(
    TimeTrackingActions.addTimeSpent,
    (state, { task, date, duration, isBackfill, isFromTrackingTick }) => {
      if (
        state.timer.purpose !== 'work' ||
        !isFromTrackingTick ||
        isBackfill ||
        !Number.isFinite(duration) ||
        duration <= 0
      ) {
        return state;
      }
      return {
        ...state,
        sessionTimeEntries: creditSessionTime(
          state.sessionTimeEntries ?? [],
          task.id,
          date,
          duration,
        ),
      };
    },
  ),

  // Only removals that report the amount actually applied on that day
  // debit the ledger, through their own local actions: the idle
  // correction, and a manual absolute edit lowering a day's total
  // (TaskService.update computes the reduction against the previous
  // total; the new total alone cannot say how much came off, and
  // capping the entry at the new total would still let discard eat
  // pre-existing time when the edit merely removed the session's own
  // credit). Listening to the generic removeTimeSpent or updateTask
  // actions instead would debit requested or carried-over amounts that
  // never came off that day. The discard removals themselves dispatch
  // neither action, so they never debit a later session's ledger.
  on(
    a.idleCorrectionRemovedTime,
    a.manualTimeSpentEditRemovedTime,
    (state, { taskId, date, appliedDurationMs }) => {
      if (
        state.timer.purpose !== 'work' ||
        !Number.isFinite(appliedDurationMs) ||
        appliedDurationMs <= 0
      ) {
        return state;
      }
      return {
        ...state,
        sessionTimeEntries: debitSessionTime(
          state.sessionTimeEntries ?? [],
          taskId,
          date,
          appliedDurationMs,
        ),
      };
    },
  ),

  // Flowtime end-of-session: store elapsed duration and pause the timer. The
  // autoStartFlowtimeBreakOnSessionEnd$ effect then dispatches
  // completeFocusSession + startBreak (or just completeFocusSession when no
  // break is due). lastCompletedDuration is kept populated so logFocusSession$
  // can log the session via completeFocusSession.
  on(a.endFlowtimeSession, (state, { pausedTaskId }) => {
    if (state.timer.purpose !== 'work') return state;
    return {
      ...state,
      timer: { ...state.timer, isRunning: false },
      pausedTaskId: pausedTaskId ?? state.pausedTaskId,
      lastCompletedDuration: state.timer.elapsed,
    };
  }),

  on(a.setOvertimeEnabled, (state, { enabled }) => ({
    ...state,
    _isOvertimeEnabled: enabled,
  })),

  // Break handling
  on(a.startBreak, (state, { duration, isLongBreak, pausedTaskId }) => {
    const timer = createBreakTimer(
      duration || FOCUS_MODE_DEFAULTS.SHORT_BREAK_DURATION,
      isLongBreak || false,
    );

    return {
      ...state,
      timer,
      currentScreen: FocusScreen.Break,
      mainState: FocusMainUIState.Preparation,
      pausedTaskId: pausedTaskId ?? state.pausedTaskId,
      // The work session before the break completed; its time stays.
      sessionTimeEntries: [],
    };
  }),

  on(a.skipBreak, a.completeBreak, (state) => ({
    ...state,
    timer: createIdleTimer(),
    currentScreen: FocusScreen.Main,
    mainState: FocusMainUIState.Preparation,
    pausedTaskId: null,
  })),

  // Timer updates - much simpler!
  on(a.tick, (state) => {
    if (!state.timer.isRunning || !state.timer.purpose) {
      return state;
    }

    const updatedTimer = updateTimer(state.timer);

    // Check if timer completed - mark for completion but let effects handle the flow.
    if (updatedTimer.elapsed >= updatedTimer.duration) {
      if (updatedTimer.purpose === 'work') {
        // Flowtime work sessions have no fixed duration and never auto-complete via tick.
        if (state.mode === FocusModeMode.Flowtime) {
          return { ...state, timer: updatedTimer };
        }
        // When overtime is enabled, keep the timer running past duration
        if (state._isOvertimeEnabled) {
          return { ...state, timer: updatedTimer };
        }
        // Work session completed - stop timer and mark duration, but don't change screen yet
        return {
          ...state,
          timer: { ...updatedTimer, isRunning: false }, // Stop the timer but preserve state
          lastCompletedDuration: updatedTimer.elapsed,
        };
      } else if (updatedTimer.purpose === 'break') {
        // Break completed - stop timer but stay on break screen for user confirmation
        return {
          ...state,
          timer: { ...updatedTimer, isRunning: false },
        };
      }
    }

    // Just update the timer
    return {
      ...state,
      timer: updatedTimer,
    };
  }),

  // Duration setting - don't set duration for Flowtime sessions
  on(a.setFocusSessionDuration, (state, { focusSessionDuration }) => {
    // Prevent setting duration for Flowtime mode to ensure it runs forever
    if (state.mode === FocusModeMode.Flowtime) {
      return state;
    }
    return {
      ...state,
      timer: {
        ...state.timer,
        duration: focusSessionDuration,
      },
    };
  }),

  // Cycle management
  on(a.incrementCycle, (state) => ({
    ...state,
    currentCycle: state.currentCycle + 1,
  })),

  on(a.resetCycles, (state) => ({
    ...state,
    currentCycle: 1,
  })),

  // Store pausedTaskId without pausing the session
  on(a.setPausedTaskId, (state, { pausedTaskId }) => ({
    ...state,
    pausedTaskId,
  })),

  // Adjust remaining time by modifying goal duration (work sessions only)
  on(a.adjustRemainingTime, (state, { amountMs }) => {
    if (state.timer.purpose !== 'work') {
      return state;
    }

    if (state.mode === FocusModeMode.Flowtime) {
      return state;
    }

    const currentDuration = state.timer.duration;
    if (typeof currentDuration !== 'number') {
      return state;
    }

    const updatedDuration = Math.max(0, currentDuration + amountMs);

    if (updatedDuration === currentDuration) {
      return state;
    }

    return {
      ...state,
      timer: {
        ...state.timer,
        duration: updatedDuration,
      },
    };
  }),

  // Re-adopt a focus session that kept running in the native Android
  // foreground service after the app was swiped from recents (#7855).
  // The native service is the source of truth: `startedAt` is reconstructed as
  // an absolute timestamp so the existing tick reducer keeps counting from the
  // correct point. For Flowtime (duration 0) `remainingMs` carries elapsed.
  on(
    a.restoreFocusSessionFromNative,
    (state, { durationMs, remainingMs, isBreak, isPaused, pausedTaskId }) => {
      const purpose: TimerState['purpose'] = isBreak ? 'break' : 'work';
      const isFlowtime = durationMs <= 0;
      const elapsed = isFlowtime
        ? Math.max(0, remainingMs)
        : Math.max(0, durationMs - remainingMs);
      const timer: TimerState = {
        isRunning: !isPaused,
        startedAt: Date.now() - elapsed,
        elapsed,
        duration: isFlowtime ? 0 : durationMs,
        purpose,
        // The native service only tracks `isBreak`, not long-vs-short, so a
        // recovered break renders as a short break (cosmetic: notification
        // title). Not round-tripped by design.
        ...(isBreak ? { isLongBreak: false } : {}),
      };

      // Derive `mode` from the native duration rather than trusting the
      // localStorage-seeded `state.mode`. A duration-0 session is Flowtime;
      // without forcing this, a stale `state.mode` would make the tick reducer
      // auto-complete the (durationless) session on its first tick. For a
      // fixed-duration session, only guard against the inverse desync — never
      // leave it as Flowtime (which would never auto-complete) — while
      // preserving the Pomodoro-vs-Countdown distinction localStorage holds.
      const mode = isFlowtime
        ? FocusModeMode.Flowtime
        : state.mode === FocusModeMode.Flowtime
          ? FocusModeMode.Countdown
          : state.mode;

      return {
        ...state,
        timer,
        mode,
        pausedTaskId: pausedTaskId ?? null,
        // `isOverlayShown` is intentionally left untouched (not forced true):
        // recovery should be non-intrusive — the header focus button shows the
        // running timer; we don't pop the full-screen overlay on app reopen.
        currentScreen: isBreak ? FocusScreen.Break : FocusScreen.Main,
        mainState: FocusMainUIState.InProgress,
        // Credits from before the restore are unknown; discarding a
        // restored session removes only what it credits from here on,
        // never a guessed elapsed amount (#13052).
        sessionTimeEntries: [],
      };
    },
  ),

  on(a.restoreFocusSession, (state, { timer, mode, currentCycle, pausedTaskId }) => ({
    ...state,
    timer,
    mode,
    currentCycle,
    pausedTaskId,
    // Non-intrusive like the native restore: overlay visibility is untouched.
    currentScreen: timer.purpose === 'break' ? FocusScreen.Break : FocusScreen.Main,
    mainState: FocusMainUIState.InProgress,
    // See restoreFocusSessionFromNative: no guessed pre-restore credits.
    sessionTimeEntries: [],
  })),
);

// For backward compatibility, export the old State interface name
export type State = FocusModeState;
