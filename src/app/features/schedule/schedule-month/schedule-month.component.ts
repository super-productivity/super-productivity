import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  output,
} from '@angular/core';
import { ScheduleEvent } from '../schedule.model';
import { ScheduleEventComponent } from '../schedule-event/schedule-event.component';
import { safeFormatDate } from 'src/app/util/safe-format-date';
import { ScheduleService } from '../schedule.service';
import { DateTimeFormatService } from 'src/app/core/date-time-format/date-time-format.service';
import { parseDbDateStr } from 'src/app/util/parse-db-date-str';
import { TranslatePipe, TranslateService, TranslateStore } from '@ngx-translate/core';
import { getPluralKey } from '../../../util/get-plural-key';
import { TaskCopy } from '../../tasks/task.model';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import { T } from '../../../t.const';

// `grid-template-rows` repeats `var(--nr-of-weeks)`, which otherwise resolves to
// the static 6 declared on `schedule`. At 5 weeks that leaves a sixth, empty row
// and sizes every row 1/6 instead of 1/5 (#9584).
const HOST_WEEKS_VAR = '[style.--nr-of-weeks]' as const;

const HOST_BINDINGS = {
  [HOST_WEEKS_VAR]: 'weeksToShow()',
} as const;

@Component({
  selector: 'schedule-month',
  imports: [ScheduleEventComponent, TranslatePipe, MatIcon, MatTooltip],
  templateUrl: './schedule-month.component.html',
  styleUrl: './schedule-month.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  host: HOST_BINDINGS,
})
export class ScheduleMonthComponent {
  private _scheduleService = inject(ScheduleService);
  private _dateTimeFormatService = inject(DateTimeFormatService);
  private _translateService = inject(TranslateService);
  private _translateStore = inject(TranslateStore);

  readonly events = input<ScheduleEvent[] | null>([]);
  readonly daysToShow = input<string[]>([]);
  readonly weeksToShow = input<number>(6);
  readonly firstDayOfWeek = input<number>(1);
  readonly deadlineTasksByDay = input<Record<string, TaskCopy[]> | null>(null);
  readonly todayDateStr = input<string | undefined>(undefined);

  readonly openDay = output<string>();

  // Generate weekday headers based on firstDayOfWeek setting
  readonly weekdayHeaders = computed(() => {
    const firstDay = this.firstDayOfWeek();
    const headers: string[] = [];
    const isoTextLocale = this._dateTimeFormatService.isoTextLocale();
    const formatter = isoTextLocale
      ? new Intl.DateTimeFormat(isoTextLocale, { weekday: 'short' })
      : null;
    const locale = this._dateTimeFormatService.currentLocale();

    // Create a date for each day of week (using a week starting on Sunday)
    // January 2, 2000 was a Sunday
    const sundayDate = new Date(2000, 0, 2);

    for (let i = 0; i < 7; i++) {
      const dayIndex = (firstDay + i) % 7;
      const date = new Date(sundayDate);
      date.setDate(sundayDate.getDate() + dayIndex);
      headers.push(
        formatter ? formatter.format(date) : safeFormatDate(date, 'EEE', locale),
      );
    }

    return headers;
  });

  // Precompute the day-of-month label for every visible day, keyed on the day
  // list + current locale. Replaces a per-cell `| localeDate: 'd'` pipe (up to
  // 42 cells) so no date formatting happens during change detection; the map
  // only recomputes when the days or the locale change.
  readonly dayNumberByDay = computed<Record<string, string>>(() => {
    const locale = this._dateTimeFormatService.currentLocale();
    const map: Record<string, string> = {};
    for (const day of this.daysToShow()) {
      map[day] = safeFormatDate(day, 'd', locale);
    }
    return map;
  });

  // The day number alone says nothing as a button name.
  readonly dayLabelByDay = computed<Record<string, string>>(() => {
    const locale = this._dateTimeFormatService.textLocale();
    const map: Record<string, string> = {};
    for (const day of this.daysToShow()) {
      map[day] = safeFormatDate(day, 'fullDate', locale);
    }
    return map;
  });

  // The day view starts at today, so a past day has nothing to open.
  readonly isOpenableByDay = computed<Record<string, boolean>>(() => {
    const today = this.todayDateStr();
    const map: Record<string, boolean> = {};
    for (const day of this.daysToShow()) {
      map[day] = !!today && day >= today;
    }
    return map;
  });

  readonly deadlineBadgesByDay = computed<
    Record<string, { count: number; tooltip: string }>
  >(() => {
    const deadlinesByDay = this.deadlineTasksByDay() || {};
    const badges: Record<string, { count: number; tooltip: string }> = {};

    for (const day of this.daysToShow()) {
      const tasks = deadlinesByDay[day] || [];
      if (tasks.length === 0) continue;

      badges[day] = {
        count: tasks.length,
        tooltip: this._translateService.instant(
          tasks.length === 1
            ? T.F.SCHEDULE.DEADLINE_TASKS_TOOLTIP_ONE
            : T.F.SCHEDULE.DEADLINE_TASKS_TOOLTIP,
          {
            count: tasks.length,
            titles: tasks.map((task) => task.title).join(', '),
          },
        ),
      };
    }

    return badges;
  });

  // Determine the reference month from the displayed days
  // Find the first day that's actually in the target month (not padding days)
  readonly referenceMonth = computed(() => {
    const days = this.daysToShow();
    if (days.length === 0) return new Date();

    // Use the middle day as reference (around day 14-15 of the month)
    // This ensures we get a day that's actually in the target month
    const middleIndex = Math.floor(days.length / 2);
    return parseDbDateStr(days[middleIndex]);
  });

  getDayClass(day: string): string {
    return this._scheduleService.getDayClass(day, this.referenceMonth());
  }

  getWeekIndex(dayIndex: number): number {
    return Math.floor(dayIndex / 7);
  }

  getDayIndex(dayIndex: number): number {
    return dayIndex % 7;
  }

  getEventsForDay(day: string): ScheduleEvent[] {
    return this._scheduleService.getEventsForDay(day, this.events() || []);
  }

  getMoreEventsKey(count: number): string {
    return getPluralKey(
      this._translateService,
      this._translateStore,
      count,
      'F.SCHEDULE.MORE_EVENTS',
    );
  }

  getEventDayStr(ev: ScheduleEvent): string | null {
    return this._scheduleService.getEventDayStr(ev);
  }
}
