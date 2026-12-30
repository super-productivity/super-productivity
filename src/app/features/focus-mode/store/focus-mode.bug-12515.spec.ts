/**
 * Regression tests for GitHub issue #12515
 * https://github.com/super-productivity/super-productivity/issues/12515
 *
 * Bug: After a focus session break is skipped (or completes naturally) in Flowtime
 * mode, the task timer keeps running even though no focus session is active.
 *
 * Root cause: In Flowtime mode (`shouldAutoStartNextSession === false`), leaving a
 * break resets the focus timer to idle (`FocusMainUIState.Preparation`) and does
 * not start a new focus session. Both `skipBreak$` and
 * `resumeTrackingOnBreakComplete$` must only dispatch `setCurrentTask` when a next
 * session will actually start — either via `strategy.shouldAutoStartNextSession`
 * (Pomodoro) or via `autoStartFocusOnPlay` when not blocked by the preparation
 * overlay (`isOverlayShown && isShowPreparation`).
 */

import { TestBed } from '@angular/core/testing';
import { provideMockActions } from '@ngrx/effects/testing';
import { Action } from '@ngrx/store';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { BehaviorSubject, Observable, of } from 'rxjs';
import { take, toArray } from 'rxjs/operators';
import { FocusModeEffects } from './focus-mode.effects';
import * as actions from './focus-mode.actions';
import * as selectors from './focus-mode.selectors';
import { FocusModeStrategyFactory } from '../focus-mode-strategies';
import { FocusModeMode, FocusScreen, TimerState } from '../focus-mode.model';
import { GlobalConfigService } from '../../config/global-config.service';
import { TaskService } from '../../tasks/task.service';
import { BannerService } from '../../../core/banner/banner.service';
import { MetricService } from '../../metric/metric.service';
import { FocusModeStorageService } from '../focus-mode-storage.service';
import { TakeABreakService } from '../../take-a-break/take-a-break.service';
import { NotifyService } from '../../../core/notify/notify.service';
import { setCurrentTask } from '../../tasks/store/task.actions';
import { selectTaskEntities } from '../../tasks/store/task.selectors';
import { DEFAULT_TASK } from '../../tasks/task.model';
import {
  selectFocusModeConfig,
  selectIsFocusModeEnabled,
  selectPomodoroConfig,
} from '../../config/store/global-config.reducer';

describe('FocusMode Bug #12515: break end/skip task tracking resume rules', () => {
  let actions$: Observable<Action>;
  let effects: FocusModeEffects;
  let store: MockStore;
  let strategyFactoryMock: { getStrategy: jasmine.Spy };
  let currentTaskId$: BehaviorSubject<string | null>;

  const PAUSED_TASK_ID = 'task-1';

  const createMockTimer = (overrides: Partial<TimerState> = {}): TimerState => ({
    isRunning: false,
    startedAt: null,
    elapsed: 0,
    duration: 0,
    purpose: null,
    ...overrides,
  });

  beforeEach(() => {
    currentTaskId$ = new BehaviorSubject<string | null>(null);

    strategyFactoryMock = {
      getStrategy: jasmine.createSpy('getStrategy').and.returnValue({
        initialSessionDuration: 0,
        shouldStartBreakAfterSession: true,
        shouldAutoStartNextSession: false,
        getBreakDuration: () => ({ duration: 5 * 60 * 1000, isLong: false }),
      }),
    };

    TestBed.configureTestingModule({
      providers: [
        FocusModeEffects,
        provideMockActions(() => actions$),
        provideMockStore({
          selectors: [
            { selector: selectors.selectTimer, value: createMockTimer() },
            { selector: selectors.selectMode, value: FocusModeMode.Flowtime },
            { selector: selectors.selectCurrentScreen, value: FocusScreen.Main },
            { selector: selectors.selectIsOverlayShown, value: false },
            { selector: selectors.selectIsResumingBreak, value: false },
            { selector: selectors.selectCurrentCycle, value: 1 },
            { selector: selectors.selectLastSessionDuration, value: 0 },
            {
              selector: selectFocusModeConfig,
              value: { isPauseTrackingDuringBreak: true, autoStartFocusOnPlay: false },
            },
            { selector: selectPomodoroConfig, value: { duration: 25 * 60 * 1000 } },
            { selector: selectIsFocusModeEnabled, value: true },
            {
              selector: selectTaskEntities,
              value: {
                [PAUSED_TASK_ID]: {
                  ...DEFAULT_TASK,
                  id: PAUSED_TASK_ID,
                  projectId: 'INBOX',
                  isDone: false,
                },
              },
            },
          ],
        }),
        { provide: FocusModeStrategyFactory, useValue: strategyFactoryMock },
        {
          provide: GlobalConfigService,
          useValue: { sound: jasmine.createSpy('sound').and.returnValue({ volume: 0 }) },
        },
        {
          provide: TaskService,
          useValue: {
            currentTaskId$: currentTaskId$.asObservable(),
            currentTaskId: jasmine.createSpy('currentTaskId').and.returnValue(null),
          },
        },
        {
          provide: BannerService,
          useValue: { open: jasmine.createSpy(), dismiss: jasmine.createSpy() },
        },
        {
          provide: MetricService,
          useValue: { logFocusSession: jasmine.createSpy('logFocusSession') },
        },
        {
          provide: FocusModeStorageService,
          useValue: { setLastCountdownDuration: jasmine.createSpy() },
        },
        {
          provide: TakeABreakService,
          useValue: {
            otherNoBreakTIme$: new BehaviorSubject<number>(0),
            resetTimer: jasmine.createSpy('resetTimer'),
          },
        },
        { provide: NotifyService, useValue: { notify: jasmine.createSpy('notify') } },
      ],
    });

    effects = TestBed.inject(FocusModeEffects);
    store = TestBed.inject(MockStore);
  });

  describe('Flowtime with autoStartFocusOnPlay disabled (default)', () => {
    it('should NOT dispatch setCurrentTask when skipping a break', (done) => {
      store.overrideSelector(selectors.selectMode, FocusModeMode.Flowtime);
      store.refreshState();

      actions$ = of(actions.skipBreak({ pausedTaskId: PAUSED_TASK_ID }));

      effects.skipBreak$.pipe(toArray()).subscribe((emitted) => {
        expect(emitted).toEqual([]);
        done();
      });
    });

    it('should NOT dispatch setCurrentTask when a break completes naturally', (done) => {
      store.overrideSelector(selectors.selectMode, FocusModeMode.Flowtime);
      store.refreshState();

      actions$ = of(actions.completeBreak({ pausedTaskId: PAUSED_TASK_ID }));

      effects.resumeTrackingOnBreakComplete$.pipe(toArray()).subscribe((emitted) => {
        expect(emitted).toEqual([]);
        done();
      });
    });
  });

  describe('Flowtime with autoStartFocusOnPlay enabled', () => {
    it('should resume task tracking on skipBreak and allow syncTrackingStartToSession$ to start the next Flowtime session', (done) => {
      store.overrideSelector(selectors.selectMode, FocusModeMode.Flowtime);
      store.overrideSelector(selectors.selectIsOverlayShown, false);
      store.overrideSelector(selectFocusModeConfig, {
        isSkipPreparation: false,
        isPauseTrackingDuringBreak: true,
        autoStartFocusOnPlay: true,
        isShowPreparation: false,
      });
      store.refreshState();

      actions$ = of(actions.skipBreak({ pausedTaskId: PAUSED_TASK_ID }));

      effects.skipBreak$.pipe(toArray()).subscribe((skipEmitted) => {
        expect(skipEmitted).toEqual([setCurrentTask({ id: PAUSED_TASK_ID })]);

        // Verify the resumed task triggers syncTrackingStartToSession$ to start Flowtime
        effects.syncTrackingStartToSession$.pipe(take(1)).subscribe((syncAction) => {
          expect(syncAction).toEqual(actions.startFocusSession({ duration: 0 }));
          done();
        });
        currentTaskId$.next(PAUSED_TASK_ID);
      });
    });

    it('should resume task tracking on completeBreak when overlay is hidden', (done) => {
      store.overrideSelector(selectors.selectMode, FocusModeMode.Flowtime);
      store.overrideSelector(selectors.selectIsOverlayShown, false);
      store.overrideSelector(selectFocusModeConfig, {
        isSkipPreparation: false,
        isPauseTrackingDuringBreak: true,
        autoStartFocusOnPlay: true,
        isShowPreparation: true,
      });
      store.refreshState();

      actions$ = of(actions.completeBreak({ pausedTaskId: PAUSED_TASK_ID }));

      effects.resumeTrackingOnBreakComplete$.pipe(toArray()).subscribe((emitted) => {
        expect(emitted).toEqual([setCurrentTask({ id: PAUSED_TASK_ID })]);
        done();
      });
    });

    it('should resume task tracking on skipBreak when overlay is shown but isShowPreparation is false', (done) => {
      store.overrideSelector(selectors.selectMode, FocusModeMode.Flowtime);
      store.overrideSelector(selectors.selectIsOverlayShown, true);
      store.overrideSelector(selectFocusModeConfig, {
        isSkipPreparation: false,
        isPauseTrackingDuringBreak: true,
        autoStartFocusOnPlay: true,
        isShowPreparation: false,
      });
      store.refreshState();

      actions$ = of(actions.skipBreak({ pausedTaskId: PAUSED_TASK_ID }));

      effects.skipBreak$.pipe(toArray()).subscribe((emitted) => {
        expect(emitted).toEqual([setCurrentTask({ id: PAUSED_TASK_ID })]);
        done();
      });
    });

    it('should NOT resume task tracking on skipBreak when preparation overlay is shown (isOverlayShown && isShowPreparation)', (done) => {
      store.overrideSelector(selectors.selectMode, FocusModeMode.Flowtime);
      store.overrideSelector(selectors.selectIsOverlayShown, true);
      store.overrideSelector(selectFocusModeConfig, {
        isSkipPreparation: false,
        isPauseTrackingDuringBreak: true,
        autoStartFocusOnPlay: true,
        isShowPreparation: true,
      });
      store.refreshState();

      actions$ = of(actions.skipBreak({ pausedTaskId: PAUSED_TASK_ID }));

      effects.skipBreak$.pipe(toArray()).subscribe((emitted) => {
        expect(emitted).toEqual([]);
        done();
      });
    });

    it('should NOT resume task tracking on completeBreak when preparation overlay is shown (isOverlayShown && isShowPreparation)', (done) => {
      store.overrideSelector(selectors.selectMode, FocusModeMode.Flowtime);
      store.overrideSelector(selectors.selectIsOverlayShown, true);
      store.overrideSelector(selectFocusModeConfig, {
        isSkipPreparation: false,
        isPauseTrackingDuringBreak: true,
        autoStartFocusOnPlay: true,
        isShowPreparation: true,
      });
      store.refreshState();

      actions$ = of(actions.completeBreak({ pausedTaskId: PAUSED_TASK_ID }));

      effects.resumeTrackingOnBreakComplete$.pipe(toArray()).subscribe((emitted) => {
        expect(emitted).toEqual([]);
        done();
      });
    });
  });

  describe('Pomodoro (shouldAutoStartNextSession is true)', () => {
    const pomodoroDuration = 25 * 60 * 1000;

    beforeEach(() => {
      strategyFactoryMock.getStrategy.and.returnValue({
        initialSessionDuration: pomodoroDuration,
        shouldStartBreakAfterSession: true,
        shouldAutoStartNextSession: true,
        getBreakDuration: () => ({ duration: 5 * 60 * 1000, isLong: false }),
      });
      store.overrideSelector(selectors.selectMode, FocusModeMode.Pomodoro);
      store.overrideSelector(selectors.selectIsOverlayShown, true);
      store.overrideSelector(selectFocusModeConfig, {
        isSkipPreparation: false,
        isPauseTrackingDuringBreak: true,
        autoStartFocusOnPlay: false,
        isShowPreparation: true,
      });
      store.refreshState();
    });

    it('should still dispatch setCurrentTask and startFocusSession when skipping a break', (done) => {
      actions$ = of(actions.skipBreak({ pausedTaskId: PAUSED_TASK_ID }));

      effects.skipBreak$.pipe(toArray()).subscribe((emitted) => {
        expect(emitted).toEqual([
          setCurrentTask({ id: PAUSED_TASK_ID }),
          actions.startFocusSession({ duration: pomodoroDuration }),
        ]);
        done();
      });
    });

    it('should still dispatch setCurrentTask when a break completes naturally', (done) => {
      actions$ = of(actions.completeBreak({ pausedTaskId: PAUSED_TASK_ID }));

      effects.resumeTrackingOnBreakComplete$.pipe(toArray()).subscribe((emitted) => {
        expect(emitted).toEqual([setCurrentTask({ id: PAUSED_TASK_ID })]);
        done();
      });
    });
  });
});
