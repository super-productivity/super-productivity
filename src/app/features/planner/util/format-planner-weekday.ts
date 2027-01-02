import { parseDbDateStr } from '../../../util/parse-db-date-str';
import { safeFormatDate } from '../../../util/safe-format-date';

/** The short weekday of a day. `isoTextLocale` is null unless dates are shown as ISO. */
export const formatPlannerWeekday = (
  dayDate: string,
  isoTextLocale: string | null,
  currentLocale: string,
): string =>
  isoTextLocale
    ? parseDbDateStr(dayDate).toLocaleDateString(isoTextLocale, { weekday: 'short' })
    : safeFormatDate(dayDate, 'EEE', currentLocale);
