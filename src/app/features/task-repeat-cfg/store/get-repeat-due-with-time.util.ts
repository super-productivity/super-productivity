import { getDateTimeFromClockString } from '../../../util/get-date-time-from-clock-string';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { isValidSplitTime } from '../../../util/is-valid-split-time';
import {
  TASK_REPEAT_WEEKDAY_MAP,
  TaskRepeatCfg,
  TaskRepeatWeekday,
} from '../task-repeat-cfg.model';

const MS_PER_MINUTE = 60 * 1000;

/**
 * Places a repeat cfg's `startTime` on the logical day an instance belongs to.
 * A clock time earlier than the "start of next day" offset is the late night
 * of that logical day, so it lands on the next calendar day (#3378). With an
 * offset of 0 this equals `getDateTimeFromClockString(startTime, logicalDay)`.
 *
 * Creation, rescheduling, the duplicate reaper and all projections must use
 * this, or they disagree on where an instance sits.
 */
export const getRepeatDueWithTime = (
  startTime: string,
  logicalDay: number | Date,
  startOfNextDayDiffMs: number,
): number => {
  const [h, m] = startTime.split(':');
  const day = new Date(logicalDay);
  const hourMinutes = Number(h) * 60;
  const startMinutes = hourMinutes + Number(m);
  if (startMinutes * MS_PER_MINUTE < startOfNextDayDiffMs) {
    // setDate instead of +24h so a DST night doesn't shift the calendar day
    day.setDate(day.getDate() + 1);
  }
  return getDateTimeFromClockString(startTime, day);
};

/** A weekday override takes precedence; older configs keep using `startTime`. */
export const getRepeatStartTimeForDay = (
  cfg: Pick<TaskRepeatCfg, 'repeatCycle' | 'startTime' | 'weekdayStartTimes'>,
  logicalDay: number | Date,
): string | undefined =>
  getRepeatStartTimeForWeekday(
    cfg,
    TASK_REPEAT_WEEKDAY_MAP[new Date(logicalDay).getDay()],
  );

export const getRepeatStartTimeForWeekday = (
  cfg: Pick<TaskRepeatCfg, 'repeatCycle' | 'startTime' | 'weekdayStartTimes'>,
  weekday: TaskRepeatWeekday,
): string | undefined => {
  if (cfg.repeatCycle !== 'WEEKLY') {
    return cfg.startTime;
  }
  const override = cfg.weekdayStartTimes?.[weekday];
  return isValidSplitTime(override) ? override : cfg.startTime;
};

export const hasDifferentRepeatTimesByWeekday = (
  cfg: Pick<
    TaskRepeatCfg,
    | 'repeatCycle'
    | 'startTime'
    | 'weekdayStartTimes'
    | 'sunday'
    | 'monday'
    | 'tuesday'
    | 'wednesday'
    | 'thursday'
    | 'friday'
    | 'saturday'
  >,
): boolean => {
  if (cfg.repeatCycle !== 'WEEKLY') {
    return false;
  }
  const times = TASK_REPEAT_WEEKDAY_MAP.filter((weekday) => cfg[weekday])
    .map((weekday) => getRepeatStartTimeForWeekday(cfg, weekday))
    .filter((time): time is string => isValidSplitTime(time))
    .map((time) => {
      const [hours, minutes] = time.split(':').map(Number);
      const minutesFromHours = hours * 60;
      return minutesFromHours + minutes;
    });
  return new Set(times).size > 1;
};

/** Resolves the config's time and places it on the requested logical day. */
export const getRepeatDueWithTimeForCfg = (
  cfg: Pick<TaskRepeatCfg, 'repeatCycle' | 'startTime' | 'weekdayStartTimes'>,
  logicalDay: number | Date,
  startOfNextDayDiffMs: number,
): number | undefined => {
  const startTime = getRepeatStartTimeForDay(cfg, logicalDay);
  return isValidSplitTime(startTime)
    ? getRepeatDueWithTime(startTime, logicalDay, startOfNextDayDiffMs)
    : undefined;
};

/**
 * Inverse of `getRepeatDueWithTime`: the logical day a clock time on
 * `calendarDay` belongs to. Compares the clock time rather than subtracting
 * the offset from a timestamp, so a time just after the day start on a DST
 * switch day stays on its own day.
 */
export const getLogicalDayForClockTime = (
  startTime: string,
  calendarDay: number | Date,
  startOfNextDayDiffMs: number,
): string => {
  const [h, m] = startTime.split(':');
  const day = new Date(calendarDay);
  const hourMinutes = Number(h) * 60;
  const startMinutes = hourMinutes + Number(m);
  if (startMinutes * MS_PER_MINUTE < startOfNextDayDiffMs) {
    day.setDate(day.getDate() - 1);
  }
  return getDbDateStr(day);
};

/** The logical day a timestamp's clock time belongs to (see above). */
export const getLogicalDayOfTimestamp = (
  timestamp: number,
  startOfNextDayDiffMs: number,
): string => {
  const d = new Date(timestamp);
  const clock = `${d.getHours()}:${d.getMinutes()}`;
  return getLogicalDayForClockTime(clock, d, startOfNextDayDiffMs);
};
