import { getWeekStartDate } from './get-week-start-date';

/** Represents a range of a week, including start and end dates */
export interface WeekRange {
  /** Start date of the week */
  start: Date;
  /** End date of the week */
  end: Date;
}

/**
 * Calculates the start and end of the local week containing a given date.
 *
 * @param relativeDate - A local date/time; its local calendar day decides the week.
 * @param firstDayOfWeek - The day of the week that defines the start of the week (0 = Sunday, 1 = Monday, etc.).
 * @returns Local midnight of the first day and 23:59:59.999 of the seventh day.
 */
export const getWeekRange = (relativeDate: Date, firstDayOfWeek: number): WeekRange => {
  const start = getWeekStartDate(relativeDate, firstDayOfWeek);
  // Built from calendar fields, not +6*24h, so DST weeks still end at local 23:59:59.999
  const end = new Date(
    start.getFullYear(),
    start.getMonth(),
    start.getDate() + 6,
    23,
    59,
    59,
    999,
  );
  return { start, end };
};
