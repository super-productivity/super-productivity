import { TestBed } from '@angular/core/testing';
import { provideMockStore, MockStore } from '@ngrx/store/testing';
import { Action } from '@ngrx/store';
import { Subject, Subscription } from 'rxjs';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import { SimpleCounterService } from '../../simple-counter/simple-counter.service';
import { setCurrentTask } from '../../tasks/store/task.actions';
import { FocusModeStorageService } from '../focus-mode-storage.service';
import { TimerState } from '../focus-mode.model';
import { initialState } from './focus-mode.reducer';
import * as actions from './focus-mode.actions';
import * as selectors from './focus-mode.selectors';
import { FocusModeSimpleCounterEffects } from './focus-mode-simple-counter.effects';

describe('FocusModeSimpleCounterEffects', () => {
  let effects: FocusModeSimpleCounterEffects;
  let store: MockStore;
  let actions$: Subject<Action>;
  let subscriptions: Subscription[];
  let simpleCounterService: jasmine.SpyObj<SimpleCounterService>;
  let storageService: jasmine.SpyObj<FocusModeStorageService>;

  const setTimer = (timer: TimerState): void => {
    store.overrideSelector(selectors.selectSelectedSimpleCounterId, 'habit-1');
    store.overrideSelector(selectors.selectTimer, timer);
    store.refreshState();
  };

  beforeEach(() => {
    actions$ = new Subject<Action>();
    subscriptions = [];
    simpleCounterService = jasmine.createSpyObj('SimpleCounterService', [
      'setCounterOn',
      'setCounterOff',
    ]);
    storageService = jasmine.createSpyObj('FocusModeStorageService', [
      'setSelectedSimpleCounterId',
    ]);

    TestBed.configureTestingModule({
      providers: [
        FocusModeSimpleCounterEffects,
        provideMockStore({
          initialState: {
            focusMode: {
              ...initialState,
              selectedSimpleCounterId: 'habit-1',
              timer: {
                ...initialState.timer,
                isRunning: true,
                startedAt: 1,
                duration: 25 * 60 * 1000,
                purpose: 'work',
              },
            },
          },
        }),
        { provide: LOCAL_ACTIONS, useValue: actions$.asObservable() },
        { provide: SimpleCounterService, useValue: simpleCounterService },
        { provide: FocusModeStorageService, useValue: storageService },
      ],
    });

    store = TestBed.inject(MockStore);
    spyOn(store, 'dispatch');
    effects = TestBed.inject(FocusModeSimpleCounterEffects);
    subscriptions = [
      effects.persistSelectedSimpleCounter$.subscribe(),
      effects.syncSimpleCounterToSession$.subscribe(),
      effects.stopSimpleCounterWithSession$.subscribe(),
      effects.stopSimpleCounterWhenTaskStarts$.subscribe(),
    ];
  });

  afterEach(() => {
    subscriptions.forEach((subscription) => subscription.unsubscribe());
    store.resetSelectors();
  });

  it('starts the selected counter for a running work session', () => {
    actions$.next(actions.startFocusSession({ duration: 25 * 60 * 1000 }));

    expect(simpleCounterService.setCounterOn).toHaveBeenCalledOnceWith('habit-1');
  });

  it('stops the selected counter when a work session pauses or enters a break', () => {
    actions$.next(actions.pauseFocusSession({ pausedTaskId: null }));
    actions$.next(actions.startBreak({ duration: 5 * 60 * 1000, isLongBreak: false }));

    expect(simpleCounterService.setCounterOff).toHaveBeenCalledTimes(2);
    expect(simpleCounterService.setCounterOff).toHaveBeenCalledWith('habit-1');
  });

  it('resumes the counter only for work, not a break', () => {
    setTimer({
      ...initialState.timer,
      isRunning: true,
      startedAt: 1,
      duration: 5 * 60 * 1000,
      purpose: 'break',
    });
    actions$.next(actions.unPauseFocusSession());
    expect(simpleCounterService.setCounterOff).toHaveBeenCalledOnceWith('habit-1');

    setTimer({
      ...initialState.timer,
      isRunning: true,
      startedAt: 1,
      duration: 25 * 60 * 1000,
      purpose: 'work',
    });
    actions$.next(actions.unPauseFocusSession());

    expect(simpleCounterService.setCounterOn).toHaveBeenCalledOnceWith('habit-1');
  });

  it('does not restart a habit for an already expired restored work session', () => {
    const timer = {
      ...initialState.timer,
      isRunning: true,
      startedAt: Date.now() - 1000,
      duration: 1,
      purpose: 'work' as const,
    };
    setTimer(timer);

    actions$.next(
      actions.restoreFocusSession({
        timer,
        mode: initialState.mode,
        currentCycle: 1,
        pausedTaskId: null,
        selectedSimpleCounterId: 'habit-1',
      }),
    );

    expect(simpleCounterService.setCounterOn).not.toHaveBeenCalled();
    expect(simpleCounterService.setCounterOff).toHaveBeenCalledOnceWith('habit-1');
  });

  it('clears the habit target when a task session or task tracking starts', () => {
    actions$.next(
      actions.startFocusSession({ duration: 25 * 60 * 1000, taskId: 'task-1' }),
    );

    expect(simpleCounterService.setCounterOff).toHaveBeenCalledOnceWith('habit-1');
    expect(store.dispatch).toHaveBeenCalledWith(
      actions.selectFocusSimpleCounter({ simpleCounterId: null }),
    );

    simpleCounterService.setCounterOff.calls.reset();
    (store.dispatch as jasmine.Spy).calls.reset();
    actions$.next(setCurrentTask({ id: 'task-2' }));

    expect(simpleCounterService.setCounterOff).toHaveBeenCalledOnceWith('habit-1');
    expect(store.dispatch).toHaveBeenCalledWith(
      actions.selectFocusSimpleCounter({ simpleCounterId: null }),
    );
  });

  it('persists selected counter changes locally', () => {
    actions$.next(actions.selectFocusSimpleCounter({ simpleCounterId: 'habit-2' }));

    expect(storageService.setSelectedSimpleCounterId).toHaveBeenCalledOnceWith('habit-2');
  });
});
