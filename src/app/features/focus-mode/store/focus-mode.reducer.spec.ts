import {
  focusModeReducer,
  initialState,
  FOCUS_MODE_FEATURE_KEY,
} from './focus-mode.reducer';
import * as a from './focus-mode.actions';
import {
  FocusMainUIState,
  FocusModeMode,
  FocusModeState,
  FocusScreen,
  FOCUS_MODE_DEFAULTS,
} from '../focus-mode.model';
import {
  syncTimeSpent,
  TimeTrackingActions,
} from '../../time-tracking/store/time-tracking.actions';
import {
  removeTimeSpent,
  roundTimeSpentForDay,
} from '../../tasks/store/task.actions';
import { initialTaskState, taskReducer } from '../../tasks/store/task.reducer';
import { Task, TaskState } from '../../tasks/task.model';
import { calcAppliedTimeRemoval } from '../../tasks/util/calc-applied-time-removal';
import { calcAbsoluteTimeSpentReductions } from '../../tasks/util/calc-absolute-time-spent-reductions';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';

describe('FocusModeReducer', () => {
  beforeEach(() => {
    // Clear localStorage before each test
    localStorage.clear();
  });

  describe('initial state', () => {
    it('should return the initial state', () => {
      const action = {} as any;
      const result = focusModeReducer(undefined, action);

      expect(result).toEqual(initialState);
    });

    it('should initialize with idle timer', () => {
      expect(initialState.timer.isRunning).toBe(false);
      expect(initialState.timer.startedAt).toBeNull();
      expect(initialState.timer.elapsed).toBe(0);
      expect(initialState.timer.duration).toBe(0);
      expect(initialState.timer.purpose).toBeNull();
    });

    it('should initialize with Main screen', () => {
      expect(initialState.currentScreen).toBe(FocusScreen.Main);
    });

    it('should initialize with preparation state', () => {
      expect(initialState.mainState).toBe(FocusMainUIState.Preparation);
    });

    it('should initialize with overlay hidden', () => {
      expect(initialState.isOverlayShown).toBe(false);
    });

    it('should initialize with Countdown mode as default', () => {
      expect(initialState.mode).toBe(FocusModeMode.Countdown);
    });

    it('should initialize with cycle 1', () => {
      expect(initialState.currentCycle).toBe(1);
    });

    it('should initialize with zero last completed duration', () => {
      expect(initialState.lastCompletedDuration).toBe(0);
    });
  });

  describe('mode actions', () => {
    it('should set focus mode', () => {
      const action = a.setFocusModeMode({ mode: FocusModeMode.Pomodoro });
      const result = focusModeReducer(initialState, action);

      expect(result.mode).toBe(FocusModeMode.Pomodoro);
    });

    it('should clear a fixed-duration work timer when switching to Flowtime', () => {
      const state = {
        ...initialState,
        mode: FocusModeMode.Pomodoro,
        mainState: FocusMainUIState.InProgress,
        timer: {
          isRunning: true,
          startedAt: Date.now(),
          elapsed: 5 * 60 * 1000,
          duration: FOCUS_MODE_DEFAULTS.SESSION_DURATION,
          purpose: 'work' as const,
        },
        _isOvertimeEnabled: true,
      };

      const result = focusModeReducer(
        state,
        a.setFocusModeMode({ mode: FocusModeMode.Flowtime }),
      );

      expect(result.mode).toBe(FocusModeMode.Flowtime);
      expect(result.timer).toEqual({
        ...state.timer,
        duration: 0,
      });
      expect(result._isOvertimeEnabled).toBe(false);
    });
  });

  describe('overlay actions', () => {
    it('should show focus overlay', () => {
      const action = a.showFocusOverlay();
      const result = focusModeReducer(initialState, action);

      expect(result.isOverlayShown).toBe(true);
    });

    it('should hide focus overlay', () => {
      const state = { ...initialState, isOverlayShown: true };
      const action = a.hideFocusOverlay();
      const result = focusModeReducer(state, action);

      expect(result.isOverlayShown).toBe(false);
    });

    it('should cancel an unstarted preparation countdown when the overlay closes', () => {
      const state = {
        ...initialState,
        isOverlayShown: true,
        mainState: FocusMainUIState.Countdown,
      };

      const result = focusModeReducer(state, a.hideFocusOverlay());

      expect(result.mainState).toBe(FocusMainUIState.Preparation);
    });
  });

  describe('screen navigation actions', () => {
    it('should reset to preparation state on task selection', () => {
      const runningState = focusModeReducer(
        { ...initialState, currentScreen: FocusScreen.Main },
        a.startFocusSession({ duration: 25 * 60 * 1000 }),
      );
      const action = a.selectFocusTask();
      const result = focusModeReducer(runningState, action);

      expect(result.currentScreen).toBe(FocusScreen.Main);
      expect(result.mainState).toBe(FocusMainUIState.Preparation);
      expect(result.timer.purpose).toBeNull();
      expect(result.timer.isRunning).toBe(false);
    });

    it('should stay on main screen for duration selection', () => {
      const action = a.selectFocusDuration();
      const result = focusModeReducer(initialState, action);

      expect(result.currentScreen).toBe(FocusScreen.Main);
      expect(result.mainState).toBe(FocusMainUIState.Preparation);
    });

    it('should enter countdown state when preparation starts', () => {
      const action = a.startFocusPreparation();
      const result = focusModeReducer(initialState, action);

      expect(result.currentScreen).toBe(FocusScreen.Main);
      expect(result.mainState).toBe(FocusMainUIState.Countdown);
    });

    it('should navigate to main screen with preparation state', () => {
      const action = a.navigateToMainScreen();
      const result = focusModeReducer(initialState, action);

      expect(result.currentScreen).toBe(FocusScreen.Main);
      expect(result.mainState).toBe(FocusMainUIState.Preparation);
    });
  });

  describe('session actions', () => {
    it('should start focus session with default duration', () => {
      const action = a.startFocusSession({});
      const result = focusModeReducer(initialState, action);

      expect(result.currentScreen).toBe(FocusScreen.Main);
      expect(result.mainState).toBe(FocusMainUIState.InProgress);
      expect(result.timer.isRunning).toBe(true);
      expect(result.timer.purpose).toBe('work');
      expect(result.timer.duration).toBe(FOCUS_MODE_DEFAULTS.SESSION_DURATION);
      expect(result.timer.elapsed).toBe(0);
      expect(result.timer.startedAt).toBeGreaterThan(0);
    });

    it('should start focus session with custom duration', () => {
      const customDuration = 30 * 60 * 1000; // 30 minutes
      const action = a.startFocusSession({ duration: customDuration });
      const result = focusModeReducer(initialState, action);

      expect(result.timer.duration).toBe(customDuration);
      expect(result.mainState).toBe(FocusMainUIState.InProgress);
    });

    it('should pause focus session', () => {
      const runningState = {
        ...initialState,
        timer: {
          isRunning: true,
          startedAt: Date.now(),
          elapsed: 0,
          duration: 1500000,
          purpose: 'work' as const,
        },
      };

      const action = a.pauseFocusSession({ pausedTaskId: null });
      const result = focusModeReducer(runningState, action);

      expect(result.timer.isRunning).toBe(false);
    });

    it('should update elapsed time when pausing a running focus session', () => {
      spyOn(Date, 'now').and.returnValue(10 * 60 * 1000);
      const runningState = {
        ...initialState,
        timer: {
          isRunning: true,
          startedAt: 2 * 60 * 1000,
          elapsed: 0,
          duration: 1500000,
          purpose: 'work' as const,
        },
      };

      const action = a.pauseFocusSession({ pausedTaskId: null });
      const result = focusModeReducer(runningState, action);

      expect(result.timer.isRunning).toBe(false);
      expect(result.timer.elapsed).toBe(8 * 60 * 1000);
    });

    it('should pause break sessions', () => {
      const breakState = {
        ...initialState,
        timer: {
          isRunning: true,
          startedAt: Date.now(),
          elapsed: 0,
          duration: 300000,
          purpose: 'break' as const,
        },
      };

      const action = a.pauseFocusSession({ pausedTaskId: null });
      const result = focusModeReducer(breakState, action);

      expect(result.timer.isRunning).toBe(false);
    });

    it('should not pause sessions with no purpose (idle)', () => {
      const idleState = {
        ...initialState,
        timer: {
          isRunning: false,
          startedAt: null,
          elapsed: 0,
          duration: 0,
          purpose: null,
        },
      };

      const action = a.pauseFocusSession({ pausedTaskId: null });
      const result = focusModeReducer(idleState, action);

      expect(result).toBe(idleState);
    });

    it('should store pausedTaskId when provided', () => {
      const runningState = {
        ...initialState,
        timer: {
          isRunning: true,
          startedAt: Date.now(),
          elapsed: 0,
          duration: 1500000,
          purpose: 'work' as const,
        },
        pausedTaskId: null,
      };

      const action = a.pauseFocusSession({ pausedTaskId: 'task-123' });
      const result = focusModeReducer(runningState, action);

      expect(result.timer.isRunning).toBe(false);
      expect(result.pausedTaskId).toBe('task-123');
    });

    it('should unpause focus session', () => {
      const pausedState = {
        ...initialState,
        timer: {
          isRunning: false,
          startedAt: Date.now() - 60000,
          elapsed: 60000,
          duration: 1500000,
          purpose: 'work' as const,
        },
      };

      const action = a.unPauseFocusSession();
      const result = focusModeReducer(pausedState, action);

      expect(result.timer.isRunning).toBe(true);
    });

    it('should unpause break session', () => {
      const pausedBreakState = {
        ...initialState,
        timer: {
          isRunning: false,
          startedAt: Date.now() - 60000,
          elapsed: 60000,
          duration: 300000,
          purpose: 'break' as const,
        },
      };

      const action = a.unPauseFocusSession();
      const result = focusModeReducer(pausedBreakState, action);

      expect(result.timer.isRunning).toBe(true);
    });

    it('should not unpause sessions with no purpose (idle)', () => {
      const idleState = {
        ...initialState,
        timer: {
          isRunning: false,
          startedAt: null,
          elapsed: 0,
          duration: 0,
          purpose: null,
        },
      };

      const action = a.unPauseFocusSession();
      const result = focusModeReducer(idleState, action);

      expect(result).toBe(idleState);
    });

    it('should complete focus session', () => {
      const runningState = {
        ...initialState,
        timer: {
          isRunning: true,
          startedAt: Date.now() - 60000,
          elapsed: 60000,
          duration: 1500000,
          purpose: 'work' as const,
        },
      };

      const action = a.completeFocusSession({ isManual: false });
      const result = focusModeReducer(runningState, action);

      expect(result.currentScreen).toBe(FocusScreen.SessionDone);
      expect(result.mainState).toBe(FocusMainUIState.Preparation);
      expect(result.timer.isRunning).toBe(false);
      expect(result.timer.purpose).toBeNull();
      expect(result.lastCompletedDuration).toBe(60000);
    });

    it('should use provided completedDuration when completing a focus session', () => {
      const runningState = {
        ...initialState,
        timer: {
          isRunning: true,
          startedAt: Date.now() - 60000,
          elapsed: 60000,
          duration: 1500000,
          purpose: 'work' as const,
        },
      };

      const action = a.completeFocusSession({
        isManual: false,
        completedDuration: 1500000,
      });
      const result = focusModeReducer(runningState, action);

      expect(result.lastCompletedDuration).toBe(1500000);
    });

    it('should cancel focus session', () => {
      const runningState = {
        ...initialState,
        timer: {
          isRunning: true,
          startedAt: Date.now(),
          elapsed: 0,
          duration: 1500000,
          purpose: 'work' as const,
        },
        currentScreen: FocusScreen.Main,
        isOverlayShown: true,
      };

      const action = a.cancelFocusSession();
      const result = focusModeReducer(runningState, action);

      expect(result.currentScreen).toBe(FocusScreen.Main);
      expect(result.mainState).toBe(FocusMainUIState.Preparation);
      expect(result.timer.isRunning).toBe(false);
      expect(result.timer.purpose).toBeNull();
      expect(result.isOverlayShown).toBe(false);
    });
  });

  describe('break actions', () => {
    it('endFlowtimeSession should be a no-op when timer.purpose !== work', () => {
      const state = {
        ...initialState,
        timer: { ...initialState.timer, purpose: 'break' as const, isRunning: true },
      };
      const action = a.endFlowtimeSession({ pausedTaskId: null });
      const result = focusModeReducer(state, action);
      expect(result).toBe(state);
    });

    it('endFlowtimeSession should pause timer but preserve state', () => {
      const state = {
        ...initialState,
        timer: { ...initialState.timer, purpose: 'work' as const, isRunning: true },
      };
      const action = a.endFlowtimeSession({ pausedTaskId: 'task-abc' });
      const result = focusModeReducer(state, action);
      expect(result.timer.isRunning).toBe(false);
      expect(result.pausedTaskId).toBe('task-abc');
      expect(result.currentScreen).toBe(initialState.currentScreen);
    });

    it('should start break with default duration', () => {
      const action = a.startBreak({});
      const result = focusModeReducer(initialState, action);

      expect(result.currentScreen).toBe(FocusScreen.Break);
      expect(result.mainState).toBe(FocusMainUIState.Preparation);
      expect(result.timer.isRunning).toBe(true);
      expect(result.timer.purpose).toBe('break');
      expect(result.timer.duration).toBe(FOCUS_MODE_DEFAULTS.SHORT_BREAK_DURATION);
      expect(result.timer.isLongBreak).toBe(false);
    });

    it('should start long break', () => {
      const action = a.startBreak({
        duration: FOCUS_MODE_DEFAULTS.LONG_BREAK_DURATION,
        isLongBreak: true,
      });
      const result = focusModeReducer(initialState, action);

      expect(result.timer.isLongBreak).toBe(true);
      expect(result.timer.duration).toBe(FOCUS_MODE_DEFAULTS.LONG_BREAK_DURATION);
    });

    it('should skip break', () => {
      const breakState = {
        ...initialState,
        timer: {
          isRunning: true,
          startedAt: Date.now(),
          elapsed: 0,
          duration: 300000,
          purpose: 'break' as const,
        },
        currentScreen: FocusScreen.Break,
      };

      const action = a.skipBreak({ pausedTaskId: null });
      const result = focusModeReducer(breakState, action);

      expect(result.currentScreen).toBe(FocusScreen.Main);
      expect(result.mainState).toBe(FocusMainUIState.Preparation);
      expect(result.timer.isRunning).toBe(false);
      expect(result.timer.purpose).toBeNull();
    });

    it('should complete break', () => {
      const breakState = {
        ...initialState,
        timer: {
          isRunning: true,
          startedAt: Date.now(),
          elapsed: 0,
          duration: 300000,
          purpose: 'break' as const,
        },
        currentScreen: FocusScreen.Break,
      };

      const action = a.completeBreak({ pausedTaskId: null });
      const result = focusModeReducer(breakState, action);

      expect(result.currentScreen).toBe(FocusScreen.Main);
      expect(result.mainState).toBe(FocusMainUIState.Preparation);
      expect(result.timer.isRunning).toBe(false);
      expect(result.timer.purpose).toBeNull();
    });
  });

  describe('timer tick action', () => {
    beforeEach(() => {
      jasmine.clock().install();
      jasmine.clock().mockDate(new Date(2023, 0, 1, 10, 0, 0));
    });

    afterEach(() => {
      jasmine.clock().uninstall();
    });

    it('should update elapsed time for running timer', () => {
      const startTime = Date.now();
      const runningState = {
        ...initialState,
        timer: {
          isRunning: true,
          startedAt: startTime,
          elapsed: 0,
          duration: 1500000,
          purpose: 'work' as const,
        },
      };

      jasmine.clock().tick(5000); // 5 seconds

      const action = a.tick();
      const result = focusModeReducer(runningState, action);

      expect(result.timer.elapsed).toBe(5000);
    });

    it('should not update elapsed time for stopped timer', () => {
      const stoppedState = {
        ...initialState,
        timer: {
          isRunning: false,
          startedAt: Date.now(),
          elapsed: 60000,
          duration: 1500000,
          purpose: null,
        },
      };

      const action = a.tick();
      const result = focusModeReducer(stoppedState, action);

      expect(result.timer.elapsed).toBe(60000);
    });

    it('should complete work session when duration reached', () => {
      const startTime = Date.now() - 1500000; // Started 25 minutes ago
      const runningState = {
        ...initialState,
        timer: {
          isRunning: true,
          startedAt: startTime,
          elapsed: 1500000,
          duration: 1500000,
          purpose: 'work' as const,
        },
      };

      const action = a.tick();
      const result = focusModeReducer(runningState, action);

      expect(result.timer.isRunning).toBe(false);
      expect(result.lastCompletedDuration).toBe(1500000);
    });

    it('should complete break session when duration reached', () => {
      const startTime = Date.now() - 300000; // Started 5 minutes ago
      const breakState = {
        ...initialState,
        timer: {
          isRunning: true,
          startedAt: startTime,
          elapsed: 300000,
          duration: 300000,
          purpose: 'break' as const,
        },
      };

      const action = a.tick();
      const result = focusModeReducer(breakState, action);

      expect(result.timer.isRunning).toBe(false);
    });

    it('should handle flowtime mode (no duration limit)', () => {
      const startTime = Date.now();
      const flowtimeState = {
        ...initialState,
        mode: FocusModeMode.Flowtime,
        timer: {
          isRunning: true,
          startedAt: startTime,
          elapsed: 0,
          duration: 0, // No duration limit in flowtime
          purpose: 'work' as const,
        },
      };

      jasmine.clock().tick(3600000); // 1 hour

      const action = a.tick();
      const result = focusModeReducer(flowtimeState, action);

      expect(result.timer.isRunning).toBe(true);
      expect(result.timer.elapsed).toBe(3600000);
    });
  });

  describe('adjustRemainingTime', () => {
    const baseTimer = {
      isRunning: true,
      startedAt: Date.now() - 60000,
      elapsed: 60000,
      duration: 25 * 60 * 1000,
      purpose: 'work' as const,
    };

    it('should decrease session goal without affecting elapsed', () => {
      const state = {
        ...initialState,
        mode: FocusModeMode.Countdown,
        timer: { ...baseTimer },
      };

      const result = focusModeReducer(state, a.adjustRemainingTime({ amountMs: -60000 }));

      expect(result.timer.duration).toBe(baseTimer.duration - 60000);
      expect(result.timer.elapsed).toBe(baseTimer.elapsed);
      expect(result.timer.startedAt).toBe(baseTimer.startedAt);
    });

    it('should increase session goal when adding time', () => {
      const state = {
        ...initialState,
        mode: FocusModeMode.Pomodoro,
        timer: { ...baseTimer },
      };

      const result = focusModeReducer(state, a.adjustRemainingTime({ amountMs: 120000 }));

      expect(result.timer.duration).toBe(baseTimer.duration + 120000);
      expect(result.timer.elapsed).toBe(baseTimer.elapsed);
    });

    it('should not change duration for flowtime mode', () => {
      const state = {
        ...initialState,
        mode: FocusModeMode.Flowtime,
        timer: { ...baseTimer, duration: 0 },
      };

      const result = focusModeReducer(state, a.adjustRemainingTime({ amountMs: 60000 }));

      expect(result).toBe(state);
    });
  });

  describe('duration setting', () => {
    it('should set focus session duration', () => {
      const customDuration = 30 * 60 * 1000; // 30 minutes
      const action = a.setFocusSessionDuration({ focusSessionDuration: customDuration });
      const result = focusModeReducer(initialState, action);

      expect(result.timer.duration).toBe(customDuration);
    });
  });

  describe('cycle management', () => {
    it('should increment cycle', () => {
      const action = a.incrementCycle();
      const result = focusModeReducer(initialState, action);

      expect(result.currentCycle).toBe(2);
    });

    it('should reset cycles', () => {
      const state = { ...initialState, currentCycle: 5 };
      const action = a.resetCycles();
      const result = focusModeReducer(state, action);

      expect(result.currentCycle).toBe(1);
    });
  });

  describe('setPausedTaskId (Bug #5954)', () => {
    it('should set pausedTaskId', () => {
      const action = a.setPausedTaskId({ pausedTaskId: 'task-123' });
      const result = focusModeReducer(initialState, action);

      expect(result.pausedTaskId).toBe('task-123');
    });

    it('should clear pausedTaskId when set to null', () => {
      const state = { ...initialState, pausedTaskId: 'task-123' };
      const action = a.setPausedTaskId({ pausedTaskId: null });
      const result = focusModeReducer(state, action);

      expect(result.pausedTaskId).toBeNull();
    });

    it('should preserve other state when setting pausedTaskId', () => {
      const state = { ...initialState, currentCycle: 3, pausedTaskId: 'old-task' };
      const action = a.setPausedTaskId({ pausedTaskId: 'new-task' });
      const result = focusModeReducer(state, action);

      expect(result.pausedTaskId).toBe('new-task');
      expect(result.currentCycle).toBe(3);
    });
  });

  describe('overtime', () => {
    it('should keep work timer running when _isOvertimeEnabled is true and elapsed >= duration', () => {
      const startTime = Date.now() - 1500000;
      const overtimeState = {
        ...initialState,
        _isOvertimeEnabled: true,
        timer: {
          isRunning: true,
          startedAt: startTime,
          elapsed: 1500000,
          duration: 1500000,
          purpose: 'work' as const,
        },
      };

      const result = focusModeReducer(overtimeState, a.tick());

      expect(result.timer.isRunning).toBe(true);
      expect(result.timer.elapsed).toBeGreaterThanOrEqual(1500000);
    });

    it('should still stop work timer when _isOvertimeEnabled is false', () => {
      const startTime = Date.now() - 1500000;
      const normalState = {
        ...initialState,
        _isOvertimeEnabled: false,
        timer: {
          isRunning: true,
          startedAt: startTime,
          elapsed: 1500000,
          duration: 1500000,
          purpose: 'work' as const,
        },
      };

      const result = focusModeReducer(normalState, a.tick());

      expect(result.timer.isRunning).toBe(false);
    });

    it('should still stop break timer even when _isOvertimeEnabled is true', () => {
      const startTime = Date.now() - 300000;
      const breakState = {
        ...initialState,
        _isOvertimeEnabled: true,
        timer: {
          isRunning: true,
          startedAt: startTime,
          elapsed: 300000,
          duration: 300000,
          purpose: 'break' as const,
        },
      };

      const result = focusModeReducer(breakState, a.tick());

      expect(result.timer.isRunning).toBe(false);
    });

    it('setOvertimeEnabled should set the flag', () => {
      const result = focusModeReducer(
        initialState,
        a.setOvertimeEnabled({ enabled: true }),
      );

      expect(result._isOvertimeEnabled).toBe(true);
    });

    it('completeFocusSession should reset _isOvertimeEnabled', () => {
      const state = { ...initialState, _isOvertimeEnabled: true };
      const result = focusModeReducer(state, a.completeFocusSession({ isManual: true }));

      expect(result._isOvertimeEnabled).toBe(false);
    });

    it('cancelFocusSession should reset _isOvertimeEnabled', () => {
      const state = { ...initialState, _isOvertimeEnabled: true };
      const result = focusModeReducer(state, a.cancelFocusSession());

      expect(result._isOvertimeEnabled).toBe(false);
    });
  });

  describe('restoreFocusSessionFromNative (#7855)', () => {
    const NOW = 1_700_000_000_000;

    beforeEach(() => {
      jasmine.clock().install();
      jasmine.clock().mockDate(new Date(NOW));
    });

    afterEach(() => {
      jasmine.clock().uninstall();
    });

    it('restores a running countdown work session with reconstructed elapsed/startedAt', () => {
      const result = focusModeReducer(
        initialState,
        a.restoreFocusSessionFromNative({
          durationMs: 25 * 60 * 1000,
          remainingMs: 10 * 60 * 1000,
          isBreak: false,
          isPaused: false,
        }),
      );

      expect(result.timer.purpose).toBe('work');
      expect(result.timer.duration).toBe(25 * 60 * 1000);
      expect(result.timer.elapsed).toBe(15 * 60 * 1000);
      expect(result.timer.isRunning).toBe(true);
      // startedAt is absolute so the existing tick reducer keeps counting
      // (15 min before NOW; literal avoids mixing - and * operators)
      expect(result.timer.startedAt).toBe(NOW - 900_000);
      expect(result.currentScreen).toBe(FocusScreen.Main);
      expect(result.mainState).toBe(FocusMainUIState.InProgress);
    });

    it('restores a paused session as not running', () => {
      const result = focusModeReducer(
        initialState,
        a.restoreFocusSessionFromNative({
          durationMs: 25 * 60 * 1000,
          remainingMs: 10 * 60 * 1000,
          isBreak: false,
          isPaused: true,
          pausedTaskId: 'paused-task',
        }),
      );

      expect(result.timer.isRunning).toBe(false);
      expect(result.pausedTaskId).toBe('paused-task');
      expect(result.timer.elapsed).toBe(15 * 60 * 1000);
    });

    it('restores a break session on the Break screen', () => {
      const result = focusModeReducer(
        initialState,
        a.restoreFocusSessionFromNative({
          durationMs: 5 * 60 * 1000,
          remainingMs: 2 * 60 * 1000,
          isBreak: true,
          isPaused: false,
        }),
      );

      expect(result.timer.purpose).toBe('break');
      expect(result.timer.isLongBreak).toBe(false);
      expect(result.currentScreen).toBe(FocusScreen.Break);
      expect(result.mainState).toBe(FocusMainUIState.InProgress);
    });

    it('treats durationMs <= 0 as Flowtime, with remainingMs carrying elapsed', () => {
      const result = focusModeReducer(
        initialState,
        a.restoreFocusSessionFromNative({
          durationMs: 0,
          remainingMs: 12 * 60 * 1000,
          isBreak: false,
          isPaused: false,
        }),
      );

      expect(result.timer.duration).toBe(0);
      expect(result.timer.elapsed).toBe(12 * 60 * 1000);
      expect(result.timer.startedAt).toBe(NOW - 720_000);
      // mode forced to Flowtime regardless of the (default Countdown) seed
      expect(result.mode).toBe(FocusModeMode.Flowtime);
    });

    it('keeps a restored Flowtime session running on the next tick (no auto-complete)', () => {
      // initialState.mode defaults to Countdown; without forcing mode=Flowtime
      // the tick reducer would see elapsed(0) >= duration(0) for a work session
      // and immediately stop it — re-losing the session #7855 set out to keep.
      const restored = focusModeReducer(
        initialState,
        a.restoreFocusSessionFromNative({
          durationMs: 0,
          remainingMs: 12 * 60 * 1000,
          isBreak: false,
          isPaused: false,
        }),
      );

      const afterTick = focusModeReducer(restored, a.tick());

      expect(afterTick.timer.purpose).toBe('work');
      expect(afterTick.timer.isRunning).toBe(true);
      expect(afterTick.currentScreen).not.toBe(FocusScreen.SessionDone);
    });

    it('never leaves mode as Flowtime when restoring a fixed-duration session', () => {
      const result = focusModeReducer(
        { ...initialState, mode: FocusModeMode.Flowtime },
        a.restoreFocusSessionFromNative({
          durationMs: 25 * 60 * 1000,
          remainingMs: 10 * 60 * 1000,
          isBreak: false,
          isPaused: false,
        }),
      );

      expect(result.timer.duration).toBe(25 * 60 * 1000);
      expect(result.mode).toBe(FocusModeMode.Countdown);
    });

    it('preserves Pomodoro mode when restoring a fixed-duration session', () => {
      const result = focusModeReducer(
        { ...initialState, mode: FocusModeMode.Pomodoro },
        a.restoreFocusSessionFromNative({
          durationMs: 25 * 60 * 1000,
          remainingMs: 10 * 60 * 1000,
          isBreak: false,
          isPaused: false,
        }),
      );

      expect(result.mode).toBe(FocusModeMode.Pomodoro);
    });

    it('clamps elapsed to 0 if remaining exceeds duration', () => {
      const result = focusModeReducer(
        initialState,
        a.restoreFocusSessionFromNative({
          durationMs: 5 * 60 * 1000,
          remainingMs: 9 * 60 * 1000,
          isBreak: false,
          isPaused: false,
        }),
      );

      expect(result.timer.elapsed).toBe(0);
      expect(result.timer.startedAt).toBe(NOW);
    });
  });

  describe('FOCUS_MODE_FEATURE_KEY', () => {
    it('should export the correct feature key', () => {
      expect(FOCUS_MODE_FEATURE_KEY).toBe('focusMode');
    });
  });
  describe('restoreFocusSession', () => {
    it('re-adopts a running work session so the next tick catches up', () => {
      const tenMinutes = 10 * 60_000;
      const startedAt = Date.now() - tenMinutes;
      const restored = focusModeReducer(
        initialState,
        a.restoreFocusSession({
          timer: {
            isRunning: true,
            startedAt,
            elapsed: 0,
            duration: 25 * 60_000,
            purpose: 'work',
          },
          mode: FocusModeMode.Pomodoro,
          currentCycle: 3,
          pausedTaskId: null,
        }),
      );

      expect(restored.mode).toBe(FocusModeMode.Pomodoro);
      expect(restored.currentCycle).toBe(3);
      expect(restored.currentScreen).toBe(FocusScreen.Main);
      expect(restored.mainState).toBe(FocusMainUIState.InProgress);
      expect(restored.isOverlayShown).toBe(initialState.isOverlayShown);
      const ticked = focusModeReducer(restored, a.tick());
      expect(ticked.timer.elapsed).toBeGreaterThanOrEqual(tenMinutes);
      expect(ticked.timer.isRunning).toBe(true);
    });

    it('re-adopts a paused break on the break screen', () => {
      const restored = focusModeReducer(
        initialState,
        a.restoreFocusSession({
          timer: {
            isRunning: false,
            startedAt: 1_000,
            elapsed: 60_000,
            duration: 5 * 60_000,
            purpose: 'break',
            isLongBreak: false,
          },
          mode: FocusModeMode.Pomodoro,
          currentCycle: 1,
          pausedTaskId: 'task-1',
        }),
      );

      expect(restored.currentScreen).toBe(FocusScreen.Break);
      expect(restored.pausedTaskId).toBe('task-1');
      expect(focusModeReducer(restored, a.tick()).timer.elapsed).toBe(60_000);
    });
  });

  // Discarding a work session must remove exactly the tracked time the
  // session credited, per task and day (#13052). These tests drive the
  // real actions the tracking tick and idle correction dispatch — tick
  // credits carry isFromTrackingTick provenance, idle debits carry the
  // amount actually applied that day — then cancel and inspect what the
  // cancel effect is handed.
  describe('session time ledger (discard)', () => {
    const MIN = 60 * 1000;
    const DAY1 = '2026-01-01';
    const DAY2 = '2026-01-02';

    // A live tracking-tick credit, as TaskService's tick subscription
    // dispatches it.
    const credit = (
      state: FocusModeState,
      taskId: string,
      date: string,
      durationMs: number,
      isBackfill = false,
    ): FocusModeState =>
      focusModeReducer(
        state,
        TimeTrackingActions.addTimeSpent({
          task: { id: taskId } as Task,
          date,
          duration: durationMs,
          isFromTrackingReminder: false,
          isBackfill,
          isFromTrackingTick: true,
        }),
      );

    // A manual same-day entry through addTimeSpentAndSync (Local REST API,
    // tracking reminder, idle-dialog assignment): same action, no tick
    // provenance.
    const manualCredit = (
      state: FocusModeState,
      taskId: string,
      date: string,
      durationMs: number,
    ): FocusModeState =>
      focusModeReducer(
        state,
        TimeTrackingActions.addTimeSpent({
          task: { id: taskId } as Task,
          date,
          duration: durationMs,
          isFromTrackingReminder: false,
          isBackfill: false,
        }),
      );

    // The idle correction's debit, carrying the amount the task reducer
    // actually applied on that day.
    const idleDebit = (
      state: FocusModeState,
      taskId: string,
      date: string,
      appliedDurationMs: number,
    ): FocusModeState =>
      focusModeReducer(
        state,
        a.idleCorrectionRemovedTime({ taskId, date, appliedDurationMs }),
      );

    // The debit TaskService.update reports after a manual absolute edit
    // lowered a day's total by the given amount.
    const manualEditDebit = (
      state: FocusModeState,
      taskId: string,
      date: string,
      appliedDurationMs: number,
    ): FocusModeState =>
      focusModeReducer(
        state,
        a.manualTimeSpentEditRemovedTime({ taskId, date, appliedDurationMs }),
      );

    const startWork = (): FocusModeState =>
      focusModeReducer(initialState, a.startFocusSession({ duration: 25 * MIN }));

    const discard = (state: FocusModeState): FocusModeState =>
      focusModeReducer(state, a.cancelFocusSession());

    it('removes each task only the time credited to it after a task switch', () => {
      // A for 2 minutes, switch to B for 1 minute, discard: A loses 2, B
      // loses 1. Subtracting the 3 minute session from B (the old elapsed
      // based approach) would erase unrelated time B already had.
      let state = startWork();
      state = credit(state, 'task-a', DAY1, 2 * MIN);
      state = credit(state, 'task-b', DAY1, 1 * MIN);

      const result = discard(state);

      expect(result.discardedSessionTimeEntries).toEqual([
        { taskId: 'task-a', date: DAY1, durationMs: 2 * MIN },
        { taskId: 'task-b', date: DAY1, durationMs: 1 * MIN },
      ]);
      expect(result.sessionTimeEntries).toEqual([]);
    });

    it('keeps the day each credit was attributed to across midnight', () => {
      let state = startWork();
      state = credit(state, 'task-a', DAY1, 90 * 1000);
      state = credit(state, 'task-a', DAY2, 30 * 1000);

      expect(discard(state).discardedSessionTimeEntries).toEqual([
        { taskId: 'task-a', date: DAY1, durationMs: 90 * 1000 },
        { taskId: 'task-a', date: DAY2, durationMs: 30 * 1000 },
      ]);
    });

    it('does not count credits from before the session or during a break', () => {
      // Tracking before the session starts is pre-existing time.
      let state = credit(initialState, 'task-a', DAY1, 10 * MIN);
      state = focusModeReducer(state, a.startFocusSession({ duration: 25 * MIN }));
      state = credit(state, 'task-a', DAY1, 2 * MIN);

      expect(discard(state).discardedSessionTimeEntries).toEqual([
        { taskId: 'task-a', date: DAY1, durationMs: 2 * MIN },
      ]);

      // Tracking during a break belongs to no work session.
      let breakState = startWork();
      breakState = credit(breakState, 'task-a', DAY1, 2 * MIN);
      breakState = focusModeReducer(
        breakState,
        a.completeFocusSession({ isManual: true }),
      );
      breakState = focusModeReducer(breakState, a.startBreak({}));
      breakState = credit(breakState, 'task-a', DAY1, 5 * MIN);

      expect(discard(breakState).discardedSessionTimeEntries).toEqual([]);
    });

    it('keeps the ledger across pause and resume; the paused gap credits nothing', () => {
      let state = startWork();
      state = credit(state, 'task-a', DAY1, 1 * MIN);
      state = focusModeReducer(state, a.pauseFocusSession({ pausedTaskId: 'task-a' }));
      // No tick credits arrive while paused, however long the pause lasts.
      state = focusModeReducer(state, a.unPauseFocusSession());
      state = credit(state, 'task-a', DAY1, 30 * 1000);

      expect(discard(state).discardedSessionTimeEntries).toEqual([
        { taskId: 'task-a', date: DAY1, durationMs: 90 * 1000 },
      ]);
    });

    it('discards while paused, and ignores the timer elapsed time', () => {
      let state = startWork();
      state = credit(state, 'task-a', DAY1, 2 * MIN);
      state = focusModeReducer(state, a.pauseFocusSession({ pausedTaskId: 'task-a' }));
      // Timer elapsed can differ from credited tracking time (sleep, wake-up
      // ticks, idle correction); only the credited amount may be removed.
      state = { ...state, timer: { ...state.timer, elapsed: 10 * MIN } };

      expect(discard(state).discardedSessionTimeEntries).toEqual([
        { taskId: 'task-a', date: DAY1, durationMs: 2 * MIN },
      ]);
    });

    it('subtracts an idle correction already removed, instead of removing it twice', () => {
      let state = startWork();
      state = credit(state, 'task-a', DAY1, 5 * MIN);
      // Idle correction takes 2 minutes back off the task, same day.
      state = idleDebit(state, 'task-a', DAY1, 2 * MIN);

      expect(discard(state).discardedSessionTimeEntries).toEqual([
        { taskId: 'task-a', date: DAY1, durationMs: 3 * MIN },
      ]);
    });

    it('idle at midnight applying nothing leaves yesterday whole for discard', () => {
      // Session credited 5 minutes yesterday, today holds nothing. The idle
      // removal is attributed to today and clamped to today's balance, so
      // it applies 0 — the idle effect dispatches no debit at all, and
      // discard must still remove yesterday's full 5 minutes. Debiting the
      // requested 2 minutes from yesterday (the old cross-day debit) left
      // 2 minutes of the discarded session behind.
      let state = startWork();
      state = credit(state, 'task-a', DAY1, 5 * MIN);
      state = idleDebit(state, 'task-a', DAY2, 0);

      expect(discard(state).discardedSessionTimeEntries).toEqual([
        { taskId: 'task-a', date: DAY1, durationMs: 5 * MIN },
      ]);
    });

    it('idle at midnight eating pre-existing today time leaves yesterday whole', () => {
      // Today already holds 10 unrelated minutes, so the idle removal
      // attributed to today applies its full 2 minutes — off today's
      // pre-existing time, not off the session. Yesterday's entry must not
      // be drained for it; discard removes the session's 5 minutes.
      let state = startWork();
      state = credit(state, 'task-a', DAY1, 5 * MIN);
      state = idleDebit(state, 'task-a', DAY2, 2 * MIN);

      expect(discard(state).discardedSessionTimeEntries).toEqual([
        { taskId: 'task-a', date: DAY1, durationMs: 5 * MIN },
      ]);
    });

    it('an idle debit larger than the same-day credit floors at zero, other days untouched', () => {
      // Same-day balance included pre-existing time, so the applied idle
      // removal (5) exceeds what the session credited today (2). The
      // same-day entry floors at zero; yesterday's entry is not drained
      // for the remainder.
      let state = startWork();
      state = credit(state, 'task-a', DAY1, 3 * MIN);
      state = credit(state, 'task-a', DAY2, 2 * MIN);
      state = idleDebit(state, 'task-a', DAY2, 5 * MIN);

      expect(discard(state).discardedSessionTimeEntries).toEqual([
        { taskId: 'task-a', date: DAY1, durationMs: 3 * MIN },
      ]);
    });

    it('an idle debit for another task leaves this session entries alone', () => {
      let state = startWork();
      state = credit(state, 'task-a', DAY1, 2 * MIN);
      state = credit(state, 'task-b', DAY1, 1 * MIN);
      state = idleDebit(state, 'task-b', DAY1, 1 * MIN);

      expect(discard(state).discardedSessionTimeEntries).toEqual([
        { taskId: 'task-a', date: DAY1, durationMs: 2 * MIN },
      ]);
    });

    it('does not capture a manual same-day entry while running or paused', () => {
      // addTimeSpentAndSync entries (REST bridge, tracking reminder, idle
      // assignment) share the credit action but carry no tick provenance.
      // Capturing them would delete hand-logged time on discard.
      let state = startWork();
      state = credit(state, 'task-a', DAY1, 2 * MIN);
      state = manualCredit(state, 'task-a', DAY1, 30 * MIN);
      state = focusModeReducer(state, a.pauseFocusSession({ pausedTaskId: 'task-a' }));
      state = manualCredit(state, 'task-a', DAY1, 15 * MIN);

      expect(discard(state).discardedSessionTimeEntries).toEqual([
        { taskId: 'task-a', date: DAY1, durationMs: 2 * MIN },
      ]);
    });

    it('completing the session keeps its time; a later cancel discards nothing', () => {
      let state = startWork();
      state = credit(state, 'task-a', DAY1, 2 * MIN);
      state = focusModeReducer(state, a.completeFocusSession({ isManual: true }));

      expect(state.sessionTimeEntries).toEqual([]);
      expect(discard(state).discardedSessionTimeEntries).toEqual([]);
    });

    it('ignores back-filled time logged during the session', () => {
      let state = startWork();
      state = credit(state, 'task-a', DAY1, 2 * MIN);
      state = credit(state, 'task-a', DAY1, 30 * MIN, true);

      expect(discard(state).discardedSessionTimeEntries).toEqual([
        { taskId: 'task-a', date: DAY1, durationMs: 2 * MIN },
      ]);
    });

    it('clearing discarded entries prevents a second removal', () => {
      let state = startWork();
      state = credit(state, 'task-a', DAY1, 2 * MIN);
      state = discard(state);
      expect(state.discardedSessionTimeEntries?.length).toBe(1);

      state = focusModeReducer(state, a.clearDiscardedSessionTime());
      expect(state.discardedSessionTimeEntries).toEqual([]);
      expect(discard(state).discardedSessionTimeEntries).toEqual([]);
    });

    it('restoring a session starts an empty ledger', () => {
      let state = startWork();
      state = credit(state, 'task-a', DAY1, 2 * MIN);
      const restored = focusModeReducer(
        state,
        a.restoreFocusSession({
          timer: state.timer,
          mode: state.mode,
          currentCycle: 1,
          pausedTaskId: 'task-a',
        }),
      );

      expect(restored.sessionTimeEntries).toEqual([]);
    });

    // Both reducers together, the way the store runs them: the task
    // reducer owns the day balances and clamps removals, the focus reducer
    // owns the ledger. Existing time, a manual entry and idle at midnight
    // must all survive a discard of the session's own tracked time.
    it('integration: existing time + manual entry + idle at midnight, then discard', () => {
      const taskA = {
        id: 'task-a',
        parentId: undefined,
        subTaskIds: [],
        // 10 pre-existing minutes today, none yesterday.
        timeSpentOnDay: { [DAY2]: 10 * MIN },
        timeSpent: 10 * MIN,
      } as unknown as Task;
      let tasks: TaskState = {
        ...initialTaskState,
        ids: ['task-a'],
        entities: { 'task-a': taskA },
        currentTaskId: 'task-a',
      };
      let focus = startWork();
      const both = (action: { type: string }): void => {
        tasks = taskReducer(tasks, action);
        focus = focusModeReducer(focus, action);
      };

      // Session tracks 5 minutes before midnight.
      both(
        TimeTrackingActions.addTimeSpent({
          task: taskA,
          date: DAY1,
          duration: 5 * MIN,
          isFromTrackingReminder: false,
          isFromTrackingTick: true,
        }),
      );
      // User hand-logs 30 minutes today mid-session (no tick provenance).
      both(
        TimeTrackingActions.addTimeSpent({
          task: taskA,
          date: DAY2,
          duration: 30 * MIN,
          isFromTrackingReminder: false,
          isBackfill: false,
        }),
      );
      expect(tasks.entities['task-a']!.timeSpentOnDay).toEqual({
        [DAY1]: 5 * MIN,
        [DAY2]: 40 * MIN,
      });

      // Idle correction after midnight: removal attributed to today,
      // applied amount computed from today's balance exactly as
      // TaskService.removeTimeSpent does, then reported to the ledger.
      const appliedIdleMs = calcAppliedTimeRemoval(
        tasks.entities['task-a']!.timeSpentOnDay,
        DAY2,
        2 * MIN,
      );
      expect(appliedIdleMs).toBe(2 * MIN);
      both(removeTimeSpent({ id: 'task-a', date: DAY2, duration: 2 * MIN }));
      focus = idleDebit(focus, 'task-a', DAY2, appliedIdleMs);
      expect(tasks.entities['task-a']!.timeSpentOnDay[DAY2]).toBe(38 * MIN);

      // Discard hands the cancel effect exactly yesterday's session credit:
      // not the manual entry, not today's pre-existing time, and not
      // reduced by the idle removal that landed on today.
      focus = discard(focus);
      expect(focus.discardedSessionTimeEntries).toEqual([
        { taskId: 'task-a', date: DAY1, durationMs: 5 * MIN },
      ]);

      // Applying that removal leaves today exactly as idle left it.
      for (const entry of focus.discardedSessionTimeEntries ?? []) {
        tasks = taskReducer(
          tasks,
          removeTimeSpent({
            id: entry.taskId,
            date: entry.date,
            duration: entry.durationMs,
          }),
        );
      }
      expect(tasks.entities['task-a']!.timeSpentOnDay).toEqual({
        [DAY1]: 0,
        [DAY2]: 38 * MIN,
      });
    });

    it('integration: idle at midnight with an empty today applies nothing', () => {
      const taskA = {
        id: 'task-a',
        parentId: undefined,
        subTaskIds: [],
        timeSpentOnDay: {},
        timeSpent: 0,
      } as unknown as Task;
      let tasks: TaskState = {
        ...initialTaskState,
        ids: ['task-a'],
        entities: { 'task-a': taskA },
        currentTaskId: 'task-a',
      };
      let focus = startWork();
      const tickCredit = TimeTrackingActions.addTimeSpent({
        task: taskA,
        date: DAY1,
        duration: 5 * MIN,
        isFromTrackingReminder: false,
        isFromTrackingTick: true,
      });
      tasks = taskReducer(tasks, tickCredit);
      focus = focusModeReducer(focus, tickCredit);

      // Idle removal of 2 minutes attributed to today: today is empty, so
      // the task reducer applies 0 and the idle effect dispatches no debit.
      const appliedIdleMs = calcAppliedTimeRemoval(
        tasks.entities['task-a']!.timeSpentOnDay,
        DAY2,
        2 * MIN,
      );
      expect(appliedIdleMs).toBe(0);
      tasks = taskReducer(
        tasks,
        removeTimeSpent({ id: 'task-a', date: DAY2, duration: 2 * MIN }),
      );
      expect(tasks.entities['task-a']!.timeSpentOnDay[DAY1]).toBe(5 * MIN);
      expect(tasks.entities['task-a']!.timeSpentOnDay[DAY2]).toBe(0);

      // Discard still removes the full session credit from yesterday.
      focus = discard(focus);
      expect(focus.discardedSessionTimeEntries).toEqual([
        { taskId: 'task-a', date: DAY1, durationMs: 5 * MIN },
      ]);
    });

    it('a manual edit debit for another task or day leaves this entry alone', () => {
      let state = startWork();
      state = credit(state, 'task-a', DAY1, 5 * MIN);
      state = manualEditDebit(state, 'task-b', DAY1, 5 * MIN);
      state = manualEditDebit(state, 'task-a', DAY2, 5 * MIN);

      expect(discard(state).discardedSessionTimeEntries).toEqual([
        { taskId: 'task-a', date: DAY1, durationMs: 5 * MIN },
      ]);
    });

    // Both reducers together, with the manual absolute edit dispatched
    // the way TaskService.update does it: a debit per day that went
    // down, carrying the new total, then updateTask with the day's new
    // total. The edit removes that time, so discard must not remove it
    // again from the time that was there before the session, and the
    // reducer's own absolute-replacement handling must not debit the
    // reported reduction a second time.
    describe('integration: manual absolute day edit, then discard', () => {
      const setup = () => {
        const taskA = {
          id: 'task-a',
          parentId: undefined,
          subTaskIds: [],
          // 8 pre-existing minutes today.
          timeSpentOnDay: { [DAY1]: 8 * MIN },
          timeSpent: 8 * MIN,
        } as unknown as Task;
        let tasks: TaskState = {
          ...initialTaskState,
          ids: ['task-a'],
          entities: { 'task-a': taskA },
          currentTaskId: 'task-a',
        };
        let focus = startWork();
        const both = (action: { type: string }): void => {
          tasks = taskReducer(tasks, action);
          focus = focusModeReducer(focus, action);
        };

        // The session tracks 5 minutes: the day now holds 13.
        both(
          TimeTrackingActions.addTimeSpent({
            task: taskA,
            date: DAY1,
            duration: 5 * MIN,
            isFromTrackingReminder: false,
            isFromTrackingTick: true,
          }),
        );
        expect(tasks.entities['task-a']!.timeSpentOnDay[DAY1]).toBe(13 * MIN);

        const manualAbsoluteEdit = (nextTimeSpentOnDay: {
          [date: string]: number;
        }): void => {
          const reductions = calcAbsoluteTimeSpentReductions(
            tasks.entities['task-a']!.timeSpentOnDay,
            nextTimeSpentOnDay,
          );
          reductions.forEach(({ date, appliedDurationMs }) =>
            both(
              a.manualTimeSpentEditRemovedTime({
                taskId: 'task-a',
                date,
                appliedDurationMs,
                newDayTotalMs: nextTimeSpentOnDay[date] ?? 0,
              }),
            ),
          );
          both(
            TaskSharedActions.updateTask({
              task: {
                id: 'task-a',
                changes: { timeSpentOnDay: nextTimeSpentOnDay },
              },
            }),
          );
        };

        const discardAndApply = (): void => {
          focus = discard(focus);
          for (const entry of focus.discardedSessionTimeEntries ?? []) {
            tasks = taskReducer(
              tasks,
              removeTimeSpent({
                id: entry.taskId,
                date: entry.date,
                duration: entry.durationMs,
              }),
            );
          }
        };

        return {
          manualAbsoluteEdit,
          discardAndApply,
          dayTotal: () => tasks.entities['task-a']!.timeSpentOnDay[DAY1],
          discarded: () => focus.discardedSessionTimeEntries,
        };
      };

      it('editing the day back to its pre-session total leaves nothing to discard', () => {
        const { manualAbsoluteEdit, discardAndApply, dayTotal, discarded } = setup();

        // The user sets today back to 8 minutes, removing the session's
        // 5 by hand. Discard must not take another 5 off the 8 that
        // were there before the session.
        manualAbsoluteEdit({ [DAY1]: 8 * MIN });
        expect(dayTotal()).toBe(8 * MIN);

        discardAndApply();
        expect(discarded()).toEqual([]);
        expect(dayTotal()).toBe(8 * MIN);
      });

      it('a partial edit debits only the part already removed', () => {
        const { manualAbsoluteEdit, discardAndApply, dayTotal, discarded } = setup();

        // 13 edited down to 10: 3 of the session's 5 are already gone,
        // so discard removes the remaining 2 and the pre-existing 8
        // survive whole.
        manualAbsoluteEdit({ [DAY1]: 10 * MIN });

        discardAndApply();
        expect(discarded()).toEqual([
          { taskId: 'task-a', date: DAY1, durationMs: 2 * MIN },
        ]);
        expect(dayTotal()).toBe(8 * MIN);
      });

      it('raising the day total keeps the session credit for discard', () => {
        const { manualAbsoluteEdit, discardAndApply, dayTotal, discarded } = setup();

        // 13 edited up to 20: the extra 7 are hand-logged and stay,
        // the session's 5 still come off on discard.
        manualAbsoluteEdit({ [DAY1]: 20 * MIN });

        discardAndApply();
        expect(discarded()).toEqual([
          { taskId: 'task-a', date: DAY1, durationMs: 5 * MIN },
        ]);
        expect(dayTotal()).toBe(15 * MIN);
      });
    });

    // Absolute replacements with no manual-edit report -- a synced
    // remote updateTask overwriting the whole timeSpentOnDay map, a
    // worklog edit, a bulk update -- and rounding the day. Both replace
    // the day's total outright, so the ledger must debit the reduction
    // in the reducer or discard removes the same time again from
    // pre-existing time.
    describe('integration: unreported absolute replacement and rounding, then discard', () => {
      const setup = (liveMinutes: number, withSnapshot = true) => {
        const taskA = {
          id: 'task-a',
          parentId: undefined,
          subTaskIds: [],
          // 8 pre-existing minutes today.
          timeSpentOnDay: { [DAY1]: 8 * MIN },
          timeSpent: 8 * MIN,
        } as unknown as Task;
        let tasks: TaskState = {
          ...initialTaskState,
          ids: ['task-a'],
          entities: { 'task-a': taskA },
          currentTaskId: 'task-a',
        };
        let focus = startWork();
        const both = (action: { type: string }): void => {
          tasks = taskReducer(tasks, action);
          focus = focusModeReducer(focus, action);
        };

        // The session tracks liveMinutes: the day now holds 8 + live.
        // With a snapshot the tick action carries the task as it was
        // before the credit, as TaskService's tick subscription
        // dispatches it; without one the ledger never sees a day total.
        both(
          TimeTrackingActions.addTimeSpent({
            task: withSnapshot ? taskA : ({ id: 'task-a' } as Task),
            date: DAY1,
            duration: liveMinutes * MIN,
            isFromTrackingReminder: false,
            isFromTrackingTick: true,
          }),
        );
        expect(tasks.entities['task-a']!.timeSpentOnDay[DAY1]).toBe(
          (8 + liveMinutes) * MIN,
        );

        const discardAndApply = (): void => {
          focus = discard(focus);
          for (const entry of focus.discardedSessionTimeEntries ?? []) {
            tasks = taskReducer(
              tasks,
              removeTimeSpent({
                id: entry.taskId,
                date: entry.date,
                duration: entry.durationMs,
              }),
            );
          }
        };

        return {
          both,
          discardAndApply,
          dayTotal: () => tasks.entities['task-a']!.timeSpentOnDay[DAY1],
          discarded: () => focus.discardedSessionTimeEntries,
        };
      };

      it('a remote full-map updateTask back to the pre-session total leaves nothing to discard', () => {
        const { both, discardAndApply, dayTotal, discarded } = setup(5);
        expect(dayTotal()).toBe(13 * MIN);

        // No manual-edit report: the whole map is overwritten with the
        // pre-session total, as a synced remote op would.
        both(
          TaskSharedActions.updateTask({
            task: {
              id: 'task-a',
              changes: { timeSpentOnDay: { [DAY1]: 8 * MIN } },
            },
          }),
        );
        expect(dayTotal()).toBe(8 * MIN);

        discardAndApply();
        expect(discarded()).toEqual([]);
        expect(dayTotal()).toBe(8 * MIN);
      });

      it('a remote partial replacement debits only the part already removed', () => {
        const { both, discardAndApply, dayTotal, discarded } = setup(5);

        both(
          TaskSharedActions.updateTask({
            task: {
              id: 'task-a',
              changes: { timeSpentOnDay: { [DAY1]: 10 * MIN } },
            },
          }),
        );

        discardAndApply();
        expect(discarded()).toEqual([
          { taskId: 'task-a', date: DAY1, durationMs: 2 * MIN },
        ]);
        expect(dayTotal()).toBe(8 * MIN);
      });

      it('a remote replacement raising the total keeps the session credit', () => {
        const { both, discardAndApply, dayTotal, discarded } = setup(5);

        both(
          TaskSharedActions.updateTask({
            task: {
              id: 'task-a',
              changes: { timeSpentOnDay: { [DAY1]: 20 * MIN } },
            },
          }),
        );

        discardAndApply();
        expect(discarded()).toEqual([
          { taskId: 'task-a', date: DAY1, durationMs: 5 * MIN },
        ]);
        expect(dayTotal()).toBe(15 * MIN);
      });

      it('a bulk updateTasks replacement debits the ledger too', () => {
        const { both, discardAndApply, dayTotal, discarded } = setup(5);

        both(
          TaskSharedActions.updateTasks({
            tasks: [
              {
                id: 'task-a',
                changes: { timeSpentOnDay: { [DAY1]: 8 * MIN } },
              },
            ],
          }),
        );
        expect(dayTotal()).toBe(8 * MIN);

        discardAndApply();
        expect(discarded()).toEqual([]);
        expect(dayTotal()).toBe(8 * MIN);
      });

      it('an updateTask without timeSpentOnDay leaves the ledger alone', () => {
        const { both, discardAndApply, dayTotal, discarded } = setup(5);

        both(
          TaskSharedActions.updateTask({
            task: { id: 'task-a', changes: { title: 'Renamed' } },
          }),
        );

        discardAndApply();
        expect(discarded()).toEqual([
          { taskId: 'task-a', date: DAY1, durationMs: 5 * MIN },
        ]);
        expect(dayTotal()).toBe(8 * MIN);
      });

      it('a manual entry raises the known total a remote replacement is measured against', () => {
        const { both, discardAndApply, dayTotal, discarded } = setup(5);

        // Hand-logged 10 minutes on top of 8 + 5: the day holds 23, of
        // which only 5 are the session's.
        both(
          TimeTrackingActions.addTimeSpent({
            task: {
              id: 'task-a',
              timeSpentOnDay: { [DAY1]: 13 * MIN },
            } as unknown as Task,
            date: DAY1,
            duration: 10 * MIN,
            isFromTrackingReminder: false,
          }),
        );
        expect(dayTotal()).toBe(23 * MIN);

        // A remote replacement down to 18 removes 5 -- the session's
        // credit, measured against 23, not against the stale 13.
        both(
          TaskSharedActions.updateTask({
            task: {
              id: 'task-a',
              changes: { timeSpentOnDay: { [DAY1]: 18 * MIN } },
            },
          }),
        );

        discardAndApply();
        expect(discarded()).toEqual([]);
        expect(dayTotal()).toBe(18 * MIN);
      });

      it('rounding the day down debits the rounded-off part', () => {
        const { both, discardAndApply, dayTotal, discarded } = setup(4);
        expect(dayTotal()).toBe(12 * MIN);

        // 8 pre-existing + 4 session, rounded to the nearest 5 minutes:
        // 12 becomes 10, already taking 2 of the session's 4 off.
        both(
          roundTimeSpentForDay({
            day: DAY1,
            taskIds: ['task-a'],
            roundTo: '5M',
            isRoundUp: false,
          }),
        );
        expect(dayTotal()).toBe(10 * MIN);

        discardAndApply();
        expect(discarded()).toEqual([
          { taskId: 'task-a', date: DAY1, durationMs: 2 * MIN },
        ]);
        expect(dayTotal()).toBe(8 * MIN);
      });

      it('rounding the day up keeps the whole session credit', () => {
        const { both, discardAndApply, dayTotal, discarded } = setup(4);

        both(
          roundTimeSpentForDay({
            day: DAY1,
            taskIds: ['task-a'],
            roundTo: '5M',
            isRoundUp: true,
          }),
        );
        expect(dayTotal()).toBe(15 * MIN);

        discardAndApply();
        expect(discarded()).toEqual([
          { taskId: 'task-a', date: DAY1, durationMs: 4 * MIN },
        ]);
        expect(dayTotal()).toBe(11 * MIN);
      });

      it('with no known day total, a replacement invalidates the entry instead of guessing', () => {
        const { both, discardAndApply, dayTotal, discarded } = setup(5, false);
        expect(dayTotal()).toBe(13 * MIN);

        both(
          TaskSharedActions.updateTask({
            task: {
              id: 'task-a',
              changes: { timeSpentOnDay: { [DAY1]: 8 * MIN } },
            },
          }),
        );

        // Under-removal is the safe side: the pre-existing 8 survive.
        discardAndApply();
        expect(discarded()).toEqual([]);
        expect(dayTotal()).toBe(8 * MIN);
      });

      it('with no known day total, rounding invalidates the entry instead of guessing', () => {
        const { both, discardAndApply, dayTotal, discarded } = setup(4, false);
        expect(dayTotal()).toBe(12 * MIN);

        both(
          roundTimeSpentForDay({
            day: DAY1,
            taskIds: ['task-a'],
            roundTo: '5M',
            isRoundUp: false,
          }),
        );
        expect(dayTotal()).toBe(10 * MIN);

        discardAndApply();
        expect(discarded()).toEqual([]);
        expect(dayTotal()).toBe(10 * MIN);
      });

      it('a remote removeTimeSpent debits the ledger, no local report follows it', () => {
        const { both, discardAndApply, dayTotal, discarded } = setup(5);
        expect(dayTotal()).toBe(13 * MIN);

        // Replayed from another client: meta.isRemote, and no
        // idleCorrectionRemovedTime is dispatched for it locally. The
        // 5 minutes are already off the task, so discard must not
        // remove them again from the pre-existing 8.
        const action = removeTimeSpent({
          id: 'task-a',
          date: DAY1,
          duration: 5 * MIN,
        });
        both({ ...action, meta: { ...action.meta, isRemote: true } });
        expect(dayTotal()).toBe(8 * MIN);

        discardAndApply();
        expect(discarded()).toEqual([]);
        expect(dayTotal()).toBe(8 * MIN);
      });

      it('a partial remote removal debits only the applied part', () => {
        const { both, discardAndApply, dayTotal, discarded } = setup(5);

        const action = removeTimeSpent({
          id: 'task-a',
          date: DAY1,
          duration: 2 * MIN,
        });
        both({ ...action, meta: { ...action.meta, isRemote: true } });
        expect(dayTotal()).toBe(11 * MIN);

        discardAndApply();
        expect(discarded()).toEqual([
          { taskId: 'task-a', date: DAY1, durationMs: 3 * MIN },
        ]);
        expect(dayTotal()).toBe(8 * MIN);
      });

      it('a remote removal larger than the day clamps to the day balance', () => {
        const { both, discardAndApply, dayTotal, discarded } = setup(5);

        const action = removeTimeSpent({
          id: 'task-a',
          date: DAY1,
          duration: 20 * MIN,
        });
        both({ ...action, meta: { ...action.meta, isRemote: true } });
        expect(dayTotal()).toBe(0);

        discardAndApply();
        expect(discarded()).toEqual([]);
        expect(dayTotal()).toBe(0);
      });

      it('with no known day total, a remote removal invalidates the entry', () => {
        const { both, discardAndApply, dayTotal, discarded } = setup(5, false);
        expect(dayTotal()).toBe(13 * MIN);

        const action = removeTimeSpent({
          id: 'task-a',
          date: DAY1,
          duration: 5 * MIN,
        });
        both({ ...action, meta: { ...action.meta, isRemote: true } });
        expect(dayTotal()).toBe(8 * MIN);

        // The applied amount cannot be measured without a known total,
        // so discard under-removes and the pre-existing 8 survive.
        discardAndApply();
        expect(discarded()).toEqual([]);
        expect(dayTotal()).toBe(8 * MIN);
      });

      it('a remote sync credit raises the total a replacement is measured against', () => {
        const { both, discardAndApply, dayTotal, discarded } = setup(5);

        // Another client tracked 3 more minutes: 8 pre-existing + 5
        // session + 3 remote. The remote time is not the session's.
        const action = syncTimeSpent({
          taskId: 'task-a',
          date: DAY1,
          duration: 3 * MIN,
        });
        both({ ...action, meta: { ...action.meta, isRemote: true } });
        expect(dayTotal()).toBe(16 * MIN);

        // A replacement down to 11 removes the session's 5, measured
        // against 16. Measured against the stale 13 it would debit
        // only 2 and discard would eat the remote 3.
        both(
          TaskSharedActions.updateTask({
            task: {
              id: 'task-a',
              changes: { timeSpentOnDay: { [DAY1]: 11 * MIN } },
            },
          }),
        );

        discardAndApply();
        expect(discarded()).toEqual([]);
        expect(dayTotal()).toBe(11 * MIN);
      });

      it('a remote sync credit survives discard on its own', () => {
        const { both, discardAndApply, dayTotal, discarded } = setup(5);

        const action = syncTimeSpent({
          taskId: 'task-a',
          date: DAY1,
          duration: 3 * MIN,
        });
        both({ ...action, meta: { ...action.meta, isRemote: true } });
        expect(dayTotal()).toBe(16 * MIN);

        discardAndApply();
        expect(discarded()).toEqual([
          { taskId: 'task-a', date: DAY1, durationMs: 5 * MIN },
        ]);
        expect(dayTotal()).toBe(11 * MIN);
      });

      it('a local syncTimeSpent is a no-op for the ledger too', () => {
        const { both, discardAndApply, dayTotal, discarded } = setup(5);

        // Local dispatch: the task reducer ignores it (the ticks
        // already landed), so the known total must not move either.
        both(syncTimeSpent({ taskId: 'task-a', date: DAY1, duration: 3 * MIN }));
        expect(dayTotal()).toBe(13 * MIN);

        discardAndApply();
        expect(discarded()).toEqual([
          { taskId: 'task-a', date: DAY1, durationMs: 5 * MIN },
        ]);
        expect(dayTotal()).toBe(8 * MIN);
      });

      it('a manual entry with a stale task snapshot cannot lower the known total', () => {
        const { both, discardAndApply, dayTotal, discarded } = setup(5);

        // Hand-logged 3 minutes, but the caller's task snapshot still
        // shows the pre-session 8 while the day actually holds 13.
        // The task reducer adds the 3 to the real balance (16); the
        // snapshot's implied total (11) must not become the baseline.
        both(
          TimeTrackingActions.addTimeSpent({
            task: {
              id: 'task-a',
              timeSpentOnDay: { [DAY1]: 8 * MIN },
            } as unknown as Task,
            date: DAY1,
            duration: 3 * MIN,
            isFromTrackingReminder: false,
          }),
        );
        expect(dayTotal()).toBe(16 * MIN);

        // A replacement down to 11 removes the session's 5, measured
        // against 16. Against the stale 11 it would debit nothing and
        // discard would leave 6, eating hand-logged time.
        both(
          TaskSharedActions.updateTask({
            task: {
              id: 'task-a',
              changes: { timeSpentOnDay: { [DAY1]: 11 * MIN } },
            },
          }),
        );

        discardAndApply();
        expect(discarded()).toEqual([]);
        expect(dayTotal()).toBe(11 * MIN);
      });
    });
  });
});
