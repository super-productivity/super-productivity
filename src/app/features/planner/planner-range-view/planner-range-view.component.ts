import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
} from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { Store } from '@ngrx/store';
import { distinctUntilChanged, switchMap } from 'rxjs/operators';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { fastArrayCompare } from '../../../util/fast-array-compare';
import {
  selectUndoneOverdue,
  selectUndoneOverdueDeadlineTasks,
} from '../../tasks/store/task.selectors';
import { PlannerDayOverdueComponent } from '../planner-day-overdue/planner-day-overdue.component';
import { PlannerDayComponent } from '../planner-day/planner-day.component';
import { PlannerDay, PlannerRange } from '../planner.model';
import { PlannerService } from '../planner.service';
import { formatPlannerWeekday } from '../util/format-planner-weekday';

interface PlannerRangeCell {
  dayDate: string;
  dayOfMonth: number;
  weekday: string;
  isOtherMonth: boolean;
  /** Missing for a day that is over. */
  day?: PlannerDay;
}

/** One calendar week as columns, or one month as a grid. */
@Component({
  selector: 'planner-range-view',
  templateUrl: './planner-range-view.component.html',
  styleUrl: './planner-range-view.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PlannerDayComponent, PlannerDayOverdueComponent],
})
export class PlannerRangeViewComponent {
  private _store = inject(Store);
  private _plannerService = inject(PlannerService);
  private _dateTimeFormatService = inject(DateTimeFormatService);
  private _todayStr = inject(GlobalTrackingIntervalService).todayDateStr;

  readonly range = input.required<PlannerRange>();

  readonly isMonth = computed(() => this.range().view === 'month');
  readonly overdue = this._store.selectSignal(selectUndoneOverdue);
  readonly overdueDeadlines = this._store.selectSignal(selectUndoneOverdueDeadlineTasks);

  private readonly _upcomingDayDates = computed(() => {
    const today = this._todayStr();
    return this.range().dayDates.filter((dayDate) => dayDate >= today);
  });
  private readonly _days = toSignal(
    toObservable(this._upcomingDayDates).pipe(
      distinctUntilChanged(fastArrayCompare),
      switchMap((dayDates) => this._plannerService.getDays$(dayDates)),
    ),
    { initialValue: [] },
  );

  readonly nrOfPastWeeks = computed(() => {
    const { dayDates } = this.range();
    return Math.floor((dayDates.length - this._upcomingDayDates().length) / 7);
  });

  readonly weekdays = computed(() =>
    this.range()
      .dayDates.slice(0, 7)
      .map((dayDate) => this._formatWeekday(dayDate)),
  );

  readonly cells = computed<PlannerRangeCell[]>(() => {
    const { dayDates, anchorDay, view } = this.range();
    const dayByDate = new Map(this._days().map((day) => [day.dayDate, day]));
    return dayDates.map((dayDate) => ({
      dayDate,
      dayOfMonth: +dayDate.slice(8),
      weekday: this._formatWeekday(dayDate),
      isOtherMonth: view === 'month' && dayDate.slice(0, 7) !== anchorDay.slice(0, 7),
      day: dayByDate.get(dayDate),
    }));
  });

  constructor() {
    const host = inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
    effect(() => {
      // Another week or month starts at its first day, not where the last one was left.
      this.range();
      host.scrollTo({ top: 0, left: 0, behavior: 'instant' });
    });
  }

  private _formatWeekday(dayDate: string): string {
    return formatPlannerWeekday(
      dayDate,
      this._dateTimeFormatService.isoTextLocale(),
      this._dateTimeFormatService.currentLocale(),
    );
  }
}
