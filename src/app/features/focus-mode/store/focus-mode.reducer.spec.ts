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
import { TimeTrackingActions } from '../../time-tracking/store/time-tracking.actions';
import { removeTimeSpent } from '../../tasks/store/task.actions';
import { Task } from '../../tasks/task.model';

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
  // real credit/removal actions the tracking tick and idle correction
  // dispatch, then cancel and inspect what the cancel effect is handed.
  describe('session time ledger (discard)', () => {
    const MIN = 60 * 1000;
    const DAY1 = '2026-01-01';
    const DAY2 = '2026-01-02';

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
        }),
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
      // Idle correction takes 2 minutes back off the task.
      state = focusModeReducer(
        state,
        removeTimeSpent({ id: 'task-a', date: DAY1, duration: 2 * MIN }),
      );

      expect(discard(state).discardedSessionTimeEntries).toEqual([
        { taskId: 'task-a', date: DAY1, durationMs: 3 * MIN },
      ]);
    });

    it('an idle correction after midnight does not double-subtract yesterday', () => {
      let state = startWork();
      state = credit(state, 'task-a', DAY1, 5 * MIN);
      // The idle removal is attributed to today (DAY2) even though the
      // session credited DAY1; discard must still only remove the rest.
      state = focusModeReducer(
        state,
        removeTimeSpent({ id: 'task-a', date: DAY2, duration: 2 * MIN }),
      );

      expect(discard(state).discardedSessionTimeEntries).toEqual([
        { taskId: 'task-a', date: DAY1, durationMs: 3 * MIN },
      ]);
    });

    it('a removal larger than the session credited leaves nothing to discard', () => {
      let state = startWork();
      state = credit(state, 'task-a', DAY1, 2 * MIN);
      state = focusModeReducer(
        state,
        removeTimeSpent({ id: 'task-a', date: DAY1, duration: 5 * MIN }),
      );

      expect(discard(state).discardedSessionTimeEntries).toEqual([]);
    });

    it('a removal for another task leaves this session entries alone', () => {
      let state = startWork();
      state = credit(state, 'task-a', DAY1, 2 * MIN);
      state = credit(state, 'task-b', DAY1, 1 * MIN);
      state = focusModeReducer(
        state,
        removeTimeSpent({ id: 'task-b', date: DAY1, duration: 1 * MIN }),
      );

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
  });
});
