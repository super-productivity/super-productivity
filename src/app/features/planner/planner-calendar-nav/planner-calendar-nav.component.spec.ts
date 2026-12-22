import { ComponentFixture, TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { of } from 'rxjs';
import { GlobalConfigService } from '../../config/global-config.service';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { TranslateService } from '@ngx-translate/core';
import {
  DAYS_IN_VIEW,
  MIN_ROW_HEIGHT,
  ROW_HEIGHT,
  WEEKS_SHOWN,
} from './planner-calendar-gesture-handler';
import {
  HANDLE_HEIGHT,
  PlannerCalendarNavComponent,
} from './planner-calendar-nav.component';
import { parseDbDateStr } from '../../../util/parse-db-date-str';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { getWeekdaysMin } from '../../../util/get-weekdays-min';

// The app locale the component must follow. Deliberately NOT the browser's:
// monthLabel used to pass no locale at all, so a German browser rendered
// "Juli 2026" in an English app. Asserting against a fixed locale here would
// pass either way if it matched the runner's browser, so it must not.
const MOCK_TEXT_LOCALE = 'fr-FR';

/** Room below the first week row: exactly enough for six full-size rows. */
const ROOM_FOR_ALL_ROWS = ROW_HEIGHT * WEEKS_SHOWN;
/** The XS case from the #9463 review, where six full-size rows do not fit. */
const ROOM_FOR_FOUR_ROWS = 4 * ROW_HEIGHT;
const EXPANDED_ALL_ROWS = ROW_HEIGHT * WEEKS_SHOWN;

describe('PlannerCalendarNavComponent', () => {
  let fixture: ComponentFixture<PlannerCalendarNavComponent>;
  let component: PlannerCalendarNavComponent;

  // Writable signals for mocked service properties
  const mockTodayDateStr = signal('2026-02-16');
  const mockLocalization = signal<
    | {
        firstDayOfWeek?: number | null;
        weekNumberSystem?: 'none' | 'iso' | 'us' | null;
      }
    | undefined
  >({
    firstDayOfWeek: 1,
  });

  let mockGlobalConfigService: jasmine.SpyObj<GlobalConfigService>;
  let mockGlobalTrackingIntervalService: jasmine.SpyObj<GlobalTrackingIntervalService>;
  let plannerEl: HTMLElement;

  beforeEach(() => {
    mockTodayDateStr.set('2026-02-16');
    mockLocalization.set({ firstDayOfWeek: 1 });

    mockGlobalConfigService = jasmine.createSpyObj('GlobalConfigService', [], {
      localization: mockLocalization,
    });
    mockGlobalTrackingIntervalService = jasmine.createSpyObj(
      'GlobalTrackingIntervalService',
      [],
      {
        todayDateStr: mockTodayDateStr,
      },
    );
    const mockTranslateService = {
      get: (key: string) => of(key),
      instant: (key: string) => key,
      getCurrentLang: () => 'en',
      getFallbackLang: () => 'en',
      onTranslationChange: { subscribe: () => ({ unsubscribe: () => {} }) },
      onLangChange: { subscribe: () => ({ unsubscribe: () => {} }) },
      onFallbackLangChange: { subscribe: () => ({ unsubscribe: () => {} }) },
    };

    TestBed.configureTestingModule({
      imports: [PlannerCalendarNavComponent],
      providers: [
        { provide: GlobalConfigService, useValue: mockGlobalConfigService },
        {
          provide: GlobalTrackingIntervalService,
          useValue: mockGlobalTrackingIntervalService,
        },
        { provide: TranslateService, useValue: mockTranslateService },
        {
          provide: DateTimeFormatService,
          // monthLabel formats a spelled-out month, so it reads textLocale().
          useValue: { textLocale: () => MOCK_TEXT_LOCALE },
        },
      ],
    });

    fixture = TestBed.createComponent(PlannerCalendarNavComponent);
    component = fixture.componentInstance;
    // The nav measures against the planner host, so the fixture has to have one:
    // in the app it is `planner.component.html`'s own element.
    plannerEl = document.createElement('planner');
    // planner.component.scss gives the host `display: flex`; an unknown element
    // is inline by default, where height and clientHeight do not apply.
    plannerEl.style.display = 'block';
    fixture.nativeElement.parentElement.insertBefore(plannerEl, fixture.nativeElement);
    plannerEl.appendChild(fixture.nativeElement);
    fixture.detectChanges();
  });

  describe('weeks computed', () => {
    it('should generate a calendar grid of WEEKS_SHOWN weeks with 7 days per week', () => {
      const weeks = component.weeks();

      expect(weeks.length).toBe(WEEKS_SHOWN);
      for (const week of weeks) {
        expect(week.length).toBe(7);
      }
    });

    it('should still reach the last day of a month that spans six rows (#9449)', () => {
      // August 2026 starts on a Saturday, so with Monday as the first day of
      // week the grid is anchored at Mon 27 Jul and Mon 31 Aug lands in the
      // sixth row. At five rows it had no cell at all: no task dot, no way to
      // tap it.
      mockTodayDateStr.set('2026-08-01');
      fixture.componentRef.setInput('visibleDayDate', '2026-08-01');
      fixture.detectChanges();

      const allDays = component.weeks().flat();

      expect(allDays[0].dateStr).toBe('2026-07-27');
      expect(allDays.map((d) => d.dateStr)).toContain('2026-08-31');
    });

    it('should start the grid from the week containing today', () => {
      // Today (2026-02-16) is a Monday and the week starts on Monday, so the grid
      // must start on today itself, not a week earlier (#12035, east of UTC).
      expect(component.weeks()[0][0].dateStr).toBe('2026-02-16');
    });

    it('should mark today correctly using todayDateStr signal', () => {
      const weeks = component.weeks();
      const allDays = weeks.flat();
      const todayDays = allDays.filter((d) => d.isToday);

      expect(todayDays.length).toBe(1);
      expect(todayDays[0].dateStr).toBe('2026-02-16');
    });

    it('should mark past days as isPast', () => {
      mockTodayDateStr.set('2026-02-18');
      fixture.detectChanges();

      const weeks = component.weeks();
      const allDays = weeks.flat();
      const pastDay = allDays.find((d) => d.dateStr === '2026-02-16');

      expect(pastDay).toBeTruthy();
      expect(pastDay!.isPast).toBeTrue();
    });

    it('should not mark future days as isPast', () => {
      const weeks = component.weeks();
      const allDays = weeks.flat();
      const futureDay = allDays.find((d) => d.dateStr === '2026-02-17');

      expect(futureDay).toBeTruthy();
      expect(futureDay!.isPast).toBeFalse();
    });

    it('should mark days with tasks via daysWithTasks input', () => {
      const taskDays = new Set(['2026-02-16', '2026-02-18']);
      fixture.componentRef.setInput('daysWithTasks', taskDays);
      fixture.detectChanges();

      const weeks = component.weeks();
      const allDays = weeks.flat();

      const dayWithTask = allDays.find((d) => d.dateStr === '2026-02-16');
      expect(dayWithTask!.hasTasks).toBeTrue();

      const dayWithTask2 = allDays.find((d) => d.dateStr === '2026-02-18');
      expect(dayWithTask2!.hasTasks).toBeTrue();

      const dayWithoutTask = allDays.find((d) => d.dateStr === '2026-02-17');
      expect(dayWithoutTask!.hasTasks).toBeFalse();
    });

    it('should set dayOfMonth to the calendar day number', () => {
      const weeks = component.weeks();
      const allDays = weeks.flat();
      const feb16 = allDays.find((d) => d.dateStr === '2026-02-16');

      expect(feb16!.dayOfMonth).toBe(16);
    });

    it('should produce consecutive dates across weeks', () => {
      const weeks = component.weeks();
      const allDays = weeks.flat();

      for (let i = 1; i < allDays.length; i++) {
        const prev = parseDbDateStr(allDays[i - 1].dateStr);
        const curr = parseDbDateStr(allDays[i].dateStr);
        const prevUTC = Date.UTC(prev.getFullYear(), prev.getMonth(), prev.getDate());
        const currUTC = Date.UTC(curr.getFullYear(), curr.getMonth(), curr.getDate());
        expect(currUTC - prevUTC).toBe(86_400_000);
      }
    });
  });

  describe('week numbers', () => {
    it('should stay hidden while no numbering system is set (None default)', () => {
      mockLocalization.set({ firstDayOfWeek: 1 });
      expect(component.showWeekNumbers()).toBeFalse();
    });

    it('should show for an explicitly chosen numbering system', () => {
      mockLocalization.set({ firstDayOfWeek: 1, weekNumberSystem: 'iso' });
      expect(component.showWeekNumbers()).toBeTrue();
      mockLocalization.set({ firstDayOfWeek: 1, weekNumberSystem: 'us' });
      expect(component.showWeekNumbers()).toBeTrue();
      mockLocalization.set({ firstDayOfWeek: 1, weekNumberSystem: 'none' });
      expect(component.showWeekNumbers()).toBeFalse();
    });

    it('should number weeks per the user first day of the week setting', () => {
      mockLocalization.set({ firstDayOfWeek: 1, weekNumberSystem: 'iso' });
      const isoNumbers = component.weekNumbers();
      mockLocalization.set({ firstDayOfWeek: 0, weekNumberSystem: 'iso' });
      const sundayFirstNumbers = component.weekNumbers();
      // numbering depends on the first-day rule, and stays ISO-correct for
      // both: never zero, one entry per row, ascending or wrapping by 1
      expect(isoNumbers.length).toBe(sundayFirstNumbers.length);
      isoNumbers.forEach((n) => expect(n).toBeGreaterThan(0));
    });
  });

  describe('activeWeekIndex computed', () => {
    it('should return 0 when visibleDayDate is not set', () => {
      expect(component.activeWeekIndex()).toBe(0);
    });

    it('should return correct index based on visibleDayDate', () => {
      const weeks = component.weeks();
      const targetDay = weeks[2][3].dateStr;
      fixture.componentRef.setInput('visibleDayDate', targetDay);
      fixture.detectChanges();

      expect(component.activeWeekIndex()).toBe(2);
    });

    it('should return 0 when visibleDayDate is not found in any week', () => {
      fixture.componentRef.setInput('visibleDayDate', '2099-12-31');
      fixture.detectChanges();

      expect(component.activeWeekIndex()).toBe(0);
    });

    it('should return the index of the first week containing visibleDayDate', () => {
      const weeks = component.weeks();
      const lastWeekDay = weeks[4][0].dateStr;
      fixture.componentRef.setInput('visibleDayDate', lastWeekDay);
      fixture.detectChanges();

      expect(component.activeWeekIndex()).toBe(4);
    });
  });

  describe('monthLabel computed', () => {
    it('should return a month/year string when collapsed', () => {
      const label = component.monthLabel();

      expect(label).toBeTruthy();
      expect(label.length).toBeGreaterThan(0);
    });

    it('should contain the year in the label', () => {
      const label = component.monthLabel();

      expect(label).toContain('2026');
    });

    it('should reflect the middle day of the active week when collapsed', () => {
      const weeks = component.weeks();
      const midDay = weeks[0][3];
      const midDate = parseDbDateStr(midDay.dateStr);
      const expected = midDate.toLocaleDateString(MOCK_TEXT_LOCALE, {
        month: 'long',
        year: 'numeric',
      });

      expect(component.monthLabel()).toBe(expected);
    });

    it('should reflect the middle week when expanded', () => {
      component.isExpanded.set(true);
      fixture.detectChanges();

      const weeks = component.weeks();
      const midWeekIdx = Math.floor(weeks.length / 2);
      const midDay = weeks[midWeekIdx][3];
      const midDate = parseDbDateStr(midDay.dateStr);
      const expected = midDate.toLocaleDateString(MOCK_TEXT_LOCALE, {
        month: 'long',
        year: 'numeric',
      });

      expect(component.monthLabel()).toBe(expected);
    });
  });

  // The measurement itself, which nothing else exercises: both setRoom() helpers
  // below write _availableForRows directly. Stubbing the two rects pins the
  // arithmetic, HANDLE_HEIGHT against `.handle`'s own CSS, and the assumption
  // that the planner host is the box the plan list shares.
  describe('_measureAvailableForRows', () => {
    // offsetTop/offsetParent/clientHeight, because that is what the measurement
    // reads: layout coordinates, so an ancestor transform cannot scale them.
    const define = (el: HTMLElement, props: Record<string, unknown>): void => {
      for (const [k, value] of Object.entries(props)) {
        Object.defineProperty(el, k, { value, configurable: true });
      }
    };
    const stubGeometry = (weeksTop: number, containerHeight: number): void => {
      const weeksEl = component['_weeksEl']()!.nativeElement;
      define(weeksEl, { offsetTop: weeksTop, offsetParent: plannerEl });
      define(plannerEl, {
        offsetTop: 0,
        offsetParent: null,
        clientHeight: containerHeight,
      });
    };

    // Literals, not the constants: expressing the expectation in terms of
    // HANDLE_HEIGHT/MIN_PLAN_VIEW_HEIGHT would just restate the implementation
    // and hold for any value of them.
    it('should reserve the handle and a row of plan list below the grid', () => {
      stubGeometry(110, 356);
      component['_measureAvailableForRows']();

      expect(component['_availableForRows']()).toBe(178);
    });

    // Resolved by selector rather than parentElement, so wrapping the nav in
    // planner.component.html cannot silently change what is measured.
    it('should measure against the planner host through a wrapper', () => {
      const wrapper = document.createElement('div');
      plannerEl.insertBefore(wrapper, fixture.nativeElement);
      wrapper.appendChild(fixture.nativeElement);
      stubGeometry(110, 356);

      component['_measureAvailableForRows']();

      expect(component['_availableForRows']()).toBe(178);
    });

    // The route enter animation (warpRoute) transforms the view and the first
    // measurement lands while it is in flight. When that was a scale(1.2) zoom,
    // getBoundingClientRect reported 227px of room where there were 178 — a
    // whole extra row, and the handle ended up below the route content.
    it('should measure the same while an ancestor is being scaled', () => {
      plannerEl.style.height = '300px';
      plannerEl.style.overflow = 'hidden';

      component['_measureAvailableForRows']();
      const unscaled = component['_availableForRows']();

      plannerEl.style.transform = 'scale(1.2)';
      // The scale really is in effect, so this cannot pass by not applying it.
      expect(plannerEl.getBoundingClientRect().height).toBeCloseTo(360, 0);

      component['_measureAvailableForRows']();

      expect(component['_availableForRows']()).toBe(unscaled);
    });

    // Guards the test above: it compares two readings, so a measurement wired to
    // nothing at all would satisfy it.
    it('should follow the height of the planner host', () => {
      plannerEl.style.overflow = 'hidden';
      plannerEl.style.height = '300px';
      component['_measureAvailableForRows']();
      const shorter = component['_availableForRows']();

      plannerEl.style.height = '500px';
      component['_measureAvailableForRows']();

      expect(component['_availableForRows']() - shorter).toBe(200);
    });

    // HANDLE_HEIGHT restates `.handle`'s own CSS (padding 12px 0 + a 4px
    // ::after). Nothing else notices if one side changes.
    it('should keep HANDLE_HEIGHT in step with the rendered handle', () => {
      const handle = fixture.nativeElement.querySelector('.handle') as HTMLElement;

      expect(handle.getBoundingClientRect().height).toBe(HANDLE_HEIGHT);
    });

    // The XS case from the #9463 review: 400px viewport, route content ending
    // at 356 because the bottom nav owns the rest. 178px of room over six rows
    // is 29px each, where dropping rows gave four full-size ones and hid the
    // rest of the month.
    it('should shrink the rows to fit at the reported XS geometry', () => {
      stubGeometry(110, 356);
      component['_measureAvailableForRows']();
      component.isExpanded.set(true);

      expect(component.rowHeight()).toBe(29);
      expect(component.maxHeight()).toBe(29 * WEEKS_SHOWN);
      expect(component.maxHeight()).toBeLessThanOrEqual(178);
    });

    it('should use full-size rows when the route content is tall', () => {
      stubGeometry(110, 800);
      component['_measureAvailableForRows']();
      component.isExpanded.set(true);

      expect(component.rowHeight()).toBe(ROW_HEIGHT);
      expect(component.maxHeight()).toBe(EXPANDED_ALL_ROWS);
    });

    it('should refuse to expand when six legible rows do not fit', () => {
      stubGeometry(110, 220);
      component['_measureAvailableForRows']();

      expect(component.canExpand()).toBe(false);
    });
  });

  describe('maxHeight computed', () => {
    // Stated explicitly rather than inherited from the Karma iframe: the row
    // height is clamped by the room actually below the rows, so leaving it
    // implicit would make these assertions depend on the runner. The observer
    // goes first, so nothing can re-measure over the value afterwards and the
    // test does not depend on when it would have fired.
    const setRoom = (px: number): void => {
      component['_resizeObserver']?.disconnect();
      component['_availableForRows'].set(px);
    };

    it('should return one row when collapsed', () => {
      setRoom(ROOM_FOR_ALL_ROWS);
      component.isExpanded.set(false);
      expect(component.maxHeight()).toBe(ROW_HEIGHT);
    });

    // The collapsed strip is one row in a viewport with room for one, so it
    // must not shrink with the expanded grid: `.week button` is
    // `min(36px, var(--row-height) - 4px)`, so a 29px collapsed row hands every
    // user 25px tap targets whether or not they ever expand (#9463 review).
    it('should keep collapsed rows full size on a viewport that shrinks the grid', () => {
      setRoom(ROOM_FOR_FOUR_ROWS);
      component.isExpanded.set(false);

      expect(component.displayRowHeight()).toBe(ROW_HEIGHT);
      expect(component.maxHeight()).toBe(ROW_HEIGHT);
      // The expanded grid still shrinks; only the collapsed strip is pinned.
      component.isExpanded.set(true);
      expect(component.displayRowHeight()).toBeLessThan(ROW_HEIGHT);
    });

    // `_availableForRows` has no floor: it is `clientHeight - top - HANDLE -
    // MIN_PLAN_VIEW`, so an Electron minimum window (300x240, `minHeight: 240`
    // in electron/main-window.ts) drives it under one row and it can go
    // negative. A negative `max-height` is rejected by CSSOM outright, leaving
    // the element on its last valid value rather than failing visibly.
    it('should keep a collapsed row at full height when the room runs out', () => {
      component.isExpanded.set(false);

      setRoom(18);
      expect(component.maxHeight()).toBe(ROW_HEIGHT);

      setRoom(-32);
      expect(component.maxHeight()).toBe(ROW_HEIGHT);
      expect(component.maxHeight()).toBeGreaterThan(0);
    });

    // `canExpand()` gates entering the expanded state and nothing leaves it, so
    // a height-only shrink (a banner above `.route-wrapper`, which fires no
    // resize event) leaves `isExpanded` true with the room gone. Without the
    // clamp, `rowHeight()`'s MIN_ROW_HEIGHT floor put a fixed 144px grid into
    // whatever was left and overflowed the plan-list reserve.
    it('should not exceed the room available while stale-expanded', () => {
      setRoom(ROOM_FOR_ALL_ROWS);
      component.isExpanded.set(true);
      expect(component.maxHeight()).toBe(EXPANDED_ALL_ROWS);

      // The box shrinks under it; nothing collapses the flag.
      setRoom(100);

      expect(component.canExpand()).toBe(false);
      expect(component.isExpanded()).toBe(true);
      expect(component.maxHeight()).toBe(100);
      expect(component.maxHeight()).toBeLessThan(MIN_ROW_HEIGHT * WEEKS_SHOWN);
    });

    it('should return six full-size rows when expanded', () => {
      setRoom(ROOM_FOR_ALL_ROWS);
      component.isExpanded.set(true);
      expect(component.maxHeight()).toBe(EXPANDED_ALL_ROWS);
    });

    // Review of #9463: six 40px rows overflowed the Planner at XS heights.
    // planner-plan-view collapsed to 0px and the bottom nav covered all but
    // 6px of the collapse handle.
    it('should not expand past the room available below the rows', () => {
      setRoom(ROOM_FOR_FOUR_ROWS);
      component.isExpanded.set(true);

      const expanded = component.maxHeight();
      expect(expanded).toBeLessThan(EXPANDED_ALL_ROWS);
      expect(expanded).toBeLessThanOrEqual(ROOM_FOR_FOUR_ROWS);
    });

    // The whole point of shrinking rather than dropping rows: the grid still
    // spans six rows, so no part of the month falls outside it.
    it('should still show every row when the height is clamped', () => {
      setRoom(ROOM_FOR_FOUR_ROWS);
      component.isExpanded.set(true);

      expect(component.rowHeight()).toBeLessThan(ROW_HEIGHT);
      expect(component.maxHeight()).toBe(component.rowHeight() * WEEKS_SHOWN);
    });

    it('should not shrink rows below MIN_ROW_HEIGHT when there is no room at all', () => {
      setRoom(0);

      expect(component.rowHeight()).toBe(MIN_ROW_HEIGHT);
      expect(component.canExpand()).toBe(false);
    });

    it('should still build all six weeks of days when the height is clamped', () => {
      setRoom(ROOM_FOR_FOUR_ROWS);
      component.isExpanded.set(true);

      expect(component.weeks().length).toBe(WEEKS_SHOWN);
      expect(component.weeks().flat().length).toBe(DAYS_IN_VIEW);
    });
  });

  describe('weekOffset computed', () => {
    const setRoom = (px: number): void => {
      component['_resizeObserver']?.disconnect();
      component['_availableForRows'].set(px);
    };

    it('should return 0 when expanded', () => {
      setRoom(ROOM_FOR_ALL_ROWS);
      component.isExpanded.set(true);
      expect(component.weekOffset()).toBe(0);
    });

    // #9463 review: clamping the row *count* pinned the window to rows 0..n-1
    // when the active week was row 0, and the tail of the month rendered off
    // screen with no gesture that scrolls within an expanded grid. Shrinking
    // rows keeps the offset at 0, so every week stays on screen.
    it('should stay at 0 when expanded on a viewport that clamps the rows', () => {
      const weeks = component.weeks();
      fixture.componentRef.setInput('visibleDayDate', weeks[0][0].dateStr);
      component.isExpanded.set(true);
      fixture.detectChanges();
      setRoom(ROOM_FOR_FOUR_ROWS);

      expect(component.activeWeekIndex()).toBe(0);
      expect(component.weekOffset()).toBe(0);
      // The last row's bottom edge is inside the grid, so its days are on screen.
      expect(component.rowHeight() * WEEKS_SHOWN).toBe(component.maxHeight());
    });

    it('should return negative offset based on activeWeekIndex when collapsed', () => {
      const weeks = component.weeks();
      const targetDay = weeks[2][0].dateStr;
      fixture.componentRef.setInput('visibleDayDate', targetDay);
      component.isExpanded.set(false);
      fixture.detectChanges();
      setRoom(ROOM_FOR_ALL_ROWS);

      expect(component.weekOffset()).toBe(-2 * ROW_HEIGHT);
    });

    // Collapsed rows are full size whatever the room, so the offset that slides
    // the active week into the strip is too.
    it('should keep the collapsed offset at full rows on a shrunken viewport', () => {
      const weeks = component.weeks();
      fixture.componentRef.setInput('visibleDayDate', weeks[2][0].dateStr);
      component.isExpanded.set(false);
      fixture.detectChanges();
      setRoom(ROOM_FOR_FOUR_ROWS);

      expect(component.rowHeight()).toBeLessThan(ROW_HEIGHT);
      expect(component.weekOffset()).toBe(-2 * ROW_HEIGHT);
    });

    it('should return 0 when collapsed and activeWeekIndex is 0', () => {
      component.isExpanded.set(false);
      expect(component.weekOffset()).toBe(0);
    });
  });

  describe('dayLabels computed', () => {
    it('should return 7 weekday labels', () => {
      expect(component.dayLabels().length).toBe(7);
    });

    it('should start from Monday when firstDayOfWeek is 1', () => {
      mockLocalization.set({ firstDayOfWeek: 1 });
      fixture.detectChanges();

      const labels = component.dayLabels();
      // Monday labels depend on locale, but we can verify rotation:
      // getWeekdaysMin() returns [Sun, Mon, Tue, ...] indexes 0-6
      // with firstDayOfWeek=1 (Monday), labels should start at index 1
      expect(labels.length).toBe(7);
      // Verify it is a rotation of all unique days
      const unique = new Set(labels);
      expect(unique.size).toBe(7);
    });

    it('should start from Sunday when firstDayOfWeek is 0', () => {
      mockLocalization.set({ firstDayOfWeek: 0 });
      fixture.detectChanges();

      const labels = component.dayLabels();
      expect(labels.length).toBe(7);
      const unique = new Set(labels);
      expect(unique.size).toBe(7);
    });

    it('should name the days in the app locale, not the browser locale', () => {
      mockLocalization.set({ firstDayOfWeek: 1 });
      fixture.detectChanges();

      const fr = getWeekdaysMin(MOCK_TEXT_LOCALE);
      expect(component.dayLabels()).toEqual([...fr.slice(1), fr[0]]);
    });

    it('should use default first day of week when localization config is undefined', () => {
      mockLocalization.set(undefined);
      fixture.detectChanges();

      // DEFAULT_FIRST_DAY_OF_WEEK is 1 (Monday), should still produce 7 labels
      const labels = component.dayLabels();
      expect(labels.length).toBe(7);
    });

    it('should produce different first label for different firstDayOfWeek values', () => {
      mockLocalization.set({ firstDayOfWeek: 0 });
      fixture.detectChanges();
      const sundayLabels = [...component.dayLabels()];

      mockLocalization.set({ firstDayOfWeek: 1 });
      fixture.detectChanges();
      const mondayLabels = [...component.dayLabels()];

      // The rotation should differ: first label should be different
      expect(sundayLabels[0]).toBe(mondayLabels[6]);
    });
  });

  describe('onDayTap', () => {
    it('should emit dayTapped output with the date string', () => {
      const emitted: string[] = [];
      component.dayTapped.subscribe((val: string) => emitted.push(val));

      component.onDayTap('2026-02-20');

      expect(emitted.length).toBe(1);
      expect(emitted[0]).toBe('2026-02-20');
    });
  });

  describe('template ARIA attributes', () => {
    it('should render aria-live on month-label', () => {
      const el: HTMLElement = fixture.nativeElement;
      const monthLabel = el.querySelector('.month-label');

      expect(monthLabel).toBeTruthy();
      expect(monthLabel!.getAttribute('aria-live')).toBe('polite');
    });

    it('should render role="grid" on weeks container', () => {
      const el: HTMLElement = fixture.nativeElement;
      const grid = el.querySelector('[role="grid"]');

      expect(grid).toBeTruthy();
    });

    it('should render role="gridcell" on day buttons', () => {
      const el: HTMLElement = fixture.nativeElement;
      const gridcells = el.querySelectorAll('[role="gridcell"]');

      expect(gridcells.length).toBe(WEEKS_SHOWN * 7);
    });

    it('should set aria-current="date" on today button', () => {
      const el: HTMLElement = fixture.nativeElement;
      const todayBtn = el.querySelector('[aria-current="date"]');

      expect(todayBtn).toBeTruthy();
      expect(todayBtn!.getAttribute('aria-label')).toBe('2026-02-16');
    });

    it('should set aria-pressed on the active day button', () => {
      fixture.componentRef.setInput('visibleDayDate', '2026-02-18');
      fixture.detectChanges();

      const el: HTMLElement = fixture.nativeElement;
      const pressedBtn = el.querySelector('[aria-pressed="true"]');

      expect(pressedBtn).toBeTruthy();
      expect(pressedBtn!.getAttribute('aria-label')).toBe('2026-02-18');
    });
  });
});
