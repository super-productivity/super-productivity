import { Task, TaskWithDueTime, TaskWithoutReminder } from '../../tasks/task.model';
import { TaskRepeatCfg } from '../../task-repeat-cfg/task-repeat-cfg.model';

import { PlannerDayMap } from '../../planner/planner.model';
import {
  ScheduleCalendarMapEntry,
  ScheduleDay,
  ScheduleLunchBreakCfg,
  ScheduleWorkStartEndCfg,
} from '../schedule.model';
import { createScheduleDays, getBudgetLeftForDay } from './create-schedule-days';
import { ScheduleTrayCfg, withScheduleDayTray } from './with-schedule-day-tray';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { createBlockedBlocksByDayMap } from './create-blocked-blocks-by-day-map';

export const mapToScheduleDays = (
  now: number,
  dayDates: string[],
  tasks: Task[],
  scheduledTasks: TaskWithDueTime[],
  scheduledTaskRepeatCfgs: TaskRepeatCfg[],
  unScheduledTaskRepeatCfgs: TaskRepeatCfg[],
  // TODO replace with no schedule type
  calenderWithItems: ScheduleCalendarMapEntry[],
  currentId: string | null,
  plannerDayMap: PlannerDayMap,
  workStartEndCfg: ScheduleWorkStartEndCfg = {
    startTime: '0:00',
    endTime: '23:59',
  },
  lunchBreakCfg?: ScheduleLunchBreakCfg,
  realNow?: number,
  startOfNextDayDiffMs: number = 0,
  weekendDays: number[] = [],
  // Set = tray mode: untimed tasks stay out of the grid and are returned per
  // day as `ScheduleDay.tray`. Unset = auto-placement.
  trayCfg?: ScheduleTrayCfg,
): ScheduleDay[] => {
  // NOTE to use for failing test cases
  // const params = {
  //   now,
  //   dayDates,
  //   tasks,
  //   scheduledTasks,
  //   scheduledTaskRepeatCfgs,
  //   unScheduledTaskRepeatCfgs,
  //   calenderWithItems,
  //   currentId,
  //   plannerDayMap,
  //   workStartEndCfg,
  //   lunchBreakCfg,
  // };
  // Log.log(JSON.stringify(params));

  const plannerDayKeys = Object.keys(plannerDayMap);
  // const plannerDayTasks = plannerDayKeys
  //   .map((key) => {
  //     return plannerDayMap[key];
  //       // .map(
  //       // (t) => ({ ...t, plannedForDay: key }) as TaskWithPlannedForDayIndication,
  //     // );
  //   })
  //   .flat();

  if (
    !tasks.length &&
    !scheduledTasks.length &&
    !scheduledTaskRepeatCfgs.length &&
    !unScheduledTaskRepeatCfgs.length &&
    !calenderWithItems.length &&
    !plannerDayKeys.length
  ) {
    return [];
  }

  const initialTasks: Task[] = currentId
    ? resortTasksWithCurrentFirst(currentId, tasks)
    : tasks;

  const nonScheduledTasks: TaskWithoutReminder[] = initialTasks.filter(
    (task) => !(typeof task.dueWithTime === 'number'),
  ) as TaskWithoutReminder[];

  // Span the blocker window across every rendered day. The 10-day default was
  // tuned for week view, where the visible range always sits inside it; a
  // month grid is up to 42 days anchored at its first cell, so work-hours
  // blocks and timed repeat projections would otherwise only cover the first
  // stretch of the grid. Days outside the rendered range never mattered:
  // createScheduleDays only consults the map for rendered dayDates, so a
  // shorter-than-10 span changes nothing for day and week view either.
  const blockerBlocksDayMap = createBlockedBlocksByDayMap(
    scheduledTasks,
    scheduledTaskRepeatCfgs,
    calenderWithItems,
    workStartEndCfg,
    lunchBreakCfg,
    now,
    dayDates.length,
    realNow,
    startOfNextDayDiffMs,
    currentId,
  );

  if (trayCfg) {
    // Today list order, not `initialTasks`: nothing is placed, so the current
    // task has no slot to be moved to the front of.
    const untimedTasks = tasks.filter((task) => typeof task.dueWithTime !== 'number');
    // Today is not always the first column (calendar week), so find it by date.
    const actualNow = realNow ?? now;
    const todayStr = getDbDateStr(actualNow);
    // No flow tasks, untimed repeats or planner days: the grid gets the blocker
    // blocks only (timed tasks, calendar events, lunch, work hours).
    return createScheduleDays(
      [],
      [],
      dayDates,
      {},
      blockerBlocksDayMap,
      workStartEndCfg,
      now,
      realNow,
      weekendDays,
    ).map((day) =>
      withScheduleDayTray(day, {
        tasks: untimedTasks,
        plannerTasks: plannerDayMap[day.dayDate] || [],
        repeatCfgs: unScheduledTaskRepeatCfgs,
        budgetMs: getBudgetLeftForDay(
          blockerBlocksDayMap[day.dayDate] || [],
          day.dayDate === todayStr ? actualNow : undefined,
        ),
        isCapacityLimited: trayCfg.isCapacityLimited,
      }),
    );
  }

  const v = createScheduleDays(
    nonScheduledTasks,
    unScheduledTaskRepeatCfgs,
    dayDates,
    plannerDayMap,
    blockerBlocksDayMap,
    workStartEndCfg,
    now,
    realNow,
    weekendDays,
  );

  return v;
};

const resortTasksWithCurrentFirst = (currentId: string, tasks: Task[]): Task[] => {
  let newTasks = tasks;
  const currentTask = tasks.find((t) => t.id === currentId);
  if (currentTask) {
    newTasks = [currentTask, ...tasks.filter((t) => t.id !== currentId)] as Task[];
  }
  return newTasks;
};
