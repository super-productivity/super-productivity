import { dateStrToUtcDate } from './date-str-to-utc-date';

// toLocaleDateString builds a new ICU formatter on every call, which costs far
// more than formatting with an existing one; the worklog formats every
// tracked day. The locale rarely changes, so one formatter is kept. It formats
// in UTC: a formatter keeps the time zone it was built in, so local dates
// would show the wrong day after the system time zone changes.
let cachedLocale: string | undefined;
let cachedFormat: Intl.DateTimeFormat | undefined;

/**
 * Formats a date as a short day string (e.g., 'Mon', 'Tue', etc.)
 * @param dateStr - The date string in YYYY-MM-DD format
 * @param locale - The locale string (e.g., 'en-US', 'de-DE')
 * @returns The abbreviated day name in the specified locale
 */
export const formatDayStr = (dateStr: string, locale: string): string => {
  const date = dateStrToUtcDate(dateStr);
  if (isNaN(date.getTime())) {
    // 'Invalid Date', where Intl.DateTimeFormat#format would throw
    return date.toLocaleDateString(locale, { weekday: 'short' });
  }
  if (!cachedFormat || cachedLocale !== locale) {
    cachedFormat = new Intl.DateTimeFormat(locale, { weekday: 'short', timeZone: 'UTC' });
    cachedLocale = locale;
  }
  return cachedFormat.format(
    new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate())),
  );
};
