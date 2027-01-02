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
import {
  syncTimeSpent,
  TimeTrackingActions,
} from '../../time-tracking/store/time-tracking.actions';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import {
  __updateMultipleTaskSimple,
  removeTimeSpent,
  roundTimeSpentForDay,
  updateTaskUi,
} from '../../tasks/store/task.actions';
import { roundDurationVanilla } from '../../../util/round-duration';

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
// The known day total must never move backwards on a task snapshot: a
// snapshot taken before the session's credits (a stale task object held
// by a dialog or bridge caller) reports a total the day has already
// passed, and trusting it would shrink the baseline a later absolute
// replacement is measured against, so discard would eat pre-existing or
// hand-logged time. The applied delta is known exactly -- the task
// reducer adds it to the current balance whatever the snapshot says --
// so the baseline is at least the previous known total plus the delta.
// A snapshot reporting more than that saw an increase the ledger missed
// and is trusted; overstating the baseline only ever debits the ledger
// more on a later replacement, which under-removes on discard.
const trustedDayTotalAfter = (
  existing: SessionTimeEntry,
  durationMs: number,
  dayTotalAfterMs?: number,
): number | undefined => {
  const fromKnownTotal =
    existing.dayTotalMs !== undefined
      ? existing.dayTotalMs + durationMs
      : undefined;
  if (fromKnownTotal === undefined) {
    return dayTotalAfterMs;
  }
  return dayTotalAfterMs !== undefined
    ? Math.max(fromKnownTotal, dayTotalAfterMs)
    : fromKnownTotal;
};

const creditSessionTime = (
  entries: SessionTimeEntry[],
  taskId: string,
  date: string,
  durationMs: number,
  // The day's total after this credit, when the credit action's task
  // snapshot carried the total from before it. Absolute replacements
  // later (remote updateTask, rounding) are debited against this.
  dayTotalAfterMs?: number,
): SessionTimeEntry[] => {
  const existing = entries.find((e) => e.taskId === taskId && e.date === date);
  if (!existing) {
    return [
      ...entries,
      {
        taskId,
        date,
        durationMs,
        ...(dayTotalAfterMs !== undefined && { dayTotalMs: dayTotalAfterMs }),
      },
    ];
  }
  const dayTotalMs = trustedDayTotalAfter(existing, durationMs, dayTotalAfterMs);
  return entries.map((e) =>
    e === existing
      ? {
          ...e,
          durationMs: e.durationMs + durationMs,
          ...(dayTotalMs !== undefined && { dayTotalMs }),
        }
      : e,
  );
};

// A manual entry on a day the session also credited is not the session's
// to discard, but it does raise that day's total, and a later absolute
// replacement must be measured against the raised total or discard would
// eat into the hand-logged time. Only the known total moves; the credited
// amount does not.
const noteManualCreditDayTotal = (
  entries: SessionTimeEntry[],
  taskId: string,
  date: string,
  durationMs: number,
  dayTotalAfterMs?: number,
): SessionTimeEntry[] => {
  const existing = entries.find((e) => e.taskId === taskId && e.date === date);
  if (!existing) {
    return entries;
  }
  const dayTotalMs = trustedDayTotalAfter(existing, durationMs, dayTotalAfterMs);
  if (dayTotalMs === undefined || dayTotalMs === existing.dayTotalMs) {
    return entries;
  }
  return entries.map((e) => (e === existing ? { ...e, dayTotalMs } : e));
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
// discard must not touch either. The known day total moves with the
// removal, so a later absolute replacement is not measured against a
// total that no longer exists.
const debitSessionTime = (
  entries: SessionTimeEntry[],
  taskId: string,
  date: string,
  appliedDurationMs: number,
  newDayTotalMs?: number,
): SessionTimeEntry[] =>
  entries
    .map((entry) => {
      if (entry.taskId !== taskId || entry.date !== date) {
        return entry;
      }
      const dayTotalMs =
        newDayTotalMs ??
        (entry.dayTotalMs !== undefined
          ? Math.max(entry.dayTotalMs - appliedDurationMs, 0)
          : undefined);
      return {
        ...entry,
        durationMs: Math.max(entry.durationMs - appliedDurationMs, 0),
        ...(dayTotalMs !== undefined && { dayTotalMs }),
      };
    })
    .filter((e) => e.durationMs > 0);

// A synced delta from another client -- a remote removeTimeSpent, or a
// remote syncTimeSpent credit -- moves the day's total without any
// local report: no idleCorrectionRemovedTime follows a replayed
// removal, and a synced credit is not the session's to discard. A
// removal already took time off the task, so the ledger debits the
// amount actually applied on that day (the task reducer clamps to the
// day's balance, which the known total mirrors), same task/day only,
// floored at zero; a credit only raises the known total, so a later
// absolute replacement is measured against the raised total and discard
// cannot eat the other client's time. With no known total the applied
// removal cannot be known, so the entry is invalidated instead:
// discard under-removes rather than touching pre-existing time. Local
// dispatches never reach here -- the local idle removal reports its
// applied amount itself, and the discard removals must not debit a
// later session's ledger.
const applyRemoteTimeSpentDelta = (
  entries: SessionTimeEntry[],
  taskId: string,
  date: string,
  deltaMs: number,
): SessionTimeEntry[] => {
  const existing = entries.find((e) => e.taskId === taskId && e.date === date);
  if (!existing) {
    return entries;
  }
  if (deltaMs > 0) {
    if (existing.dayTotalMs === undefined) {
      return entries;
    }
    const dayTotalMs = existing.dayTotalMs + deltaMs;
    return entries.map((e) => (e === existing ? { ...e, dayTotalMs } : e));
  }
  if (existing.dayTotalMs === undefined) {
    return entries.filter((e) => e !== existing);
  }
  const appliedMs = Math.min(-deltaMs, existing.dayTotalMs);
  return debitSessionTime(entries, taskId, date, appliedMs);
};

// An absolute timeSpentOnDay replacement that did not go through
// TaskService.update's manual-edit report -- a synced remote updateTask
// overwriting the whole map, a worklog edit, a bulk update -- still
// replaces the day's total outright: 8m pre-existing + 5m session edited
// back to 8m has already removed the session time, and a ledger still
// holding 5m would make discard leave 3m. The replacement carries only
// the new total, so the reduction is measured against the total the
// ledger last saw for that task/day and debited from that entry alone,
// floored at zero; a raised or unchanged total debits nothing and just
// becomes the known total. A day missing from the new map was deleted,
// a reduction to zero. When no total was ever seen for the entry the
// reduction cannot be known -- capping the entry at the new total would
// still eat pre-existing time -- so the entry is invalidated instead:
// discard under-removes rather than touching time that was there before
// the session.
const applyAbsoluteTimeSpentReplacement = (
  entries: SessionTimeEntry[],
  taskId: string,
  timeSpentOnDay: { [date: string]: number } | undefined,
): SessionTimeEntry[] => {
  if (!entries.some((e) => e.taskId === taskId)) {
    return entries;
  }
  return entries
    .flatMap((entry) => {
      if (entry.taskId !== taskId) {
        return [entry];
      }
      if (entry.dayTotalMs === undefined) {
        return [];
      }
      const rawNextTotalMs = +(timeSpentOnDay?.[entry.date] ?? 0);
      const nextTotalMs = Number.isFinite(rawNextTotalMs)
        ? Math.max(rawNextTotalMs, 0)
        : 0;
      const reductionMs = Math.max(entry.dayTotalMs - nextTotalMs, 0);
      return [
        {
          ...entry,
          durationMs: Math.max(entry.durationMs - reductionMs, 0),
          dayTotalMs: nextTotalMs,
        },
      ];
    })
    .filter((e) => e.durationMs > 0);
};

// Rounding a day (roundTimeSpentForDay, local "finish day" or a synced
// remote op) replaces its total with the rounded one: 8m pre-existing +
// 4m session rounded from 12m down to 10m has already taken 2m off, and
// a ledger still holding the full 4m would make discard leave 6m instead
// of the pre-existing 8m. The action carries no totals, so the rounded
// total is recomputed from the known total with the task reducer's own
// rounding and the reduction debited from that task/day entry alone;
// rounding up debits nothing. With no known total the entry is
// invalidated, as with any absolute replacement. The task reducer skips
// parents with subtasks and tasks outside the given project; the ledger
// cannot see either, so debiting or invalidating such an entry is the
// conservative side -- discard under-removes, never over-removes.
const applyTimeSpentRounding = (
  entries: SessionTimeEntry[],
  taskIds: string[],
  day: string,
  roundTo: Parameters<typeof roundDurationVanilla>[1],
  isRoundUp: boolean,
): SessionTimeEntry[] => {
  if (!entries.some((e) => e.date === day && taskIds.includes(e.taskId))) {
    return entries;
  }
  return entries
    .flatMap((entry) => {
      if (entry.date !== day || !taskIds.includes(entry.taskId)) {
        return [entry];
      }
      if (entry.dayTotalMs === undefined) {
        return [];
      }
      const roundedTotalMs = roundDurationVanilla(
        entry.dayTotalMs,
        roundTo,
        isRoundUp,
      );
      const reductionMs = Math.max(entry.dayTotalMs - roundedTotalMs, 0);
      return [
        {
          ...entry,
          durationMs: Math.max(entry.durationMs - reductionMs, 0),
          dayTotalMs: roundedTotalMs,
        },
      ];
    })
    .filter((e) => e.durationMs > 0);
};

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
        ? (state.sessionTimeEntries ?? []).map(
            ({ taskId, date, durationMs }) => ({ taskId, date, durationMs }),
          )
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
  // not recorded either. The credit action carries the task as it was
  // before the credit, so its timeSpentOnDay gives the day's total the
  // credit lands on; remembering that total (plus the credit) is what
  // lets a later absolute replacement or rounding be debited precisely.
  // A manual entry on a credited day only moves that known total.
  on(
    TimeTrackingActions.addTimeSpent,
    (state, { task, date, duration, isBackfill, isFromTrackingTick }) => {
      if (
        state.timer.purpose !== 'work' ||
        !Number.isFinite(duration) ||
        duration <= 0
      ) {
        return state;
      }
      const entries = state.sessionTimeEntries ?? [];
      const totalBeforeMs = task.timeSpentOnDay
        ? +(task.timeSpentOnDay[date] ?? 0)
        : undefined;
      const dayTotalAfterMs =
        totalBeforeMs !== undefined && Number.isFinite(totalBeforeMs)
          ? Math.max(totalBeforeMs, 0) + duration
          : undefined;
      if (isFromTrackingTick && !isBackfill) {
        return {
          ...state,
          sessionTimeEntries: creditSessionTime(
            entries,
            task.id,
            date,
            duration,
            dayTotalAfterMs,
          ),
        };
      }
      const sessionTimeEntries = noteManualCreditDayTotal(
        entries,
        task.id,
        date,
        duration,
        dayTotalAfterMs,
      );
      return sessionTimeEntries === entries
        ? state
        : { ...state, sessionTimeEntries };
    },
  ),

  // Removals that report the amount actually applied on that day debit
  // the ledger through their own local actions: the idle correction, and
  // a manual absolute edit lowering a day's total (TaskService.update
  // computes the reduction against the previous total and reports it
  // before dispatching the updateTask, with the new total, so the
  // absolute-replacement handling below does not debit it again).
  // Listening to the generic removeTimeSpent action instead would debit
  // the requested amount even when the task reducer clamped the removal
  // to a smaller same-day balance. The discard removals themselves
  // dispatch neither action, so they never debit a later session's
  // ledger.
  on(
    a.idleCorrectionRemovedTime,
    a.manualTimeSpentEditRemovedTime,
    (state, action) => {
      const { taskId, date, appliedDurationMs } = action;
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
          'newDayTotalMs' in action ? action.newDayTotalMs : undefined,
        ),
      };
    },
  ),

  // Synced deltas replayed from another client (meta.isRemote, set by
  // the op-log converter on every replayed op) move a credited day's
  // total with no local report. A remote removal debits the ledger by
  // the amount actually applied on that day, or invalidates the entry
  // when no total is known; a remote sync credit raises the known
  // total so a later replacement cannot make discard eat the other
  // client's time. Local dispatches are ignored here: the local idle
  // removal reports through idleCorrectionRemovedTime above, a local
  // syncTimeSpent is a no-op in the task reducer too, and the discard
  // removals themselves must never debit the ledger.
  on(removeTimeSpent, syncTimeSpent, (state, action) => {
    const entries = state.sessionTimeEntries ?? [];
    if (
      state.timer.purpose !== 'work' ||
      !entries.length ||
      !action.meta?.isRemote ||
      !Number.isFinite(action.duration) ||
      action.duration === 0
    ) {
      return state;
    }
    const isRemoval = action.type === removeTimeSpent.type;
    const sessionTimeEntries = applyRemoteTimeSpentDelta(
      entries,
      isRemoval
        ? (action as ReturnType<typeof removeTimeSpent>).id
        : (action as ReturnType<typeof syncTimeSpent>).taskId,
      action.date,
      isRemoval ? -action.duration : action.duration,
    );
    return sessionTimeEntries === entries
      ? state
      : { ...state, sessionTimeEntries };
  }),

  // Absolute timeSpentOnDay replacements with no manual-edit report -- a
  // synced remote updateTask overwriting the whole map, a worklog edit,
  // a bulk or UI update carrying the map -- debit the ledger in the
  // reducer, against the total it last saw for that task/day, or
  // invalidate the entry when it never saw one. Updates that do not
  // carry timeSpentOnDay, and updates for tasks the session never
  // credited, leave the ledger untouched.
  on(TaskSharedActions.updateTask, updateTaskUi, (state, { task }) => {
    const entries = state.sessionTimeEntries ?? [];
    if (
      state.timer.purpose !== 'work' ||
      !entries.length ||
      !task.changes ||
      !Object.prototype.hasOwnProperty.call(task.changes, 'timeSpentOnDay')
    ) {
      return state;
    }
    const sessionTimeEntries = applyAbsoluteTimeSpentReplacement(
      entries,
      task.id as string,
      task.changes.timeSpentOnDay,
    );
    return sessionTimeEntries === entries
      ? state
      : { ...state, sessionTimeEntries };
  }),

  on(TaskSharedActions.updateTasks, (state, { tasks }) => {
    const entries = state.sessionTimeEntries ?? [];
    if (state.timer.purpose !== 'work' || !entries.length) {
      return state;
    }
    const sessionTimeEntries = tasks.reduce(
      (acc, task) =>
        task.changes &&
        Object.prototype.hasOwnProperty.call(task.changes, 'timeSpentOnDay')
          ? applyAbsoluteTimeSpentReplacement(
              acc,
              task.id as string,
              task.changes.timeSpentOnDay,
            )
          : acc,
      entries,
    );
    return sessionTimeEntries === entries
      ? state
      : { ...state, sessionTimeEntries };
  }),

  on(__updateMultipleTaskSimple, (state, { taskUpdates }) => {
    const entries = state.sessionTimeEntries ?? [];
    if (state.timer.purpose !== 'work' || !entries.length) {
      return state;
    }
    const sessionTimeEntries = taskUpdates.reduce(
      (acc, task) =>
        task.changes &&
        Object.prototype.hasOwnProperty.call(task.changes, 'timeSpentOnDay')
          ? applyAbsoluteTimeSpentReplacement(
              acc,
              task.id as string,
              task.changes.timeSpentOnDay,
            )
          : acc,
      entries,
    );
    return sessionTimeEntries === entries
      ? state
      : { ...state, sessionTimeEntries };
  }),

  // Rounding a credited day down has already taken the rounded-off part
  // off the task, so the ledger debits that reduction (recomputed from
  // the known total) or is invalidated when no total is known. Rounding
  // up, or rounding another task or day, leaves the entry alone apart
  // from its known total.
  on(roundTimeSpentForDay, (state, { day, taskIds, roundTo, isRoundUp }) => {
    const entries = state.sessionTimeEntries ?? [];
    if (state.timer.purpose !== 'work' || !entries.length) {
      return state;
    }
    const sessionTimeEntries = applyTimeSpentRounding(
      entries,
      taskIds,
      day,
      roundTo,
      isRoundUp,
    );
    return sessionTimeEntries === entries
      ? state
      : { ...state, sessionTimeEntries };
  }),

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
