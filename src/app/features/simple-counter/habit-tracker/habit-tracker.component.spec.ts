import { ComponentFixture, TestBed, fakeAsync, tick } from '@angular/core/testing';
import { signal, WritableSignal } from '@angular/core';
import { registerLocaleData } from '@angular/common';
import localeSv from '@angular/common/locales/sv';
import { HabitTrackerComponent } from './habit-tracker.component';
import { SimpleCounterService } from '../simple-counter.service';
import { DateService } from '../../../core/date/date.service';
import { provideNativeDateAdapter } from '@angular/material/core';
import { MatDialog, MatDialogRef } from '@angular/material/dialog';
import { DateTimeFormatService } from 'src/app/core/date-time-format/date-time-format.service';
import { SimpleCounter, SimpleCounterType } from '../simple-counter.model';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import { provideTranslateService, TranslateService } from '@ngx-translate/core';
import { EMPTY_SIMPLE_COUNTER } from '../simple-counter.const';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { Subject } from 'rxjs';

describe('HabitTrackerComponent', () => {
  let component: HabitTrackerComponent;
  let fixture: ComponentFixture<HabitTrackerComponent>;
  let simpleCounterService: jasmine.SpyObj<SimpleCounterService>;
  let matDialog: jasmine.SpyObj<MatDialog>;
  let afterClosed$: Subject<void>;
  let logicalToday: Date;
  let todayDateStr: WritableSignal<string>;

  const mockCounter: SimpleCounter = {
    ...EMPTY_SIMPLE_COUNTER,
    id: 'c1',
    title: 'Test Counter',
    isEnabled: true,
    type: SimpleCounterType.ClickCounter,
    isTrackStreaks: true,
    streakMode: 'specific-days',
    // eslint-disable-next-line @typescript-eslint/naming-convention
    streakWeekDays: { '1': true }, // Monday enabled
    countOnDay: {},
  };

  beforeEach(async () => {
    registerLocaleData(localeSv, 'sv');
    simpleCounterService = jasmine.createSpyObj('SimpleCounterService', [
      'setCounterForDate',
      'updateOrder',
      'updateSimpleCounter',
      'deleteSimpleCounter',
    ]);
    afterClosed$ = new Subject();
    matDialog = jasmine.createSpyObj('MatDialog', ['open']);
    matDialog.open.and.returnValue({
      afterClosed: () => afterClosed$,
    } as unknown as MatDialogRef<unknown>);
    logicalToday = new Date('2026-05-18T10:00:00');
    todayDateStr = signal(getDbDateStr(logicalToday));

    await TestBed.configureTestingModule({
      imports: [HabitTrackerComponent, NoopAnimationsModule],
      providers: [
        provideTranslateService(),
        provideNativeDateAdapter(),
        { provide: SimpleCounterService, useValue: simpleCounterService },
        { provide: MatDialog, useValue: matDialog },
        {
          provide: DateService,
          useValue: {
            todayStr: (date?: Date | number) => getDbDateStr(date ?? logicalToday),
            getLogicalTodayDate: () => new Date(logicalToday),
          },
        },
        { provide: GlobalTrackingIntervalService, useValue: { todayDateStr } },
        {
          provide: DateTimeFormatService,
          useValue: {
            currentLocale: () => 'sv',
            isoTextLocale: () => 'en-US',
            // Mirrors the real service: isoTextLocale() ?? currentLocale().
            textLocale: () => 'en-US',
          },
        },
      ],
    }).compileComponents();

    fixture = TestBed.createComponent(HabitTrackerComponent);
    component = fixture.componentInstance;
    fixture.componentRef.setInput('simpleCounters', [mockCounter]);
    fixture.detectChanges();
  });

  describe('History', () => {
    const show = (changes: Partial<SimpleCounter>): HTMLElement => {
      fixture.componentRef.setInput('simpleCounters', [{ ...mockCounter, ...changes }]);
      fixture.detectChanges();
      const host = fixture.nativeElement as HTMLElement;
      host.querySelectorAll<HTMLButtonElement>('[role=radio]')[1].click();
      fixture.detectChanges();
      return host;
    };

    it('keeps the shared legend and grid positions stable during inspection', () => {
      const host = show({});
      fixture.componentRef.setInput('simpleCounters', [
        mockCounter,
        { ...mockCounter, id: 'c2', title: 'Second habit' },
      ]);
      fixture.detectChanges();

      expect(host.querySelectorAll('heatmap')).toHaveSize(2);
      expect(host.querySelectorAll('heatmap-legend')).toHaveSize(1);
      expect(host.querySelector('.navigation-bar heatmap-legend')).not.toBeNull();
      expect(host.querySelector('heatmap heatmap-legend')).toBeNull();

      const [first, second] = host.querySelectorAll<HTMLElement>('heatmap');
      const secondGrid = second.querySelector('.heatmap-grid')!;
      const initialTop = secondGrid.getBoundingClientRect().top;
      const firstDay = first.querySelector<HTMLElement>('.day[tabindex="0"]')!;
      firstDay.focus({ preventScroll: true });
      fixture.detectChanges();
      expect(first.querySelector('.day-detail')?.textContent?.trim()).toBeTruthy();
      expect(secondGrid.getBoundingClientRect().top).toBe(initialTop);
      expect(host.querySelectorAll('heatmap-legend')).toHaveSize(1);

      second
        .querySelector<HTMLElement>('.day[tabindex="0"]')!
        .focus({ preventScroll: true });
      fixture.detectChanges();
      expect(first.querySelector('.day-detail')?.textContent?.trim()).toBe('');
      expect(secondGrid.getBoundingClientRect().top).toBe(initialTop);

      host.querySelector<HTMLButtonElement>('[role=radio]')!.click();
      fixture.detectChanges();
      expect(host.querySelector('heatmap-legend')).toBeNull();
    });

    it('keeps the selected week and allows read-only inspection by keyboard and touch', () => {
      const host = fixture.nativeElement as HTMLElement;
      expect(host.querySelector('heatmap')).toBeNull();
      component.prevWeek();
      show({
        type: SimpleCounterType.StopWatch,
        streakMinValue: 60000,
        countOnDay: { ['2026-05-18']: 30000 },
      });
      expect(host.querySelector('.habit-grid')).toBeNull();
      const cells = host.querySelectorAll<HTMLElement>('heatmap .day');
      const today = cells[cells.length - 1];
      expect(today.getAttribute('aria-label')).toContain('30s');
      expect(today.tabIndex).toBe(0);
      today.focus();
      today.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
      fixture.detectChanges();
      expect(document.activeElement).toBe(cells[cells.length - 8]);
      today.dispatchEvent(new Event('pointerup'));
      fixture.detectChanges();
      expect(host.querySelector('.day-detail')?.textContent).toContain('30s');
      expect(simpleCounterService.setCounterForDate).not.toHaveBeenCalled();
      host.querySelector<HTMLButtonElement>('[role=radio]')!.click();
      fixture.detectChanges();
      expect(component.dayOffset()).toBe(-7);
      expect(host.querySelector('.habit-grid')).not.toBeNull();
    });

    it('scrolls to the latest day without overflowing a narrow phone', fakeAsync(() => {
      const translate = TestBed.inject(TranslateService);
      translate.setTranslation('en', {
        F: { SIMPLE_COUNTER: { HABIT_TRACKER: { WEEKLY: 'Weekly' } } },
        MH: { HISTORY: 'History', HABITS: 'Habits' },
        HEATMAP: { LEGEND_LESS: 'Less', LEGEND_MORE: 'More' },
      });
      translate.use('en');
      const host = show({});
      host.style.width = '320px';
      tick();
      const viewport = host.querySelector<HTMLElement>('.scrollable-content')!;
      const cells = host.querySelectorAll<HTMLElement>('heatmap .day');
      const today = cells[cells.length - 1].getBoundingClientRect();
      const bounds = viewport.getBoundingClientRect();
      expect(viewport.scrollWidth).toBeGreaterThan(viewport.clientWidth);
      expect(today.left).toBeGreaterThanOrEqual(bounds.left);
      expect(today.right).toBeLessThanOrEqual(bounds.right + 1);
      expect(host.scrollWidth).toBeLessThanOrEqual(320);
    }));

    it('starts in November for an October date and aligns the first partial week', () => {
      logicalToday = new Date(2024, 9, 31);
      todayDateStr.set(getDbDateStr(logicalToday));
      show({});
      const data = component.histories()[0].data;
      const days = data.weeks.flatMap((week) => week.days);
      expect(days.slice(0, 3)).toEqual([null, null, null]);
      expect(days[3]?.dateStr).toBe('2023-11-01');
      expect(days.at(-1)?.dateStr).toBe('2024-10-31');
      expect(days.filter(Boolean)).toHaveSize(366);
      expect(data.monthLabels.filter(Boolean)).toEqual([
        'Nov',
        'Dec',
        'Jan',
        'Feb',
        'Mar',
        'Apr',
        'May',
        'Jun',
        'Jul',
        'Aug',
        'Sep',
        'Oct',
      ]);
    });

    it('shows a date and value immediately on hover and clears it on exit', () => {
      const host = show({ countOnDay: { ['2026-05-18']: 7 } });
      const cell = host.querySelector<HTMLElement>('.day[tabindex="0"]')!;
      expect(cell.title).toBe('');
      cell.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
      fixture.detectChanges();
      expect(host.querySelector('.day-tooltip')?.textContent?.trim()).toBe(
        cell.getAttribute('aria-label') ?? '',
      );
      expect(cell.getAttribute('aria-label')).toContain(' · 7');
      host.querySelector('.weeks')!.dispatchEvent(new MouseEvent('mouseleave'));
      fixture.detectChanges();
      expect(host.querySelector('.day-tooltip')).toBeNull();
    });

    it('scales to the highest scheduled-day value even below the goal', () => {
      show({ streakMinValue: 8, countOnDay: { ['2026-05-11']: 2, ['2026-05-18']: 4 } });
      const days = component.histories()[0].data.weeks.flatMap((week) => week.days);
      expect(days.at(-15)).toEqual(
        jasmine.objectContaining({ level: 0, unscheduled: false }),
      );
      expect(days.at(-8)?.level).toBe(2);
      expect(days.at(-2)).toEqual(jasmine.objectContaining({ unscheduled: true }));
      expect(days.at(-1)?.level).toBe(4);
    });

    it('distinguishes click counts above the goal using scheduled-day activity', () => {
      const host = show({
        streakMinValue: 1,
        countOnDay: {
          ['2026-05-04']: 1,
          ['2026-05-11']: 10,
          ['2026-05-17']: 1000,
          ['2026-05-18']: 20,
        },
      });
      const cells = host.querySelectorAll<HTMLElement>('heatmap .day');
      expect(cells[cells.length - 15].classList).toContain('level-1');
      expect(cells[cells.length - 8].classList).toContain('level-2');
      expect(cells[cells.length - 2].classList).toContain('unscheduled');
      expect(cells[cells.length - 1].classList).toContain('level-4');
    });

    it('distinguishes missed countdown goals from rest days and updates goal details', () => {
      const translate = TestBed.inject(TranslateService);
      translate.setTranslation('en', {
        HEATMAP: {
          GOAL_IN_PROGRESS: 'In progress',
          GOAL_NOT_REACHED: 'Goal not reached',
          GOAL_REACHED: 'Goal reached',
          NOT_SCHEDULED: 'Not scheduled',
        },
      });
      translate.use('en');
      const counter = {
        ...mockCounter,
        type: SimpleCounterType.RepeatedCountdownReminder,
        streakMinValue: 4,
        countOnDay: {
          ['2026-04-27']: 5,
          ['2026-05-11']: 2,
          ['2026-05-17']: 1,
          ['2026-05-18']: 3,
        },
      };
      const host = show(counter);
      const cells = host.querySelectorAll<HTMLElement>('heatmap .day');
      const beforeStart = cells[cells.length - 29];
      const reached = cells[cells.length - 22];
      const missed = cells[cells.length - 15];
      const partial = cells[cells.length - 8];
      const unscheduled = cells[cells.length - 2];
      const today = cells[cells.length - 1];

      expect(beforeStart.getAttribute('aria-label')).not.toContain(' / ');
      expect(reached.getAttribute('aria-label')).toContain('5 / 4 · Goal reached');
      expect(missed.classList).toContain('level-0');
      expect(missed.getAttribute('aria-label')).toContain('0 / 4 · Goal not reached');
      expect(partial.getAttribute('aria-label')).toContain('2 / 4 · Goal not reached');
      expect(unscheduled.classList).toContain('unscheduled');
      expect(unscheduled.getAttribute('aria-label')).toContain('1 · Not scheduled');
      expect(today.getAttribute('aria-label')).toContain('3 / 4 · In progress');

      today.dispatchEvent(new PointerEvent('pointerenter', { pointerType: 'mouse' }));
      fixture.detectChanges();
      expect(host.querySelector('.day-tooltip')?.textContent).toContain(
        '3 / 4 · In progress',
      );

      fixture.componentRef.setInput('simpleCounters', [
        { ...counter, countOnDay: { ...counter.countOnDay, ['2026-05-18']: 4 } },
      ]);
      fixture.detectChanges();
      expect(host.querySelector('.day-tooltip')?.textContent).toContain(
        '4 / 4 · Goal reached',
      );
      expect(today.getAttribute('aria-label')).toContain('4 / 4 · Goal reached');
    });

    it('shows click counter and stopwatch goal status', () => {
      const translate = TestBed.inject(TranslateService);
      translate.setTranslation('en', {
        HEATMAP: { GOAL_NOT_REACHED: 'Goal not reached' },
      });
      translate.use('en');
      const click = {
        ...mockCounter,
        streakMinValue: 4,
        countOnDay: { ['2026-05-11']: 2 },
      };
      const stopwatch = {
        ...mockCounter,
        id: 'c2',
        type: SimpleCounterType.StopWatch,
        streakMinValue: 60000,
        countOnDay: { ['2026-05-11']: 30000 },
      };
      const host = show(click);
      fixture.componentRef.setInput('simpleCounters', [click, stopwatch]);
      fixture.detectChanges();

      const heatmaps = host.querySelectorAll('heatmap');
      const clickDays = heatmaps[0].querySelectorAll('.day');
      const stopwatchDays = heatmaps[1].querySelectorAll('.day');
      expect(clickDays[clickDays.length - 8].getAttribute('aria-label')).toContain(
        '2 / 4 · Goal not reached',
      );
      expect(
        stopwatchDays[stopwatchDays.length - 8].getAttribute('aria-label'),
      ).toContain('30s / 1m · Goal not reached');
    });

    it('shows activity for a weekly frequency goal without marking other days missed', () => {
      show({
        streakMode: 'weekly-frequency',
        streakWeeklyFrequency: 3,
        streakMinValue: 2,
        countOnDay: {
          ['2026-05-11']: 2,
          ['2026-05-13']: 2,
          ['2026-05-15']: 2,
          ['2026-05-16']: 1,
        },
      });
      const days = component.histories()[0].data.weeks.flatMap((week) => week.days);
      const completedWeek = days.slice(-8, -1);
      expect(
        completedWeek.map((day) => (day && 'goal' in day ? day.goal?.status : undefined)),
      ).toEqual([
        'reached',
        undefined,
        'reached',
        undefined,
        'reached',
        undefined,
        undefined,
      ]);
      expect(completedWeek[5]?.level).toBe(2);
    });

    it('credits only elapsed clean avoid days starting with the first entry', () => {
      const translate = TestBed.inject(TranslateService);
      translate.setTranslation('en', { HEATMAP: { NOT_SCHEDULED: 'Not scheduled' } });
      translate.use('en');
      const host = show({
        streakDirection: 'avoid',
        streakMode: 'weekly-frequency',
        streakMinValue: 2,
        countOnDay: { ['2026-05-15']: 1, ['2026-05-16']: 2 },
      });
      const recent = component
        .histories()[0]
        .data.weeks.flatMap((week) => week.days)
        .slice(-5);
      expect(recent[0]).toEqual(
        jasmine.objectContaining({ beforeStart: true, unscheduled: false }),
      );
      const cells = host.querySelectorAll('.day');
      const beforeStart = cells[cells.length - 5];
      expect(beforeStart.classList).toContain('unscheduled');
      expect(beforeStart.getAttribute('aria-label')).not.toContain('Not scheduled');
      expect(recent.map((day) => day?.level)).toEqual([0, 4, 0, 4, 0]);
      expect(recent[1]).toEqual(
        jasmine.objectContaining({ goal: { valueLabel: '2', status: 'reached' } }),
      );
      expect(recent[2]).toEqual(
        jasmine.objectContaining({ goal: { valueLabel: '2', status: 'missed' } }),
      );
      expect(recent[4]).toEqual(
        jasmine.objectContaining({ goal: { valueLabel: '2', status: 'pending' } }),
      );
      logicalToday.setDate(19);
      todayDateStr.set(getDbDateStr(logicalToday));
      const updated = component.histories()[0].data.weeks.flatMap((week) => week.days);
      expect(updated.at(-2)?.level).toBe(4);
      expect(updated.at(-2)).toEqual(
        jasmine.objectContaining({ goal: { valueLabel: '2', status: 'reached' } }),
      );
      expect(updated.at(-1)?.dateStr).toBe('2026-05-19');
    });

    it('marks an avoid countdown goal as missed as soon as the daily limit is reached', () => {
      show({
        type: SimpleCounterType.RepeatedCountdownReminder,
        streakDirection: 'avoid',
        streakMinValue: 2,
        countOnDay: { ['2026-05-18']: 2 },
      });
      const today = component.histories()[0].data.weeks.at(-1)?.days.at(-1);
      expect(today).toEqual(
        jasmine.objectContaining({ goal: { valueLabel: '2', status: 'missed' } }),
      );
    });

    it('scales plain counters to the visible maximum and ignores stale goals', () => {
      const host = show({
        isTrackStreaks: false,
        countOnDay: { ['2024-01-01']: 100, ['2026-05-17']: 4, ['2026-05-18']: 8 },
      });
      const days = component.histories()[0].data.weeks.flatMap((week) => week.days);
      expect(days.slice(-2).map((day) => day?.level)).toEqual([2, 4]);
      expect(
        host.querySelector('.day[tabindex="0"]')?.getAttribute('aria-label'),
      ).not.toContain(' / ');
    });
  });

  it('uses the UI language for weekday headers with ISO formatting enabled', () => {
    const element = fixture.nativeElement as HTMLElement;
    const dayNames = Array.from(
      element.querySelectorAll<HTMLElement>('.day-name'),
      (dayName) => dayName.textContent?.trim(),
    );

    expect(dayNames).toHaveSize(7);
    expect(dayNames).toEqual(
      jasmine.arrayWithExactContents(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']),
    );
  });

  it('keeps the navigation controls within a 320px-wide mobile layout', async () => {
    const element = fixture.nativeElement as HTMLElement;
    element.style.width = '320px';
    document.body.appendChild(element);

    try {
      fixture.detectChanges();
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

      const navigationBar = element.querySelector<HTMLElement>('.navigation-bar');

      expect(navigationBar).not.toBeNull();
      const navigationStyles = getComputedStyle(navigationBar!);
      const hostRect = element.getBoundingClientRect();
      const navigationRect = navigationBar!.getBoundingClientRect();

      expect(navigationStyles.flexDirection).toBe('column');
      expect(navigationRect.left).toBeGreaterThanOrEqual(hostRect.left);
      expect(navigationRect.right).toBeLessThanOrEqual(hostRect.right);
      Array.from(navigationBar!.children).forEach((child) => {
        const childRect = child.getBoundingClientRect();
        expect(childRect.left).toBeGreaterThanOrEqual(navigationRect.left);
        expect(childRect.right).toBeLessThanOrEqual(navigationRect.right);
      });
    } finally {
      document.body.removeChild(element);
    }
  });

  it('places the week navigation below the view switch at desktop widths', () => {
    const element = fixture.nativeElement as HTMLElement;
    element.style.width = '800px';
    document.body.appendChild(element);

    try {
      fixture.detectChanges();
      const viewSwitch = element.querySelector<HTMLElement>('.view-switch')!;
      const dateRange = element.querySelector<HTMLElement>('.range-label')!;

      expect(dateRange.getBoundingClientRect().top).toBeGreaterThanOrEqual(
        viewSwitch.getBoundingClientRect().bottom,
      );
    } finally {
      document.body.removeChild(element);
    }
  });

  it('applies full-width sizing at a 500px mobile layout', async () => {
    const mobileLayout = document.createElement('div');
    mobileLayout.style.width = '500px';
    mobileLayout.style.padding = '0 16px';
    mobileLayout.style.boxSizing = 'border-box';

    const element = fixture.nativeElement as HTMLElement;
    element.style.width = '100%';
    mobileLayout.appendChild(element);
    document.body.appendChild(mobileLayout);

    try {
      fixture.detectChanges();
      const tracker = element.querySelector<HTMLElement>('.habit-tracker-container');
      expect(tracker).not.toBeNull();

      // Isolate the container sizing rule from the intrinsic width of its children.
      Array.from(tracker!.children).forEach((child) => {
        (child as HTMLElement).style.display = 'none';
      });
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));

      const hostStyles = getComputedStyle(element);
      const availableWidth =
        element.clientWidth -
        Number.parseFloat(hostStyles.paddingLeft) -
        Number.parseFloat(hostStyles.paddingRight);

      expect(tracker!.getBoundingClientRect().width).toBeCloseTo(availableWidth, 0);
    } finally {
      document.body.removeChild(mobileLayout);
    }
  });

  it('rolls the 7 day window over when the day changes', () => {
    expect(component.days().map((d) => d.str)).toEqual([
      '2026-05-12',
      '2026-05-13',
      '2026-05-14',
      '2026-05-15',
      '2026-05-16',
      '2026-05-17',
      '2026-05-18',
    ]);

    // midnight passes while the app stays open
    logicalToday = new Date('2026-05-19T00:30:00');
    todayDateStr.set(getDbDateStr(logicalToday));

    expect(component.days().map((d) => d.str)).toEqual([
      '2026-05-13',
      '2026-05-14',
      '2026-05-15',
      '2026-05-16',
      '2026-05-17',
      '2026-05-18',
      '2026-05-19',
    ]);
  });

  it('should not open edit dialog on long-press if day is disabled', fakeAsync(() => {
    const disabledDate = '2026-05-19'; // Tuesday (disabled in mockCounter)
    const tuesdayDow = 2;

    component.onPressStart(mockCounter, disabledDate, tuesdayDow);
    tick(800);
    component.onPressEnd();

    expect(matDialog.open).not.toHaveBeenCalled();
  }));

  it('should open edit dialog on long-press if day is enabled', fakeAsync(() => {
    const enabledDate = '2026-05-18'; // Monday (enabled in mockCounter)
    const mondayDow = 1;

    component.onPressStart(mockCounter, enabledDate, mondayDow);
    tick(800);
    component.onPressEnd();

    expect(matDialog.open).toHaveBeenCalled();
  }));

  it('opens one edit dialog when a long press also fires a context menu', fakeAsync(() => {
    const monday = '2026-05-18';
    const mondayDow = 1;
    const press = (): void => {
      component.onPressStart(mockCounter, monday, mondayDow);
      tick(500);
      component.onCellContextMenu(
        new MouseEvent('contextmenu'),
        mockCounter,
        monday,
        mondayDow,
      );
      tick(300);
      component.onPressEnd();
    };

    press();
    expect(matDialog.open).toHaveBeenCalledTimes(1);

    afterClosed$.next();
    press();
    expect(matDialog.open).toHaveBeenCalledTimes(2);
  }));

  describe('onCellClick', () => {
    const mondayDow = 1;
    const monday = '2026-05-18';

    it('toggles a simple completion habit back off when it is already checked (#9970)', () => {
      const checked = { ...mockCounter, countOnDay: { [monday]: 1 } };

      component.onCellClick(checked, monday, mondayDow);

      expect(simpleCounterService.setCounterForDate).toHaveBeenCalledWith(
        'c1',
        monday,
        0,
      );
    });

    it('checks a simple completion habit that is unchecked', () => {
      component.onCellClick(mockCounter, monday, mondayDow);

      expect(simpleCounterService.setCounterForDate).toHaveBeenCalledWith(
        'c1',
        monday,
        1,
      );
    });

    // The shipped "Coffee Counter" default is a plain tally: streaks off, and the
    // settings dialog wipes streakMinValue to undefined whenever they are off.
    it('keeps incrementing a plain tally with streaks off and no goal', () => {
      const tally = {
        ...mockCounter,
        isTrackStreaks: false,
        streakMinValue: undefined,
        countOnDay: { [monday]: 3 },
      };

      component.onCellClick(tally, monday, mondayDow);

      expect(simpleCounterService.setCounterForDate).toHaveBeenCalledWith(
        'c1',
        monday,
        4,
      );
    });

    it('keeps incrementing a goal based habit past its goal', () => {
      const withGoal = {
        ...mockCounter,
        streakMinValue: 3,
        countOnDay: { [monday]: 3 },
      };

      component.onCellClick(withGoal, monday, mondayDow);

      expect(simpleCounterService.setCounterForDate).toHaveBeenCalledWith(
        'c1',
        monday,
        4,
      );
    });
  });

  describe('onCellClick for an avoid habit', () => {
    const mondayDow = 1;
    const today = '2026-05-18';
    const lastMonday = '2026-05-11';
    const avoid: SimpleCounter = { ...mockCounter, streakDirection: 'avoid' };

    it('ignores a tap before the first entry', () => {
      component.onCellClick(
        { ...avoid, countOnDay: { [today]: 0 } },
        lastMonday,
        mondayDow,
      );

      expect(simpleCounterService.setCounterForDate).not.toHaveBeenCalled();
    });

    it('ignores a tap before today when there is no entry yet', () => {
      component.onCellClick(avoid, lastMonday, mondayDow);

      expect(simpleCounterService.setCounterForDate).not.toHaveBeenCalled();
    });

    it('counts a slip from the first entry on', () => {
      component.onCellClick(avoid, today, mondayDow);

      expect(simpleCounterService.setCounterForDate).toHaveBeenCalledWith('c1', today, 1);
    });

    it('counts any day once streaks are off', () => {
      const untracked = { ...avoid, isTrackStreaks: false, countOnDay: { [today]: 0 } };

      component.onCellClick(untracked, lastMonday, mondayDow);

      expect(simpleCounterService.setCounterForDate).toHaveBeenCalledWith(
        'c1',
        lastMonday,
        1,
      );
    });
  });

  it('shows the count for a plain tally instead of a checkmark', () => {
    const monday = '2026-05-18';
    const tally = {
      ...mockCounter,
      isTrackStreaks: false,
      streakMinValue: undefined,
      countOnDay: { [monday]: 3 },
    };

    expect(component.isSimpleCompletion(tally)).toBe(false);
    expect(component.getDisplayValue(tally, monday)).toBe('3');
  });

  it('should prevent default and not open dialog on context menu if day is disabled', () => {
    const event = jasmine.createSpyObj('MouseEvent', ['preventDefault']);
    const disabledDate = '2026-05-19';
    const tuesdayDow = 2;

    component.onCellContextMenu(event, mockCounter, disabledDate, tuesdayDow);

    expect(event.preventDefault).toHaveBeenCalled();
    expect(matDialog.open).not.toHaveBeenCalled();
  });
});
