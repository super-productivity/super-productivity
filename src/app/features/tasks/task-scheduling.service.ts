import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import { Task, TaskReminderOptionId, TaskWithSubTasks } from './task.model';
import { TaskService } from './task.service';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { GlobalConfigService } from '../config/global-config.service';
import { DEFAULT_GLOBAL_CONFIG } from '../config/default-global-config.const';
import {
  getRemindAtForPickedTime,
  millisecondsDiffToRemindOption,
} from './util/remind-option-to-milliseconds';
import { DateService } from '../../core/date/date.service';
import { PlannerActions } from '../planner/store/planner.actions';
import { toPersistableRemindOption } from '../planner/dialog-schedule-task/task-reminder-options.const';
import { getRepeatDueWithTime } from '../task-repeat-cfg/store/get-repeat-due-with-time.util';
import { combineDateAndTime } from '../../util/combine-date-and-time';
import { getDbDateStr } from '../../util/get-db-date-str';

/**
 * Scheduling a task: for a day (`planForDay`, the context menu's quick dates) or
 * with a due time and reminder. Mostly thin wrappers around the `TaskSharedActions`
 * schedule actions; `addAndSchedule` adds via `TaskService` first.
 */
@Injectable({
  providedIn: 'root',
})
export class TaskSchedulingService {
  private readonly _store = inject(Store);
  private readonly _taskService = inject(TaskService);
  private readonly _globalConfigService = inject(GlobalConfigService);
  private readonly _dateService = inject(DateService);

  addToToday(task: Task): void {
    this._store.dispatch(
      TaskSharedActions.planTasksForToday({
        taskIds: [task.id],
        today: this._dateService.todayStr(),
        startOfNextDayDiffMs: this._dateService.getStartOfNextDayDiffMs(),
        parentTaskMap: { [task.id]: task.parentId },
        isShowSnack: true,
      }),
    );
  }

  /**
   * Plans `task` for the logical `day`; a timed task keeps its time there.
   * Returns false, having changed nothing, when it is already planned for that day.
   */
  planForDay(task: Task, day: Date): boolean {
    const newDay = getDbDateStr(day);
    const todayStr = this._dateService.todayStr();

    // If task is already scheduled for today with time and we're planning for today,
    // just add to my day (which clears the reminder) instead of rescheduling
    if (
      task.dueWithTime &&
      this._dateService.isToday(task.dueWithTime) &&
      newDay === todayStr
    ) {
      this.addToToday(task);
    } else if (task.dueDay === newDay) {
      return false;
    } else if (task.dueWithTime) {
      const newDate = combineDateAndTime(
        day,
        new Date(task.dueWithTime),
        this._dateService.getStartOfNextDayDiffMs(),
      );
      this.scheduleTask(task, newDate.getTime(), this._defaultRemindOption(), false);
    } else if (newDay === todayStr) {
      this.addToToday(task);
    } else {
      this._store.dispatch(
        PlannerActions.planTaskForDay({ task, day: newDay, isShowSnack: true }),
      );
    }
    return true;
  }

  /** `time` (`HH:MM`) of the logical `day`; one before the day start is its late night. */
  getDueForDayAndTime(day: Date, time: string): number {
    return getRepeatDueWithTime(time, day, this._dateService.getStartOfNextDayDiffMs());
  }

  /**
   * Schedules `task` at a clock time (`HH:MM`) of the logical `day`, with the
   * reminder the schedule dialog preselects: the lead it has, or the default.
   */
  scheduleForDayAndTime(task: Task, day: Date, time: string): void {
    const remindOption = task.dueWithTime
      ? millisecondsDiffToRemindOption(task.dueWithTime, task.remindAt ?? undefined)
      : this._defaultRemindOption();
    this.scheduleTask(
      task,
      this.getDueForDayAndTime(day, time),
      task.repeatCfgId ? toPersistableRemindOption(remindOption) : remindOption,
    );
  }

  async addAndSchedule(
    title: string | null,
    additional: Partial<Task> = {},
    due: number,
    remindCfg?: TaskReminderOptionId,
    isIgnoreShortSyntax = false,
  ): Promise<string> {
    const id = this._taskService.add(
      title,
      undefined,
      additional,
      undefined,
      isIgnoreShortSyntax,
    );
    const task = await this._taskService.getByIdOnce$(id).toPromise();
    this.scheduleTask(
      task,
      due,
      remindCfg ?? this._defaultRemindOption(),
      false,
      // an import takes over the time of its issue
      !!additional.issueId,
    );
    return id;
  }

  scheduleTask(
    task: Task | TaskWithSubTasks,
    due: number,
    remindCfg: TaskReminderOptionId,
    isMoveToBacklog: boolean = false,
    isIndirectDateChange: boolean = false,
  ): void {
    this._store.dispatch(
      TaskSharedActions.scheduleTaskWithTime({
        task,
        dueWithTime: due,
        remindAt: getRemindAtForPickedTime(due, remindCfg),
        isMoveToBacklog,
        ...(isIndirectDateChange ? { isIndirectDateChange } : {}),
      }),
    );
  }

  reScheduleTask({
    task,
    due,
    remindCfg,
    isMoveToBacklog = false,
  }: {
    task: Task;
    due: number;
    remindCfg: TaskReminderOptionId;
    isMoveToBacklog: boolean;
  }): void {
    this._store.dispatch(
      TaskSharedActions.reScheduleTaskWithTime({
        task,
        dueWithTime: due,
        remindAt: getRemindAtForPickedTime(due, remindCfg),
        isMoveToBacklog,
      }),
    );
  }

  private _defaultRemindOption(): TaskReminderOptionId {
    return (
      this._globalConfigService.cfg()?.reminder.defaultTaskRemindOption ??
      DEFAULT_GLOBAL_CONFIG.reminder.defaultTaskRemindOption!
    );
  }
}
