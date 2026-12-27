import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Component, Input, signal } from '@angular/core';
import { By } from '@angular/platform-browser';
import { registerLocaleData } from '@angular/common';
import localeDe from '@angular/common/locales/de';
import localeSv from '@angular/common/locales/sv';
import { ScheduleMonthComponent } from './schedule-month.component';
import { ScheduleService } from '../schedule.service';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { parseDbDateStr } from '../../../util/parse-db-date-str';
import { ScheduleEventComponent } from '../schedule-event/schedule-event.component';
import { ScheduleEvent } from '../schedule.model';
import { SVEType } from '../schedule.const';
import { TranslateService, provideTranslateService } from '@ngx-translate/core';
import { firstValueFrom } from 'rxjs';
import { DEFAULT_TASK, TaskCopy } from '../../tasks/task.model';

describe('ScheduleMonthComponent', () => {
  let component: ScheduleMonthComponent;
  let fixture: ComponentFixture<ScheduleMonthComponent>;
  let mockScheduleService: jasmine.SpyObj<ScheduleService>;
  let mockDateTimeFormatService: jasmine.SpyObj<DateTimeFormatService>;

  beforeEach(async () => {
    mockScheduleService = jasmine.createSpyObj('ScheduleService', [
      'getDayClass',
      'getEventsForDay',
      'getEventDayStr',
    ]);
    mockScheduleService.getDayClass.and.returnValue('');
    mockScheduleService.getEventsForDay.and.returnValue([]);
    mockScheduleService.getEventDayStr.and.returnValue(null);

    mockDateTimeFormatService = jasmine.createSpyObj('DateTimeFormatService', ['-'], {
      currentLocale: () => 'sv',
      isoTextLocale: () => 'de',
      textLocale: () => 'de',
    });

    registerLocaleData(localeSv, 'sv');

    await TestBed.configureTestingModule({
      imports: [ScheduleMonthComponent],
      providers: [
        provideTranslateService(),
        { provide: ScheduleService, useValue: mockScheduleService },
        { provide: DateTimeFormatService, useValue: mockDateTimeFormatService },
      ],
    })
      .overrideComponent(ScheduleMonthComponent, {
        remove: { imports: [ScheduleEventComponent] },
        add: { imports: [ScheduleEventStubComponent] },
      })
      .compileComponents();

    const translateService = TestBed.inject(TranslateService);
    translateService.setTranslation('en', {
      F: {
        SCHEDULE: {
          MORE_EVENTS: {
            ONE: '{{count}} more event',
            OTHER: '{{count}} more events',
          },
        },
      },
    });
    translateService.use('en');

    fixture = TestBed.createComponent(ScheduleMonthComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  describe('referenceMonth computed', () => {
    it('should return current date when daysToShow is empty', () => {
      // Arrange
      fixture.componentRef.setInput('daysToShow', []);
      fixture.detectChanges();

      // Act
      const result = component.referenceMonth();

      // Assert
      expect(result).toBeInstanceOf(Date);
      // Should be close to current date
      const now = new Date();
      expect(Math.abs(result.getTime() - now.getTime())).toBeLessThan(1000);
    });

    it('should use middle day from daysToShow as reference', () => {
      // Arrange - Create a month view for January 2026
      const days = [
        '2025-12-29', // Week 1 - padding from prev month
        '2025-12-30',
        '2025-12-31',
        '2026-01-01',
        '2026-01-02',
        '2026-01-03',
        '2026-01-04',
        '2026-01-05', // Week 2
        '2026-01-06',
        '2026-01-07',
        '2026-01-08',
        '2026-01-09',
        '2026-01-10',
        '2026-01-11',
        '2026-01-12', // Week 3 - Middle of month
        '2026-01-13',
        '2026-01-14', // Day 14 - near middle
        '2026-01-15', // Middle index (14/2 = 7, but floor(28/2) = 14)
        '2026-01-16',
        '2026-01-17',
        '2026-01-18',
        '2026-01-19', // Week 4
        '2026-01-20',
        '2026-01-21',
        '2026-01-22',
        '2026-01-23',
        '2026-01-24',
        '2026-01-25',
      ];
      fixture.componentRef.setInput('daysToShow', days);
      fixture.detectChanges();

      // Act
      const result = component.referenceMonth();

      // Assert
      // Middle index = floor(28/2) = 14, which is '2026-01-12'
      expect(result.getFullYear()).toBe(2026);
      expect(result.getMonth()).toBe(0); // January
      expect(result.getDate()).toBe(12);
    });

    it('should handle a 5-week month view', () => {
      // Arrange - 35 days (5 weeks)
      const days: string[] = [];
      const startDate = new Date(2026, 0, 1); // Jan 1, 2026
      for (let i = 0; i < 35; i++) {
        const date = new Date(startDate);
        date.setDate(date.getDate() + i);
        days.push(date.toISOString().split('T')[0]);
      }
      fixture.componentRef.setInput('daysToShow', days);
      fixture.detectChanges();

      // Act
      const result = component.referenceMonth();

      // Assert
      // Middle index = floor(35/2) = 17
      const middleDay = parseDbDateStr(days[17]);
      expect(result.getFullYear()).toBe(middleDay.getFullYear());
      expect(result.getMonth()).toBe(middleDay.getMonth());
      expect(result.getDate()).toBe(middleDay.getDate());
    });

    it('should handle a 6-week month view', () => {
      // Arrange - 42 days (6 weeks)
      const days: string[] = [];
      const startDate = new Date(2026, 0, 1);
      for (let i = 0; i < 42; i++) {
        const date = new Date(startDate);
        date.setDate(date.getDate() + i);
        days.push(date.toISOString().split('T')[0]);
      }
      fixture.componentRef.setInput('daysToShow', days);
      fixture.detectChanges();

      // Act
      const result = component.referenceMonth();

      // Assert
      // Middle index = floor(42/2) = 21
      const middleDay = parseDbDateStr(days[21]);
      expect(result.getFullYear()).toBe(middleDay.getFullYear());
      expect(result.getMonth()).toBe(middleDay.getMonth());
    });
  });

  describe('month event drag behavior', () => {
    it('should render month events with drag disabled', () => {
      // Arrange
      const scheduleEvent = createTaskScheduleEvent('task-1', '2026-01-15');
      fixture.componentRef.setInput('daysToShow', ['2026-01-15']);
      mockScheduleService.getEventsForDay.and.returnValue([scheduleEvent]);

      // Act
      fixture.detectChanges();

      // Assert
      const eventDebugEl = fixture.debugElement.query(
        By.directive(ScheduleEventStubComponent),
      );
      const scheduleEventCmp =
        eventDebugEl.componentInstance as ScheduleEventStubComponent;
      expect(scheduleEventCmp.event).toBe(scheduleEvent);
      expect(scheduleEventCmp.isMonthView).toBe(true);
      expect(scheduleEventCmp.cdkDragDisabled).toBe(true);
    });

    it('should show how many events are hidden by the compact mobile layout', () => {
      const events = [
        createTaskScheduleEvent('task-1', '2026-01-15'),
        createTaskScheduleEvent('task-2', '2026-01-15'),
        createTaskScheduleEvent('task-3', '2026-01-15'),
      ];
      fixture.componentRef.setInput('daysToShow', ['2026-01-15']);
      mockScheduleService.getEventsForDay.and.returnValue(events);

      fixture.detectChanges();

      const moreEvents = fixture.nativeElement.querySelector('.month-more-events');
      expect(moreEvents).not.toBeNull();
      const visibleCount = moreEvents.querySelector('.month-more-events-count');
      const accessibleCount = moreEvents.querySelector('.cdk-visually-hidden');
      expect(moreEvents.getAttribute('aria-label')).toBeNull();
      expect(visibleCount.textContent.trim()).toBe('+2');
      expect(visibleCount.getAttribute('aria-hidden')).toBe('true');
      expect(accessibleCount.textContent.trim()).toBe('2 more events');
    });

    it('should announce one hidden event with singular grammar', () => {
      fixture.componentRef.setInput('daysToShow', ['2026-01-15']);
      mockScheduleService.getEventsForDay.and.returnValue([
        createTaskScheduleEvent('task-1', '2026-01-15'),
        createTaskScheduleEvent('task-2', '2026-01-15'),
      ]);

      fixture.detectChanges();

      const moreEvents = fixture.nativeElement.querySelector('.month-more-events');
      expect(
        moreEvents.querySelector('.month-more-events-count').textContent.trim(),
      ).toBe('+1');
      expect(moreEvents.querySelector('.cdk-visually-hidden').textContent.trim()).toBe(
        '1 more event',
      );
    });

    it('should use the current language plural category for hidden events', async () => {
      const translateService = TestBed.inject(TranslateService);
      translateService.setTranslation('pl', {
        F: {
          SCHEDULE: {
            MORE_EVENTS: {
              FEW: 'Jeszcze {{count}} wydarzenia',
              OTHER: 'Jeszcze {{count}} wydarzeń',
            },
          },
        },
      });
      await firstValueFrom(translateService.use('pl'));
      fixture.componentRef.setInput('daysToShow', ['2026-01-15']);
      mockScheduleService.getEventsForDay.and.returnValue([
        createTaskScheduleEvent('task-1', '2026-01-15'),
        createTaskScheduleEvent('task-2', '2026-01-15'),
        createTaskScheduleEvent('task-3', '2026-01-15'),
      ]);

      fixture.detectChanges();

      const accessibleCount = fixture.nativeElement.querySelector(
        '.month-more-events .cdk-visually-hidden',
      );
      expect(accessibleCount.textContent.trim()).toBe('Jeszcze 2 wydarzenia');
    });

    it('should make the hidden-event count visible at the mobile breakpoint', () => {
      const findMobileVisibilityRule = (
        rules: CSSRuleList,
        isInsideMobileQuery = false,
      ): CSSStyleRule | undefined => {
        for (const rule of Array.from(rules)) {
          if (rule instanceof CSSMediaRule) {
            const isMobileQuery =
              isInsideMobileQuery || rule.conditionText.includes('max-width: 599px');
            const match = findMobileVisibilityRule(rule.cssRules, isMobileQuery);
            if (match) {
              return match;
            }
          } else if (
            isInsideMobileQuery &&
            rule instanceof CSSStyleRule &&
            rule.selectorText.includes('.month-more-events') &&
            rule.style.display === 'block'
          ) {
            return rule;
          }
        }
        return undefined;
      };

      const visibilityRule = Array.from(document.styleSheets)
        .map((styleSheet) => findMobileVisibilityRule(styleSheet.cssRules))
        .find((rule) => rule !== undefined);

      expect(visibilityRule).toBeDefined();
    });

    it('should not show a hidden-event count when every event fits', () => {
      fixture.componentRef.setInput('daysToShow', ['2026-01-15']);
      mockScheduleService.getEventsForDay.and.returnValue([
        createTaskScheduleEvent('task-1', '2026-01-15'),
      ]);

      fixture.detectChanges();

      expect(fixture.nativeElement.querySelector('.month-more-events')).toBeNull();
    });
  });

  describe('opening a day', () => {
    const TODAY = '2026-01-15';
    let openedDays: string[];

    beforeEach(() => {
      openedDays = [];
      component.openDay.subscribe((day) => openedDays.push(day));
      fixture.componentRef.setInput('daysToShow', [
        '2026-01-14',
        '2026-01-15',
        '2026-01-16',
      ]);
      fixture.componentRef.setInput('todayDateStr', TODAY);
    });

    const getInDay = (day: string, selector: string): HTMLElement | null =>
      fixture.nativeElement.querySelector(`[data-day="${day}"] ${selector}`);

    const setTwoEventsPerDay = (): void => {
      mockScheduleService.getEventsForDay.and.callFake((day) => [
        createTaskScheduleEvent(`${day}-1`, day),
        createTaskScheduleEvent(`${day}-2`, day),
      ]);
    };

    it('should open today and later days from the day number', () => {
      fixture.detectChanges();

      getInDay('2026-01-15', 'button.month-day-open')!.click();
      getInDay('2026-01-16', 'button.month-day-open')!.click();

      expect(openedDays).toEqual(['2026-01-15', '2026-01-16']);
    });

    it('should name the day button with its full date in the text locale', () => {
      registerLocaleData(localeDe, 'de');
      fixture.detectChanges();

      const label = getInDay('2026-01-16', 'button.month-day-open')!.getAttribute(
        'aria-label',
      );

      expect(label).toBe('Freitag, 16. Januar 2026');
    });

    it('should open the day from the hidden-event count', () => {
      setTwoEventsPerDay();
      fixture.detectChanges();

      getInDay('2026-01-16', 'button.month-more-events')!.click();

      expect(openedDays).toEqual(['2026-01-16']);
    });

    it('should not open past days, which the day view cannot show', () => {
      setTwoEventsPerDay();
      fixture.detectChanges();

      const isDisabled = (day: string, selector: string): boolean =>
        (getInDay(day, selector) as HTMLButtonElement).disabled;
      expect(isDisabled('2026-01-14', '.month-day-open')).toBe(true);
      expect(isDisabled('2026-01-14', '.month-more-events')).toBe(true);
      expect(isDisabled('2026-01-15', '.month-day-open')).toBe(false);
      expect(isDisabled('2026-01-15', '.month-more-events')).toBe(false);
    });

    it('should not open the day when an event is clicked', () => {
      setTwoEventsPerDay();
      fixture.detectChanges();

      getInDay('2026-01-16', 'schedule-event')!.click();

      expect(openedDays).toEqual([]);
    });
  });

  describe('week-count custom property', () => {
    // `--nr-of-weeks` was only ever declared as a static 6 on `schedule`, so
    // `grid-template-rows` always repeated six rows. At 5 weeks that rendered a
    // sixth, empty row and sized every row 1/6 instead of 1/5 (#9584).
    it('should expose the rendered week count on the host', () => {
      const host = fixture.nativeElement as HTMLElement;

      fixture.componentRef.setInput('weeksToShow', 5);
      fixture.detectChanges();

      expect(host.style.getPropertyValue('--nr-of-weeks')).toBe('5');
    });

    it('should give the grid one row per rendered week', () => {
      const host = fixture.nativeElement as HTMLElement;
      const grid = host.querySelector('.month-grid-container') as HTMLElement;

      fixture.componentRef.setInput('weeksToShow', 5);
      fixture.detectChanges();

      // `auto` for the weekday headers, then one row per week.
      const rows = getComputedStyle(grid).gridTemplateRows.split(' ').length;
      expect(rows).toBe(6);
    });

    it('should track the week count when it changes', () => {
      const host = fixture.nativeElement as HTMLElement;

      fixture.componentRef.setInput('weeksToShow', 3);
      fixture.detectChanges();
      expect(host.style.getPropertyValue('--nr-of-weeks')).toBe('3');

      fixture.componentRef.setInput('weeksToShow', 6);
      fixture.detectChanges();
      expect(host.style.getPropertyValue('--nr-of-weeks')).toBe('6');
    });
  });

  describe('getDayClass', () => {
    it('should pass referenceMonth to service.getDayClass', () => {
      // Arrange
      const days = ['2026-01-15', '2026-01-16', '2026-01-17'];
      fixture.componentRef.setInput('daysToShow', days);
      fixture.detectChanges();
      mockScheduleService.getDayClass.calls.reset();

      const testDay = '2026-01-15';

      // Act
      component.getDayClass(testDay);

      // Assert
      expect(mockScheduleService.getDayClass).toHaveBeenCalled();
      const args = mockScheduleService.getDayClass.calls.mostRecent().args;
      expect(args[0]).toBe(testDay);
      expect(args[1]).toBeInstanceOf(Date);
      // Reference month should be the middle day
      const referenceMonth = args[1] as Date;
      expect(referenceMonth.getFullYear()).toBe(2026);
      expect(referenceMonth.getMonth()).toBe(0); // January
    });

    it('should return the class string from service', () => {
      // Arrange
      mockScheduleService.getDayClass.and.returnValue('test-class');
      const days = ['2026-01-15'];
      fixture.componentRef.setInput('daysToShow', days);
      fixture.detectChanges();

      // Act
      const result = component.getDayClass('2026-01-15');

      // Assert
      expect(result).toBe('test-class');
    });

    it('should handle "other-month" class for padding days', () => {
      // Arrange
      mockScheduleService.getDayClass.and.callFake((day: string, ref?: Date) => {
        const dayDate = parseDbDateStr(day);
        if (ref && dayDate.getMonth() !== ref.getMonth()) {
          return 'other-month';
        }
        return '';
      });

      const days = [
        '2025-12-31', // Previous month
        '2026-01-01', // Current month
        '2026-02-01', // Next month
      ];
      fixture.componentRef.setInput('daysToShow', days);
      fixture.detectChanges();

      // Act
      const prevMonthClass = component.getDayClass('2025-12-31');
      const currentMonthClass = component.getDayClass('2026-01-01');
      const nextMonthClass = component.getDayClass('2026-02-01');

      // Assert
      expect(prevMonthClass).toBe('other-month');
      expect(currentMonthClass).toBe('');
      expect(nextMonthClass).toBe('other-month');
    });
  });

  describe('getWeekIndex', () => {
    it('should return 0 for first week (days 0-6)', () => {
      expect(component.getWeekIndex(0)).toBe(0);
      expect(component.getWeekIndex(3)).toBe(0);
      expect(component.getWeekIndex(6)).toBe(0);
    });

    it('should return 1 for second week (days 7-13)', () => {
      expect(component.getWeekIndex(7)).toBe(1);
      expect(component.getWeekIndex(10)).toBe(1);
      expect(component.getWeekIndex(13)).toBe(1);
    });

    it('should return correct week index for later weeks', () => {
      expect(component.getWeekIndex(14)).toBe(2);
      expect(component.getWeekIndex(21)).toBe(3);
      expect(component.getWeekIndex(28)).toBe(4);
      expect(component.getWeekIndex(35)).toBe(5);
    });
  });

  describe('getDayIndex', () => {
    it('should return 0-6 for days within a week', () => {
      expect(component.getDayIndex(0)).toBe(0);
      expect(component.getDayIndex(1)).toBe(1);
      expect(component.getDayIndex(6)).toBe(6);
      expect(component.getDayIndex(7)).toBe(0);
      expect(component.getDayIndex(13)).toBe(6);
      expect(component.getDayIndex(14)).toBe(0);
    });
  });

  describe('weekdayHeaders computed', () => {
    it('should generate 7 weekday headers', () => {
      // Arrange
      fixture.componentRef.setInput('firstDayOfWeek', 0); // Sunday
      fixture.detectChanges();

      // Act
      const headers = component.weekdayHeaders();

      // Assert
      expect(headers.length).toBe(7);
    });

    it('should start with Sunday when firstDayOfWeek is 0', () => {
      // Arrange
      fixture.componentRef.setInput('firstDayOfWeek', 0);
      fixture.detectChanges();

      // Act
      const headers = component.weekdayHeaders();

      // Assert
      // Sunday should be first
      expect(headers[0]).toBe('So');
    });

    it('should start with Monday when firstDayOfWeek is 1', () => {
      // Arrange
      fixture.componentRef.setInput('firstDayOfWeek', 1);
      fixture.detectChanges();

      // Act
      const headers = component.weekdayHeaders();

      // Assert
      // Monday should be first
      expect(headers[0]).toBe('Mo');
    });

    it('should cycle correctly for all days of week', () => {
      // Arrange
      fixture.componentRef.setInput('firstDayOfWeek', 0); // Sunday
      fixture.detectChanges();

      // Act
      const headers = component.weekdayHeaders();

      // Assert
      expect(headers.length).toBe(7);
      // Should have all unique days
      const uniqueHeaders = new Set(headers);
      expect(uniqueHeaders.size).toBe(7);
    });
  });

  describe('Service method delegation', () => {
    it('should delegate getEventsForDay to service', () => {
      // Arrange
      const testEvents = [{ id: 'event1' }] as any;
      mockScheduleService.getEventsForDay.and.returnValue(testEvents);
      const testDay = '2026-01-15';
      fixture.componentRef.setInput('events', []);
      fixture.detectChanges();

      // Act
      const result = component.getEventsForDay(testDay);

      // Assert
      expect(mockScheduleService.getEventsForDay).toHaveBeenCalledWith(testDay, []);
      expect(result).toEqual(testEvents);
    });

    it('should delegate getEventDayStr to service', () => {
      // Arrange
      const testEvent = { id: 'event1' } as any;
      mockScheduleService.getEventDayStr.and.returnValue('2026-01-15');

      // Act
      const result = component.getEventDayStr(testEvent);

      // Assert
      expect(mockScheduleService.getEventDayStr).toHaveBeenCalledWith(testEvent);
      expect(result).toBe('2026-01-15');
    });
  });

  describe('Input handling', () => {
    it('should accept events input', () => {
      // Arrange
      const testEvents = [{ id: 'event1' }] as any;

      // Act
      fixture.componentRef.setInput('events', testEvents);
      fixture.detectChanges();

      // Assert
      expect(component.events()).toEqual(testEvents);
    });

    it('should accept daysToShow input', () => {
      // Arrange
      const testDays = ['2026-01-01', '2026-01-02', '2026-01-03'];

      // Act
      fixture.componentRef.setInput('daysToShow', testDays);
      fixture.detectChanges();

      // Assert
      expect(component.daysToShow()).toEqual(testDays);
    });

    it('should accept weeksToShow input', () => {
      // Arrange
      const testWeeks = 5;

      // Act
      fixture.componentRef.setInput('weeksToShow', testWeeks);
      fixture.detectChanges();

      // Assert
      expect(component.weeksToShow()).toBe(testWeeks);
    });

    it('should accept firstDayOfWeek input', () => {
      // Arrange
      const testFirstDay = 1; // Monday

      // Act
      fixture.componentRef.setInput('firstDayOfWeek', testFirstDay);
      fixture.detectChanges();

      // Assert
      expect(component.firstDayOfWeek()).toBe(testFirstDay);
    });

    it('should default weeksToShow to 6', () => {
      // Act & Assert
      expect(component.weeksToShow()).toBe(6);
    });

    it('should default firstDayOfWeek to 1', () => {
      // Act & Assert
      expect(component.firstDayOfWeek()).toBe(1);
    });
  });
});

/**
 * SPAP-26: the month grid previously formatted up to 42 day-number cells with a
 * per-cell impure `localeDate` pipe on every change-detection cycle. It now uses
 * a single `dayNumberByDay` computed keyed on (daysToShow + currentLocale), so
 * no date formatting runs during CD. These tests verify that computed builder in
 * isolation: correct labels + recompute-only-when-days/locale-change. This is the
 * "isolated computed" verification of the 42->0 win (documented in the report).
 */
describe('ScheduleMonthComponent dayNumberByDay (SPAP-26)', () => {
  const localeSig = signal<string>('en-US');

  beforeAll(() => {
    // DatePipe/formatDate needs locale data registered for non-default locales.
    registerLocaleData(localeDe, 'de-DE');
  });

  beforeEach(async () => {
    localeSig.set('en-US');
    const scheduleServiceStub = jasmine.createSpyObj('ScheduleService', [
      'getDayClass',
      'getEventsForDay',
      'getEventDayStr',
    ]);

    await TestBed.configureTestingModule({
      imports: [ScheduleMonthComponent],
      providers: [
        provideTranslateService(),
        { provide: ScheduleService, useValue: scheduleServiceStub },
        {
          provide: DateTimeFormatService,
          useValue: {
            currentLocale: localeSig,
            isoTextLocale: () => null,
            textLocale: localeSig,
          },
        },
      ],
    })
      .overrideComponent(ScheduleMonthComponent, {
        remove: { imports: [ScheduleEventComponent] },
        add: { imports: [ScheduleEventStubComponent] },
      })
      .compileComponents();
  });

  const create = (): {
    comp: ScheduleMonthComponent;
    setDays: (days: string[]) => void;
  } => {
    const fixture = TestBed.createComponent(ScheduleMonthComponent);
    return {
      comp: fixture.componentInstance,
      setDays: (days: string[]) => fixture.componentRef.setInput('daysToShow', days),
    };
  };

  it('produces the correct day-of-month label for each visible day', () => {
    const { comp, setDays } = create();
    setDays(['2024-01-05', '2024-01-06', '2024-02-28']);

    const map = comp.dayNumberByDay();
    expect(map['2024-01-05']).toBe('5');
    expect(map['2024-01-06']).toBe('6');
    expect(map['2024-02-28']).toBe('28');
  });

  it('memoizes: re-reading without a dependency change does not recompute', () => {
    const { comp, setDays } = create();
    setDays(['2024-01-05']);

    const first = comp.dayNumberByDay();
    const second = comp.dayNumberByDay();
    expect(second).toBe(first); // same object reference => not recomputed
  });

  it('recomputes when the days input changes', () => {
    const { comp, setDays } = create();
    setDays(['2024-01-05']);
    const first = comp.dayNumberByDay();

    setDays(['2024-01-05', '2024-01-06']);
    const second = comp.dayNumberByDay();

    expect(second).not.toBe(first);
    expect(second['2024-01-06']).toBe('6');
  });

  it('recomputes when the locale changes (reactivity preserved)', () => {
    const { comp, setDays } = create();
    setDays(['2024-01-05']);
    const first = comp.dayNumberByDay();

    localeSig.set('de-DE');
    const second = comp.dayNumberByDay();

    expect(second).not.toBe(first); // locale dependency changed => recomputed
    expect(second['2024-01-05']).toBe('5');
  });
});

@Component({
  selector: 'schedule-event',
  standalone: true,
  template: '',
})
class ScheduleEventStubComponent {
  @Input() event?: ScheduleEvent;
  @Input() isMonthView?: boolean;
  @Input() cdkDragDisabled?: boolean;
}

const createTaskScheduleEvent = (id: string, plannedForDay: string): ScheduleEvent => ({
  id,
  type: SVEType.TaskPlannedForDay,
  style: '',
  startHours: 10,
  timeLeftInHours: 1,
  data: {
    id,
  } as ScheduleEvent['data'],
  plannedForDay,
});

describe('ScheduleMonthComponent deadline badges', () => {
  let component: ScheduleMonthComponent;
  let fixture: ComponentFixture<ScheduleMonthComponent>;
  let mockScheduleService: jasmine.SpyObj<ScheduleService>;
  let mockDateTimeFormatService: jasmine.SpyObj<DateTimeFormatService>;

  beforeEach(async () => {
    mockScheduleService = jasmine.createSpyObj('ScheduleService', [
      'getDayClass',
      'getEventsForDay',
      'getEventDayStr',
    ]);
    mockScheduleService.getDayClass.and.returnValue('');
    mockScheduleService.getEventsForDay.and.returnValue([]);
    mockScheduleService.getEventDayStr.and.returnValue(null);

    mockDateTimeFormatService = jasmine.createSpyObj('DateTimeFormatService', ['-'], {
      currentLocale: () => 'sv',
      isoTextLocale: () => 'de',
      textLocale: () => 'de',
    });

    await TestBed.configureTestingModule({
      imports: [ScheduleMonthComponent],
      providers: [
        provideTranslateService(),
        { provide: ScheduleService, useValue: mockScheduleService },
        { provide: DateTimeFormatService, useValue: mockDateTimeFormatService },
      ],
    }).compileComponents();

    const translateService = TestBed.inject(TranslateService);
    translateService.setTranslation('en', {
      F: {
        SCHEDULE: {
          DEADLINE_TASKS_TOOLTIP_ONE: '{{count}} deadline: {{titles}}',
          DEADLINE_TASKS_TOOLTIP: '{{count}} deadlines: {{titles}}',
        },
      },
    });
    translateService.use('en');

    fixture = TestBed.createComponent(ScheduleMonthComponent);
    component = fixture.componentInstance;
  });

  it('should compute the count and tooltip for a day with deadlines', () => {
    const deadlineTasks: TaskCopy[] = [
      { ...DEFAULT_TASK, id: 'task-1', projectId: 'project-1', title: 'Deadline 1' },
      { ...DEFAULT_TASK, id: 'task-2', projectId: 'project-1', title: 'Deadline 2' },
    ];
    fixture.componentRef.setInput('daysToShow', ['2026-01-15']);
    fixture.componentRef.setInput('deadlineTasksByDay', {
      ['2026-01-15']: deadlineTasks,
    });

    expect(component.deadlineBadgesByDay()['2026-01-15']).toEqual({
      count: 2,
      tooltip: '2 deadlines: Deadline 1, Deadline 2',
    });
  });

  it('should render an icon and subscript count instead of deadline cards', () => {
    fixture.componentRef.setInput('daysToShow', ['2026-01-15']);
    fixture.componentRef.setInput('deadlineTasksByDay', {
      ['2026-01-15']: [
        { ...DEFAULT_TASK, id: 'task-1', projectId: 'project-1', title: 'Deadline 1' },
        { ...DEFAULT_TASK, id: 'task-2', projectId: 'project-1', title: 'Deadline 2' },
      ],
    });

    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.deadline-icon')).toBeTruthy();
    expect(
      fixture.nativeElement.querySelector('.deadline-count')?.textContent.trim(),
    ).toBe('2');
    expect(fixture.nativeElement.querySelector('planner-deadline-task')).toBeNull();
  });

  it('should not create a badge when deadlineTasksByDay is null', () => {
    fixture.componentRef.setInput('daysToShow', ['2026-01-15']);
    fixture.componentRef.setInput('deadlineTasksByDay', null);

    fixture.detectChanges();

    expect(component.deadlineBadgesByDay()).toEqual({});
    expect(fixture.nativeElement.querySelector('.deadline-badge')).toBeNull();
  });
});
