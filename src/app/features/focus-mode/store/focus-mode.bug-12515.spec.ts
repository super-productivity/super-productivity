/**
 * Regression tests for GitHub issue #12515
 * https://github.com/super-productivity/super-productivity/issues/12515
 *
 * Bug: After a focus session break is skipped, the task timer keeps running.
 *
 * Root cause: In Flowtime mode (`shouldAutoStartNextSession === false`), skipping
 * a break resets the focus timer to idle (`FocusMainUIState.Preparation`) and does
 * not start a new focus session. However, `FocusModeEffects.skipBreak$` still
 * unconditionally dispatches `setCurrentTask({ id: pausedTask.id })`, silently
 * restarting task tracking even though no focus session is active.
 */

import { TestBed } from '@angular/core/testing';
import { provideMockActions } from '@ngrx/effects/testing';
import { Action } from '@ngrx/store';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { BehaviorSubject, Observable, of } from 'rxjs';
import { toArray } from 'rxjs/operators';
import { FocusModeEffects } from './focus-mode.effects';
import * as actions from './focus-mode.actions';
import * as selectors from './focus-mode.selectors';
import { FocusModeStrategyFactory } from '../focus-mode-strategies';
import { FocusModeMode, TimerState } from '../focus-mode.model';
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

describe('FocusMode Bug #12515: skipping a Flowtime break should not resume task tracking', () => {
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
            { selector: selectors.selectCurrentCycle, value: 1 },
            { selector: selectors.selectLastSessionDuration, value: 0 },
            {
              selector: selectFocusModeConfig,
              value: { isPauseTrackingDuringBreak: true },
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

  it('should NOT dispatch setCurrentTask when skipping a break in Flowtime mode (shouldAutoStartNextSession is false)', (done) => {
    store.overrideSelector(selectors.selectMode, FocusModeMode.Flowtime);
    store.refreshState();

    actions$ = of(actions.skipBreak({ pausedTaskId: PAUSED_TASK_ID }));

    effects.skipBreak$.pipe(toArray()).subscribe((emitted) => {
      expect(emitted).toEqual([]);
      done();
    });
  });

  it('should still dispatch setCurrentTask and startFocusSession when skipping a break in Pomodoro mode (shouldAutoStartNextSession is true)', (done) => {
    const pomodoroDuration = 25 * 60 * 1000;
    strategyFactoryMock.getStrategy.and.returnValue({
      initialSessionDuration: pomodoroDuration,
      shouldStartBreakAfterSession: true,
      shouldAutoStartNextSession: true,
      getBreakDuration: () => ({ duration: 5 * 60 * 1000, isLong: false }),
    });
    store.overrideSelector(selectors.selectMode, FocusModeMode.Pomodoro);
    store.refreshState();

    actions$ = of(actions.skipBreak({ pausedTaskId: PAUSED_TASK_ID }));

    effects.skipBreak$.pipe(toArray()).subscribe((emitted) => {
      expect(emitted).toEqual([
        setCurrentTask({ id: PAUSED_TASK_ID }),
        actions.startFocusSession({ duration: pomodoroDuration }),
      ]);
      done();
    });
  });
});
