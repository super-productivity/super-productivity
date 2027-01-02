import { ComponentFixture, TestBed } from '@angular/core/testing';
import { PlannerComponent } from './planner.component';
import { PlannerService } from './planner.service';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import { BehaviorSubject } from 'rxjs';
import { DateService } from '../../core/date/date.service';
import { LayoutService } from '../../core-ui/layout/layout.service';
import { selectPlannerDayMap } from './store/planner.selectors';
import { signal } from '@angular/core';
import { PlannerDay } from './planner.model';
import { GlobalTrackingIntervalService } from '../../core/global-tracking-interval/global-tracking-interval.service';
import { PlannerActions } from './store/planner.actions';
import { DateAdapter } from '@angular/material/core';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { DateTimeFormatService } from '../../core/date-time-format/date-time-format.service';
import { LS } from '../../core/persistence/storage-keys.const';

describe('PlannerComponent', () => {
  let fixture: ComponentFixture<PlannerComponent>;
  let component: PlannerComponent;
  let mockPlannerService: jasmine.SpyObj<PlannerService>;
  let mockDateService: jasmine.SpyObj<DateService>;
  let mockLayoutService: { isXs: ReturnType<typeof signal<boolean>> };
  let days$: BehaviorSubject<PlannerDay[]>;
  let todayDateStr$: BehaviorSubject<string>;
  let todayDateStr: ReturnType<typeof signal<string>>;

  const makePlannerDay = (dayDate: string, taskCount: number): PlannerDay => ({
    dayDate,
    tasks: Array.from({ length: taskCount }, (_, i) => ({
      id: `task-${dayDate}-${i}`,
    })) as any,
    timeEstimate: 0,
    timeLimit: 0,
    itemsTotal: taskCount,
    deadlineTasks: [],
    noStartTimeRepeatProjections: [],
    allDayEvents: [],
    scheduledIItems: [],
  });

  beforeEach(async () => {
    days$ = new BehaviorSubject<PlannerDay[]>([]);
    todayDateStr$ = new BehaviorSubject<string>('2026-02-16');
    todayDateStr = signal('2026-02-16');
    localStorage.removeItem(LS.PLANNER_VIEW);

    mockPlannerService = jasmine.createSpyObj('PlannerService', [
      'loadMoreDays',
      'resetScrollState',
      'ensureDayLoaded',
    ]);
    mockPlannerService.days$ = days$;
    mockPlannerService.isLoadingMore$ = new BehaviorSubject<boolean>(false);

    mockDateService = jasmine.createSpyObj('DateService', ['todayStr']);
    mockDateService.todayStr.and.returnValue('2026-02-16');

    mockLayoutService = {
      isXs: signal(false),
    };

    await TestBed.configureTestingModule({
      imports: [PlannerComponent],
      providers: [
        { provide: PlannerService, useValue: mockPlannerService },
        { provide: DateService, useValue: mockDateService },
        { provide: LayoutService, useValue: mockLayoutService },
        {
          provide: GlobalTrackingIntervalService,
          useValue: { todayDateStr$, todayDateStr },
        },
        provideTranslateService(),
        { provide: DateAdapter, useValue: { getFirstDayOfWeek: () => 1 } },
        {
          provide: DateTimeFormatService,
          useValue: { textLocale: signal('en-US') },
        },
        provideMockStore({
          selectors: [
            {
              selector: selectPlannerDayMap,
              value: {},
            },
          ],
        }),
      ],
    })
      .overrideComponent(PlannerComponent, {
        set: { imports: [], template: '' },
      })
      .compileComponents();

    spyOn(TestBed.inject(MockStore), 'dispatch').and.callThrough();
    fixture = TestBed.createComponent(PlannerComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    TestBed.inject(MockStore).resetSelectors();
    localStorage.removeItem(LS.PLANNER_VIEW);
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  describe('planner cleanup dispatch', () => {
    const cleanupCalls = (): number =>
      (TestBed.inject(MockStore).dispatch as jasmine.Spy).calls
        .allArgs()
        .filter(([a]) => a.type === PlannerActions.cleanupOldPlannerDays.type).length;

    it('dispatches once on init', () => {
      expect(cleanupCalls()).toBe(1);
    });

    it('re-dispatches when the logical day changes', () => {
      todayDateStr$.next('2026-02-17');

      expect(cleanupCalls()).toBe(2);
    });
  });

  describe('daysWithTasks', () => {
    it('should return a Set of day dates where tasks.length > 0', () => {
      days$.next([
        makePlannerDay('2026-02-16', 2),
        makePlannerDay('2026-02-17', 0),
        makePlannerDay('2026-02-18', 1),
      ]);
      fixture.detectChanges();

      const result = component.daysWithTasks();

      expect(result).toBeInstanceOf(Set);
      expect(result.size).toBe(2);
      expect(result.has('2026-02-16')).toBeTrue();
      expect(result.has('2026-02-18')).toBeTrue();
      expect(result.has('2026-02-17')).toBeFalse();
    });

    it('should return the same Set reference when day dates have not changed', () => {
      days$.next([makePlannerDay('2026-02-16', 2), makePlannerDay('2026-02-17', 0)]);
      fixture.detectChanges();

      const firstResult = component.daysWithTasks();

      // Emit new days with same structure (same day dates with tasks)
      days$.next([makePlannerDay('2026-02-16', 5), makePlannerDay('2026-02-17', 0)]);
      fixture.detectChanges();

      const secondResult = component.daysWithTasks();

      expect(secondResult).toBe(firstResult);
    });

    it('should return a new Set reference when day dates change', () => {
      days$.next([makePlannerDay('2026-02-16', 2), makePlannerDay('2026-02-17', 0)]);
      fixture.detectChanges();

      const firstResult = component.daysWithTasks();

      // Now the second day also has tasks
      days$.next([makePlannerDay('2026-02-16', 2), makePlannerDay('2026-02-17', 3)]);
      fixture.detectChanges();

      const secondResult = component.daysWithTasks();

      expect(secondResult).not.toBe(firstResult);
      expect(secondResult.size).toBe(2);
      expect(secondResult.has('2026-02-17')).toBeTrue();
    });

    it('should return an empty Set when no days have tasks', () => {
      days$.next([makePlannerDay('2026-02-16', 0), makePlannerDay('2026-02-17', 0)]);
      fixture.detectChanges();

      const result = component.daysWithTasks();

      expect(result.size).toBe(0);
    });

    it('should return an empty Set when days array is empty', () => {
      days$.next([]);
      fixture.detectChanges();

      const result = component.daysWithTasks();

      expect(result.size).toBe(0);
    });

    it('should include persisted task dates outside the loaded render window', () => {
      const outOfWindowDay = '2026-02-26';
      days$.next([
        makePlannerDay('2026-02-16', 0),
        makePlannerDay('2026-02-17', 0),
        makePlannerDay('2026-02-18', 0),
        makePlannerDay('2026-02-19', 0),
        makePlannerDay('2026-02-20', 0),
      ]);
      TestBed.inject(MockStore).overrideSelector(selectPlannerDayMap, {
        [outOfWindowDay]: makePlannerDay(outOfWindowDay, 1).tasks,
      });
      TestBed.inject(MockStore).refreshState();
      fixture.detectChanges();

      expect(component.daysWithTasks().has(outOfWindowDay)).toBeTrue();
    });
  });

  describe('views', () => {
    // 2026-02-16 is a Monday
    const shownDays = (): string[] => component.range()?.dayDates ?? [];

    it('should show the list of days by default', () => {
      expect(component.view()).toBe('days');
      expect(component.range()).toBeNull();
    });

    it('should show the calendar week and month of today', () => {
      todayDateStr.set('2026-02-18');

      component.selectView('week');
      expect(shownDays()[0]).toBe('2026-02-16');
      expect(shownDays()[6]).toBe('2026-02-22');

      component.selectView('month');
      expect(shownDays()[0]).toBe('2026-01-26');
      expect(shownDays().at(-1)).toBe('2026-03-01');
    });

    it('should remember the view on this device', () => {
      component.selectView('month');

      const reopened = TestBed.createComponent(PlannerComponent).componentInstance;

      expect(reopened.view()).toBe('month');
    });

    it('should fall back to the list of days for an unknown stored view', () => {
      localStorage.setItem(LS.PLANNER_VIEW, 'year');

      const reopened = TestBed.createComponent(PlannerComponent).componentInstance;

      expect(reopened.view()).toBe('days');
    });

    it('should show the list of days on a phone and keep the chosen view', () => {
      component.selectView('week');

      mockLayoutService.isXs.set(true);
      expect(component.view()).toBe('days');
      expect(component.range()).toBeNull();

      mockLayoutService.isXs.set(false);
      expect(component.view()).toBe('week');
    });

    it('should page through weeks and back to the current one', () => {
      component.selectView('week');
      expect(component.isCurrentRange()).toBeTrue();

      component.navigate(1);
      component.navigate(1);
      expect(shownDays()[0]).toBe('2026-03-02');
      expect(component.isCurrentRange()).toBeFalse();

      component.navigate(-1);
      component.navigate(-1);
      expect(shownDays()[0]).toBe('2026-02-16');
      expect(component.isCurrentRange()).toBeTrue();
    });

    it('should go back to the current month although it began before today', () => {
      component.selectView('month');
      component.navigate(1);
      expect(component.range()?.anchorDay).toBe('2026-03-01');

      component.navigate(-1);
      expect(component.range()?.anchorDay).toBe('2026-02-16');
      expect(component.isCurrentRange()).toBeTrue();
    });

    it('should be able to go back from a month whose first week has today in it', () => {
      todayDateStr.set('2026-03-31');
      component.selectView('month');
      component.navigate(1);

      expect(shownDays()).toContain('2026-03-31');
      expect(component.isCurrentRange()).toBeFalse();
    });

    it('should jump back to today', () => {
      component.selectView('month');
      component.navigate(1);
      component.navigate(1);

      component.goToToday();

      expect(component.range()?.anchorDay).toBe('2026-02-16');
    });

    it('should keep the place when switching from a month to a week', () => {
      component.selectView('month');
      component.navigate(1);

      component.selectView('week');

      expect(shownDays()).toContain('2026-03-01');
    });

    it('should not stay on a week that has passed while the app was open', () => {
      component.selectView('week');
      component.navigate(1);

      todayDateStr.set('2026-03-10');

      expect(shownDays()).toContain('2026-03-10');
      expect(component.isCurrentRange()).toBeTrue();
    });

    it('should title the week with its number and the month with its name', () => {
      const translateService = TestBed.inject(TranslateService);
      translateService.setTranslation('en', {
        F: { WORKLOG: { CMP: { WEEK_NR: 'Week {{nr}}' } } },
      });
      translateService.use('en');

      component.selectView('week');
      expect(component.rangeTitle()).toBe('Week 8 · Feb 16 – 22');

      component.selectView('month');
      expect(component.rangeTitle()).toBe('February 2026');
    });
  });
});
