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
import { LS } from '../../core/persistence/storage-keys.const';
import { CompactSegmentedControlComponent } from '../../ui/compact-segmented-control/compact-segmented-control.component';
import { TranslatePipe } from '@ngx-translate/core';

type PlannerLayout = 'columns' | 'vertical';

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
    CompactSegmentedControlComponent,
    TranslatePipe,
  ],
})
export class PlannerComponent {
  private _store = inject(Store);
  private _dateService = inject(DateService);
  private _plannerService = inject(PlannerService);
  private _globalTrackingIntervalService = inject(GlobalTrackingIntervalService);
  layoutService = inject(LayoutService);

  readonly T = T;

  protected readonly layoutOptions: ReadonlyArray<{
    value: PlannerLayout;
    labelKey: string;
  }> = [
    { value: 'columns', labelKey: T.F.PLANNER.LAYOUT_COLUMNS },
    { value: 'vertical', labelKey: T.F.PLANNER.LAYOUT_VERTICAL },
  ];
  readonly layout = signal<PlannerLayout>(
    localStorage.getItem(LS.PLANNER_LAYOUT) === 'vertical' ? 'vertical' : 'columns',
  );
  // Small screens have a stacked layout of their own, whatever is chosen here.
  readonly isVertical = computed(
    () => this.layout() === 'vertical' && !this.layoutService.isXs(),
  );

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

  setLayout(layout: PlannerLayout): void {
    this.layout.set(layout);
    localStorage.setItem(LS.PLANNER_LAYOUT, layout);
  }
}
