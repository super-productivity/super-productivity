import { PlannerRangeView } from '../planner.model';
import { buildDayWindow } from './build-day-window';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { getDiffInDays } from '../../../util/get-diff-in-days';
import { getWeekRange } from '../../../util/get-week-range';
import { parseDbDateStr } from '../../../util/parse-db-date-str';

const ALL_WEEK_DAYS = [0, 1, 2, 3, 4, 5, 6];

/**
 * The days of the calendar week or month that has `dayDate`. A month is filled up
 * to whole weeks, so it starts and ends with days of its neighbours.
 */
export const getPlannerRangeDays = (
  view: PlannerRangeView,
  dayDate: string,
  firstDayOfWeek: number,
): string[] => {
  const date = parseDbDateStr(dayDate);
  const [first, last] =
    view === 'week'
      ? [date, date]
      : [
          new Date(date.getFullYear(), date.getMonth(), 1),
          new Date(date.getFullYear(), date.getMonth() + 1, 0),
        ];
  const { start } = getWeekRange(first, firstDayOfWeek);
  const { end } = getWeekRange(last, firstDayOfWeek);
  return buildDayWindow(start, getDiffInDays(start, end) + 1, ALL_WEEK_DAYS, (d) =>
    getDbDateStr(d),
  );
};

/** The first day of the week or month before (-1) or after (1) the one that has `dayDate`. */
export const getAdjacentPlannerRangeStart = (
  view: PlannerRangeView,
  dayDate: string,
  direction: -1 | 1,
  firstDayOfWeek: number,
): string => {
  const date = parseDbDateStr(dayDate);
  if (view === 'month') {
    return getDbDateStr(new Date(date.getFullYear(), date.getMonth() + direction, 1));
  }
  const dayOffset = direction * 7;
  date.setDate(date.getDate() + dayOffset);
  return getDbDateStr(getWeekRange(date, firstDayOfWeek).start);
};
