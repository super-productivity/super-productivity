import { fakeAsync, TestBed, tick as advance } from '@angular/core/testing';
import { provideMockActions } from '@ngrx/effects/testing';
import { provideMockStore, MockStore } from '@ngrx/store/testing';
import { BehaviorSubject, Subject } from 'rxjs';
import { TaskElectronEffects } from './task-electron.effects';
import { unsetCurrentTask } from './task.actions';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { TimeTrackingActions } from '../../time-tracking/store/time-tracking.actions';
import {
  adjustRemainingTime,
  completeFocusSession,
  pauseFocusSession,
  selectFocusTask,
  startBreak,
  tick,
} from '../../focus-mode/store/focus-mode.actions';
import { FocusModeMode } from '../../focus-mode/focus-mode.model';
import { initialState as initialFocusModeState } from '../../focus-mode/store/focus-mode.reducer';
import {
  selectIsOsProgressBarOwnedBySession,
  selectIsOverlayShown,
  selectTimer,
} from '../../focus-mode/store/focus-mode.selectors';
import {
  selectCurrentTask,
  selectCurrentTaskId,
  selectTaskEntities,
} from './task.selectors';
import { selectTodayTaskIds } from '../../work-context/store/work-context.selectors';
import { GlobalConfigService } from '../../config/global-config.service';
import { FocusModeService } from '../../focus-mode/focus-mode.service';
import { TaskService } from '../task.service';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import { DEFAULT_TASK, Task } from '../task.model';
import { SchedulingSnapshot, selectTaskSchedulingSnapshot } from './task.selectors';
import {
  selectTodayStr,
  selectStartOfNextDayDiffMs,
} from '../../../root-store/app-state/app-state.selectors';
import { HydrationStateService } from '../../../op-log/apply/hydration-state.service';
import { SyncTriggerService } from '../../../imex/sync/sync-trigger.service';
import { MiscConfig } from '../../config/global-config.model';
import { IS_ELECTRON_TOKEN } from '../../../app.constants';
import { IPC } from '../../../../../electron/shared-with-frontend/ipc-events.const';

/**
 * The OS progress bar (taskbar/dock) must only ever have one writer: a timed
 * focus session publishes its own progress, and this effect has to stand down
 * for exactly as long as that is true. Gating on the focus overlay being
 * *shown* instead left both writers active whenever the overlay was hidden, so
 * the bar cycled between the two values every second (#9944).
 */
describe('TaskElectronEffects', () => {
  let effects: TaskElectronEffects;
  let actions$: Subject<any>;
  let store: MockStore;
  let setProgressBarSpy: jasmine.Spy;
  let misc$: BehaviorSubject<Partial<MiscConfig>>;
  let inSyncWindow$: BehaviorSubject<boolean>;
  let initialSyncGateOpen$: BehaviorSubject<boolean>;
  let requestCurrentTask: () => void;
  let displayedSessionTime$: BehaviorSubject<number>;

  const task: Task = {
    ...DEFAULT_TASK,
    id: 'T1',
    title: 'Task',
    projectId: 'project-1',
    timeSpent: 30 * 60000,
    timeEstimate: 60 * 60000,
  };

  const schedulingTask = (changes: Partial<Task> = {}): SchedulingSnapshot =>
    selectTaskSchedulingSnapshot.projector([{ ...task, ...changes }])[0];

  const addTimeSpent = (): ReturnType<typeof TimeTrackingActions.addTimeSpent> =>
    TimeTrackingActions.addTimeSpent({
      task,
      date: '2026-01-05',
      duration: 1000,
      isFromTrackingReminder: false,
    });

  beforeEach(() => {
    actions$ = new Subject<any>();
    setProgressBarSpy = jasmine.createSpy('setProgressBar');
    misc$ = new BehaviorSubject<Partial<MiscConfig>>({ isShowDueTaskBadge: true });
    inSyncWindow$ = new BehaviorSubject(false);
    initialSyncGateOpen$ = new BehaviorSubject(true);
    displayedSessionTime$ = new BehaviorSubject(0);
    (window as any).ea = {
      on: (channel: string, callback: () => void) => {
        if (channel === IPC.REQUEST_CURRENT_TASK_FOR_TASK_WIDGET) {
          requestCurrentTask = callback;
        }
      },
      onSwitchTask: () => {},
      updateCurrentTask: () => {},
      updateTodayTasks: () => {},
      setProgressBar: setProgressBarSpy,
      setDueTaskBadge: jasmine.createSpy('setDueTaskBadge'),
      isMacOS: () => false,
      isLinux: () => false,
    };

    TestBed.configureTestingModule({
      providers: [
        TaskElectronEffects,
        { provide: IS_ELECTRON_TOKEN, useValue: true },
        provideMockActions(() => actions$),
        provideMockStore({
          selectors: [
            { selector: selectCurrentTask, value: task },
            { selector: selectCurrentTaskId, value: task.id },
            { selector: selectTaskEntities, value: { T1: task } },
            { selector: selectTodayTaskIds, value: [] },
            {
              selector: selectTaskSchedulingSnapshot,
              value: [schedulingTask({ dueDay: '2026-10-03' })],
            },
            { selector: selectTodayStr, value: '2026-10-03' },
            { selector: selectStartOfNextDayDiffMs, value: 0 },
            { selector: selectIsOverlayShown, value: false },
            { selector: selectTimer, value: initialFocusModeState.timer },
            { selector: selectIsOsProgressBarOwnedBySession, value: false },
          ],
        }),
        { provide: LOCAL_ACTIONS, useValue: actions$ },
        { provide: GlobalConfigService, useValue: { misc$ } },
        {
          provide: HydrationStateService,
          useValue: {
            isInSyncWindow$: inSyncWindow$,
            isInSyncWindow: () => inSyncWindow$.value,
          },
        },
        {
          provide: SyncTriggerService,
          useValue: {
            initialSyncGateOpen$,
            isInitialSyncDoneSync: () => initialSyncGateOpen$.value,
          },
        },
        { provide: TaskService, useValue: { setCurrentId: () => {} } },
        {
          provide: FocusModeService,
          useValue: {
            displayedSessionTime$,
            mode: () => 'Flowtime',
          },
        },
      ],
    });

    effects = TestBed.inject(TaskElectronEffects);
    store = TestBed.inject(MockStore);
  });

  afterEach(() => {
    store.resetSelectors();
    delete (window as any).ea;
  });

  describe('taskChangeElectron$', () => {
    for (const [mode, purpose, isRunning] of [
      [FocusModeMode.Pomodoro, 'work', true],
      [FocusModeMode.Countdown, 'work', false],
      [FocusModeMode.Pomodoro, 'break', true],
      [FocusModeMode.Pomodoro, 'break', false],
    ] as const) {
      it(`sends ${mode} ${purpose} time with the overlay hidden (running: ${isRunning})`, () => {
        spyOn(TestBed.inject(FocusModeService), 'mode').and.returnValue(mode);
        const update = spyOn(window.ea, 'updateCurrentTask');
        const remaining = 4 * 60000;
        const currentTask = purpose === 'break' ? null : task;
        displayedSessionTime$.next(remaining);
        store.overrideSelector(selectCurrentTask, currentTask);
        store.overrideSelector(selectTimer, {
          ...initialFocusModeState.timer,
          purpose,
          isRunning,
          duration: 5 * 60000,
          elapsed: 60000,
        });
        store.refreshState();

        const sub = effects.taskChangeElectron$.subscribe();
        actions$.next(purpose === 'break' ? startBreak({}) : tick());
        sub.unsubscribe();

        expect(update.calls.mostRecent()?.args).toEqual([
          currentTask,
          false,
          0,
          true,
          remaining,
          mode,
          0.2,
          isRunning,
        ]);
        update.calls.reset();

        requestCurrentTask();

        expect(update.calls.mostRecent()?.args).toEqual([
          currentTask,
          false,
          0,
          true,
          remaining,
          mode,
          0.2,
          isRunning,
        ]);
      });
    }

    it('tells the tray that the focus timer is paused when tracking stops', () => {
      spyOn(TestBed.inject(FocusModeService), 'mode').and.returnValue(
        FocusModeMode.Pomodoro,
      );
      const update = spyOn(window.ea, 'updateCurrentTask');
      const remaining = 4 * 60000;
      const expectedArgs: Parameters<typeof window.ea.updateCurrentTask> = [
        null,
        false,
        0,
        true,
        remaining,
        FocusModeMode.Pomodoro,
        0.2,
        false,
      ];
      displayedSessionTime$.next(remaining);
      store.overrideSelector(selectCurrentTask, null);
      store.overrideSelector(selectTimer, {
        ...initialFocusModeState.timer,
        purpose: 'work',
        isRunning: false,
        duration: 5 * 60000,
        elapsed: 60000,
      });
      store.refreshState();

      const sub = effects.taskChangeElectron$.subscribe();
      actions$.next(pauseFocusSession({ pausedTaskId: task.id }));
      sub.unsubscribe();

      expect(update.calls.mostRecent()?.args).toEqual(expectedArgs);
      update.calls.reset();

      requestCurrentTask();

      expect(update.calls.mostRecent()?.args).toEqual(expectedArgs);
    });

    it('returns to task time when a Pomodoro ends with the overlay still open', () => {
      spyOn(TestBed.inject(FocusModeService), 'mode').and.returnValue(
        FocusModeMode.Pomodoro,
      );
      const update = spyOn(window.ea, 'updateCurrentTask');
      store.overrideSelector(selectIsOverlayShown, true);
      store.refreshState();

      const sub = effects.taskChangeElectron$.subscribe();
      actions$.next(completeFocusSession({}));
      sub.unsubscribe();

      expect(update.calls.mostRecent()?.args).toEqual([
        task,
        false,
        0,
        false,
        0,
        FocusModeMode.Pomodoro,
        undefined,
        false,
      ]);
    });
    it('publishes the adjusted time of a paused Countdown without waiting for a tick', () => {
      spyOn(TestBed.inject(FocusModeService), 'mode').and.returnValue(
        FocusModeMode.Countdown,
      );
      const update = spyOn(window.ea, 'updateCurrentTask');
      const remaining = 8 * 60000;
      displayedSessionTime$.next(remaining);
      store.overrideSelector(selectTimer, {
        ...initialFocusModeState.timer,
        purpose: 'work',
        duration: 10 * 60000,
        elapsed: 2 * 60000,
      });
      store.refreshState();

      const sub = effects.taskChangeElectron$.subscribe();
      actions$.next(adjustRemainingTime({ amountMs: 60000 }));
      sub.unsubscribe();

      expect(update).toHaveBeenCalledWith(
        task,
        false,
        0,
        true,
        remaining,
        FocusModeMode.Countdown,
        0.2,
        false,
      );
    });

    it('updates desktop time when the focus timer is cleared for task selection', () => {
      const update = spyOn(window.ea, 'updateCurrentTask');
      const sub = effects.taskChangeElectron$.subscribe();
      actions$.next(selectFocusTask());
      sub.unsubscribe();

      expect(update).toHaveBeenCalledWith(
        task,
        false,
        0,
        false,
        0,
        FocusModeMode.Flowtime,
        undefined,
        false,
      );
    });

    it('keeps task timing during open-ended Flowtime with the overlay hidden', () => {
      const update = spyOn(window.ea, 'updateCurrentTask');
      store.overrideSelector(selectTimer, {
        ...initialFocusModeState.timer,
        purpose: 'work',
        isRunning: true,
      });
      store.refreshState();

      const sub = effects.taskChangeElectron$.subscribe();
      actions$.next(tick());
      sub.unsubscribe();

      expect(update).toHaveBeenCalledWith(
        task,
        false,
        0,
        false,
        0,
        FocusModeMode.Flowtime,
        undefined,
        true,
      );
    });
  });

  describe('syncDueTaskBadge$', () => {
    it('updates on completion and clears the badge when disabled', () => {
      const counts: number[] = [];
      const sub = effects.syncDueTaskBadge$.subscribe((count) => counts.push(count));
      expect(counts).toEqual([1]);
      expect(window.ea.setDueTaskBadge).toHaveBeenCalledWith(
        1,
        jasmine.stringMatching(/^data:image\/png;base64,/),
      );
      store.overrideSelector(selectTaskSchedulingSnapshot, [
        schedulingTask({ dueDay: '2026-10-03', isDone: true }),
      ]);
      store.refreshState();
      expect(counts).toEqual([1, 0]);
      expect(window.ea.setDueTaskBadge).toHaveBeenCalledWith(0, undefined);
      store.overrideSelector(selectTaskSchedulingSnapshot, [
        schedulingTask({ dueDay: '2026-10-02' }),
      ]);
      store.refreshState();
      misc$.next({ isShowDueTaskBadge: false });
      expect(counts).toEqual([1, 0, 1, 0]);
      sub.unsubscribe();
    });

    it('sends nothing to the main process while the badge was never enabled', () => {
      misc$.next({ isShowDueTaskBadge: false });
      const counts: number[] = [];
      const sub = effects.syncDueTaskBadge$.subscribe((count) => counts.push(count));
      store.overrideSelector(selectTaskSchedulingSnapshot, []);
      store.refreshState();
      expect(counts).toEqual([]);
      expect(window.ea.setDueTaskBadge).not.toHaveBeenCalled();
      sub.unsubscribe();
    });

    it('publishes the latest count after a sync window without another task change', () => {
      inSyncWindow$.next(true);
      initialSyncGateOpen$.next(false);
      const counts: number[] = [];
      const sub = effects.syncDueTaskBadge$.subscribe((count) => counts.push(count));
      expect(counts).toEqual([]);
      store.overrideSelector(selectTaskSchedulingSnapshot, [
        schedulingTask({ dueDay: '2026-10-03' }),
        schedulingTask({ id: 'T2', dueDay: '2026-10-02' }),
      ]);
      store.refreshState();
      initialSyncGateOpen$.next(true);
      expect(counts).toEqual([]);
      inSyncWindow$.next(false);
      expect(counts).toEqual([2]);
      sub.unsubscribe();
    });
  });

  describe('syncTodayTasksToElectron$', () => {
    it('should resend the Today list when a title changes, not when only time does', () => {
      const updateTodayTasksSpy = jasmine.createSpy('updateTodayTasks');
      (window as any).ea.updateTodayTasks = updateTodayTasksSpy;
      store.overrideSelector(selectTodayTaskIds, ['T1']);
      store.refreshState();

      const sub = effects.syncTodayTasksToElectron$.subscribe();
      expect(updateTodayTasksSpy).toHaveBeenCalledTimes(1);

      store.overrideSelector(selectTaskEntities, {
        T1: { ...task, timeSpent: task.timeSpent + 60000 },
      });
      store.refreshState();
      expect(updateTodayTasksSpy).toHaveBeenCalledTimes(1);

      store.overrideSelector(selectTaskEntities, { T1: { ...task, title: 'Renamed' } });
      store.refreshState();
      sub.unsubscribe();

      expect(updateTodayTasksSpy).toHaveBeenCalledTimes(2);
      expect(updateTodayTasksSpy.calls.mostRecent().args[0]).toEqual([
        jasmine.objectContaining({ id: 'T1', title: 'Renamed' }),
      ]);
    });

    it('should drop a task from the list once it is done', () => {
      const updateTodayTasksSpy = jasmine.createSpy('updateTodayTasks');
      (window as any).ea.updateTodayTasks = updateTodayTasksSpy;
      store.overrideSelector(selectTodayTaskIds, ['T1']);
      store.refreshState();

      const sub = effects.syncTodayTasksToElectron$.subscribe();
      store.overrideSelector(selectTaskEntities, { T1: { ...task, isDone: true } });
      store.refreshState();
      sub.unsubscribe();

      expect(updateTodayTasksSpy.calls.mostRecent().args[0]).toEqual([]);
    });
  });

  describe('setTaskBarProgress$', () => {
    for (const action of [
      unsetCurrentTask(),
      TaskSharedActions.updateTask({ task: { id: task.id, changes: { isDone: true } } }),
    ]) {
      it(`clears the bar and discards trailing progress on ${action.type}`, fakeAsync(() => {
        const sub = effects.setTaskBarProgress$.subscribe();
        sub.add(effects.setTaskBarNoProgress$.subscribe());
        actions$.next(addTimeSpent());
        advance(1000);
        actions$.next(addTimeSpent());
        setProgressBarSpy.calls.reset();

        store.overrideSelector(selectCurrentTaskId, null);
        store.refreshState();
        actions$.next(action);
        advance(3000);
        sub.unsubscribe();

        expect(setProgressBarSpy).toHaveBeenCalledOnceWith({
          progress: -1,
          progressBarMode: 'none',
        });
      }));
    }

    it('keeps the bar when another task than the tracked one is done', () => {
      const sub = effects.setTaskBarNoProgress$.subscribe();
      actions$.next(
        TaskSharedActions.updateTask({
          task: { id: 'other', changes: { isDone: true } },
        }),
      );
      sub.unsubscribe();
      expect(setProgressBarSpy).not.toHaveBeenCalled();
    });

    it('does not clear a running focus session when tracking stops', () => {
      store.overrideSelector(selectCurrentTaskId, null);
      store.overrideSelector(selectIsOsProgressBarOwnedBySession, true);
      store.refreshState();
      const sub = effects.setTaskBarNoProgress$.subscribe();
      actions$.next(unsetCurrentTask());
      sub.unsubscribe();
      expect(setProgressBarSpy).not.toHaveBeenCalled();
    });

    it('should publish task progress while no focus session owns the bar', () => {
      const sub = effects.setTaskBarProgress$.subscribe();
      actions$.next(addTimeSpent());
      sub.unsubscribe();

      expect(setProgressBarSpy).toHaveBeenCalledWith({
        progress: 0.5,
        progressBarMode: 'normal',
      });
    });

    // timeEstimate defaults to 0. Dividing time spent by that yields Infinity,
    // and the Electron clamp turns Infinity into a full bar.
    it('should stay at zero when the tracked task has no estimate', () => {
      const sub = effects.setTaskBarProgress$.subscribe();
      actions$.next(
        TimeTrackingActions.addTimeSpent({
          task: { ...task, timeEstimate: 0 },
          date: '2026-01-05',
          duration: 1000,
          isFromTrackingReminder: false,
        }),
      );
      sub.unsubscribe();

      expect(setProgressBarSpy).toHaveBeenCalledWith({
        progress: 0,
        progressBarMode: 'normal',
      });
    });

    it('should ignore time added to a task that is not being tracked', () => {
      store.overrideSelector(selectCurrentTaskId, 'OTHER');
      store.refreshState();

      const sub = effects.setTaskBarProgress$.subscribe();
      actions$.next(addTimeSpent());
      sub.unsubscribe();

      expect(setProgressBarSpy).not.toHaveBeenCalled();
    });

    it('should stand down while a timed focus session owns the bar', () => {
      store.overrideSelector(selectIsOsProgressBarOwnedBySession, true);
      store.refreshState();

      const sub = effects.setTaskBarProgress$.subscribe();
      actions$.next(addTimeSpent());
      sub.unsubscribe();

      expect(setProgressBarSpy).not.toHaveBeenCalled();
    });

    // An open-ended (Flowtime) session owns nothing, so the task progress has to
    // keep flowing even though the focus overlay may be hidden or shown.
    it('should keep publishing during an open-ended focus session', () => {
      store.overrideSelector(selectIsOverlayShown, true);
      store.overrideSelector(selectIsOsProgressBarOwnedBySession, false);
      store.refreshState();

      const sub = effects.setTaskBarProgress$.subscribe();
      actions$.next(addTimeSpent());
      sub.unsubscribe();

      expect(setProgressBarSpy).toHaveBeenCalledWith({
        progress: 0.5,
        progressBarMode: 'normal',
      });
    });
  });
});
