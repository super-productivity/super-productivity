import { createAction, props } from '@ngrx/store';
import { FocusModeMode, TimerState } from '../focus-mode.model';

// Core actions
export const focusModeLoaded = createAction('[FocusMode] Loaded');
export const tick = createAction('[FocusMode] Timer Tick');

// Primary actions (using Focus prefix for consistency)
export const setFocusModeMode = createAction(
  '[FocusMode] Set Mode',
  props<{ mode: FocusModeMode }>(),
);

// Phase transitions
export const showFocusOverlay = createAction('[FocusMode] Show Overlay');
export const hideFocusOverlay = createAction('[FocusMode] Hide Overlay');

export const selectFocusTask = createAction('[FocusMode] Select Task');
export const selectFocusDuration = createAction('[FocusMode] Select Duration');
export const startFocusPreparation = createAction('[FocusMode] Start Preparation');

export const startFocusSession = createAction(
  '[FocusMode] Start Session',
  props<{ duration?: number; taskId?: string }>(),
);

export const navigateToMainScreen = createAction('[FocusMode] Navigate To Main Screen');

export const pauseFocusSession = createAction(
  '[FocusMode] Pause Session',
  props<{ pausedTaskId?: string | null }>(),
);
export const unPauseFocusSession = createAction('[FocusMode] Resume Session');
export const clearResumingBreakFlag = createAction(
  '[FocusMode] Clear Resuming Break Flag',
);

export const completeFocusSession = createAction(
  '[FocusMode] Complete Session',
  props<{ isManual?: boolean; completedDuration?: number }>(),
);
export const cancelFocusSession = createAction('[FocusMode] Cancel Session');

// The cancel effect has removed the discarded session's tracked time from
// its tasks; drop the pending entries so they are not removed twice.
export const clearDiscardedSessionTime = createAction(
  '[FocusMode] Clear Discarded Session Time',
);

// The idle correction removed tracked time from a task. Local-only, and
// dispatched only by the idle effect, with the amount the task reducer
// actually applied on that day (see TaskService.removeTimeSpent). The
// session ledger debits exactly that amount from the same task/day entry
// and nothing else (#13052): a removal attributed to today must not drain
// yesterday's session credit, and a manual removal must not shrink the
// ledger at all.
export const idleCorrectionRemovedTime = createAction(
  '[FocusMode] Idle Correction Removed Time',
  props<{ taskId: string; date: string; appliedDurationMs: number }>(),
);

// A manual absolute edit of a task's time spent on a day (the
// time-estimate dialog, through TaskService.update) is replacing that
// day's total with a lower one, so that much time is about to come off
// the task. Local-only, dispatched by TaskService.update -- before the
// updateTask itself, so the reducer's own absolute-replacement handling
// sees the ledger already debited and the day's new total already known,
// and does not debit the same reduction a second time -- with the
// reduction it computed against the day's previous total and the new
// total. The session ledger debits the same task/day entry by that
// amount, so discarding the session afterwards does not remove the same
// time a second time from pre-existing or hand-logged time (#13052).
// Absolute replacements with no such report (a synced remote updateTask,
// a worklog edit, rounding) are debited by the focus reducer itself
// against the total it last saw for the entry.
export const manualTimeSpentEditRemovedTime = createAction(
  '[FocusMode] Manual Time Spent Edit Removed Time',
  props<{
    taskId: string;
    date: string;
    appliedDurationMs: number;
    newDayTotalMs?: number;
  }>(),
);

export const endFlowtimeSession = createAction(
  '[FocusMode] End Flowtime Session',
  props<{ pausedTaskId?: string | null }>(),
);

export const startBreak = createAction(
  '[FocusMode] Start Break',
  props<{ duration?: number; isLongBreak?: boolean; pausedTaskId?: string | null }>(),
);
export const skipBreak = createAction(
  '[FocusMode] Skip Break',
  props<{ pausedTaskId?: string | null }>(),
);
export const completeBreak = createAction(
  '[FocusMode] Complete Break',
  props<{ pausedTaskId?: string | null }>(),
);

export const incrementCycle = createAction('[FocusMode] Next Cycle');
export const resetCycles = createAction('[FocusMode] Reset Cycles');

// Store pausedTaskId without pausing the session (for manual break scenarios)
export const setPausedTaskId = createAction(
  '[FocusMode] Set Paused Task Id',
  props<{ pausedTaskId: string | null }>(),
);

// Additional compatibility actions
export const setFocusSessionDuration = createAction(
  '[FocusMode] Set Focus Session Duration',
  props<{ focusSessionDuration: number }>(),
);

export const completeTask = createAction('[FocusMode] Complete Task');

export const adjustRemainingTime = createAction(
  '[FocusMode] Adjust Remaining Time',
  props<{ amountMs: number }>(),
);

export const setOvertimeEnabled = createAction(
  '[FocusMode] Set Overtime Enabled',
  props<{ enabled: boolean }>(),
);

/**
 * Re-adopt a focus session that survived an Android app swipe in the native
 * foreground service, after the WebView was recreated with an idle store
 * (#7855). `remainingMs` is the countdown remainder, or the elapsed time for
 * Flowtime (durationMs === 0).
 */
export const restoreFocusSessionFromNative = createAction(
  '[FocusMode] Restore Session From Native',
  props<{
    durationMs: number;
    remainingMs: number;
    isBreak: boolean;
    isPaused: boolean;
    pausedTaskId?: string;
  }>(),
);

/**
 * Re-adopt a focus session from the local snapshot after the WebView was killed
 * in the background and recreated with an idle store (iOS only).
 * `timer.startedAt` is absolute, so the tick reducer catches up on its own.
 */
export const restoreFocusSession = createAction(
  '[FocusMode] Restore Session',
  props<{
    timer: TimerState;
    mode: FocusModeMode;
    currentCycle: number;
    pausedTaskId: string | null;
  }>(),
);
