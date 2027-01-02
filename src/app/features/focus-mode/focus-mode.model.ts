// Timer state - single source of truth
export interface TimerState {
  isRunning: boolean;
  startedAt: number | null;
  elapsed: number;
  duration: number;
  purpose: 'work' | 'break' | null;
  isLongBreak?: boolean;
}

export enum FocusMainUIState {
  Preparation = 'Preparation',
  Countdown = 'Countdown',
  InProgress = 'InProgress',
}

// UI screens enum
export enum FocusScreen {
  Main = 'Main',
  SessionDone = 'SessionDone',
  Break = 'Break',
}

export enum FocusModeMode {
  'Flowtime' = 'Flowtime',
  'Pomodoro' = 'Pomodoro',
  'Countdown' = 'Countdown',
}

// Simplified state structure
export interface FocusModeState {
  // The timer - single source of truth
  timer: TimerState;

  // The UI - what screen to show
  currentScreen: FocusScreen;
  mainState: FocusMainUIState;
  isOverlayShown: boolean;

  // Session metadata
  mode: FocusModeMode;
  currentCycle: number;
  lastCompletedDuration: number;

  // Task tracking during breaks
  pausedTaskId: string | null;

  // Internal flag: tracks if break resume is in progress
  _isResumingBreak: boolean;

  // Internal flag: when true, tick reducer won't auto-stop work timer at duration
  _isOvertimeEnabled: boolean;
}

// Mode strategy interface
export interface FocusModeStrategy {
  readonly initialSessionDuration: number;
  readonly shouldStartBreakAfterSession: boolean;
  readonly shouldAutoStartNextSession: boolean;
  getBreakDuration(cycle: number): { duration: number; isLong: boolean } | null;
}

// Helper functions and type guards for timer
export const isTimerRunning = (timer: TimerState): boolean => {
  return timer.isRunning && timer.purpose !== null;
};

export const isWorkSession = (timer: TimerState): boolean => {
  return timer.purpose === 'work';
};

export const isBreakSession = (timer: TimerState): boolean => {
  return timer.purpose === 'break';
};

/** Time left until a fixed-duration session ends, never negative. */
export const getTimerRemainingMs = (timer: TimerState): number =>
  Math.max(0, timer.duration - timer.elapsed);

/**
 * After incrementCycle, the current cycle is 1 too high for break calculation.
 * This returns the last completed session's cycle, clamped to a minimum of 1.
 */
export const getBreakCycle = (currentCycle: number): number =>
  Math.max(currentCycle - 1, 1);

// Constants for better maintainability
export const FOCUS_MODE_DEFAULTS = {
  SESSION_DURATION: 25 * 60 * 1000, // 25 minutes
  SHORT_BREAK_DURATION: 5 * 60 * 1000, // 5 minutes
  LONG_BREAK_DURATION: 15 * 60 * 1000, // 15 minutes
  CYCLES_BEFORE_LONG_BREAK: 4,
} as const;

/**
 * Default, minimum, and maximum preparation countdown duration, in seconds.
 * Matches the fixed 5s countdown used before `preparationDuration` existed.
 */
export const DEFAULT_PREPARATION_DURATION_SECONDS = 5;
export const MIN_PREPARATION_DURATION_SECONDS = 1;
export const MAX_PREPARATION_DURATION_SECONDS = 60;

/**
 * Effective preparation countdown duration in whole seconds, clamped to [1, 60].
 */
export const getFocusModePreparationDuration = (
  preparationDuration: number | undefined | null,
): number => {
  if (typeof preparationDuration !== 'number' || !Number.isFinite(preparationDuration)) {
    return DEFAULT_PREPARATION_DURATION_SECONDS;
  }
  return Math.min(
    MAX_PREPARATION_DURATION_SECONDS,
    Math.max(MIN_PREPARATION_DURATION_SECONDS, Math.round(preparationDuration)),
  );
};

/**
 * Default ambient focus sound volume, in percent of the main sound volume.
 * Matches the fixed 40% ratio used before `focusModeSoundVolume` existed.
 */
export const DEFAULT_FOCUS_MODE_SOUND_VOLUME = 40;

/**
 * Effective volume (0-100) for the focus-mode tick / white noise. The main
 * sound volume stays the master control: 0 there mutes focus sounds too.
 */
export const getFocusModeSoundVolume = (
  mainVolume: number | undefined | null,
  focusModeSoundVolume: number | undefined | null,
): number => {
  const main = mainVolume || 0;
  const relative = focusModeSoundVolume ?? DEFAULT_FOCUS_MODE_SOUND_VOLUME;
  return Math.round((main * Math.min(Math.max(relative, 0), 100)) / 100);
};

const MINUTE_MS = 60 * 1000;

/**
 * Countdown length for a task: the default, unless the task's remaining
 * estimate is shorter — a 15 min task shouldn't get a 25 min countdown.
 * Rounded up to whole minutes to match the duration slider.
 */
export const getCountdownDurationForTask = (
  defaultDuration: number,
  task: Readonly<{ timeEstimate: number; timeSpent: number }>,
): number => {
  const remaining = task.timeEstimate - task.timeSpent;
  if (remaining <= 0) {
    return defaultDuration;
  }
  return Math.min(defaultDuration, Math.ceil(remaining / MINUTE_MS) * MINUTE_MS);
};
