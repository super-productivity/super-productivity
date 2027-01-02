import { ChangeDetectionStrategy, Component, input, signal } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { Observable, of } from 'rxjs';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { TaskCopy } from '../../tasks/task.model';
import {
  selectUndoneOverdue,
  selectUndoneOverdueDeadlineTasks,
} from '../../tasks/store/task.selectors';
import { PlannerDayOverdueComponent } from '../planner-day-overdue/planner-day-overdue.component';
import { PlannerDayComponent } from '../planner-day/planner-day.component';
import { PlannerDay, PlannerRange, PlannerRangeView } from '../planner.model';
import { PlannerService } from '../planner.service';
import { getPlannerRangeDays } from '../util/get-planner-range-days';
import { PlannerRangeViewComponent } from './planner-range-view.component';

@Component({
  selector: 'planner-day',
  template: '{{ day().dayDate }}',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class PlannerDayStubComponent {
  readonly day = input.required<PlannerDay>();
  readonly isCompact = input(false);
}

@Component({
  selector: 'planner-day-overdue',
  template: '',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
class PlannerDayOverdueStubComponent {
  readonly overdueTasks = input<TaskCopy[]>();
  readonly overdueDeadlineTasks = input<TaskCopy[]>();
}

describe('PlannerRangeViewComponent', () => {
  let fixture: ComponentFixture<PlannerRangeViewComponent>;
  let getDays$: jasmine.Spy<(dayDates: string[]) => Observable<PlannerDay[]>>;
  const todayDateStr = signal('2026-02-18');

  const rangeOf = (view: PlannerRangeView, anchorDay: string): PlannerRange => ({
    view,
    anchorDay,
    dayDates: getPlannerRangeDays(view, anchorDay, 1),
  });
  const show = (range: PlannerRange): void => {
    fixture.componentRef.setInput('range', range);
    fixture.detectChanges();
  };
  const all = (selector: string): HTMLElement[] =>
    Array.from((fixture.nativeElement as HTMLElement).querySelectorAll(selector));
  const texts = (selector: string): string[] =>
    all(selector).map((el) => el.textContent!.trim());

  beforeEach(() => {
    todayDateStr.set('2026-02-18');
    getDays$ = jasmine
      .createSpy('getDays$')
      .and.callFake((dayDates: string[]) =>
        of(dayDates.map((dayDate) => ({ dayDate }) as PlannerDay)),
      );
    TestBed.configureTestingModule({
      imports: [PlannerRangeViewComponent],
      providers: [
        { provide: PlannerService, useValue: { getDays$ } },
        { provide: GlobalTrackingIntervalService, useValue: { todayDateStr } },
        {
          provide: DateTimeFormatService,
          useValue: { isoTextLocale: signal(null), currentLocale: signal('en-US') },
        },
        provideMockStore({
          selectors: [
            { selector: selectUndoneOverdue, value: [] },
            { selector: selectUndoneOverdueDeadlineTasks, value: [] },
          ],
        }),
      ],
    }).overrideComponent(PlannerRangeViewComponent, {
      remove: { imports: [PlannerDayComponent, PlannerDayOverdueComponent] },
      add: { imports: [PlannerDayStubComponent, PlannerDayOverdueStubComponent] },
    });
    fixture = TestBed.createComponent(PlannerRangeViewComponent);
  });

  afterEach(() => TestBed.inject(MockStore).resetSelectors());

  it('should show all days of the week and plan only from today on', () => {
    show(rangeOf('week', '2026-02-18'));

    expect(all('.past-day').map((el) => el.dataset['pastDay'])).toEqual([
      '2026-02-16',
      '2026-02-17',
    ]);
    expect(texts('planner-day')).toEqual([
      '2026-02-18',
      '2026-02-19',
      '2026-02-20',
      '2026-02-21',
      '2026-02-22',
    ]);
  });

  it('should show a whole month below its weekdays', () => {
    show(rangeOf('month', '2026-02-18'));

    expect(texts('.weekday')).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    expect(all('.past-day, planner-day').length).toBe(35);
    expect(texts('.isOtherMonth')).toEqual(['2026-03-01']);
  });

  it('should follow the range', () => {
    show(rangeOf('week', '2026-02-18'));
    show(rangeOf('week', '2026-02-23'));

    expect(all('.past-day').length).toBe(0);
    expect(texts('planner-day')[0]).toBe('2026-02-23');
  });

  it('should close a day for planning once it is over', () => {
    const range = rangeOf('week', '2026-02-18');
    show(range);

    todayDateStr.set('2026-02-19');
    fixture.detectChanges();

    expect(texts('planner-day')[0]).toBe('2026-02-19');
  });

  it('should not query the days again when the same ones are shown', () => {
    show(rangeOf('week', '2026-02-18'));
    show(rangeOf('week', '2026-02-18'));

    expect(getDays$).toHaveBeenCalledTimes(1);
  });

  it('should show the overdue block only when something is overdue', () => {
    show(rangeOf('week', '2026-02-18'));
    expect(all('planner-day-overdue').length).toBe(0);

    const store = TestBed.inject(MockStore);
    store.overrideSelector(selectUndoneOverdue, [{ id: 'A' } as TaskCopy]);
    store.refreshState();
    fixture.detectChanges();
    expect(all('planner-day-overdue').length).toBe(1);
  });
});
