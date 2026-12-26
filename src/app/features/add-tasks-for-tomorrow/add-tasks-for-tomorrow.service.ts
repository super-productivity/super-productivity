import { inject, Injectable } from '@angular/core';
import { TaskCopy } from '../tasks/task.model';
import { sortRepeatableTaskCfgs } from '../task-repeat-cfg/sort-repeatable-task-cfg';
import { TaskRepeatCfgService } from '../task-repeat-cfg/task-repeat-cfg.service';
import { combineLatest, firstValueFrom } from 'rxjs';
import { Store } from '@ngrx/store';
import {
  selectAllTasksWithDueTime,
  selectTasksDueForDay,
} from '../tasks/store/task.selectors';
import { first, map } from 'rxjs/operators';
import { getDbDateStr } from '../../util/get-db-date-str';
import { DateService } from '../../core/date/date.service';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { selectTodayTaskIdsForDay } from '../work-context/store/work-context.selectors';
import { TaskLog } from '../../core/log';
import { markAutomaticDayPlanAction } from '../calendar-integration/time-block/automatic-day-plan-actions';
import { isTodayWithOffset } from '../../util/is-today.util';

@Injectable({
  providedIn: 'root',
})
export class AddTasksForTomorrowService {
  private _store = inject(Store);
  private _taskRepeatCfgService = inject(TaskRepeatCfgService);
  private _dateService = inject(DateService);

  // NOTE: this gets a lot of interference from tagEffect.preventParentAndSubTaskInTodayList$:
  async addAllDueToday(): Promise<'ADDED' | void> {
    const todayDate = this._dateService.getLogicalTodayDate();
    const todayTS = todayDate.getTime();
    const todayStr = this._dateService.todayStr();
    const startOfNextDayDiffMs = this._dateService.getStartOfNextDayDiffMs();

    // eslint-disable-next-line local-rules/no-user-content-in-logs -- grandfathered log baseline (2026-09), not yet triaged
    TaskLog.log('[AddTasksForTomorrow] Starting addAllDueToday', { todayStr });

    // Yield to event loop before reading so any in-flight store updates
    // (e.g. the re-anchor dispatch from rescheduleTaskOnRepeatCfgUpdate$)
    // have fully propagated before the selector is evaluated. (#7923)
    await new Promise((resolve) => setTimeout(resolve, 0));

    const dueRepeatCfgs = await firstValueFrom(
      this._taskRepeatCfgService
        .getAllUnprocessedRepeatableTasks$(todayDate.getTime())
        .pipe(first()),
    );

    // #6230 diagnostic: log whether any repeat configs need processing.
    // If this logs 0 repeatCfgs when the user expects tasks to appear,
    // the issue is upstream (configs not loaded, or already marked as processed).
    TaskLog.log('[AddTasksForTomorrow] addAllDueToday repeat configs', {
      // eslint-disable-next-line local-rules/no-user-content-in-logs -- grandfathered log baseline (2026-09), not yet triaged
      todayStr,
      repeatCfgCount: dueRepeatCfgs?.length ?? 0,
      repeatCfgIds: dueRepeatCfgs?.map((c) => c.id) ?? [],
    });

    // copy first: this is memoized selector output other subscribers hold
    const promises = [...dueRepeatCfgs].sort(sortRepeatableTaskCfgs).map((repeatCfg) => {
      return this._taskRepeatCfgService.createRepeatableTask(repeatCfg, todayTS);
    });
    await Promise.all(promises);

    // Yield to event loop to ensure store has processed dispatched actions.
    // This may help fix https://github.com/johannesjo/super-productivity/issues/5976
    // where some repeat tasks don't appear in Today. We're not 100% certain this is
    // the root cause, but it follows the established pattern (see OperationApplierService).
    await new Promise((resolve) => setTimeout(resolve, 0));

    // Get tasks due for today
    const [dueWithTime, dueWithDay] = await firstValueFrom(
      combineLatest([
        // Config can change during the awaits above. Use the same captured
        // day/offset for selection and dispatch, or planning can erase a time
        // that only belonged to this day under the new offset.
        this._store
          .select(selectAllTasksWithDueTime)
          .pipe(
            map((tasks) =>
              tasks.filter(
                (task) =>
                  !!task.dueWithTime &&
                  isTodayWithOffset(task.dueWithTime, todayStr, startOfNextDayDiffMs),
              ),
            ),
          ),
        this._store.select(selectTasksDueForDay, { day: getDbDateStr(todayDate) }),
      ]).pipe(first()),
    );

    // Only the task's own date makes it due. `planner.days` can still list it under
    // an old day after a sync conflict, and planning it from there erased its new
    // time and reminder (#12072).
    const timedIds = new Set(dueWithTime.map((t) => t.id));
    const allDue: TaskCopy[] = [
      ...dueWithTime,
      ...dueWithDay.filter((t) => !timedIds.has(t.id)),
    ];

    // Captured day, not the store's: planning a timed task that only looks
    // missing by the store's stale day would erase its reminder.
    const todaysTaskIds = await firstValueFrom(
      this._store
        .select(selectTodayTaskIdsForDay(todayStr, startOfNextDayDiffMs))
        .pipe(first()),
    );
    const allDueSorted = this._sortAll([
      ...allDue
        .filter((t) => !todaysTaskIds.includes(t.id))
        // Exclude subtasks whose parent is already in TODAY
        // (preventParentAndSubTaskInTodayList$ will remove them anyway,
        // causing an infinite add/remove loop and phantom sync changes)
        .filter((t) => !t.parentId || !todaysTaskIds.includes(t.parentId)),
    ]);

    if (allDueSorted.length > 0) {
      TaskLog.log('[AddTasksForTomorrow] Found tasks due today to add', {
        count: allDueSorted.length,
        repeatableTasks: dueRepeatCfgs.length,
        dueWithTime: dueWithTime.length,
        dueWithDay: dueWithDay.length,
      });
    }

    this._movePlannedTasksToToday(allDueSorted, todayStr, startOfNextDayDiffMs);

    if (allDueSorted.length) {
      return 'ADDED';
    }
  }

  private _movePlannedTasksToToday(
    plannedTasks: TaskCopy[],
    today: string,
    startOfNextDayDiffMs: number,
  ): void {
    if (plannedTasks.length) {
      this._store.dispatch(
        markAutomaticDayPlanAction(
          TaskSharedActions.planTasksForToday({
            taskIds: plannedTasks.map((t) => t.id),
            today,
            startOfNextDayDiffMs,
          }),
        ),
      );
    }
  }

  private _sortAll(tasks: TaskCopy[]): TaskCopy[] {
    return tasks.sort((a, b) => {
      // Handle null cases first - tasks without due dates go last
      const aHasDue = a.dueWithTime || a.dueDay;
      const bHasDue = b.dueWithTime || b.dueDay;
      if (!aHasDue && !bHasDue) return 0;
      if (!aHasDue) return 1;
      if (!bHasDue) return -1;

      // Check if tasks are on the same day
      const aDay = a.dueWithTime ? getDbDateStr(new Date(a.dueWithTime)) : a.dueDay;
      const bDay = b.dueWithTime ? getDbDateStr(new Date(b.dueWithTime)) : b.dueDay;

      if (aDay === bDay) {
        // Same day: tasks with only dueDay (no time) come before tasks with dueWithTime
        if (a.dueDay && !a.dueWithTime && b.dueWithTime) return -1;
        if (b.dueDay && !b.dueWithTime && a.dueWithTime) return 1;

        // Both have time on same day
        if (a.dueWithTime && b.dueWithTime) {
          return a.dueWithTime - b.dueWithTime;
        }
      }

      // Different days or both have only dueDay
      // Note: String comparison works correctly here because dueDay is in YYYY-MM-DD format
      // which is lexicographically sortable. This avoids timezone conversion issues.
      if (aDay && bDay) {
        return aDay.localeCompare(bDay);
      }

      return 0;
    });
  }
}
