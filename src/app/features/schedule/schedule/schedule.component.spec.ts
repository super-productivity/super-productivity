import { ComponentFixture, fakeAsync, TestBed, tick } from '@angular/core/testing';
import { ScheduleComponent } from './schedule.component';
import { TaskService } from '../../tasks/task.service';
import { LayoutService } from '../../../core-ui/layout/layout.service';
import { ScheduleService } from '../schedule.service';
import { MatDialog } from '@angular/material/dialog';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { DateAdapter } from '@angular/material/core';
import { signal, WritableSignal } from '@angular/core';
import { of } from 'rxjs';
import { MockStore, provideMockStore } from '@ngrx/store/testing';
import {
  selectCalendarProviders,
  selectEnabledIssueProviders,
} from '../../issue/store/issue-provider.selectors';
import { HiddenCalendarProvidersService } from '../../calendar-integration/hidden-calendar-providers.service';
import { PluginIssueProviderRegistryService } from '../../../plugins/issue-provider/plugin-issue-provider-registry.service';
import { TranslateService, provideTranslateService } from '@ngx-translate/core';
import { SCHEDULE_CONSTANTS } from '../schedule.constants';
import { GlobalConfigService } from '../../config/global-config.service';
import { ScheduleDay } from '../schedule.model';
import { CalendarEventActionsService } from '../../calendar-integration/calendar-event-actions.service';
import { registerLocaleData } from '@angular/common';
import localeSv from '@angular/common/locales/sv';
import { selectUndoneDeadlineTasksByDay } from '../../planner/store/planner.selectors';
import { DEFAULT_TASK } from '../../tasks/task.model';
import { DateService } from '../../../core/date/date.service';
import { LS } from '../../../core/persistence/storage-keys.const';

describe('ScheduleComponent', () => {
  const mockLocalization = signal<{
    firstDayOfWeek: number;
    dateTimeLocale: string;
    weekNumberSystem?: 'none' | 'iso' | 'us' | null;
  }>({
    firstDayOfWeek: 1,
    dateTimeLocale: 'en-US',
    weekNumberSystem: 'iso',
  });
  let component: ScheduleComponent;
  let fixture: ComponentFixture<ScheduleComponent>;
  let mockTaskService: jasmine.SpyObj<TaskService>;
  let mockLayoutService: jasmine.SpyObj<LayoutService>;
  let mockIsXs: WritableSignal<boolean>;
  let mockScheduleService: jasmine.SpyObj<ScheduleService>;
  let calendarColorByProviderId: WritableSignal<Map<string, string>>;
  let mockMatDialog: jasmine.SpyObj<MatDialog>;
  let mockGlobalTrackingIntervalService: jasmine.SpyObj<GlobalTrackingIntervalService>;
  let mockGlobalConfigService: jasmine.SpyObj<GlobalConfigService>;
  let mockCalendarEventActionsService: jasmine.SpyObj<CalendarEventActionsService>;

  beforeAll(() => registerLocaleData(localeSv, 'sv'));

  beforeEach(async () => {
    localStorage.removeItem(LS.SCHEDULE_IS_CALENDAR_WEEK);
    mockLocalization.set({
      firstDayOfWeek: 1,
      dateTimeLocale: 'en-US',
      weekNumberSystem: 'iso',
    });
    // Create mock services
    mockTaskService = jasmine.createSpyObj('TaskService', ['currentTaskId']);
    (mockTaskService as any).currentTaskId = signal(null);

    mockIsXs = signal(false);
    mockLayoutService = jasmine.createSpyObj('LayoutService', [], {
      selectedTimeView: signal('week'),
      isXs: mockIsXs,
    });

    calendarColorByProviderId = signal(new Map<string, string>());
    mockScheduleService = jasmine.createSpyObj(
      'ScheduleService',
      [
        'getDaysToShow',
        'getCalendarWeekDaysToShow',
        'getMonthDaysToShow',
        'getMonthWeeksToShow',
        'buildScheduleDays',
        'scheduleRefreshTick',
        'getTodayStr',
        'createScheduleDaysWithContext',
        'getDayClass',
        'hasEventsForDay',
        'getEventsForDay',
      ],
      { calendarColorByProviderId: calendarColorByProviderId },
    );
    mockScheduleService.getDaysToShow.and.returnValue([
      '2026-01-20',
      '2026-01-21',
      '2026-01-22',
    ]);
    mockScheduleService.getCalendarWeekDaysToShow.and.returnValue([
      '2026-01-19',
      '2026-01-20',
      '2026-01-21',
      '2026-01-22',
      '2026-01-23',
      '2026-01-24',
      '2026-01-25',
    ]);
    mockScheduleService.getMonthDaysToShow.and.returnValue([
      '2026-01-01',
      '2026-01-02',
      '2026-01-03',
    ]);
    // The month view derives its row count from the displayed month; tests that
    // care about the number override this.
    mockScheduleService.getMonthWeeksToShow.and.returnValue(6);
    mockScheduleService.buildScheduleDays.and.returnValue([]);
    mockScheduleService.getTodayStr.and.callFake((timestamp?: number | Date) => {
      const date = timestamp ? new Date(timestamp) : new Date();
      return date.toISOString().split('T')[0];
    });
    mockScheduleService.createScheduleDaysWithContext.and.returnValue([]);
    mockScheduleService.getDayClass.and.returnValue('');
    mockScheduleService.hasEventsForDay.and.returnValue(false);
    mockScheduleService.getEventsForDay.and.returnValue([]);
    (mockScheduleService as any).scheduleRefreshTick = signal(0);

    mockMatDialog = jasmine.createSpyObj('MatDialog', ['open']);
    mockCalendarEventActionsService = jasmine.createSpyObj(
      'CalendarEventActionsService',
      [
        'hasEventUrl',
        'isPluginEvent',
        'canMoveEvent',
        'openEventLink',
        'reschedule',
        'createAsTask',
        'hideForever',
        'deleteEvent',
      ],
    );

    mockGlobalTrackingIntervalService = jasmine.createSpyObj(
      'GlobalTrackingIntervalService',
      [],
      {
        todayDateStr$: of('2026-01-20'),
      },
    );

    mockGlobalConfigService = jasmine.createSpyObj('GlobalConfigService', [], {
      // Pin the date locale so Intl-formatted headers are deterministic across
      // runners (an en-GB runner would render "20 Jan", not "Jan 20").
      localization: mockLocalization,
      cfg: signal(undefined),
    });

    await TestBed.configureTestingModule({
      imports: [ScheduleComponent],
      providers: [
        provideTranslateService(),
        provideMockStore({ initialState: { issueProvider: { ids: [], entities: {} } } }),
        { provide: TaskService, useValue: mockTaskService },
        { provide: LayoutService, useValue: mockLayoutService },
        { provide: ScheduleService, useValue: mockScheduleService },
        { provide: MatDialog, useValue: mockMatDialog },
        {
          provide: CalendarEventActionsService,
          useValue: mockCalendarEventActionsService,
        },
        {
          provide: GlobalTrackingIntervalService,
          useValue: mockGlobalTrackingIntervalService,
        },
        { provide: GlobalConfigService, useValue: mockGlobalConfigService },
        { provide: DateAdapter, useValue: { getFirstDayOfWeek: () => 1 } },
      ],
    }).compileComponents();

    const store = TestBed.inject(MockStore);
    store.overrideSelector(selectUndoneDeadlineTasksByDay, {});

    fixture = TestBed.createComponent(ScheduleComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  afterEach(() => {
    fixture.destroy();
    TestBed.inject(MockStore).resetSelectors();
  });

  describe('headerTitle computed', () => {
    it('returns week label and date range in week view', () => {
      const translate = TestBed.inject(TranslateService);
      translate.setTranslation('en', {
        F: { WORKLOG: { CMP: { WEEK_NR: 'Week {{nr}}' } } },
      });
      translate.use('en');

      mockLayoutService.selectedTimeView.set('week');
      mockScheduleService.getDaysToShow.and.returnValue([
        '2026-04-20',
        '2026-04-21',
        '2026-04-22',
        '2026-04-23',
        '2026-04-24',
        '2026-04-25',
        '2026-04-26',
      ]);
      // Changing _selectedDate invalidates the daysToShow computed so the new
      // mock return value is picked up (and headerTitle recomputes).
      component['_selectedDate'].set(new Date(2026, 3, 20));
      fixture.detectChanges();
      // Mon Apr 20 2026 is in ISO week 17
      expect(component.headerTitle()).toMatch(/^Week 17 · .+ – .+$/);
    });

    it('uses the configured week start when naming a calendar week', () => {
      const translate = TestBed.inject(TranslateService);
      translate.setTranslation('en', {
        F: { WORKLOG: { CMP: { WEEK_NR: 'Week {{nr}}' } } },
      });
      translate.use('en');
      mockLocalization.set({ firstDayOfWeek: 0, dateTimeLocale: 'en-US' });
      mockLayoutService.selectedTimeView.set('week');
      mockScheduleService.getCalendarWeekDaysToShow.and.returnValue([
        '2026-01-18',
        '2026-01-19',
        '2026-01-20',
        '2026-01-21',
        '2026-01-22',
        '2026-01-23',
        '2026-01-24',
      ]);
      component.toggleCalendarWeek();
      component['_selectedDate'].set(new Date(2026, 0, 21));

      expect(component.headerTitle()).toMatch(/^Week 4 · .+ – .+$/);
    });

    it('shows the week label by default while weekNumberSystem is unset', () => {
      // the schedule week label already shipped, so it stays on for users
      // who never opened the setting (unlike the planner/picker columns)
      const translate = TestBed.inject(TranslateService);
      translate.setTranslation('en', {
        F: { WORKLOG: { CMP: { WEEK_NR: 'Week {{nr}}' } } },
      });
      translate.use('en');

      mockLayoutService.selectedTimeView.set('week');
      mockScheduleService.getDaysToShow.and.returnValue([
        '2026-04-20',
        '2026-04-21',
        '2026-04-22',
        '2026-04-23',
        '2026-04-24',
        '2026-04-25',
        '2026-04-26',
      ]);
      mockLocalization.set({ firstDayOfWeek: 1, dateTimeLocale: 'en-US' });
      component['_selectedDate'].set(new Date(2026, 3, 20));
      fixture.detectChanges();
      expect(component.headerTitle()).toMatch(/^Week 17 · .+ – .+$/);
    });

    it('returns month + year in month view', () => {
      mockLayoutService.selectedTimeView.set('month');
      const days = Array.from({ length: 35 }, (_, i) => {
        const d = new Date(2026, 3, 1 + i);
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const day = String(d.getDate()).padStart(2, '0');
        return `${y}-${m}-${day}`;
      });
      mockScheduleService.getMonthDaysToShow.and.returnValue(days);
      fixture.detectChanges();
      expect(component.headerTitle()).toMatch(/April\s+2026/);
    });

    const useIsoDatesWithUiLanguage = (language: string): void => {
      const translate = TestBed.inject(TranslateService);
      translate.setTranslation(language, {
        F: { WORKLOG: { CMP: { WEEK_NR: 'Week {{nr}}' } } },
      });
      translate.use(language);
      mockLocalization.set({
        firstDayOfWeek: 1,
        dateTimeLocale: 'sv',
        weekNumberSystem: 'iso',
      });
    };

    it('uses the UI language for the ISO day heading', () => {
      useIsoDatesWithUiLanguage('en');
      mockLayoutService.selectedTimeView.set('day');
      mockScheduleService.getDaysToShow.and.returnValue(['2026-07-19']);
      component['_selectedDate'].set(new Date(2026, 6, 19));
      fixture.detectChanges();

      expect(component.headerTitle()).toContain('Jul');
    });

    it('uses the UI language for the ISO week heading', () => {
      useIsoDatesWithUiLanguage('en');
      mockLayoutService.selectedTimeView.set('week');
      mockScheduleService.getDaysToShow.and.returnValue([
        '2026-07-13',
        '2026-07-14',
        '2026-07-15',
        '2026-07-16',
        '2026-07-17',
        '2026-07-18',
        '2026-07-19',
      ]);
      component['_selectedDate'].set(new Date(2026, 6, 13));
      fixture.detectChanges();

      expect(component.headerTitle()).toContain('Jul');
    });

    it('uses the UI language for the ISO month heading', () => {
      useIsoDatesWithUiLanguage('en');
      mockLayoutService.selectedTimeView.set('month');
      const monthDays = Array.from({ length: 35 }, (_, i) => {
        const date = new Date(2026, 6, 1 + i);
        return [
          date.getFullYear(),
          String(date.getMonth() + 1).padStart(2, '0'),
          String(date.getDate()).padStart(2, '0'),
        ].join('-');
      });
      mockScheduleService.getMonthDaysToShow.and.returnValue(monthDays);
      component['_selectedDate'].set(new Date(2026, 6, 1));
      fixture.detectChanges();

      expect(component.headerTitle()).toContain('July');
    });

    it('preserves Gregorian dates and Latin digits in Persian ISO day headings', () => {
      useIsoDatesWithUiLanguage('fa');
      mockLayoutService.selectedTimeView.set('day');
      mockScheduleService.getDaysToShow.and.returnValue(['2026-07-19']);
      component['_selectedDate'].set(new Date(2026, 6, 19));
      fixture.detectChanges();

      expect(component.headerTitle()).toContain('19');
      expect(component.headerTitle()).not.toMatch(/[۰-۹]/);
    });
  });

  describe('_selectedDate signal', () => {
    it('should initialize as null (viewing today)', () => {
      expect(component['_selectedDate']()).toBeNull();
    });

    it('should update when goToNextPeriod is called in week view', () => {
      // Arrange - default is week view
      const initialDate = component['_selectedDate']();
      expect(initialDate).toBeNull();

      // Act
      component.goToNextPeriod();

      // Assert
      const newDate = component['_selectedDate']();
      expect(newDate).not.toBeNull();
      expect(newDate?.getTime()).toBeGreaterThan(Date.now() - 1000); // Should be around now + 7 days
    });

    it('should update when goToPreviousPeriod is called in week view', () => {
      // Arrange - view a future range that doesn't contain today, so prev nav is enabled
      mockScheduleService.getDaysToShow.and.returnValue([
        '2027-06-14',
        '2027-06-15',
        '2027-06-16',
      ]);
      const startDate = new Date(2027, 5, 15);
      component['_selectedDate'].set(startDate);
      fixture.detectChanges();

      // Act - navigate to previous week
      component.goToPreviousPeriod();

      // Assert
      const newDate = component['_selectedDate']();
      expect(newDate).not.toBeNull();
      expect(newDate?.getTime()).toBeLessThan(startDate.getTime());
    });

    it('should update when goToNextPeriod is called in month view', () => {
      // Arrange - switch to month view
      mockLayoutService.selectedTimeView.set('month');
      fixture.detectChanges();

      // Act
      component.goToNextPeriod();

      // Assert
      const newDate = component['_selectedDate']();
      expect(newDate).not.toBeNull();
      // Should be first of next month
      expect(newDate?.getDate()).toBe(1);
    });

    it('should update when goToPreviousPeriod is called in month view', () => {
      // Arrange - view a future month so prev nav is enabled
      // (default getMonthDaysToShow mock returns Jan 1-3, excluding mocked today Jan 20)
      mockLayoutService.selectedTimeView.set('month');
      component['_selectedDate'].set(new Date(2026, 1, 15)); // Feb 15, 2026
      fixture.detectChanges();

      // Act
      component.goToPreviousPeriod();

      // Assert
      const newDate = component['_selectedDate']();
      expect(newDate).not.toBeNull();
      // Should be first of previous month
      expect(newDate?.getDate()).toBe(1);
    });
  });

  describe('isViewingToday computed', () => {
    it('should return true when _selectedDate is null', () => {
      component['_selectedDate'].set(null);
      expect(component.isViewingToday()).toBe(true);
    });

    it('should return true when the displayed range contains today', () => {
      // Mock today = 2026-01-20. Displayed range includes that day.
      mockScheduleService.getDaysToShow.and.returnValue([
        '2026-01-19',
        '2026-01-20',
        '2026-01-21',
      ]);
      component['_selectedDate'].set(new Date('2026-01-19'));
      expect(component.isViewingToday()).toBe(true);
    });

    it('should return false when viewing a future range without today', () => {
      mockScheduleService.getDaysToShow.and.returnValue([
        '2026-01-26',
        '2026-01-27',
        '2026-01-28',
      ]);
      component['_selectedDate'].set(new Date('2026-01-27'));
      expect(component.isViewingToday()).toBe(false);
    });

    it('should return false when viewing a past range without today', () => {
      mockScheduleService.getDaysToShow.and.returnValue([
        '2026-01-12',
        '2026-01-13',
        '2026-01-14',
      ]);
      component['_selectedDate'].set(new Date('2026-01-13'));
      expect(component.isViewingToday()).toBe(false);
    });

    // #10451: today (Jan 20) is a leading padding day of the next month's grid
    describe('month view with today in the padding days of the next month', () => {
      beforeEach(() => {
        mockLayoutService.selectedTimeView.set('month');
        mockScheduleService.getMonthDaysToShow.and.returnValue([
          '2026-01-19',
          '2026-01-20',
          '2026-01-21',
          '2026-02-01',
        ]);
        component['_selectedDate'].set(new Date(2026, 1, 1)); // Feb 1, 2026
        fixture.detectChanges();
      });

      it('should return false', () => {
        expect(component.isViewingToday()).toBe(false);
      });

      it('should allow navigating back to the current month', () => {
        component.goToPreviousPeriod();

        const newDate = component['_selectedDate']();
        expect(newDate?.getFullYear()).toBe(2026);
        expect(newDate?.getMonth()).toBe(0); // January
        expect(component.isViewingToday()).toBe(true);
      });
    });
  });

  describe('switching schedule views', () => {
    // it saves the view like selectTimeView; later specs must not inherit it
    afterEach(() => localStorage.removeItem('SELECTED_TIME_VIEW'));

    for (const view of ['day', 'week'] as const) {
      it(`starts at logical today when switching from the current month to ${view}`, () => {
        mockLayoutService.selectedTimeView.set('month');
        component['_selectedDate'].set(new Date(2026, 1, 1));
        component.goToPreviousPeriod();
        component.selectTimeView(view);

        expect(component['_selectedDate']()).toBeNull();
      });
    }

    it('opens the day view on a later day', () => {
      component.openDayView('2026-01-22');

      const d = component['_selectedDate']();
      expect(mockLayoutService.selectedTimeView()).toBe('day');
      expect([d?.getFullYear(), d?.getMonth(), d?.getDate()]).toEqual([2026, 0, 22]);
    });

    it('opens (logical) today in the "today" mode', () => {
      component['_selectedDate'].set(new Date(2026, 0, 22));

      component.openDayView('2026-01-20');

      expect(mockLayoutService.selectedTimeView()).toBe('day');
      expect(component['_selectedDate']()).toBeNull();
    });
  });

  describe('goToPreviousPeriod', () => {
    it('should go back exactly one day in day view', () => {
      mockLayoutService.selectedTimeView.set('day');
      mockScheduleService.getDaysToShow.and.returnValue(['2027-06-15']);
      component['_selectedDate'].set(new Date(2027, 5, 15)); // Jun 15, 2027 (future → no snap-to-today)
      fixture.detectChanges();
      expect(component.daysToShow().length).toBe(1);

      component.goToPreviousPeriod();

      const d = component['_selectedDate']();
      expect(d?.getFullYear()).toBe(2027);
      expect(d?.getMonth()).toBe(5);
      expect(d?.getDate()).toBe(14); // back by exactly one day
      expect(d?.getHours()).toBe(0); // normalized to midnight
    });

    it('should navigate backward by the number of days currently shown', () => {
      // Arrange - view a future range that doesn't contain today
      mockScheduleService.getDaysToShow.and.returnValue([
        '2027-06-14',
        '2027-06-15',
        '2027-06-16',
      ]);
      const startDate = new Date(2027, 5, 15); // Jun 15, 2027
      component['_selectedDate'].set(startDate);
      fixture.detectChanges();

      // Get the actual number of days being shown (mock-controlled)
      const daysShown = component.daysToShow().length;

      // Act
      component.goToPreviousPeriod();

      // Assert
      const newDate = component['_selectedDate']();
      const expectedDate = new Date(startDate);
      expectedDate.setDate(startDate.getDate() - daysShown);

      expect(newDate?.getDate()).toBe(expectedDate.getDate());
      expect(newDate?.getHours()).toBe(0); // Normalized to midnight
    });

    it('should not navigate backward when already viewing today', () => {
      // Arrange - viewing today (null selected date)
      component['_selectedDate'].set(null);

      // Act
      component.goToPreviousPeriod();

      // Assert - prev nav is disabled when today is in view
      expect(component['_selectedDate']()).toBeNull();
    });

    it('should go to previous month in month view', () => {
      // Arrange
      mockLayoutService.selectedTimeView.set('month');
      const startDate = new Date(2026, 1, 15); // Feb 15, 2026
      component['_selectedDate'].set(startDate);

      // Act
      component.goToPreviousPeriod();

      // Assert
      const newDate = component['_selectedDate']();
      expect(newDate?.getMonth()).toBe(0); // January
      expect(newDate?.getDate()).toBe(1); // First of month
    });

    it('should go to previous year when navigating from January in month view', () => {
      // Arrange
      mockLayoutService.selectedTimeView.set('month');
      const startDate = new Date(2027, 0, 15); // Jan 15, 2027 (future → nav enabled)
      component['_selectedDate'].set(startDate);

      // Act
      component.goToPreviousPeriod();

      // Assert
      const newDate = component['_selectedDate']();
      expect(newDate?.getFullYear()).toBe(2026);
      expect(newDate?.getMonth()).toBe(11); // December
    });
  });

  describe('goToNextPeriod', () => {
    describe('with a shifted day start', () => {
      beforeEach(() => {
        jasmine.clock().install();
        const dateService = TestBed.inject(DateService);
        dateService.setStartOfNextDayDiff('04:00');
        const calendarService = {
          _dateService: dateService,
        } as unknown as ScheduleService;
        mockScheduleService.getMonthDaysToShow.and.callFake((...args) =>
          ScheduleService.prototype.getMonthDaysToShow.apply(calendarService, args),
        );
        mockScheduleService.getMonthWeeksToShow.and.callFake((...args) =>
          ScheduleService.prototype.getMonthWeeksToShow.apply(calendarService, args),
        );
        mockScheduleService.getDaysToShow.and.callFake((...args) =>
          ScheduleService.prototype.getDaysToShow.apply(calendarService, args),
        );
        mockLayoutService.selectedTimeView.set('month');
      });

      afterEach(() => jasmine.clock().uninstall());

      it('advances from the displayed September 30 to October 1 before the day starts in day view', () => {
        mockLayoutService.selectedTimeView.set('day');
        jasmine.clock().mockDate(new Date(2026, 9, 1, 1));
        expect(component.daysToShow()).toEqual(['2026-09-30']);

        component.goToNextPeriod();

        expect(component['_selectedDate']()).toEqual(new Date(2026, 9, 1));
        expect(component.daysToShow()).toEqual(['2026-10-01']);
      });

      it('goes back from October 2 to October 1 before the day starts in day view', () => {
        mockLayoutService.selectedTimeView.set('day');
        jasmine.clock().mockDate(new Date(2026, 9, 1, 1));

        component.goToNextPeriod();
        component.goToNextPeriod();
        expect(component.daysToShow()).toEqual(['2026-10-02']);

        component.goToPreviousPeriod();
        expect(component['_selectedDate']()).toEqual(new Date(2026, 9, 1));
        expect(component.daysToShow()).toEqual(['2026-10-01']);

        component.goToPreviousPeriod();
        expect(component['_selectedDate']()).toBeNull();
        expect(component.daysToShow()).toEqual(['2026-09-30']);
      });

      it('advances from the displayed September to October before the day starts', () => {
        jasmine.clock().mockDate(new Date(2026, 9, 1, 1));
        expect(component.headerTitle()).toBe('September 2026');

        component.goToNextPeriod();

        expect(component['_selectedDate']()).toEqual(new Date(2026, 9, 1));
        expect(component.headerTitle()).toBe('October 2026');
      });

      it('advances from December to January before the first logical day of the year', () => {
        jasmine.clock().mockDate(new Date(2027, 0, 1, 1));
        expect(component.headerTitle()).toBe('December 2026');

        component.goToNextPeriod();

        expect(component['_selectedDate']()).toEqual(new Date(2027, 0, 1));
        expect(component.headerTitle()).toBe('January 2027');
      });

      it('advances from October to November after the day starts', () => {
        jasmine.clock().mockDate(new Date(2026, 9, 1, 5));
        expect(component.headerTitle()).toBe('October 2026');

        component.goToNextPeriod();

        expect(component['_selectedDate']()).toEqual(new Date(2026, 10, 1));
      });

      it('uses an explicitly selected month without shifting it again', () => {
        jasmine.clock().mockDate(new Date(2026, 9, 1, 1));
        component['_selectedDate'].set(new Date(2026, 11, 1));

        component.goToNextPeriod();

        expect(component['_selectedDate']()).toEqual(new Date(2027, 0, 1));
        component.goToPreviousPeriod();
        expect(component['_selectedDate']()).toEqual(new Date(2026, 11, 1));
      });
    });

    it('should advance exactly one day in day view', () => {
      mockLayoutService.selectedTimeView.set('day');
      mockScheduleService.getDaysToShow.and.returnValue(['2027-06-15']);
      component['_selectedDate'].set(new Date(2027, 5, 15)); // Jun 15, 2027
      fixture.detectChanges();
      expect(component.daysToShow().length).toBe(1);

      component.goToNextPeriod();

      const d = component['_selectedDate']();
      expect(d?.getFullYear()).toBe(2027);
      expect(d?.getMonth()).toBe(5);
      expect(d?.getDate()).toBe(16); // advanced by exactly one day
      expect(d?.getHours()).toBe(0); // normalized to midnight
    });

    it('should navigate forward by the number of days currently shown', () => {
      // Arrange
      const startDate = new Date(2026, 0, 20); // Jan 20, 2026
      component['_selectedDate'].set(startDate);

      // Get the actual number of days being shown (depends on test window size)
      const daysShown = component.daysToShow().length;

      // Act
      component.goToNextPeriod();

      // Assert
      const newDate = component['_selectedDate']();
      const expectedDate = new Date(startDate);
      expectedDate.setDate(startDate.getDate() + daysShown);

      expect(newDate?.getDate()).toBe(expectedDate.getDate());
      expect(newDate?.getHours()).toBe(0); // Normalized to midnight
    });

    it('should navigate forward from today by the number of days shown', () => {
      // Arrange
      component['_selectedDate'].set(null);
      const startDate = new Date();
      const daysShown = component.daysToShow().length;

      // Calculate expected date (today + daysShown)
      const expectedDate = new Date(startDate);
      expectedDate.setDate(startDate.getDate() + daysShown);

      // Act
      component.goToNextPeriod();

      // Assert
      const newDate = component['_selectedDate']();
      expect(newDate?.getDate()).toBe(expectedDate.getDate());
      expect(newDate?.getHours()).toBe(0); // Normalized to midnight
    });

    it('should go to next month in month view', () => {
      // Arrange
      mockLayoutService.selectedTimeView.set('month');
      const startDate = new Date(2026, 0, 15); // Jan 15, 2026
      component['_selectedDate'].set(startDate);

      // Act
      component.goToNextPeriod();

      // Assert
      const newDate = component['_selectedDate']();
      expect(newDate?.getMonth()).toBe(1); // February
      expect(newDate?.getDate()).toBe(1); // First of month
    });

    it('should go to next year when navigating from December in month view', () => {
      // Arrange
      mockLayoutService.selectedTimeView.set('month');
      const startDate = new Date(2025, 11, 15); // Dec 15, 2025
      component['_selectedDate'].set(startDate);

      // Act
      component.goToNextPeriod();

      // Assert
      const newDate = component['_selectedDate']();
      expect(newDate?.getFullYear()).toBe(2026);
      expect(newDate?.getMonth()).toBe(0); // January
    });
  });

  describe('goToToday', () => {
    it('should reset _selectedDate to null', () => {
      // Arrange
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 7);
      component['_selectedDate'].set(futureDate);

      // Act
      component.goToToday();

      // Assert
      expect(component['_selectedDate']()).toBeNull();
    });

    it('should make isViewingToday return true', () => {
      // Arrange - view a future range that doesn't contain today
      mockScheduleService.getDaysToShow.and.returnValue([
        '2027-06-14',
        '2027-06-15',
        '2027-06-16',
      ]);
      component['_selectedDate'].set(new Date(2027, 5, 15));
      fixture.detectChanges();
      expect(component.isViewingToday()).toBe(false);

      // Act
      component.goToToday();

      // Assert
      expect(component.isViewingToday()).toBe(true);
    });
  });

  describe('_contextNow', () => {
    it('should return the live now while today is day 0 of the displayed range', () => {
      // Arrange - the default getDaysToShow mock starts on the mocked today
      // (2026-01-20), so day 0 contains the pinned clock.
      const clock = new Date(2026, 0, 20, 9, 0, 0).getTime();
      spyOn(Date, 'now').and.callFake(() => clock);
      // Fresh array instance: the computed already ran against the real clock
      // on init, and the default mock hands back the same cached instance, so
      // daysToShow would otherwise not register as changed.
      mockScheduleService.getDaysToShow.and.returnValue([
        '2026-01-20',
        '2026-01-21',
        '2026-01-22',
      ]);
      component['_selectedDate'].set(new Date(2026, 0, 21));
      component['_selectedDate'].set(null);

      // Act
      const contextNow = component['_contextNow']();

      // Assert
      expect(contextNow).toBe(clock);
    });

    it('should return midnight of day 0 when viewing a different date', () => {
      // Arrange
      const selectedDate = new Date(2026, 0, 25, 14, 30, 45); // Jan 25, 2026, 2:30:45 PM
      mockScheduleService.getDaysToShow.and.returnValue([
        '2026-01-25',
        '2026-01-26',
        '2026-01-27',
      ]);
      component['_selectedDate'].set(selectedDate);

      // Act
      const contextNow = component['_contextNow']();
      const contextDate = new Date(contextNow);

      // Assert
      expect(contextDate.getHours()).toBe(0);
      expect(contextDate.getMinutes()).toBe(0);
      expect(contextDate.getSeconds()).toBe(0);
      expect(contextDate.getMilliseconds()).toBe(0);
      expect(contextDate.getDate()).toBe(25);
      expect(contextDate.getMonth()).toBe(0);
      expect(contextDate.getFullYear()).toBe(2026);
    });

    it('should keep the reference live as time passes rather than freezing at first read', () => {
      // scheduleDays caches, and Date.now() is not reactive: without the refresh
      // tick this pins the layout to whenever the view was first rendered.
      let clock = new Date(2026, 0, 20, 9, 0, 0).getTime();
      spyOn(Date, 'now').and.callFake(() => clock);
      // Fresh array instance + a date round-trip: the computed already ran
      // against the real clock on init, and the default mock hands back the
      // same cached instance, so daysToShow would otherwise not register as
      // changed.
      mockScheduleService.getDaysToShow.and.returnValue([
        '2026-01-20',
        '2026-01-21',
        '2026-01-22',
      ]);
      component['_selectedDate'].set(new Date(2026, 0, 21));
      component['_selectedDate'].set(null);
      const passedNow = (): number => {
        component.scheduleDays();
        return mockScheduleService.createScheduleDaysWithContext.calls.mostRecent()
          .args[0].contextNow;
      };
      expect(passedNow()).toBe(clock);

      clock = new Date(2026, 0, 20, 17, 0, 0).getTime();
      (mockScheduleService as any).scheduleRefreshTick.set(1);

      expect(passedNow()).toBe(clock);
    });

    it('should keep using midnight when today sits later in the displayed week', () => {
      // Week view can show a range that starts before today; day 0 is fully
      // elapsed, so it stays the layout reference.
      const clock = new Date(2026, 0, 20, 9, 0, 0).getTime();
      spyOn(Date, 'now').and.callFake(() => clock);

      mockScheduleService.getDaysToShow.and.returnValue([
        '2026-01-19',
        '2026-01-20',
        '2026-01-21',
      ]);
      component['_selectedDate'].set(new Date(2026, 0, 19));

      expect(component['_contextNow']()).toBe(new Date(2026, 0, 19).setHours(0, 0, 0, 0));
    });

    it('should never anchor day 0 with a now that falls outside it', () => {
      // contextNow anchors dayDates[0], so a now past that day's end would push
      // every day-0 entry over its boundary and empty the column. Reachable with
      // a custom start-of-next-day, where the logical "today" is still Jan 20
      // while the wall clock already reads 02:00 on Jan 21.
      const clock = new Date(2026, 0, 21, 2, 0, 0).getTime();
      spyOn(Date, 'now').and.callFake(() => clock);

      mockScheduleService.getDaysToShow.and.returnValue([
        '2026-01-20',
        '2026-01-21',
        '2026-01-22',
      ]);
      component['_selectedDate'].set(new Date(2026, 0, 20));

      const contextNow = component['_contextNow']();
      expect(contextNow).toBeGreaterThanOrEqual(
        new Date(2026, 0, 20).setHours(0, 0, 0, 0),
      );
      expect(contextNow).toBeLessThan(new Date(2026, 0, 21).setHours(0, 0, 0, 0));
    });

    it('should switch to the real now once the viewed day rolls over into today', () => {
      // Viewing tomorrow at 22:00, then the app is left open past midnight. The
      // view does not move, so the day it shows silently becomes today.
      let clock = new Date(2026, 0, 20, 22, 0, 0).getTime();
      spyOn(Date, 'now').and.callFake(() => clock);
      mockScheduleService.getDaysToShow.and.returnValue([
        '2026-01-21',
        '2026-01-22',
        '2026-01-23',
      ]);
      component['_selectedDate'].set(new Date(2026, 0, 21));
      expect(component['_contextNow']()).toBe(new Date(2026, 0, 21).setHours(0, 0, 0, 0));

      // Rollover happens at 00:00 and the user comes back at 09:00; only the
      // refresh tick moves, exactly as in production.
      clock = new Date(2026, 0, 21, 9, 0, 0).getTime();
      (mockScheduleService as any).scheduleRefreshTick.set(1);

      expect(component['_contextNow']()).toBe(clock);
    });

    // Month view pads the grid back to the first day of the week containing
    // the 1st, so day 0 is usually a cell from the previous month while the
    // selected date stays on the 1st. The anchor has to follow the grid cell,
    // not the selected date (#9071).
    const monthGridFrom = (start: Date, nrOfDays: number): string[] =>
      Array.from({ length: nrOfDays }, (_, i) => {
        const d = new Date(start);
        d.setDate(start.getDate() + i);
        return [
          d.getFullYear(),
          String(d.getMonth() + 1).padStart(2, '0'),
          String(d.getDate()).padStart(2, '0'),
        ].join('-');
      });

    it('should anchor to the month grid`s first cell, not the selected month`s 1st', () => {
      // Viewing Feb 2026 (firstDayOfWeek=1): the grid starts on Mon Jan 26.
      const clock = new Date(2026, 0, 10, 9, 0, 0).getTime();
      spyOn(Date, 'now').and.callFake(() => clock);
      mockLayoutService.selectedTimeView.set('month');
      mockScheduleService.getMonthDaysToShow.and.returnValue(
        monthGridFrom(new Date(2026, 0, 26), 42),
      );
      component['_selectedDate'].set(new Date(2026, 1, 1));

      expect(component['_contextNow']()).toBe(new Date(2026, 0, 26).setHours(0, 0, 0, 0));
    });

    it('should anchor to the first grid cell when viewing the current month untraveled', () => {
      // Today (Feb 15) sits mid-grid; day 0 is still the Jan 26 padding cell,
      // so the live now must not leak into it.
      const clock = new Date(2026, 1, 15, 10, 0, 0).getTime();
      spyOn(Date, 'now').and.callFake(() => clock);
      mockLayoutService.selectedTimeView.set('month');
      mockScheduleService.getMonthDaysToShow.and.returnValue(
        monthGridFrom(new Date(2026, 0, 26), 42),
      );
      // Round-trip to invalidate the cached computed after pinning the clock.
      component['_selectedDate'].set(new Date(2026, 1, 1));
      component['_selectedDate'].set(null);

      expect(component['_contextNow']()).toBe(new Date(2026, 0, 26).setHours(0, 0, 0, 0));
    });

    it('should return the live now in month view when today is the first grid cell', () => {
      // Feb 1 2026 is a Sunday: with firstDayOfWeek=0 the grid starts on
      // today itself, so the anchor keeps tracking the wall clock.
      const clock = new Date(2026, 1, 1, 10, 0, 0).getTime();
      spyOn(Date, 'now').and.callFake(() => clock);
      mockLayoutService.selectedTimeView.set('month');
      mockScheduleService.getMonthDaysToShow.and.returnValue(
        monthGridFrom(new Date(2026, 1, 1), 42),
      );
      component['_selectedDate'].set(new Date(2026, 1, 1));
      component['_selectedDate'].set(null);

      expect(component['_contextNow']()).toBe(clock);
    });

    it('should return the live now in day view while viewing today', () => {
      const clock = new Date(2026, 0, 20, 9, 0, 0).getTime();
      spyOn(Date, 'now').and.callFake(() => clock);
      mockLayoutService.selectedTimeView.set('day');
      mockScheduleService.getDaysToShow.and.returnValue(['2026-01-20']);
      component['_selectedDate'].set(new Date(2026, 0, 21));
      component['_selectedDate'].set(null);

      expect(component['_contextNow']()).toBe(clock);
    });
  });

  describe('scheduleDays computed', () => {
    it('should call createScheduleDaysWithContext with contextNow', () => {
      // Arrange
      const selectedDate = new Date(2026, 0, 25);
      mockScheduleService.getDaysToShow.and.returnValue([
        '2026-01-25',
        '2026-01-26',
        '2026-01-27',
      ]);
      component['_selectedDate'].set(selectedDate);
      mockScheduleService.createScheduleDaysWithContext.calls.reset();

      // Act
      component.scheduleDays();

      // Assert
      expect(mockScheduleService.createScheduleDaysWithContext).toHaveBeenCalled();
      const callArgs =
        mockScheduleService.createScheduleDaysWithContext.calls.mostRecent().args[0];
      expect(callArgs.contextNow).toBeDefined();
      // Context now should be midnight of day 0 of the displayed range
      const contextDate = new Date(callArgs.contextNow);
      expect(contextDate.getHours()).toBe(0);
      expect(contextDate.getMinutes()).toBe(0);
    });

    it('should always pass realNow as actual current time', () => {
      // Arrange
      const selectedDate = new Date(2026, 0, 25);
      mockScheduleService.getDaysToShow.and.returnValue([
        '2026-01-25',
        '2026-01-26',
        '2026-01-27',
      ]);
      component['_selectedDate'].set(selectedDate);
      mockScheduleService.createScheduleDaysWithContext.calls.reset();
      const before = Date.now();

      // Act
      component.scheduleDays();
      const after = Date.now();

      // Assert
      const callArgs =
        mockScheduleService.createScheduleDaysWithContext.calls.mostRecent().args[0];
      expect(callArgs.realNow).toBeGreaterThanOrEqual(before);
      expect(callArgs.realNow).toBeLessThanOrEqual(after);
    });

    it('should pass both contextNow and realNow when viewing a future date', () => {
      // Arrange - a week past the mocked today (2026-01-20). The clock is pinned
      // so both timestamps can be named exactly; asserting only that they differ
      // would pass for arbitrary wrong values.
      const clock = new Date(2026, 0, 20, 9, 0, 0).getTime();
      spyOn(Date, 'now').and.callFake(() => clock);
      mockScheduleService.getDaysToShow.and.returnValue([
        '2026-01-27',
        '2026-01-28',
        '2026-01-29',
      ]);
      component['_selectedDate'].set(new Date(2026, 0, 27));
      mockScheduleService.createScheduleDaysWithContext.calls.reset();

      // Act
      component.scheduleDays();

      // Assert
      const callArgs =
        mockScheduleService.createScheduleDaysWithContext.calls.mostRecent().args[0];
      expect(callArgs.contextNow).toBe(new Date(2026, 0, 27).setHours(0, 0, 0, 0));
      expect(callArgs.realNow).toBe(clock);
    });

    it('should use the current time on every rebuild between two refresh ticks', () => {
      // Tracking rebuilds the days each second. With an older now the tracked
      // task would shrink until the next tick and flip between split and unsplit.
      let clock = new Date(2026, 0, 20, 9, 0, 0).getTime();
      spyOn(Date, 'now').and.callFake(() => clock);
      const timeSpent = signal(0);
      mockScheduleService.createScheduleDaysWithContext.and.callFake(() => {
        timeSpent();
        return [];
      });
      mockScheduleService.getDaysToShow.and.returnValue(['2026-01-20', '2026-01-21']);
      component['_selectedDate'].set(new Date(2026, 0, 21));
      component['_selectedDate'].set(null);
      component.scheduleDays();

      clock += 60 * 1000;
      timeSpent.set(60 * 1000);
      component.scheduleDays();

      const callArgs =
        mockScheduleService.createScheduleDaysWithContext.calls.mostRecent().args[0];
      expect(callArgs.contextNow).toBe(clock);
    });
  });

  describe('monthEvents computed', () => {
    it('should include beyond-budget task events for the month view', () => {
      const beyondBudgetTask = {
        id: 'beyond-budget-task',
        title: 'Beyond budget task',
        timeEstimate: 30 * 60 * 1000,
        timeSpent: 0,
        subTaskIds: [],
        dueDay: '2026-01-20',
      } as unknown as ScheduleDay['beyondBudgetTasks'][number];
      const scheduleDays: ScheduleDay[] = [
        {
          dayDate: '2026-01-20',
          entries: [],
          beyondBudgetTasks: [beyondBudgetTask],
          isToday: true,
        },
      ];
      mockScheduleService.createScheduleDaysWithContext.and.returnValue(scheduleDays);
      // Fresh array instance so daysToShow registers as changed and the
      // scheduleDays computed re-runs against the overridden mock above.
      mockScheduleService.getDaysToShow.and.returnValue([
        '2026-01-20',
        '2026-01-21',
        '2026-01-22',
      ]);
      component['_selectedDate'].set(new Date(2026, 0, 20));

      const result = component.monthEvents();

      expect(result.map((event) => event.id)).toContain('beyond-budget-task');
      expect(
        result.find((event) => event.id === 'beyond-budget-task')?.plannedForDay,
      ).toBe('2026-01-20');
    });
  });

  describe('currentTimeRow computed', () => {
    it('should return null when not viewing today', () => {
      // Arrange - view a future range that doesn't contain today
      mockScheduleService.getDaysToShow.and.returnValue([
        '2027-06-14',
        '2027-06-15',
        '2027-06-16',
      ]);
      component['_selectedDate'].set(new Date(2027, 5, 15));
      fixture.detectChanges();

      // Act
      const timeRow = component.currentTimeRow();

      // Assert
      expect(timeRow).toBeNull();
    });

    it('should return a number when viewing today', () => {
      // Arrange
      component['_selectedDate'].set(null);

      // Act
      const timeRow = component.currentTimeRow();

      // Assert
      expect(timeRow).not.toBeNull();
      expect(typeof timeRow).toBe('number');
    });

    it('should calculate time row based on current time', () => {
      // Arrange
      component['_selectedDate'].set(null);

      // Act
      const timeRow = component.currentTimeRow();

      // Assert - check it's a reasonable value (0-288 for 24 hours * FH=12)
      expect(timeRow).not.toBeNull();
      expect(timeRow).toBeGreaterThanOrEqual(0);
      expect(timeRow).toBeLessThanOrEqual(288); // 24 hours * 12 rows per hour
    });
  });

  describe('daysToShow computed', () => {
    it('should call getDaysToShow in week view', () => {
      // Arrange
      mockLayoutService.selectedTimeView.set('week');
      // Trigger a change to force recomputation
      component['_selectedDate'].set(new Date(2026, 0, 20));
      mockScheduleService.getDaysToShow.calls.reset();

      // Act
      component.daysToShow();

      // Assert
      expect(mockScheduleService.getDaysToShow).toHaveBeenCalled();
    });

    it('should call getMonthDaysToShow in month view', () => {
      // Arrange
      mockLayoutService.selectedTimeView.set('month');
      mockScheduleService.getMonthDaysToShow.calls.reset();
      component['_selectedDate'].set(null);

      // Act
      component.daysToShow();

      // Assert
      expect(mockScheduleService.getMonthDaysToShow).toHaveBeenCalled();
    });

    it('should pass selectedDate to getDaysToShow', () => {
      // Arrange
      const testDate = new Date(2026, 0, 25);
      component['_selectedDate'].set(testDate);
      mockScheduleService.getDaysToShow.calls.reset();

      // Act
      component.daysToShow();

      // Assert
      expect(mockScheduleService.getDaysToShow).toHaveBeenCalledWith(
        jasmine.any(Number),
        testDate,
      );
    });

    it('should pass selectedDate to getMonthDaysToShow', () => {
      // Arrange
      mockLayoutService.selectedTimeView.set('month');
      const testDate = new Date(2026, 0, 25);
      component['_selectedDate'].set(testDate);
      mockScheduleService.getMonthDaysToShow.calls.reset();

      // Act
      component.daysToShow();

      // Assert
      expect(mockScheduleService.getMonthDaysToShow).toHaveBeenCalledWith(
        jasmine.any(Number),
        jasmine.any(Number),
        testDate,
      );
    });
  });

  describe('_daysToShowCount computed (responsive weeks calculation)', () => {
    it('should return 7 in week view regardless of window size', () => {
      // Arrange
      mockLayoutService.selectedTimeView.set('week');

      // Act
      const daysToShowCount = component['_daysToShowCount']();

      // Assert
      expect(daysToShowCount).toBe(7);
    });

    // The row count follows the displayed month, not a constant and not the
    // window. `_daysToShowCount` deliberately does not answer for month view:
    // it reads neither `selectedDate` nor `firstDayOfWeek`.
    it("should ask the service for the displayed month's week count", () => {
      mockScheduleService.getMonthWeeksToShow.and.returnValue(5);
      mockLayoutService.selectedTimeView.set('month');
      fixture.detectChanges();

      component.daysToShow();

      const [weeks, firstDayOfWeek] =
        mockScheduleService.getMonthDaysToShow.calls.mostRecent().args;
      expect(weeks).toBe(5);
      expect(mockScheduleService.getMonthWeeksToShow).toHaveBeenCalledWith(
        firstDayOfWeek,
        null,
      );
    });

    it('should not shrink the month grid on a short window (#9449)', () => {
      // The month grid used to be sized from the viewport, so a short window
      // dropped the tail of the month (a task on Mon 31 Aug 2026 had no cell
      // and therefore no events computed at all). Height must not influence it.
      mockScheduleService.getMonthWeeksToShow.and.returnValue(6);
      mockLayoutService.selectedTimeView.set('month');

      // One signal, mutated with .set(): replacing the field instead would not
      // invalidate the computed, so the second read would return the first
      // read's cached value and the test could not fail.
      const windowSize = signal({ width: 1280, height: 1400 });
      component['_windowSize'] = windowSize;
      fixture.detectChanges();
      component.daysToShow();
      const onTallWindow =
        mockScheduleService.getMonthDaysToShow.calls.mostRecent().args[0];

      windowSize.set({ width: 1280, height: 500 });
      fixture.detectChanges();
      component.daysToShow();
      const onShortWindow =
        mockScheduleService.getMonthDaysToShow.calls.mostRecent().args[0];

      expect(onShortWindow).toBe(onTallWindow);
      expect(onShortWindow).toBe(6);
    });
  });

  describe('scroll position on view change', () => {
    // Six rows overflow the wrapper on a short window, so a scroll position
    // carried over from week view clamped to the bottom and opened the month
    // with its first row above the viewport (#9463 review).
    const scrollWrapper = (): HTMLElement =>
      fixture.nativeElement.querySelector('.scroll-wrapper');

    beforeEach(() => jasmine.clock().install());
    afterEach(() => jasmine.clock().uninstall());

    it('should reset the wrapper to the top when entering month view', () => {
      mockLayoutService.selectedTimeView.set('week');
      fixture.detectChanges();

      // Cast because Element.scrollTo is overloaded; we always call the
      // options form.
      const scrollToSpy = spyOn(scrollWrapper(), 'scrollTo') as jasmine.Spy;

      mockLayoutService.selectedTimeView.set('month');
      fixture.detectChanges();
      jasmine.clock().tick(1);

      expect(scrollToSpy).toHaveBeenCalled();
      const [opts] = scrollToSpy.calls.mostRecent().args as [ScrollToOptions];
      expect(opts.top).toBe(0);
      expect(opts.left).toBe(0);
    });

    // schedule-day-panel renders its own schedule-week, so a second
    // `#work-start` can exist outside this component. Resolving it through the
    // document would anchor on whichever came first.
    it('should ignore a work-start element outside its own host', () => {
      const stray = document.createElement('div');
      stray.id = 'work-start';
      document.body.insertBefore(stray, document.body.firstChild);
      const scrollIntoViewSpy = spyOn(stray, 'scrollIntoView');

      try {
        // Month view, so the only #work-start in the document is the stray one:
        // this component renders schedule-month, which has none.
        mockLayoutService.selectedTimeView.set('month');
        fixture.detectChanges();
        jasmine.clock().tick(1);

        component['_scrollAnchorToTop']('work-start');

        expect(scrollIntoViewSpy).not.toHaveBeenCalled();
      } finally {
        stray.remove();
      }
    });

    it('should not reset the wrapper while staying in month view', () => {
      mockLayoutService.selectedTimeView.set('month');
      fixture.detectChanges();
      jasmine.clock().tick(1);

      const scrollToSpy = spyOn(scrollWrapper(), 'scrollTo') as jasmine.Spy;

      // A *different* array, not just a navigation: the mock returns one fixed
      // reference, and a computed that yields the same reference is treated as
      // unchanged, so dependents never re-run. Without this the test only rules
      // out a reset wired to every change-detection pass.
      mockScheduleService.getMonthDaysToShow.and.returnValue([
        '2026-02-01',
        '2026-02-02',
        '2026-02-03',
      ]);
      component.goToNextPeriod();
      fixture.detectChanges();
      jasmine.clock().tick(1);

      expect(scrollToSpy).not.toHaveBeenCalled();
    });
  });

  describe('shouldEnableHorizontalScroll computed', () => {
    it('should return false in day view', () => {
      mockLayoutService.selectedTimeView.set('day');
      fixture.detectChanges();
      expect(component.shouldEnableHorizontalScroll()).toBe(false);
    });

    it('should return false in month view regardless of window size', () => {
      // Arrange
      mockLayoutService.selectedTimeView.set('month');

      // Act
      const shouldScroll = component.shouldEnableHorizontalScroll();

      // Assert - month view never enables horizontal scroll
      expect(shouldScroll).toBe(false);
    });

    it('should use HORIZONTAL_SCROLL_THRESHOLD constant', () => {
      // Arrange
      mockLayoutService.selectedTimeView.set('week');

      // Act
      const shouldScroll = component.shouldEnableHorizontalScroll();

      // Assert - verify the threshold constant is defined and used
      expect(SCHEDULE_CONSTANTS.HORIZONTAL_SCROLL_THRESHOLD).toBe(1900);
      // The result depends on actual window width vs threshold
      expect(typeof shouldScroll).toBe('boolean');
    });
  });

  describe('showCalFilterBtn computed', () => {
    const makeProvider = (id: string): any => ({
      id,
      isEnabled: true,
      issueProviderKey: 'ICAL',
      icalUrl: `https://example.com/${id}.ics`,
    });

    beforeEach(() => {
      localStorage.removeItem('SUP_HIDDEN_CALENDAR_PROVIDER_IDS');
      const hidden = TestBed.inject(HiddenCalendarProvidersService);
      hidden.setHidden([]);
    });

    it('should be false when no providers are enabled', () => {
      const store = TestBed.inject(MockStore);
      store.overrideSelector(selectCalendarProviders, []);
      store.refreshState();
      fixture.detectChanges();
      expect(component.showCalFilterBtn()).toBe(false);
    });

    it('should be false with a single visible provider', () => {
      const store = TestBed.inject(MockStore);
      store.overrideSelector(selectCalendarProviders, [makeProvider('only')]);
      store.refreshState();
      fixture.detectChanges();
      expect(component.showCalFilterBtn()).toBe(false);
    });

    it('should be true when the only enabled provider is hidden (C2 regression)', () => {
      const store = TestBed.inject(MockStore);
      store.overrideSelector(selectCalendarProviders, [makeProvider('only')]);
      store.refreshState();
      const hidden = TestBed.inject(HiddenCalendarProvidersService);
      hidden.setHidden(['only']);
      fixture.detectChanges();
      expect(component.showCalFilterBtn()).toBe(true);
    });

    it('should be true with multiple enabled providers', () => {
      const store = TestBed.inject(MockStore);
      store.overrideSelector(selectCalendarProviders, [
        makeProvider('a'),
        makeProvider('b'),
      ]);
      store.refreshState();
      fixture.detectChanges();
      expect(component.showCalFilterBtn()).toBe(true);
    });
  });

  describe('plugin calendar providers', () => {
    const icalProvider = (id: string): any => ({
      id,
      isEnabled: true,
      issueProviderKey: 'ICAL',
      icalUrl: `https://example.com/${id}.ics`,
    });
    const pluginProvider = (id: string, key = 'plugin:cal'): any => ({
      id,
      isEnabled: true,
      issueProviderKey: key,
      pluginId: 'cal',
      pluginConfig: {},
    });

    beforeEach(() => {
      localStorage.removeItem('SUP_HIDDEN_CALENDAR_PROVIDER_IDS');
      TestBed.inject(HiddenCalendarProvidersService).setHidden([]);
    });

    afterEach(() => {
      TestBed.inject(MockStore).resetSelectors();
    });

    it('includes plugin issue providers that opt into the agenda view', () => {
      const store = TestBed.inject(MockStore);
      spyOn(
        TestBed.inject(PluginIssueProviderRegistryService),
        'getUseAgendaView',
      ).and.returnValue(true);
      store.overrideSelector(selectCalendarProviders, []);
      store.overrideSelector(selectEnabledIssueProviders, [pluginProvider('p1')]);
      store.refreshState();
      fixture.detectChanges();
      expect(component.enabledCalendarProviders().map((p) => p.id)).toEqual(['p1']);
    });

    it('excludes plugin providers that do not use the agenda view', () => {
      const store = TestBed.inject(MockStore);
      spyOn(
        TestBed.inject(PluginIssueProviderRegistryService),
        'getUseAgendaView',
      ).and.returnValue(false);
      store.overrideSelector(selectCalendarProviders, []);
      store.overrideSelector(selectEnabledIssueProviders, [pluginProvider('p1')]);
      store.refreshState();
      fixture.detectChanges();
      expect(component.enabledCalendarProviders()).toEqual([]);
    });

    it('materializes color and label per provider row', () => {
      const store = TestBed.inject(MockStore);
      spyOn(
        TestBed.inject(PluginIssueProviderRegistryService),
        'getUseAgendaView',
      ).and.returnValue(true);
      store.overrideSelector(selectCalendarProviders, [
        { ...icalProvider('ical'), color: '#123456' },
      ]);
      store.overrideSelector(selectEnabledIssueProviders, [pluginProvider('plug')]);
      store.refreshState();
      fixture.detectChanges();
      expect(component.calProviderRows()).toEqual([
        { id: 'ical', color: '#123456', label: 'example.com' },
        { id: 'plug', color: jasmine.stringMatching(/^hsl\(/), label: 'plugin:cal' },
      ]);
    });

    it('uses the color the calendar source reported for a provider without one', () => {
      const store = TestBed.inject(MockStore);
      spyOn(
        TestBed.inject(PluginIssueProviderRegistryService),
        'getUseAgendaView',
      ).and.returnValue(true);
      store.overrideSelector(selectCalendarProviders, []);
      store.overrideSelector(selectEnabledIssueProviders, [pluginProvider('plug')]);
      store.refreshState();
      calendarColorByProviderId.set(new Map([['plug', '#fbe983']]));
      fixture.detectChanges();
      expect(component.calProviderRows()).toEqual([
        { id: 'plug', color: '#fbe983', label: 'plugin:cal' },
      ]);
    });

    it('shows the filter button for one iCal plus one plugin calendar provider', () => {
      const store = TestBed.inject(MockStore);
      spyOn(
        TestBed.inject(PluginIssueProviderRegistryService),
        'getUseAgendaView',
      ).and.returnValue(true);
      store.overrideSelector(selectCalendarProviders, [icalProvider('ical')]);
      store.overrideSelector(selectEnabledIssueProviders, [
        icalProvider('ical'),
        pluginProvider('plug'),
      ]);
      store.refreshState();
      fixture.detectChanges();
      expect(component.showCalFilterBtn()).toBe(true);
    });
  });

  describe('calProviderLabel', () => {
    it('normalizes a URL-shaped label to host-only', () => {
      expect(
        component.calProviderLabel({
          id: 'p',
          isEnabled: true,
          issueProviderKey: 'plugin:cal',
          pluginId: 'cal',
          pluginConfig: { serverUrl: 'https://calendar.example.com/dav/' },
        } as any),
      ).toBe('calendar.example.com');
    });

    it('collapses an opaque-scheme plugin label to the provider key', () => {
      expect(
        component.calProviderLabel({
          id: 'p',
          isEnabled: true,
          issueProviderKey: 'plugin:cal',
          pluginId: 'cal',
          pluginConfig: { serverUrl: 'javascript:alert(1)' },
        } as any),
      ).toBe('plugin:cal');
    });

    it('leaves a plain plugin label untouched', () => {
      expect(
        component.calProviderLabel({
          id: 'p',
          isEnabled: true,
          issueProviderKey: 'plugin:cal',
          pluginId: 'cal',
          pluginConfig: { name: 'Work: shared' },
        } as any),
      ).toBe('Work: shared');
    });

    it('leaves an already host-only iCal label untouched', () => {
      expect(
        component.calProviderLabel({
          id: 'p',
          isEnabled: true,
          issueProviderKey: 'ICAL',
          icalUrl: 'https://feeds.example.com/cal.ics',
        } as any),
      ).toBe('feeds.example.com');
    });

    it('shows a colon-containing iCal name verbatim, not as a sanitized scheme', () => {
      expect(
        component.calProviderLabel({
          id: 'p',
          isEnabled: true,
          issueProviderKey: 'ICAL',
          name: 'Team:Work',
          icalUrl: 'https://feeds.example.com/cal.ics',
        } as any),
      ).toBe('Team:Work');
    });
  });

  describe('weeksToShow computed', () => {
    it('should calculate weeks from days array length', () => {
      // Arrange - mock returns 7 days
      mockScheduleService.getDaysToShow.and.returnValue([
        '2026-01-20',
        '2026-01-21',
        '2026-01-22',
        '2026-01-23',
        '2026-01-24',
        '2026-01-25',
        '2026-01-26',
      ]);
      // Trigger recomputation by changing a dependency
      component['_selectedDate'].set(new Date(2026, 0, 20));

      // Act
      const weeks = component.weeksToShow();

      // Assert - 7 days = 1 week
      expect(weeks).toBe(1);
    });

    it('should round up partial weeks', () => {
      // Arrange - mock returns 10 days (more than 1 week, less than 2)
      mockScheduleService.getDaysToShow.and.returnValue([
        '2026-01-20',
        '2026-01-21',
        '2026-01-22',
        '2026-01-23',
        '2026-01-24',
        '2026-01-25',
        '2026-01-26',
        '2026-01-27',
        '2026-01-28',
        '2026-01-29',
      ]);
      // Trigger recomputation by changing a dependency
      component['_selectedDate'].set(new Date(2026, 0, 20));

      // Act
      const weeks = component.weeksToShow();

      // Assert - 10 days should round up to 2 weeks
      expect(weeks).toBe(2);
    });
  });

  describe('day view persistence', () => {
    afterEach(() => localStorage.removeItem('SELECTED_TIME_VIEW'));

    it('persists the day view and reads it back', () => {
      component.selectTimeView('day');
      expect(mockLayoutService.selectedTimeView()).toBe('day');
      expect(localStorage.getItem('SELECTED_TIME_VIEW')).toBe('day');
      // getTimeView is private; cast to reach it
      expect((component as any).getTimeView()).toBe('day');
    });

    it('reads back month, and defaults to week for absent or unknown values', () => {
      localStorage.setItem('SELECTED_TIME_VIEW', 'month');
      expect((component as any).getTimeView()).toBe('month');

      localStorage.removeItem('SELECTED_TIME_VIEW');
      expect((component as any).getTimeView()).toBe('week');

      localStorage.setItem('SELECTED_TIME_VIEW', 'not-a-view');
      expect((component as any).getTimeView()).toBe('week');
    });
  });

  describe('day view mode logic', () => {
    it('shows exactly one day in day mode', () => {
      mockScheduleService.getDaysToShow.and.returnValue(['2026-01-20']);
      mockLayoutService.selectedTimeView.set('day');
      fixture.detectChanges();
      expect((component as any)._daysToShowCount()).toBe(1);
      // Verify the count is actually wired into the day range (the mock returns
      // a fixed 1-element array regardless of args, so length alone is not proof).
      expect(mockScheduleService.getDaysToShow).toHaveBeenCalledWith(1, null);
      expect(component.daysToShow().length).toBe(1);
      expect(component.isDayView()).toBe(true);
      expect(component.isMonthView()).toBe(false);
    });

    it('renders the full single-date header when roomy', () => {
      // Force the roomy (non-tablet) state so the full form is deterministic
      // regardless of the test runner's window width.
      component['_isTablet'] = signal(false);
      mockScheduleService.getDaysToShow.and.returnValue(['2026-01-20']);
      mockLayoutService.selectedTimeView.set('day');
      fixture.detectChanges();
      // 2026-01-20 is a Tuesday (en-US locale pinned in beforeEach).
      expect(component.headerTitle()).toBe('Tue, Jan 20, 2026');
    });

    it('compacts the day header to month and day when tight', () => {
      component['_isTablet'] = signal(true);
      mockScheduleService.getDaysToShow.and.returnValue(['2026-01-20']);
      mockLayoutService.selectedTimeView.set('day');
      fixture.detectChanges();
      // Compact form is month + day only (no weekday, no year).
      expect(component.headerTitle()).toBe('Jan 20');
    });

    it('exposes mutually exclusive view-mode flags', () => {
      mockLayoutService.selectedTimeView.set('week');
      fixture.detectChanges();
      expect(component.isWeekView()).toBe(true);
      expect(component.isDayView()).toBe(false);
      expect(component.isMonthView()).toBe(false);

      mockLayoutService.selectedTimeView.set('day');
      fixture.detectChanges();
      expect(component.isDayView()).toBe(true);
      expect(component.isWeekView()).toBe(false);
      expect(component.isMonthView()).toBe(false);
    });
  });

  describe('initial scroll target on view switch', () => {
    // The effect only re-runs when isMonthView() flips, so go through month first.
    const switchToMonthThenWeek = (scrollSpy: jasmine.Spy): void => {
      mockLayoutService.selectedTimeView.set('month');
      fixture.detectChanges();
      scrollSpy.calls.reset();
      mockLayoutService.selectedTimeView.set('week');
      fixture.detectChanges();
    };

    it('scrolls to current-time when the current-time indicator is rendered', fakeAsync(() => {
      const scrollSpy = spyOn<any>(component, '_scrollAnchorToTop');
      // Viewing today (default: _selectedDate null) → #current-time renders.
      expect(fixture.nativeElement.querySelector('#current-time')).toBeTruthy();

      switchToMonthThenWeek(scrollSpy);
      tick();

      expect(scrollSpy).toHaveBeenCalledWith('current-time');
    }));

    it('falls back to work-start when the current-time indicator is absent', fakeAsync(() => {
      const scrollSpy = spyOn<any>(component, '_scrollAnchorToTop');
      // Viewing a future range without today → currentTimeRow() is null.
      mockScheduleService.getDaysToShow.and.returnValue([
        '2027-06-14',
        '2027-06-15',
        '2027-06-16',
      ]);
      component['_selectedDate'].set(new Date(2027, 5, 15));
      fixture.detectChanges();
      expect(fixture.nativeElement.querySelector('#current-time')).toBeFalsy();

      switchToMonthThenWeek(scrollSpy);
      tick();

      expect(scrollSpy).toHaveBeenCalledWith('work-start');
    }));

    it('scrolls to current-time on initial load directly in week view', fakeAsync(() => {
      // The issue's actual scenario: component created while already in week
      // view. Spy on the prototype BEFORE creating the fixture so the
      // constructor effect's initial run is captured.
      const scrollSpy = spyOn<any>(ScheduleComponent.prototype, '_scrollAnchorToTop');
      const freshFixture = TestBed.createComponent(ScheduleComponent);
      freshFixture.detectChanges();
      tick();

      // Viewing today (default: _selectedDate null) → currentTimeRow non-null.
      expect(scrollSpy).toHaveBeenCalledWith('current-time');
      freshFixture.destroy();
    }));
  });

  describe('day view toggle rendering', () => {
    afterEach(() => localStorage.removeItem('SELECTED_TIME_VIEW'));

    it('renders a schedule-week (not schedule-month) with one day when in day view', () => {
      mockScheduleService.getDaysToShow.and.returnValue(['2026-01-20']);
      mockLayoutService.selectedTimeView.set('day');
      fixture.detectChanges();
      const el: HTMLElement = fixture.nativeElement;
      expect(el.querySelector('schedule-week')).toBeTruthy();
      expect(el.querySelector('schedule-month')).toBeFalsy();
    });

    it('passes deadline tasks to the paged day view badge', fakeAsync(() => {
      const store = TestBed.inject(MockStore);
      store.overrideSelector(selectUndoneDeadlineTasksByDay, {
        // eslint-disable-next-line @typescript-eslint/naming-convention
        '2026-01-20': [
          {
            ...DEFAULT_TASK,
            id: 'task-1',
            projectId: 'project-1',
            title: 'Day-view deadline',
            deadlineDay: '2026-01-20',
          },
        ],
      });
      store.refreshState();
      mockScheduleService.getDaysToShow.and.returnValue(['2026-01-20']);
      mockLayoutService.selectedTimeView.set('day');

      fixture.detectChanges();
      tick();
      fixture.detectChanges();

      const el: HTMLElement = fixture.nativeElement;
      expect(el.querySelector('schedule-week .deadline-badge')).toBeTruthy();
      expect(el.querySelector('schedule-week planner-deadline-task')).toBeFalsy();
    }));

    it('has a day-view toggle button that selects day mode', () => {
      const el: HTMLElement = fixture.nativeElement;
      const dayBtn = el.querySelector<HTMLButtonElement>(
        '.time-view-btn.e2e-day-view-btn',
      );
      expect(dayBtn).toBeTruthy();
      dayBtn!.click();
      expect(mockLayoutService.selectedTimeView()).toBe('day');
    });
  });

  describe('scroll framing', () => {
    // Rendered against the real schedule-week DOM and the component's own
    // styles, so a rename of .week-header or .scroll-wrapper fails here rather
    // than only in production.
    const LEAD_FRACTION = 0.12;

    const renderScrollable = (transform: string): HTMLElement => {
      const host = fixture.nativeElement as HTMLElement;
      host.style.cssText = `display:block;height:400px;transform:${transform};transform-origin:top left;`;
      fixture.detectChanges();
      return host;
    };

    afterEach(() => ((fixture.nativeElement as HTMLElement).style.cssText = ''));

    it('lands the current time below the sticky header with a lead above it', () => {
      const host = renderScrollable('none');
      const wrapper = host.querySelector('.scroll-wrapper') as HTMLElement;
      const header = host.querySelector('.week-header') as HTMLElement;
      const anchor = host.querySelector('#current-time') as HTMLElement;
      expect(wrapper && header && anchor).toBeTruthy();

      wrapper.scrollTop = 0;
      const distanceFromContentTop =
        anchor.getBoundingClientRect().top - wrapper.getBoundingClientRect().top;

      component['_scrollAnchorToTop']('current-time');

      const lead = LEAD_FRACTION * wrapper.clientHeight;
      const maxScrollTop = wrapper.scrollHeight - wrapper.clientHeight;
      // Within one viewport of the end of the day the browser clamps, and the
      // lead cannot be honored — anchoring on "now" can't do better there.
      const expected = Math.min(
        Math.max(0, distanceFromContentTop - header.offsetHeight - lead),
        maxScrollTop,
      );
      expect(Math.abs(wrapper.scrollTop - expected)).toBeLessThan(2);
    });

    it('lands at the same place while the route enter animation is scaling the view', () => {
      const plainHost = renderScrollable('none');
      const plainWrapper = plainHost.querySelector('.scroll-wrapper') as HTMLElement;
      component['_scrollAnchorToTop']('current-time');
      const plainTop = plainWrapper.scrollTop;

      plainWrapper.scrollTop = 0;
      // warpRoute transforms the view (it once zoomed from scale(1.2)); the
      // scroll runs on a setTimeout(0) while that is still in flight.
      const scaledHost = renderScrollable('scale(1.2)');
      const scaledWrapper = scaledHost.querySelector('.scroll-wrapper') as HTMLElement;
      component['_scrollAnchorToTop']('current-time');

      // Rect-based math landed 20% of the distance from midnight too far —
      // hundreds of pixels. What is left here is sub-pixel rounding.
      expect(Math.abs(scaledWrapper.scrollTop - plainTop)).toBeLessThan(2);
    });
  });

  describe('initial time view', () => {
    let savedView: string | null;

    beforeEach(() => {
      savedView = localStorage.getItem(LS.SELECTED_TIME_VIEW);
    });

    afterEach(() => {
      if (savedView === null) {
        localStorage.removeItem(LS.SELECTED_TIME_VIEW);
      } else {
        localStorage.setItem(LS.SELECTED_TIME_VIEW, savedView);
      }
    });

    const createWith = (isXs: boolean, saved: string | null): void => {
      if (saved === null) {
        localStorage.removeItem(LS.SELECTED_TIME_VIEW);
      } else {
        localStorage.setItem(LS.SELECTED_TIME_VIEW, saved);
      }
      mockIsXs.set(isXs);
      TestBed.createComponent(ScheduleComponent);
    };

    it('starts on the day view on a phone without a saved choice', () => {
      createWith(true, null);
      expect(mockLayoutService.selectedTimeView()).toBe('day');
      // Not persisted, so a wider window later still starts on the week view.
      expect(localStorage.getItem(LS.SELECTED_TIME_VIEW)).toBeNull();
    });

    it('starts on the week view on wider screens without a saved choice', () => {
      createWith(false, null);
      expect(mockLayoutService.selectedTimeView()).toBe('week');
    });

    it('keeps a saved week view on a phone', () => {
      createWith(true, 'week');
      expect(mockLayoutService.selectedTimeView()).toBe('week');
    });

    it('keeps a saved month view on a phone', () => {
      createWith(true, 'month');
      expect(mockLayoutService.selectedTimeView()).toBe('month');
    });
  });

  describe('calendar week mode', () => {
    afterEach(() => {
      localStorage.removeItem(LS.SCHEDULE_IS_CALENDAR_WEEK);
    });

    it('defaults to rolling 7-day week view', () => {
      expect(component.isCalendarWeek()).toBe(false);
      expect(mockScheduleService.getDaysToShow).toHaveBeenCalled();
      expect(mockScheduleService.getCalendarWeekDaysToShow).not.toHaveBeenCalled();
    });

    it('uses getCalendarWeekDaysToShow with firstDayOfWeek when toggled on and persists to localStorage', () => {
      component.toggleCalendarWeek();
      expect(component.isCalendarWeek()).toBe(true);
      expect(localStorage.getItem(LS.SCHEDULE_IS_CALENDAR_WEEK)).toBe('true');

      const days = component.daysToShow();
      expect(mockScheduleService.getCalendarWeekDaysToShow).toHaveBeenCalledWith(1, null);
      expect(days[0]).toBe('2026-01-19');
      expect(days.length).toBe(7);

      component.toggleCalendarWeek();
      expect(component.isCalendarWeek()).toBe(false);
      expect(localStorage.getItem(LS.SCHEDULE_IS_CALENDAR_WEEK)).toBe('false');
    });

    it('steps forward and backward by 7 days in calendar week mode', () => {
      component.toggleCalendarWeek();
      mockScheduleService.getCalendarWeekDaysToShow.calls.reset();

      mockScheduleService.getCalendarWeekDaysToShow.and.returnValue([
        '2026-01-26',
        '2026-01-27',
        '2026-01-28',
        '2026-01-29',
        '2026-01-30',
        '2026-01-31',
        '2026-02-01',
      ]);

      component.goToNextPeriod();
      expect(component.daysToShow()[0]).toBe('2026-01-26');
      expect(component.isViewingToday()).toBe(false);

      mockScheduleService.getCalendarWeekDaysToShow.and.returnValue([
        '2026-01-19',
        '2026-01-20',
        '2026-01-21',
        '2026-01-22',
        '2026-01-23',
        '2026-01-24',
        '2026-01-25',
      ]);

      component.goToPreviousPeriod();
      expect(component.isViewingToday()).toBe(true);
      expect(component.daysToShow()[0]).toBe('2026-01-19');
    });
  });
});
