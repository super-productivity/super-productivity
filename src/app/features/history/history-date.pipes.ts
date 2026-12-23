import { Pipe, PipeTransform } from '@angular/core';
import { parseDbDateStr } from '../../util/parse-db-date-str';
import { WorklogWeek } from '../worklog/worklog.model';

/**
 * A worklog day as a self-contained label ("Wed, May 6"), so a row reads on its
 * own even where a week crosses a month boundary (#9950).
 * Pass the text locale (`DateTimeFormatService.textLocale()`).
 */
@Pipe({ name: 'historyDayLabel' })
export class HistoryDayLabelPipe implements PipeTransform {
  transform(dateStr: string, locale?: string): string {
    return parseDbDateStr(dateStr).toLocaleDateString(locale, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
      // the worklog groups by Gregorian dates; a locale's own calendar would not
      calendar: 'gregory',
    });
  }
}

/**
 * A worklog week's full date range ("May 4 – 10", "Apr 27 – May 3"); the locale
 * decides which parts repeat. Pass the text locale.
 */
@Pipe({ name: 'historyWeekRange' })
export class HistoryWeekRangePipe implements PipeTransform {
  transform(
    week: Pick<WorklogWeek, 'startDateStr' | 'endDateStr'>,
    locale?: string,
  ): string {
    return new Intl.DateTimeFormat(locale, {
      month: 'short',
      day: 'numeric',
      calendar: 'gregory',
    }).formatRange(parseDbDateStr(week.startDateStr), parseDbDateStr(week.endDateStr));
  }
}
