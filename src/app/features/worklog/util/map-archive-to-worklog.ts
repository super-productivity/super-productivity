import { Dictionary, EntityState } from '@ngrx/entity';
import { getWeekNumber } from '../../../util/get-week-number';
import { getWeekStartDate } from '../../../util/get-week-start-date';
import {
  Worklog,
  WorklogContextTask,
  WorklogDataForDay,
  WorklogDay,
  WorklogMonth,
  WorklogWeek,
  WorklogYear,
} from '../worklog.model';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { WorkStartEnd } from '../../work-context/work-context.model';
import { formatDayStr } from '../../../util/format-day-str';
import { sortWorklogEntriesAlphabetically } from './sort-worklog-entries';
import { getTimeWithoutSubtasks } from './get-time-without-subtasks';

// Provides defaults to display tasks without time spent on them: a subtask goes
// on a day its parent tracked time on, any other task on its done or created day.
// That last fallback is skipped after `todayStr`, because a recurring task whose
// first occurrence lies ahead gets that day as `created`, which would otherwise
// show up as a worked day in the future.
export const getWorklogTimeSpentOnDay = (
  entities: Dictionary<WorklogContextTask>,
  task: WorklogContextTask,
  todayStr: string,
): { [key: string]: number } => {
  const isTimeSpentTracked =
    task.timeSpentOnDay && !!Object.keys(task.timeSpentOnDay).length;
  if (isTimeSpentTracked) {
    return task.timeSpentOnDay;
  }
  // Filtering out every tracked day by tag must not invent a new worked day.
  if (
    task.unfilteredTask &&
    Object.keys(task.unfilteredTask.timeSpentOnDay ?? {}).length
  ) {
    return {};
  }
  // Tag-specific worklogs can include a subtask without its differently tagged parent.
  const parent = task.parentId ? entities[task.parentId] : undefined;
  const parentTrackedDay =
    Object.keys(parent?.timeSpentOnDay ?? {})[0] ??
    Object.keys(parent?.unfilteredTask?.timeSpentOnDay ?? {})[0];
  if (parentTrackedDay) {
    return { [parentTrackedDay]: 1 };
  }
  const dated = parent || task;
  const fallbackDay = getDbDateStr(dated.doneOn || dated.created);
  return fallbackDay > todayStr ? {} : { [fallbackDay]: 1 };
};

export const mapArchiveToWorklog = (
  taskState: EntityState<WorklogContextTask>,
  noRestoreIds: string[] = [],
  startEnd: { workStart: WorkStartEnd; workEnd: WorkStartEnd },
  firstDayOfWeek: number = 1,
  locale: string,
  // Calendar today (YYYY-MM-DD): untracked tasks are not placed after it.
  todayStr: string,
): { worklog: Worklog; totalTimeSpent: number } => {
  const entities = taskState.entities;
  const noRestoreIdSet = new Set(noRestoreIds);
  const worklog: Worklog = {};
  let totalTimeSpent = 0;
  Object.keys(entities).forEach((id) => {
    const task = entities[id]!;
    const timeSpentOnDay = getWorklogTimeSpentOnDay(entities, task, todayStr);
    const ownTime = task.subTaskIds.length
      ? getTimeWithoutSubtasks(task, (childId) => entities[childId])
      : timeSpentOnDay;

    Object.keys(timeSpentOnDay).forEach((dateStr) => {
      const split = dateStr.split('-');
      const year = parseInt(split[0], 10);
      const month = parseInt(split[1], 10);
      const day = parseInt(split[2], 10);
      if (!worklog[year]) {
        worklog[year] = {
          timeSpent: 0,
          daysWorked: 0,
          monthWorked: 0,
          ent: {},
        };
      }
      if (!worklog[year].ent[month]) {
        worklog[year].ent[month] = {
          daysWorked: 0,
          timeSpent: 0,
          ent: {},
          weeks: [],
        };
      }
      if (!worklog[year].ent[month].ent[day]) {
        worklog[year].ent[month].ent[day] = {
          timeSpent: 0,
          logEntries: [],
          dateStr,
          dayStr: formatDayStr(dateStr, locale),
          workStart: startEnd.workStart && startEnd.workStart[dateStr],
          workEnd: startEnd.workEnd && startEnd.workEnd[dateStr],
        };
      }

      const timeSpentForTask = +timeSpentOnDay[dateStr];
      const countedTime = +(ownTime[dateStr] ?? 0);
      worklog[year].ent[month].ent[day].timeSpent += countedTime;
      worklog[year].ent[month].timeSpent += countedTime;
      worklog[year].timeSpent += countedTime;
      totalTimeSpent += countedTime;

      // TODO real types
      const newItem: WorklogDataForDay = {
        task: task,
        parentId: task.parentId,
        isNoRestore: noRestoreIdSet.has(task.id),
        timeSpent: timeSpentOnDay[dateStr],
      };
      if (task.parentId) {
        // only show sub tasks in worklog when there is actually time spent on them
        if (timeSpentForTask > 0) {
          let insertIndex;
          insertIndex = worklog[year].ent[month].ent[day].logEntries.findIndex(
            // sibling
            (t) => t.task.parentId === task.parentId,
          );
          if (insertIndex === -1) {
            insertIndex = worklog[year].ent[month].ent[day].logEntries.findIndex(
              // parent
              (t) => t.task.id === task.parentId,
            );
          }

          worklog[year].ent[month].ent[day].logEntries.splice(
            insertIndex + 1,
            0,
            newItem,
          );
        }
      } else {
        worklog[year].ent[month].ent[day].logEntries.push(newItem);
      }
    });
  });

  // Sort log entries alphabetically with parent/subtask grouping
  Object.keys(worklog).forEach((yearIN: string) => {
    const year: WorklogYear = worklog[+yearIN];
    Object.keys(year.ent).forEach((monthIN: string) => {
      const month: WorklogMonth = year.ent[+monthIN];
      Object.keys(month.ent).forEach((dayIN: string) => {
        month.ent[+dayIN].logEntries = sortWorklogEntriesAlphabetically(
          month.ent[+dayIN].logEntries,
        );
      });
    });
  });

  Object.keys(worklog).forEach((yearIN: string) => {
    const year: WorklogYear = worklog[+yearIN];
    const monthKeys = Object.keys(year.ent);
    year.monthWorked = monthKeys.length;

    monthKeys.forEach((monthIN: string) => {
      const month: WorklogMonth = worklog[+yearIN].ent[+monthIN];
      const days = Object.keys(month.ent);
      month.daysWorked = days.length;
      year.daysWorked += days.length;
    });
  });

  _assignWeeksToMonths(worklog, firstDayOfWeek);

  return { worklog, totalTimeSpent };
};

// A week crossing a month boundary is kept whole (#9950) and listed in every month it
// has worked days in, like a calendar's month view showing whole weeks. Week rows of a
// month can therefore include days of the neighbouring month; month totals don't.
const _assignWeeksToMonths = (worklog: Worklog, firstDayOfWeek: number): void => {
  const weeksByStart = new Map<string, WorklogWeek>();
  const monthsByStart = new Map<string, Set<WorklogMonth>>();
  // day keys are local date strings, already shifted by the logical day offset when
  // tracked, so weeks are built from them directly
  const allDays: WorklogDay[] = Object.values(worklog)
    .flatMap((year: WorklogYear) => Object.values(year.ent))
    .flatMap((month: WorklogMonth) => Object.values(month.ent))
    .sort((a: WorklogDay, b: WorklogDay) => a.dateStr.localeCompare(b.dateStr));

  allDays.forEach((day) => {
    const [y, m, d] = day.dateStr.split('-').map((v) => parseInt(v, 10));
    const weekStart = getWeekStartDate(new Date(y, m - 1, d), firstDayOfWeek);
    // malformed keys (e.g. "undefined") only log a devError in production; keep them
    // out of weeks as before rather than breaking the whole worklog
    if (isNaN(weekStart.getTime())) {
      return;
    }
    const startDateStr = getDbDateStr(weekStart);

    let week = weeksByStart.get(startDateStr);
    if (!week) {
      const weekEnd = new Date(weekStart);
      weekEnd.setDate(weekEnd.getDate() + 6);
      week = {
        start: weekStart.getDate(),
        end: weekEnd.getDate(),
        startDateStr,
        endDateStr: getDbDateStr(weekEnd),
        weekNr: getWeekNumber(weekStart, firstDayOfWeek),
        timeSpent: 0,
        daysWorked: 0,
        ent: {},
      };
      weeksByStart.set(startDateStr, week);
    }
    const months = monthsByStart.get(startDateStr) ?? new Set<WorklogMonth>();
    monthsByStart.set(startDateStr, months.add(worklog[y].ent[m]));
    week.timeSpent += day.timeSpent;
    week.daysWorked += 1;
    week.ent[d] = day;
  });

  // insertion order is by week start, keeping each month's weeks in date order
  weeksByStart.forEach((week, startDateStr) => {
    monthsByStart.get(startDateStr)!.forEach((month) => month.weeks.push(week));
  });
};
