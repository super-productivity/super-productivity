import { inject, Injectable, OnDestroy } from '@angular/core';
import { select, Store } from '@ngrx/store';
import {
  selectAllSimpleCounters,
  selectEnabledAndToggledSimpleCounters,
  selectEnabledSimpleCounters,
  selectEnabledSimpleStopWatchCounters,
  selectSimpleCounterById,
  selectSimpleCounterEntities,
} from './store/simple-counter.reducer';
import {
  addSimpleCounter,
  decreaseSimpleCounterCounterToday,
  deleteSimpleCounter,
  deleteSimpleCounters,
  increaseSimpleCounterCounterToday,
  setSimpleCounterCounterForDate,
  setSimpleCounterCounterToday,
  simpleCounterCountdownComplete,
  tickSimpleCounterLocal,
  toggleSimpleCounterCounter,
  turnOffAllSimpleCounterCounters,
  updateSimpleCounter,
  updateSimpleCounterOrder,
} from './store/simple-counter.actions';
import { firstValueFrom, Observable, Subscription } from 'rxjs';
import {
  SimpleCounter,
  SimpleCounterState,
  SimpleCounterType,
} from './simple-counter.model';
import { nanoid } from 'nanoid';
import { distinctUntilChanged, withLatestFrom } from 'rxjs/operators';
import { isEqualSimpleCounterCfg } from './is-equal-simple-counter-cfg.util';
import { DateService } from 'src/app/core/date/date.service';
import { GlobalTrackingIntervalService } from '../../core/global-tracking-interval/global-tracking-interval.service';
import { ImexViewService } from '../../imex/imex-meta/imex-view.service';
import { BatchedTimeSyncAccumulator } from '../../core/util/batched-time-sync-accumulator';
import { Log } from '../../core/log';
import { toDeletedSimpleCounterSnapshot } from './to-deleted-simple-counter-snapshot.util';

@Injectable({
  providedIn: 'root',
})
export class SimpleCounterService implements OnDestroy {
  private static readonly SYNC_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

  private _store$ = inject<Store<SimpleCounterState>>(Store);
  private _dateService = inject(DateService);
  private _timeTrackingService = inject(GlobalTrackingIntervalService);
  private _imexViewService = inject(ImexViewService);

  private _stopwatchAccumulator = new BatchedTimeSyncAccumulator(
    SimpleCounterService.SYNC_INTERVAL_MS,
    (id, date, duration) => this._syncStopwatchAbsoluteValue(id, date, duration),
  );
  // What each stopwatch showed after its last tick
  private _lastTicked = new Map<string, { date: string; value: number }>();
  private _subscriptions = new Subscription();
  private _counterEntities = this._store$.selectSignal(selectSimpleCounterEntities);
  private _visibilityHandler: (() => void) | null = null;

  // Cache for countdown remaining time (survives component destruction/recreation)
  private _countdownRemaining = new Map<string, number>();
  private _startedCountdowns = new Set<string>();
  private _completedCountdowns = new Set<string>();

  simpleCounters$: Observable<SimpleCounter[]> = this._store$.pipe(
    select(selectAllSimpleCounters),
  );
  simpleCountersUpdatedOnCfgChange$: Observable<SimpleCounter[]> =
    this.simpleCounters$.pipe(
      distinctUntilChanged((a, b) => isEqualSimpleCounterCfg(a, b)),
    );

  enabledSimpleCounters$: Observable<SimpleCounter[]> = this._store$.select(
    selectEnabledSimpleCounters,
  );
  enabledSimpleStopWatchCounters$: Observable<SimpleCounter[]> = this._store$.select(
    selectEnabledSimpleStopWatchCounters,
  );

  enabledAndToggledSimpleCounters$: Observable<SimpleCounter[]> = this._store$.select(
    selectEnabledAndToggledSimpleCounters,
  );

  constructor() {
    this._setupStopwatchTracking();
    this._setupFlushOnToggleOff();
    this._setupVisibilityFlush();
  }

  ngOnDestroy(): void {
    // Flush any pending data before cleanup to prevent data loss
    this._flushAccumulatedTime();

    this._subscriptions.unsubscribe();
    if (this._visibilityHandler && typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', this._visibilityHandler);
    }
  }

  /**
   * Flush accumulated StopWatch time to sync.
   * Called before app close and when counter stops.
   */
  flushAccumulatedTime(): void {
    this._flushAccumulatedTime();
  }

  getCountdownRemaining(id: string): number | undefined {
    return this._countdownRemaining.get(id);
  }

  hasStartedCountdown(id: string): boolean {
    return this._startedCountdowns.has(id);
  }

  startCountdown(id: string, initialRemaining: number): void {
    this._startedCountdowns.add(id);
    this._countdownRemaining.set(id, initialRemaining);
    if (initialRemaining > 0) {
      this._completedCountdowns.delete(id);
    }
  }

  /**
   * Callers must ensure `startCountdown` ran first; otherwise the value won't
   * display while paused (paused-display is gated by `hasStartedCountdown`).
   */
  setCountdownRemaining(id: string, remaining: number): void {
    const previousRemaining = this._countdownRemaining.get(id);
    this._countdownRemaining.set(id, remaining);
    if (
      remaining === 0 &&
      previousRemaining !== undefined &&
      previousRemaining > 0 &&
      !this._completedCountdowns.has(id)
    ) {
      this._completedCountdowns.add(id);
      this._store$.dispatch(simpleCounterCountdownComplete({ id }));
    }
  }

  clearCountdownRemaining(id: string): void {
    this._countdownRemaining.delete(id);
    this._startedCountdowns.delete(id);
    this._completedCountdowns.delete(id);
  }

  private _setupStopwatchTracking(): void {
    this._subscriptions.add(
      this._timeTrackingService.tick$
        .pipe(
          withLatestFrom(
            this.enabledAndToggledSimpleCounters$,
            this._imexViewService.isDataImportInProgress$,
          ),
        )
        .subscribe(([tick, counters, isImportInProgress]) => {
          if (isImportInProgress) return;

          const stopwatchCounters = counters.filter(
            (c) => c.type === SimpleCounterType.StopWatch,
          );

          for (const counter of stopwatchCounters) {
            // Something else wrote this day since the last tick: a value the
            // user set, or a merge that holds the unsent time already. The next
            // `increaseBy` must not count that time again (#12925).
            const value = counter.countOnDay?.[tick.date] || 0;
            const last = this._lastTicked.get(counter.id);
            if (last?.date === tick.date && last.value !== value) {
              this._stopwatchAccumulator.clearOne(counter.id);
            }
            this._lastTicked.set(counter.id, {
              date: tick.date,
              value: value + tick.duration,
            });

            // Update local state immediately (non-persistent)
            this._store$.dispatch(
              tickSimpleCounterLocal({
                id: counter.id,
                increaseBy: tick.duration,
                today: tick.date,
              }),
            );

            // Accumulate for batch sync
            this._stopwatchAccumulator.accumulate(counter.id, tick.duration, tick.date);
          }

          // Check if it's time to sync (every 5 minutes)
          if (this._stopwatchAccumulator.shouldFlush()) {
            this._flushAccumulatedTime();
          }
        }),
    );
  }

  private _setupFlushOnToggleOff(): void {
    let previousRunningIds: string[] = [];

    this._subscriptions.add(
      this.enabledAndToggledSimpleCounters$.subscribe((counters) => {
        const currentRunningIds = counters
          .filter((c) => c.type === SimpleCounterType.StopWatch)
          .map((c) => c.id);

        // Check if any stopwatch was turned off
        const stoppedIds = previousRunningIds.filter(
          (id) => !currentRunningIds.includes(id),
        );

        // Flush only the stopped counters
        for (const id of stoppedIds) {
          this._stopwatchAccumulator.flushOne(id);
        }

        previousRunningIds = currentRunningIds;
      }),
    );
  }

  private _setupVisibilityFlush(): void {
    if (typeof document !== 'undefined') {
      this._visibilityHandler = (): void => {
        if (document.hidden) {
          this._flushAccumulatedTime();
        }
      };
      document.addEventListener('visibilitychange', this._visibilityHandler);
    }
  }

  private _flushAccumulatedTime(): void {
    // Flush StopWatch accumulated time only
    // Click counters sync immediately in increaseCounterToday/decreaseCounterToday
    this._stopwatchAccumulator.flush();
  }

  /**
   * Sync stopwatch counter with absolute value instead of relative duration.
   * This ensures remote clients get the correct value regardless of their current state.
   * The duration lets a conflict add up the time of two devices (#12925).
   */
  private _syncStopwatchAbsoluteValue(
    id: string,
    date: string,
    increaseBy: number,
  ): void {
    // Read current state via selectSimpleCounterById (O(1) lookup)
    firstValueFrom(this._store$.pipe(select(selectSimpleCounterById, { id })))
      .then((counter) => {
        if (counter) {
          const newVal = counter.countOnDay?.[date] || 0;
          this._store$.dispatch(
            setSimpleCounterCounterToday({ id, newVal, today: date, increaseBy }),
          );
        }
      })
      .catch((error) => {
        Log.err('[SimpleCounterService] Error syncing stopwatch value:', error);
      });
  }

  updateOrder(ids: string[]): void {
    this._store$.dispatch(updateSimpleCounterOrder({ ids }));
  }

  setCounterToday(id: string, newVal: number): void {
    const today = this._dateService.todayStr();
    this._store$.dispatch(setSimpleCounterCounterToday({ id, newVal, today }));
  }

  /**
   * An 'avoid' streak starts at the earliest countOnDay entry, so a habit without
   * any entry gets today's 0 as its start. Reads the live counter, not a copy.
   */
  markAvoidStartIfEmpty(id: string): void {
    const counter = this._counterEntities()[id];
    if (counter && !Object.keys(counter.countOnDay || {}).length) {
      this.setCounterToday(id, 0);
    }
  }

  /** Pass `increaseBy` when the user counted, not when they set a value. */
  setCounterForDate(id: string, date: string, newVal: number, increaseBy?: number): void {
    this._store$.dispatch(
      setSimpleCounterCounterForDate({
        id,
        newVal,
        date,
        ...(increaseBy === undefined ? {} : { increaseBy }),
      }),
    );
  }

  /**
   * Get current counter value for today using O(1) selector lookup.
   * Returns null if counter doesn't exist.
   */
  private async _getCounterValue(id: string, today: string): Promise<number | null> {
    const counter = await firstValueFrom(
      this._store$.pipe(select(selectSimpleCounterById, { id })),
    );
    if (!counter) return null;
    return counter.countOnDay?.[today] || 0;
  }

  /**
   * Increase counter and sync with absolute value.
   *
   * Uses two-phase approach to ensure correct sync:
   * 1. Read current value FIRST to calculate correct new value
   * 2. Dispatch local update for immediate UI feedback (non-persistent)
   * 3. Dispatch sync action with calculated absolute value (persistent)
   *
   * This prevents race conditions where NgRx hasn't processed the local update
   * before we read the state for syncing.
   */
  async increaseCounterToday(id: string, increaseBy: number): Promise<void> {
    // The value read below holds a running stopwatch's unsent time
    this._stopwatchAccumulator.flushOne(id);
    const today = this._dateService.todayStr();
    const currentVal = await this._getCounterValue(id, today);
    if (currentVal === null) return;

    const newVal = currentVal + increaseBy;

    // Local UI update (non-persistent)
    this._store$.dispatch(increaseSimpleCounterCounterToday({ id, increaseBy, today }));
    // Sync with calculated absolute value (persistent)
    this._store$.dispatch(
      setSimpleCounterCounterToday({ id, newVal, today, increaseBy }),
    );
  }

  /**
   * Decrease counter and sync with absolute value.
   *
   * Uses two-phase approach to ensure correct sync:
   * 1. Read current value FIRST to calculate correct new value
   * 2. Dispatch local update for immediate UI feedback (non-persistent)
   * 3. Dispatch sync action with calculated absolute value (persistent)
   *
   * This prevents race conditions where NgRx hasn't processed the local update
   * before we read the state for syncing.
   */
  async decreaseCounterToday(id: string, decreaseBy: number): Promise<void> {
    this._stopwatchAccumulator.flushOne(id);
    const today = this._dateService.todayStr();
    const currentVal = await this._getCounterValue(id, today);
    if (currentVal === null) return;

    const newVal = Math.max(0, currentVal - decreaseBy);

    // Local UI update (non-persistent)
    this._store$.dispatch(decreaseSimpleCounterCounterToday({ id, decreaseBy, today }));
    // Sync with calculated absolute value (persistent)
    this._store$.dispatch(
      setSimpleCounterCounterToday({
        id,
        newVal,
        today,
        increaseBy: newVal - currentVal,
      }),
    );
  }

  toggleCounter(id: string): void {
    this._store$.dispatch(toggleSimpleCounterCounter({ id }));
  }

  turnOffAll(): void {
    this._store$.dispatch(turnOffAllSimpleCounterCounters());
  }

  addSimpleCounter(simpleCounter: SimpleCounter): void {
    this._store$.dispatch(
      addSimpleCounter({
        simpleCounter: {
          ...simpleCounter,
          id: nanoid(),
        },
      }),
    );
  }

  deleteSimpleCounter(id: string): void {
    const counter = this._counterEntities()[id];
    const pendingTime = this._stopwatchAccumulator.getPendingEntries();
    // Clean up accumulators to prevent memory leak
    this._stopwatchAccumulator.clearOne(id);
    this.clearCountdownRemaining(id);
    // Carry the deleted counter so a concurrent remote update that wins can
    // restore it intact (#11465), as the other devices know it (#11495).
    this._store$.dispatch(
      deleteSimpleCounter(
        counter
          ? { id, simpleCounter: toDeletedSimpleCounterSnapshot(counter, pendingTime) }
          : { id },
      ),
    );
  }

  deleteSimpleCounters(ids: string[]): void {
    // Clean up accumulators to prevent memory leak
    for (const id of ids) {
      this._stopwatchAccumulator.clearOne(id);
      this.clearCountdownRemaining(id);
    }
    this._store$.dispatch(deleteSimpleCounters({ ids }));
  }

  updateSimpleCounter(id: string, changes: Partial<SimpleCounter>): void {
    // If type is changing, flush the old type's accumulated data first
    if (changes.type !== undefined) {
      this._stopwatchAccumulator.flushOne(id);
    }
    // Clear stale countdown cache when duration or type changes
    if (changes.countdownDuration !== undefined || changes.type !== undefined) {
      this.clearCountdownRemaining(id);
    }
    this._store$.dispatch(updateSimpleCounter({ simpleCounter: { id, changes } }));
  }
}
