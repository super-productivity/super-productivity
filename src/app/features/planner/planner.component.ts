import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { Store } from '@ngrx/store';
import { DateService } from '../../core/date/date.service';
import { PlannerActions } from './store/planner.actions';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { T } from '../../t.const';
import { CdkDropListGroup } from '@angular/cdk/drag-drop';
import { PlannerPlanViewComponent } from './planner-plan-view/planner-plan-view.component';
import { CdkScrollable } from '@angular/cdk/scrolling';
import { PlannerCalendarNavComponent } from './planner-calendar-nav/planner-calendar-nav.component';
import { PlannerService } from './planner.service';
import { LayoutService } from '../../core-ui/layout/layout.service';
import { selectPlannerDayMap } from './store/planner.selectors';
import { GlobalTrackingIntervalService } from '../../core/global-tracking-interval/global-tracking-interval.service';
import { PlannerRangeViewComponent } from './planner-range-view/planner-range-view.component';
import { PlannerRange, PlannerView } from './planner.model';
import {
  getAdjacentPlannerRangeStart,
  getPlannerRangeDays,
} from './util/get-planner-range-days';
import { LS } from '../../core/persistence/storage-keys.const';
import { DateTimeFormatService } from '../../core/date-time-format/date-time-format.service';
import { DateAdapter } from '@angular/material/core';
import { MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { formatWeekRange } from '../../util/format-week-range';
import { getWeekNumber } from '../../util/get-week-number';
import { parseDbDateStr } from '../../util/parse-db-date-str';
import { safeFormatDate } from '../../util/safe-format-date';

const VIEW_OPTIONS: readonly { view: PlannerView; icon: string; label: string }[] = [
  { view: 'days', icon: 'calendar_view_day', label: T.F.PLANNER.VIEW_DAYS },
  { view: 'week', icon: 'view_week', label: T.F.SCHEDULE.VIEW_WEEK },
  { view: 'month', icon: 'calendar_month', label: T.F.SCHEDULE.VIEW_MONTH },
];

@Component({
  selector: 'planner',
  templateUrl: './planner.component.html',
  styleUrl: './planner.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    CdkDropListGroup,
    PlannerPlanViewComponent,
    CdkScrollable,
    PlannerCalendarNavComponent,
    PlannerRangeViewComponent,
    MatIconButton,
    MatIcon,
    MatTooltip,
    TranslatePipe,
  ],
})
export class PlannerComponent {
  private _store = inject(Store);
  private _dateService = inject(DateService);
  private _plannerService = inject(PlannerService);
  private _globalTrackingIntervalService = inject(GlobalTrackingIntervalService);
  private _dateTimeFormatService = inject(DateTimeFormatService);
  private _dateAdapter = inject(DateAdapter);
  private _translateService = inject(TranslateService);
  layoutService = inject(LayoutService);

  readonly T = T;
  protected readonly VIEW_OPTIONS = VIEW_OPTIONS;

  private _selectedView = signal<PlannerView>(
    VIEW_OPTIONS.find(({ view }) => view === localStorage.getItem(LS.PLANNER_VIEW))
      ?.view ?? 'days',
  );
  // A phone is too narrow for seven columns; its list of days has a calendar above it.
  readonly view = computed<PlannerView>(() =>
    this.layoutService.isXs() ? 'days' : this._selectedView(),
  );

  // null = today
  private _selectedDay = signal<string | null>(null);
  readonly range = computed<PlannerRange | null>(() => {
    const view = this.view();
    if (view === 'days') {
      return null;
    }
    const today = this._globalTrackingIntervalService.todayDateStr();
    const selectedDay = this._selectedDay();
    // The Planner looks ahead: nothing can be planned for a day that is over.
    const anchorDay = selectedDay && selectedDay > today ? selectedDay : today;
    return {
      view,
      anchorDay,
      dayDates: getPlannerRangeDays(
        view,
        anchorDay,
        this._dateAdapter.getFirstDayOfWeek(),
      ),
    };
  });
  readonly isCurrentRange = computed(() => {
    const range = this.range();
    const today = this._globalTrackingIntervalService.todayDateStr();
    // The next month's first week can have today in it, so compare months by name.
    return range?.view === 'month'
      ? range.anchorDay.slice(0, 7) === today.slice(0, 7)
      : !!range?.dayDates.includes(today);
  });
  readonly rangeTitle = computed(() => {
    const range = this.range();
    if (!range) {
      return '';
    }
    const locale = this._dateTimeFormatService.textLocale();
    if (range.view === 'month') {
      return safeFormatDate(parseDbDateStr(range.anchorDay), 'LLLL yyyy', locale);
    }
    const start = parseDbDateStr(range.dayDates[0]);
    const end = parseDbDateStr(range.dayDates[range.dayDates.length - 1]);
    const week = this._translateService.instant(T.F.WORKLOG.CMP.WEEK_NR, {
      nr: getWeekNumber(start, this._dateAdapter.getFirstDayOfWeek()),
    });
    return `${week} · ${formatWeekRange(start, end, locale)}`;
  });

  private _days = toSignal(this._plannerService.days$, { initialValue: [] });
  private _plannerDayMap = toSignal(this._store.select(selectPlannerDayMap), {
    initialValue: {},
  });
  private _prevDaysWithTasksKey = '';
  private _prevDaysWithTasks: ReadonlySet<string> = new Set();
  daysWithTasks = computed<ReadonlySet<string>>(() => {
    const days = this._days();
    const plannerDayMap = this._plannerDayMap();
    const dayDates = new Set(
      Object.entries(plannerDayMap)
        .filter(([, tasks]) => tasks.length > 0)
        .map(([dayDate]) => dayDate),
    );
    for (const day of days) {
      if (day.tasks.length > 0) {
        dayDates.add(day.dayDate);
      }
    }
    const sortedDayDates = [...dayDates].sort();
    const key = sortedDayDates.join(',');
    if (key === this._prevDaysWithTasksKey) {
      return this._prevDaysWithTasks;
    }
    this._prevDaysWithTasksKey = key;
    this._prevDaysWithTasks = new Set(sortedDayDates);
    return this._prevDaysWithTasks;
  });

  constructor() {
    this._globalTrackingIntervalService.todayDateStr$
      .pipe(takeUntilDestroyed())
      .subscribe(() =>
        this._store.dispatch(
          PlannerActions.cleanupOldPlannerDays({ today: this._dateService.todayStr() }),
        ),
      );
  }

  selectView(view: PlannerView): void {
    this._selectedView.set(view);
    localStorage.setItem(LS.PLANNER_VIEW, view);
  }

  navigate(direction: -1 | 1): void {
    const range = this.range();
    if (range) {
      this._selectedDay.set(
        getAdjacentPlannerRangeStart(
          range.view,
          range.anchorDay,
          direction,
          this._dateAdapter.getFirstDayOfWeek(),
        ),
      );
    }
  }

  goToToday(): void {
    this._selectedDay.set(null);
  }
}
