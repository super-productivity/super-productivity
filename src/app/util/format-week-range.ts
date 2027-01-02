import { safeFormatDate } from './safe-format-date';

/** "Oct 12 – 18", or "Sep 28 – Oct 4" when the days are in two months. */
export const formatWeekRange = (start: Date, end: Date, locale: string): string => {
  const isSameMonth =
    start.getMonth() === end.getMonth() && start.getFullYear() === end.getFullYear();
  const startStr = safeFormatDate(start, 'MMM d', locale);
  const endStr = safeFormatDate(end, isSameMonth ? 'd' : 'MMM d', locale);
  return `${startStr} – ${endStr}`;
};
