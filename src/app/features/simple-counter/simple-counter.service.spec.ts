/* eslint-disable @typescript-eslint/naming-convention */
import { TestBed, fakeAsync, tick } from '@angular/core/testing';
import { Action, provideStore, Store } from '@ngrx/store';
import { of, Subject } from 'rxjs';
import { provideMockStore, MockStore } from '@ngrx/store/testing';
import { SimpleCounterService } from './simple-counter.service';
import { SimpleCounter, SimpleCounterType } from './simple-counter.model';
import { EMPTY_SIMPLE_COUNTER } from './simple-counter.const';
import {
  addSimpleCounter,
  increaseSimpleCounterCounterToday,
  decreaseSimpleCounterCounterToday,
  setSimpleCounterCounterToday,
  simpleCounterCountdownComplete,
  deleteSimpleCounter,
  deleteSimpleCounters,
  updateSimpleCounter,
} from './store/simple-counter.actions';
import {
  selectAllSimpleCounters,
  SIMPLE_COUNTER_FEATURE_NAME,
  simpleCounterReducer,
} from './store/simple-counter.reducer';
import { GlobalTrackingIntervalService } from '../../core/global-tracking-interval/global-tracking-interval.service';
import { ImexViewService } from '../../imex/imex-meta/imex-view.service';
import { DateService } from 'src/app/core/date/date.service';

describe('SimpleCounterService', () => {
  let service: SimpleCounterService;
  let store: MockStore;
  let dispatchSpy: jasmine.Spy;

  const mockDateService = {
    todayStr: () => '2024-01-15',
  };

  const createCounter = (
    id: string,
    partial: Partial<SimpleCounter> = {},
  ): SimpleCounter => ({
    ...EMPTY_SIMPLE_COUNTER,
    id,
    title: `Counter ${id}`,
    isEnabled: true,
    type: SimpleCounterType.ClickCounter,
    ...partial,
  });

  /**
   * Helper to mock counters for both selectAllSimpleCounters and selectSimpleCounterById.
   * Since the service now uses selectSimpleCounterById (O(1) lookup), we need to mock both.
   */
  const mockCounters = (counters: SimpleCounter[]): void => {
    store.overrideSelector(selectAllSimpleCounters, counters);
    // For selectSimpleCounterById, we override the base state since it uses props
    const entities: Record<string, SimpleCounter> = {};
    for (const counter of counters) {
      entities[counter.id] = counter;
    }
    store.setState({
      simpleCounter: {
        ids: counters.map((c) => c.id),
        entities,
      },
    });
  };

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        SimpleCounterService,
        provideMockStore({
          initialState: {
            simpleCounter: {
              ids: ['counter1'],
              entities: {
                counter1: createCounter('counter1', {
                  countOnDay: { '2024-01-15': 5 },
                }),
              },
            },
          },
        }),
        { provide: DateService, useValue: mockDateService },
      ],
    });

    store = TestBed.inject(MockStore);
    service = TestBed.inject(SimpleCounterService);
    dispatchSpy = spyOn(store, 'dispatch').and.callThrough();

    // Mock the counters with CURRENT state (BEFORE increment)
    // New behavior: we read state first, calculate new value, then dispatch both actions
    mockCounters([
      createCounter('counter1', {
        countOnDay: { '2024-01-15': 5 },
      }),
    ]);
  });

  afterEach(() => {
    store.resetSelectors();
  });

  describe('increaseCounterToday', () => {
    it('should dispatch increaseSimpleCounterCounterToday for local UI update', fakeAsync(() => {
      service.increaseCounterToday('counter1', 1);
      tick();

      expect(dispatchSpy).toHaveBeenCalledWith(
        increaseSimpleCounterCounterToday({
          id: 'counter1',
          increaseBy: 1,
          today: '2024-01-15',
        }),
      );
    }));

    it('should immediately dispatch setSimpleCounterCounterToday for sync', fakeAsync(() => {
      service.increaseCounterToday('counter1', 1);
      tick();

      // Should dispatch both the increment action AND the sync action
      expect(dispatchSpy.calls.count()).toBe(2);
      // New behavior: reads state (5) BEFORE dispatch, calculates newVal = 5 + 1 = 6
      expect(dispatchSpy).toHaveBeenCalledWith(
        setSimpleCounterCounterToday({
          id: 'counter1',
          newVal: 6,
          today: '2024-01-15',
          increaseBy: 1,
        }),
      );
    }));
  });

  describe('decreaseCounterToday', () => {
    beforeEach(() => {
      // Mock the counters BEFORE decrement
      // New behavior: reads state first, calculates new value, then dispatches
      mockCounters([
        createCounter('counter1', {
          countOnDay: { '2024-01-15': 5 },
        }),
      ]);
    });

    it('should dispatch decreaseSimpleCounterCounterToday for local UI update', fakeAsync(() => {
      service.decreaseCounterToday('counter1', 1);
      tick();

      expect(dispatchSpy).toHaveBeenCalledWith(
        decreaseSimpleCounterCounterToday({
          id: 'counter1',
          decreaseBy: 1,
          today: '2024-01-15',
        }),
      );
    }));

    it('should immediately dispatch setSimpleCounterCounterToday for sync', fakeAsync(() => {
      service.decreaseCounterToday('counter1', 1);
      tick();

      // Should dispatch both the decrement action AND the sync action
      expect(dispatchSpy.calls.count()).toBe(2);
      // New behavior: reads state (5) BEFORE dispatch, calculates newVal = 5 - 1 = 4
      expect(dispatchSpy).toHaveBeenCalledWith(
        setSimpleCounterCounterToday({
          id: 'counter1',
          newVal: 4,
          today: '2024-01-15',
          increaseBy: -1,
        }),
      );
    }));
  });

  describe('immediate sync behavior', () => {
    it('should dispatch sync action after each increment', fakeAsync(() => {
      service.increaseCounterToday('counter1', 1);
      tick();

      // First increment: 1 increment action + 1 sync action
      expect(dispatchSpy.calls.count()).toBe(2);

      service.increaseCounterToday('counter1', 1);
      tick();

      // Second increment: another 1 increment action + 1 sync action
      expect(dispatchSpy.calls.count()).toBe(4);

      service.increaseCounterToday('counter1', 1);
      tick();

      // Third increment: another 1 increment action + 1 sync action
      expect(dispatchSpy.calls.count()).toBe(6);

      // Each sync uses the absolute value from the store
      const syncCalls = dispatchSpy.calls
        .allArgs()
        .filter(
          (args) => args[0].type === '[SimpleCounter] Set SimpleCounter Counter Today',
        );
      expect(syncCalls.length).toBe(3);
    }));
  });

  describe('sync behavior', () => {
    it('increaseSimpleCounterCounterToday should NOT have persistence metadata', () => {
      const action = increaseSimpleCounterCounterToday({
        id: 'counter1',
        increaseBy: 1,
        today: '2024-01-15',
      }) as any;

      expect(action.meta).toBeUndefined();
    });

    it('decreaseSimpleCounterCounterToday should NOT have persistence metadata', () => {
      const action = decreaseSimpleCounterCounterToday({
        id: 'counter1',
        decreaseBy: 1,
        today: '2024-01-15',
      }) as any;

      expect(action.meta).toBeUndefined();
    });

    it('setSimpleCounterCounterToday should have persistence metadata', () => {
      const action = setSimpleCounterCounterToday({
        id: 'counter1',
        newVal: 6,
        today: '2024-01-15',
      });

      expect(action.meta.isPersistent).toBe(true);
      expect(action.meta.entityType).toBe('SIMPLE_COUNTER');
    });
  });

  describe('deleteSimpleCounter', () => {
    it('should dispatch deleteSimpleCounter carrying the deleted counter (#11465)', fakeAsync(() => {
      service.deleteSimpleCounter('counter1');
      tick();

      expect(dispatchSpy).toHaveBeenCalledWith(
        deleteSimpleCounter({
          id: 'counter1',
          simpleCounter: createCounter('counter1', {
            countOnDay: { '2024-01-15': 5 },
          }),
        }),
      );
    }));

    // #11495: a restore from this snapshot must match the other devices.
    it('should carry a running stopwatch stopped and without its unflushed time', fakeAsync(() => {
      mockCounters([
        createCounter('counter1', {
          type: SimpleCounterType.StopWatch,
          isOn: true,
          countOnDay: { '2024-01-14': 60000, '2024-01-15': 9000 },
        }),
        createCounter('counter2', {
          type: SimpleCounterType.StopWatch,
          isOn: true,
          countOnDay: { '2024-01-15': 20000 },
        }),
      ]);
      // Ticked locally since the last flush, never an op.
      service['_stopwatchAccumulator'].accumulate('counter1', 9000, '2024-01-15');
      service['_stopwatchAccumulator'].accumulate('counter2', 5000, '2024-01-15');

      service.deleteSimpleCounter('counter1');
      tick();

      expect(dispatchSpy).toHaveBeenCalledWith(
        deleteSimpleCounter({
          id: 'counter1',
          simpleCounter: createCounter('counter1', {
            type: SimpleCounterType.StopWatch,
            isOn: false,
            countOnDay: { '2024-01-14': 60000 },
          }),
        }),
      );
      // The other stopwatch keeps its pending time.
      expect(service['_stopwatchAccumulator'].getPendingEntries()).toEqual([
        { id: 'counter2', duration: 5000, date: '2024-01-15' },
      ]);
    }));

    it('should dispatch an id-only delete for an unknown counter', fakeAsync(() => {
      service.deleteSimpleCounter('missing');
      tick();

      expect(dispatchSpy).toHaveBeenCalledWith(deleteSimpleCounter({ id: 'missing' }));
    }));
  });

  describe('deleteSimpleCounters', () => {
    beforeEach(() => {
      mockCounters([
        createCounter('counter1', { countOnDay: { '2024-01-15': 6 } }),
        createCounter('counter2', { countOnDay: { '2024-01-15': 3 } }),
      ]);
    });

    it('should dispatch deleteSimpleCounters action', fakeAsync(() => {
      service.deleteSimpleCounters(['counter1', 'counter2']);
      tick();

      expect(dispatchSpy).toHaveBeenCalledWith(
        deleteSimpleCounters({ ids: ['counter1', 'counter2'] }),
      );
    }));
  });

  describe('updateSimpleCounter', () => {
    it('should dispatch updateSimpleCounter action', fakeAsync(() => {
      service.updateSimpleCounter('counter1', { title: 'New Title' });
      tick();

      expect(dispatchSpy).toHaveBeenCalledWith(
        updateSimpleCounter({
          simpleCounter: { id: 'counter1', changes: { title: 'New Title' } },
        }),
      );
    }));

    it('should flush stopwatch accumulator when type changes', fakeAsync(() => {
      const accumulator = (
        service as unknown as {
          _stopwatchAccumulator: { flushOne: (id: string) => void };
        }
      )._stopwatchAccumulator;
      const flushOneSpy = spyOn(accumulator, 'flushOne').and.callThrough();

      service.updateSimpleCounter('counter1', { type: SimpleCounterType.StopWatch });
      tick();

      expect(flushOneSpy).toHaveBeenCalledOnceWith('counter1');
      expect(dispatchSpy).toHaveBeenCalledWith(
        updateSimpleCounter({
          simpleCounter: {
            id: 'counter1',
            changes: { type: SimpleCounterType.StopWatch },
          },
        }),
      );
    }));
  });

  describe('markAvoidStartIfEmpty', () => {
    it('should set today to 0 while the live counter has no entries', () => {
      mockCounters([createCounter('counter1', { countOnDay: {} })]);

      service.markAvoidStartIfEmpty('counter1');

      expect(dispatchSpy).toHaveBeenCalledWith(
        setSimpleCounterCounterToday({ id: 'counter1', newVal: 0, today: '2024-01-15' }),
      );
    });

    it('should not touch a counter that already has entries', () => {
      mockCounters([createCounter('counter1', { countOnDay: { '2024-01-10': 2 } })]);

      service.markAvoidStartIfEmpty('counter1');

      expect(dispatchSpy).not.toHaveBeenCalled();
    });
  });

  describe('countdown remaining cache', () => {
    it('should return undefined for unknown counter', () => {
      expect(service.getCountdownRemaining('unknown')).toBeUndefined();
    });

    it('should store and retrieve countdown remaining time', () => {
      service.setCountdownRemaining('counter1', 5000);
      expect(service.getCountdownRemaining('counter1')).toBe(5000);
    });

    it('should track started countdowns explicitly', () => {
      expect(service.hasStartedCountdown('counter1')).toBe(false);

      service.startCountdown('counter1', 5000);

      expect(service.hasStartedCountdown('counter1')).toBe(true);
      expect(service.getCountdownRemaining('counter1')).toBe(5000);
    });

    it('should clear countdown remaining time', () => {
      service.startCountdown('counter1', 5000);
      service.clearCountdownRemaining('counter1');
      expect(service.getCountdownRemaining('counter1')).toBeUndefined();
      expect(service.hasStartedCountdown('counter1')).toBe(false);
    });

    it('should clear countdown cache when deleting a counter', fakeAsync(() => {
      service.startCountdown('counter1', 5000);
      service.deleteSimpleCounter('counter1');
      tick();
      expect(service.getCountdownRemaining('counter1')).toBeUndefined();
      expect(service.hasStartedCountdown('counter1')).toBe(false);
    }));

    it('should clear countdown cache when deleting multiple counters', fakeAsync(() => {
      service.startCountdown('counter1', 5000);
      service.startCountdown('counter2', 3000);
      service.deleteSimpleCounters(['counter1', 'counter2']);
      tick();
      expect(service.getCountdownRemaining('counter1')).toBeUndefined();
      expect(service.getCountdownRemaining('counter2')).toBeUndefined();
      expect(service.hasStartedCountdown('counter1')).toBe(false);
      expect(service.hasStartedCountdown('counter2')).toBe(false);
    }));

    it('should allow storing zero as remaining time', () => {
      service.setCountdownRemaining('counter1', 0);
      expect(service.getCountdownRemaining('counter1')).toBe(0);
    });

    it('should handle overwriting an existing cached value', () => {
      service.setCountdownRemaining('counter1', 5000);
      service.setCountdownRemaining('counter1', 3000);
      expect(service.getCountdownRemaining('counter1')).toBe(3000);
    });

    it('should clear countdown cache when countdownDuration changes', fakeAsync(() => {
      service.startCountdown('counter1', 5000);
      service.updateSimpleCounter('counter1', { countdownDuration: 60000 });
      tick();
      expect(service.getCountdownRemaining('counter1')).toBeUndefined();
      expect(service.hasStartedCountdown('counter1')).toBe(false);
    }));

    it('should clear countdown cache when counter type changes', fakeAsync(() => {
      service.startCountdown('counter1', 5000);
      service.updateSimpleCounter('counter1', { type: SimpleCounterType.StopWatch });
      tick();
      expect(service.getCountdownRemaining('counter1')).toBeUndefined();
      expect(service.hasStartedCountdown('counter1')).toBe(false);
    }));

    it('should dispatch simpleCounterCountdownComplete once when remaining transitions to 0', () => {
      service.startCountdown('counter1', 5000);
      service.setCountdownRemaining('counter1', 1000);
      expect(dispatchSpy).not.toHaveBeenCalled();

      service.setCountdownRemaining('counter1', 0);
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
      expect(dispatchSpy).toHaveBeenCalledWith(
        simpleCounterCountdownComplete({ id: 'counter1' }),
      );

      // Repeated zero writes (e.g. second mounted button or re-mount) do not re-fire
      service.setCountdownRemaining('counter1', 0);
      expect(dispatchSpy).toHaveBeenCalledTimes(1);
    });

    it('should not dispatch simpleCounterCountdownComplete when setting 0 without prior positive value', () => {
      service.setCountdownRemaining('counter1', 0);
      expect(dispatchSpy).not.toHaveBeenCalled();
    });

    it('should dispatch simpleCounterCountdownComplete again after restart', () => {
      service.startCountdown('counter1', 5000);
      service.setCountdownRemaining('counter1', 0);
      expect(dispatchSpy).toHaveBeenCalledTimes(1);

      service.clearCountdownRemaining('counter1');
      service.startCountdown('counter1', 5000);
      service.setCountdownRemaining('counter1', 0);
      expect(dispatchSpy).toHaveBeenCalledTimes(2);
    });
  });

  describe('stopwatch sync with absolute values', () => {
    beforeEach(() => {
      mockCounters([
        createCounter('stopwatch1', {
          type: SimpleCounterType.StopWatch,
          countOnDay: { '2024-01-15': 20000 }, // 20 seconds
        }),
      ]);
    });

    it('should sync stopwatch with absolute value on flush', fakeAsync(() => {
      const accumulator = (
        service as unknown as {
          _stopwatchAccumulator: {
            accumulate: (id: string, duration: number, date: string) => void;
          };
        }
      )._stopwatchAccumulator;
      accumulator.accumulate('stopwatch1', 5000, '2024-01-15');

      service.flushAccumulatedTime();
      tick();

      expect(dispatchSpy).toHaveBeenCalledWith(
        setSimpleCounterCounterToday({
          id: 'stopwatch1',
          newVal: 20000,
          today: '2024-01-15',
          increaseBy: 5000,
        }),
      );
    }));

    it('should use setSimpleCounterCounterToday for stopwatch sync (not relative duration)', fakeAsync(() => {
      mockCounters([
        createCounter('stopwatch1', {
          type: SimpleCounterType.StopWatch,
          countOnDay: { '2024-01-15': 20000 },
        }),
      ]);
      const accumulator = (
        service as unknown as {
          _stopwatchAccumulator: {
            accumulate: (id: string, duration: number, date: string) => void;
          };
        }
      )._stopwatchAccumulator;
      accumulator.accumulate('stopwatch1', 5000, '2024-01-15');

      service.flushAccumulatedTime();
      tick();

      const dispatchedTypes = dispatchSpy.calls.allArgs().map(([action]) => action.type);
      expect(dispatchedTypes).toContain(
        '[SimpleCounter] Set SimpleCounter Counter Today',
      );
      expect(dispatchedTypes).not.toContain(
        '[SimpleCounter] Increase SimpleCounter Counter Today',
      );
    }));
  });

  describe('click counter immediate sync - edge cases', () => {
    it('should sync with correct absolute value when counter starts from 0', fakeAsync(() => {
      // BEFORE increment: counter is at 0
      mockCounters([
        createCounter('counter1', {
          countOnDay: { '2024-01-15': 0 },
        }),
      ]);

      service.increaseCounterToday('counter1', 1);
      tick();

      // New behavior: reads state (0) BEFORE dispatch, calculates newVal = 0 + 1 = 1
      expect(dispatchSpy).toHaveBeenCalledWith(
        setSimpleCounterCounterToday({
          id: 'counter1',
          newVal: 1,
          today: '2024-01-15',
          increaseBy: 1,
        }),
      );
    }));

    it('should sync with 0 when decrementing to 0', fakeAsync(() => {
      // BEFORE decrement: counter is at 1
      mockCounters([
        createCounter('counter1', {
          countOnDay: { '2024-01-15': 1 },
        }),
      ]);

      service.decreaseCounterToday('counter1', 1);
      tick();

      // New behavior: reads state (1) BEFORE dispatch, calculates newVal = max(0, 1 - 1) = 0
      expect(dispatchSpy).toHaveBeenCalledWith(
        setSimpleCounterCounterToday({
          id: 'counter1',
          newVal: 0,
          today: '2024-01-15',
          increaseBy: -1,
        }),
      );
    }));

    it('should handle multiple counters independently', fakeAsync(() => {
      // BEFORE increment: counters at 10 and 20
      mockCounters([
        createCounter('counter1', { countOnDay: { '2024-01-15': 10 } }),
        createCounter('counter2', { countOnDay: { '2024-01-15': 20 } }),
      ]);

      service.increaseCounterToday('counter1', 1);
      tick();

      // Should sync counter1: reads 10, calculates 10 + 1 = 11
      expect(dispatchSpy).toHaveBeenCalledWith(
        setSimpleCounterCounterToday({
          id: 'counter1',
          newVal: 11,
          today: '2024-01-15',
          increaseBy: 1,
        }),
      );

      dispatchSpy.calls.reset();
      service.increaseCounterToday('counter2', 1);
      tick();

      // Should sync counter2: reads 20, calculates 20 + 1 = 21
      expect(dispatchSpy).toHaveBeenCalledWith(
        setSimpleCounterCounterToday({
          id: 'counter2',
          newVal: 21,
          today: '2024-01-15',
          increaseBy: 1,
        }),
      );
    }));

    it('should handle increment by values greater than 1', fakeAsync(() => {
      // BEFORE increment: counter is at 10
      mockCounters([
        createCounter('counter1', {
          countOnDay: { '2024-01-15': 10 },
        }),
      ]);

      service.increaseCounterToday('counter1', 5);
      tick();

      expect(dispatchSpy).toHaveBeenCalledWith(
        increaseSimpleCounterCounterToday({
          id: 'counter1',
          increaseBy: 5,
          today: '2024-01-15',
        }),
      );

      // New behavior: reads state (10) BEFORE dispatch, calculates newVal = 10 + 5 = 15
      expect(dispatchSpy).toHaveBeenCalledWith(
        setSimpleCounterCounterToday({
          id: 'counter1',
          newVal: 15,
          today: '2024-01-15',
          increaseBy: 5,
        }),
      );
    }));

    it('should not dispatch anything if counter not found', fakeAsync(() => {
      mockCounters([]);

      service.increaseCounterToday('nonexistent', 1);
      tick();

      // New behavior: reads state first, counter not found, returns early
      // Should NOT dispatch ANY actions since counter not found
      expect(dispatchSpy.calls.count()).toBe(0);
    }));

    it('should handle missing countOnDay for today', fakeAsync(() => {
      // BEFORE increment: counter has no entry for today (defaults to 0)
      mockCounters([
        createCounter('counter1', {
          countOnDay: { '2024-01-14': 5 }, // Yesterday, not today
        }),
      ]);

      service.increaseCounterToday('counter1', 1);
      tick();

      // New behavior: reads state, today's count is 0 (undefined), calculates 0 + 1 = 1
      expect(dispatchSpy).toHaveBeenCalledWith(
        setSimpleCounterCounterToday({
          id: 'counter1',
          newVal: 1,
          today: '2024-01-15',
          increaseBy: 1,
        }),
      );
    }));
  });
});

describe('SimpleCounterService: what a running stopwatch says it added (#12925)', () => {
  const DAY = '2024-01-15';
  let service: SimpleCounterService;
  let store: Store;
  let tick$: Subject<{ duration: number; date: string; timestamp: number }>;
  let sent: { newVal: number; increaseBy?: number }[];

  const run = (duration: number): void =>
    tick$.next({ duration, date: DAY, timestamp: 0 });
  const flush = (): void => {
    service.flushAccumulatedTime();
    tick();
  };

  beforeEach(() => {
    tick$ = new Subject();
    TestBed.configureTestingModule({
      providers: [
        provideStore({ [SIMPLE_COUNTER_FEATURE_NAME]: simpleCounterReducer }),
        { provide: DateService, useValue: { todayStr: () => DAY } },
        { provide: GlobalTrackingIntervalService, useValue: { tick$ } },
        { provide: ImexViewService, useValue: { isDataImportInProgress$: of(false) } },
      ],
    });
    store = TestBed.inject(Store);
    service = TestBed.inject(SimpleCounterService);
    store.dispatch(
      addSimpleCounter({
        simpleCounter: {
          ...EMPTY_SIMPLE_COUNTER,
          id: 'sw',
          title: 'sw',
          isEnabled: true,
          isOn: true,
          type: SimpleCounterType.StopWatch,
        },
      }),
    );
    sent = [];
    const dispatch = store.dispatch.bind(store) as (action: Action) => void;
    spyOn(store, 'dispatch').and.callFake(((action: Action) => {
      if (action.type === setSimpleCounterCounterToday.type) {
        const { newVal, increaseBy } = action as ReturnType<
          typeof setSimpleCounterCounterToday
        >;
        sent.push({ newVal, increaseBy });
      }
      dispatch(action);
    }) as typeof store.dispatch);
  });

  it('is the time since the last flush', fakeAsync(() => {
    run(1000);
    run(1000);
    flush();
    run(500);
    flush();

    expect(sent).toEqual([
      { newVal: 2000, increaseBy: 2000 },
      { newVal: 2500, increaseBy: 500 },
    ]);
  }));

  it('leaves out unsent time that a merge or a set value replaced', fakeAsync(() => {
    run(4000);
    service.setCounterForDate('sw', DAY, 9000);
    run(1000);
    run(1000);
    flush();

    expect(sent).toEqual([{ newVal: 11000, increaseBy: 2000 }]);
  }));

  it('sends unsent time before idle time is taken off', fakeAsync(() => {
    run(4000);
    service.decreaseCounterToday('sw', 3000);
    tick();
    flush();

    expect(sent).toEqual([
      { newVal: 4000, increaseBy: 4000 },
      { newVal: 1000, increaseBy: -3000 },
    ]);
  }));
});
