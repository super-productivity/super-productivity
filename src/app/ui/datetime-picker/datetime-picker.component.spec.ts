import { getDbDateStr } from '../../util/get-db-date-str';
import { TestBed, ComponentFixture, fakeAsync, tick } from '@angular/core/testing';
import { DateTimePickerComponent } from './datetime-picker.component';
import { DateService } from '../../core/date/date.service';
import { GlobalConfigService } from '../../features/config/global-config.service';
import { DateAdapter, MatNativeDateModule } from '@angular/material/core';
import { NoopAnimationsModule } from '@angular/platform-browser/animations';
import {
  TranslateService,
  TranslateStore,
  provideTranslateService,
} from '@ngx-translate/core';
import { signal } from '@angular/core';
import { TaskReminderOptionId } from '../../features/tasks/task.model';
import { IS_ELECTRON_TOKEN } from '../../app.constants';
import { IS_ANDROID_WEB_VIEW_TOKEN } from '../../util/is-android-web-view';
import { CustomDateAdapter } from '../../core/date-time-format/custom-date-adapter';
import {
  DateTimeFormatService,
  SYSTEM_USES_24H_CLOCK,
} from '../../core/date-time-format/date-time-format.service';
import { DateTimeLocales } from '../../core/locale.constants';

describe('DateTimePickerComponent', () => {
  let component: DateTimePickerComponent;
  let fixture: ComponentFixture<DateTimePickerComponent>;
  let dateService: DateService;
  let globalConfigServiceMock: any;

  beforeEach(async () => {
    globalConfigServiceMock = {
      localization: signal({}),
      cfg: signal({}),
    };

    await TestBed.configureTestingModule({
      imports: [DateTimePickerComponent, NoopAnimationsModule, MatNativeDateModule],
      providers: [
        provideTranslateService(),
        { provide: GlobalConfigService, useValue: globalConfigServiceMock },
        { provide: IS_ELECTRON_TOKEN, useValue: true },
        { provide: IS_ANDROID_WEB_VIEW_TOKEN, useValue: false },
        TranslateService,
        TranslateStore,
      ],
    }).compileComponents();

    dateService = TestBed.inject(DateService);
    fixture = TestBed.createComponent(DateTimePickerComponent);
    component = fixture.componentInstance;
    fixture.detectChanges();
  });

  it('should create the component', () => {
    expect(component).toBeTruthy();
  });

  it('should render the calendar by default', () => {
    const calendarEl = fixture.nativeElement.querySelector('mat-calendar');
    expect(calendarEl).toBeTruthy();
  });

  it('should keep a six-row month above the time controls at supported widths', () => {
    fixture.componentRef.setInput('selectedDate', new Date(2026, 7, 4));
    fixture.detectChanges();

    [400, 560].forEach((pickerWidth) => {
      fixture.nativeElement.style.width = `${pickerWidth}px`;

      const weekRows = fixture.nativeElement.querySelectorAll(
        '.mat-calendar-body > tr',
      ) as NodeListOf<HTMLElement>;
      const formControls = fixture.nativeElement.querySelector(
        '.form-ctrl-wrapper',
      ) as HTMLElement;

      expect(weekRows.length).withContext(`${pickerWidth}px picker`).toBe(6);
      expect(weekRows[5].getBoundingClientRect().bottom)
        .withContext(`${pickerWidth}px picker`)
        .toBeLessThanOrEqual(formControls.getBoundingClientRect().top);
    });
  });

  it('should attach one ISO week number per calendar row and remove them when disabled', fakeAsync(() => {
    globalConfigServiceMock.localization.set({
      weekNumberSystem: 'iso',
      firstDayOfWeek: 1,
    });
    // August 2026: the 1st is a Saturday, so the first row starts Mon Jul 27
    // which is ISO week 31 of 2026.
    fixture.componentRef.setInput('selectedDate', new Date(2026, 7, 4));
    fixture.detectChanges();
    tick();

    const rows = Array.from(
      fixture.nativeElement.querySelectorAll('.mat-calendar-body tr[role="row"]'),
    ) as HTMLElement[];
    expect(rows.length).toBeGreaterThan(0);
    const numbers = rows.map((row) =>
      row.querySelector(':scope > .wk-cell')?.textContent?.trim(),
    );
    expect(numbers[0]).toBe('31');
    const rowCells = (row: HTMLElement): number =>
      row.querySelectorAll(':scope > .wk-cell').length;
    // every row has exactly one cell, and weeks increase by one per row
    numbers.forEach((num, i) => {
      expect(rowCells(rows[i])).toBe(1);
      if (i > 0) expect(Number(num)).toBe(Number(numbers[i - 1]) + 1);
    });
    expect(
      fixture.nativeElement.querySelector('.mat-calendar-table-header .wk-cell')
        ?.textContent,
    ).toBeTruthy();

    // month change reuses rows: count stays consistent, no duplicates
    fixture.componentRef.setInput('selectedDate', new Date(2026, 1, 10));
    fixture.detectChanges();
    tick();
    const febRows = Array.from(
      fixture.nativeElement.querySelectorAll('.mat-calendar-body tr[role="row"]'),
    ) as HTMLElement[];
    febRows.forEach((row) => expect(rowCells(row)).toBe(1));

    // a month whose 1st falls in the first columns of the grid: June 2026
    // starts on a Monday, so the first row begins on the 1st itself
    fixture.componentRef.setInput('selectedDate', new Date(2026, 5, 10));
    fixture.detectChanges();
    tick();
    const junRows = Array.from(
      fixture.nativeElement.querySelectorAll('.mat-calendar-body tr[role="row"]'),
    ) as HTMLElement[];
    const junNumbers = junRows.map((row) =>
      row.querySelector(':scope > .wk-cell')?.textContent?.trim(),
    );
    // Mon Jun 1 2026 is ISO week 23 of 2026
    expect(junNumbers[0]).toBe('23');
    junRows.forEach((row) => expect(rowCells(row)).toBe(1));

    // disabling removes every week cell
    globalConfigServiceMock.localization.set({ weekNumberSystem: null });
    fixture.detectChanges();
    tick();
    expect(fixture.nativeElement.querySelectorAll('.wk-cell').length).toBe(0);
  }));

  it('should emit dateSelected when a date is selected on the calendar', () => {
    spyOn(component.dateSelected, 'emit');
    const testDate = new Date();
    component.dateSelected.emit(testDate);
    expect(component.dateSelected.emit).toHaveBeenCalledWith(testDate);
  });

  it('should emit timeChanged when onTimeChange is called', () => {
    spyOn(component.timeChanged, 'emit');
    component.onTimeChange('10:30');
    expect(component.timeChanged.emit).toHaveBeenCalledWith('10:30');
  });

  it('should emit reminderChanged when onReminderChange is called', () => {
    spyOn(component.reminderChanged, 'emit');
    component.onReminderChange(TaskReminderOptionId.AtStart);
    expect(component.reminderChanged.emit).toHaveBeenCalledWith(
      TaskReminderOptionId.AtStart,
    );
  });

  it('should emit quickAccessClick when quickAccessBtnClick is called', () => {
    spyOn(component.quickAccessClick, 'emit');
    const mockEvent = new MouseEvent('click');
    component.quickAccessBtnClick(mockEvent, 'tomorrow');
    expect(component.quickAccessClick.emit).toHaveBeenCalledWith('tomorrow');
  });

  it('should emit timeChanged with null and reminderChanged with DoNotRemind when onTimeClear is called', () => {
    spyOn(component.timeChanged, 'emit');
    spyOn(component.reminderChanged, 'emit');
    const mockEvent = new MouseEvent('click');
    component.onTimeClear(mockEvent);
    expect(component.timeChanged.emit).toHaveBeenCalledWith(null);
    expect(component.reminderChanged.emit).toHaveBeenCalledWith(
      TaskReminderOptionId.DoNotRemind,
    );
  });

  it('prefills 09:00 when the selected date is in the future', () => {
    spyOn(component.timeChanged, 'emit');
    const future = new Date();
    future.setDate(future.getDate() + 2);
    fixture.componentRef.setInput('selectedDate', future);
    fixture.componentRef.setInput('selectedTime', null);

    component.onTimeFocus();

    expect(component.timeChanged.emit).toHaveBeenCalledWith('09:00');
  });

  it('should open the native time picker when the time input is tapped', () => {
    const timeInput = fixture.nativeElement.querySelector(
      'input[type="time"]',
    ) as HTMLInputElement;
    const showPickerSpy = spyOn(timeInput, 'showPicker');

    timeInput.dispatchEvent(
      new PointerEvent('click', { bubbles: true, pointerType: 'touch' }),
    );

    expect(showPickerSpy).toHaveBeenCalledOnceWith();
  });

  it('should preserve native segment editing when the time input is clicked with a mouse', () => {
    const timeInput = fixture.nativeElement.querySelector(
      'input[type="time"]',
    ) as HTMLInputElement;
    const showPickerSpy = spyOn(timeInput, 'showPicker');

    timeInput.dispatchEvent(
      new PointerEvent('click', { bubbles: true, pointerType: 'mouse' }),
    );

    expect(showPickerSpy).not.toHaveBeenCalled();
  });

  // #9956: the Android WebView focuses the time input but opens neither a picker
  // nor the IME, so without this the value cannot be changed on Android at all.
  it('should open the native time picker when the time input is tapped in the Android WebView', () => {
    Object.defineProperty(component, '_isElectron', { value: false });
    Object.defineProperty(component, '_isAndroidWebView', { value: true });
    const timeInput = fixture.nativeElement.querySelector(
      'input[type="time"]',
    ) as HTMLInputElement;
    const showPickerSpy = spyOn(timeInput, 'showPicker');

    timeInput.dispatchEvent(
      new PointerEvent('click', { bubbles: true, pointerType: 'touch' }),
    );

    expect(showPickerSpy).toHaveBeenCalledOnceWith();
  });

  it('should preserve native touch handling in mobile browsers', () => {
    Object.defineProperty(component, '_isElectron', { value: false });
    Object.defineProperty(component, '_isAndroidWebView', { value: false });
    const timeInput = fixture.nativeElement.querySelector(
      'input[type="time"]',
    ) as HTMLInputElement;
    const showPickerSpy = spyOn(timeInput, 'showPicker');

    timeInput.dispatchEvent(
      new PointerEvent('click', { bubbles: true, pointerType: 'touch' }),
    );

    expect(showPickerSpy).not.toHaveBeenCalled();
  });

  it('should keep the time input focused when the native picker cannot be opened', () => {
    const timeInput = fixture.nativeElement.querySelector(
      'input[type="time"]',
    ) as HTMLInputElement;
    spyOn(timeInput, 'showPicker').and.throwError('Picker unavailable');
    timeInput.focus();

    timeInput.dispatchEvent(
      new PointerEvent('click', { bubbles: true, pointerType: 'touch' }),
    );

    expect(document.activeElement).toBe(timeInput);
  });

  it('should toggle isKeyboardNavigating based on keyboard navigation and mouse move', () => {
    fixture.detectChanges();
    expect(component.isKeyboardNavigating).toBeFalse();
    expect(fixture.nativeElement.classList.contains('sp-hide-cursor')).toBeFalse();

    // Trigger keyboard navigation key down on calendar
    fixture.nativeElement
      .querySelector('mat-calendar')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    fixture.detectChanges();
    expect(component.isKeyboardNavigating).toBeTrue();
    expect(fixture.nativeElement.classList.contains('sp-hide-cursor')).toBeTrue();

    // Trigger mousemove with changed coordinates - should reset it to false
    fixture.nativeElement.dispatchEvent(
      new MouseEvent('mousemove', { clientX: 30, clientY: 40, bubbles: true }),
    );
    fixture.detectChanges();
    expect(component.isKeyboardNavigating).toBeFalse();
    expect(fixture.nativeElement.classList.contains('sp-hide-cursor')).toBeFalse();
  });

  it('should reset isInitialFocus on keyboard navigation', () => {
    fixture.detectChanges();
    expect(component.isInitialFocus).toBeTrue();
    expect(fixture.nativeElement.classList.contains('sp-initial-focus')).toBeTrue();

    // Trigger keyboard navigation key down on calendar
    fixture.nativeElement
      .querySelector('mat-calendar')
      ?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    fixture.detectChanges();
    expect(component.isInitialFocus).toBeFalse();
    expect(fixture.nativeElement.classList.contains('sp-initial-focus')).toBeFalse();
  });

  it('should reset isInitialFocus on mouse move', () => {
    fixture.detectChanges();
    expect(component.isInitialFocus).toBeTrue();
    expect(fixture.nativeElement.classList.contains('sp-initial-focus')).toBeTrue();

    // Trigger mousemove
    fixture.nativeElement.dispatchEvent(
      new MouseEvent('mousemove', { clientX: 30, clientY: 40, bubbles: true }),
    );
    fixture.detectChanges();
    expect(component.isInitialFocus).toBeFalse();
    expect(fixture.nativeElement.classList.contains('sp-initial-focus')).toBeFalse();
  });

  it('should reset isInitialFocus to true when calendar view changes', () => {
    fixture.detectChanges();
    const calendar = component.calendar()!;

    // Initial state
    expect(component.isInitialFocus).toBeTrue();

    // Reset it to false first
    component.isInitialFocus = false;
    fixture.detectChanges();
    expect(component.isInitialFocus).toBeFalse();

    // Change view
    calendar.currentView = 'year';
    calendar.stateChanges.next();
    fixture.detectChanges();

    expect(component.isInitialFocus).toBeTrue();
    expect(fixture.nativeElement.classList.contains('sp-initial-focus')).toBeTrue();
  });

  it('should only update calendar activeDate when selectedDate changes', () => {
    const calendar = component.calendar()!;
    const initialDate = new Date(2026, 4, 6);
    const sameDate = new Date(2026, 4, 6);
    const differentDate = new Date(2026, 4, 7);

    // Initial sync
    fixture.componentRef.setInput('selectedDate', initialDate);
    fixture.detectChanges();
    expect(calendar.activeDate).toEqual(initialDate);

    // Navigation (simulated by manual update to activeDate)
    calendar.activeDate = new Date(2026, 5, 1);

    // Sync with same date value - should NOT reset activeDate
    fixture.componentRef.setInput('selectedDate', sameDate);
    fixture.detectChanges();
    expect(calendar.activeDate).toEqual(new Date(2026, 5, 1));

    // Sync with different date value - SHOULD reset activeDate
    fixture.componentRef.setInput('selectedDate', differentDate);
    fixture.detectChanges();
    expect(calendar.activeDate).toEqual(differentDate);
  });

  describe('opening on an overdue date (#12434)', () => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const pastDay = new Date(today.getFullYear(), today.getMonth() - 2, 10);

    it('starts on today when the host asks for it', () => {
      fixture.componentRef.setInput('isOpenOnTodayIfPast', true);
      fixture.componentRef.setInput('selectedDate', pastDay);
      fixture.detectChanges();

      expect(component.calendar()!.activeDate).toEqual(today);
    });

    it('starts on the overdue date by default', () => {
      fixture.componentRef.setInput('selectedDate', pastDay);
      fixture.detectChanges();

      expect(component.calendar()!.activeDate).toEqual(pastDay);
    });

    it('stays on a past day the user picks', () => {
      fixture.componentRef.setInput('isOpenOnTodayIfPast', true);
      fixture.detectChanges();
      component.calendar()!.selectedChange.emit(pastDay);

      // parent dialog feeds the picked date back in
      fixture.componentRef.setInput('selectedDate', new Date(pastDay));
      fixture.detectChanges();

      expect(component.calendar()!.activeDate).toEqual(pastDay);
    });
  });

  it('should keep the browsed month when time focus defaults the date to today (#10528)', () => {
    const calendar = component.calendar()!;
    const browsedDate = new Date();
    browsedDate.setMonth(browsedDate.getMonth() + 2, 1);
    browsedDate.setHours(0, 0, 0, 0);
    calendar.activeDate = browsedDate;

    let emittedDate: Date | undefined;
    component.dateSelected.subscribe((d) => (emittedDate = d));
    component.onTimeFocus();

    // parent dialog feeds the defaulted date back in
    fixture.componentRef.setInput('selectedDate', new Date(emittedDate!));
    fixture.detectChanges();

    expect(calendar.activeDate).toEqual(browsedDate);
  });

  // #12012: with a 04:00 day start the host combines the date as a logical day
  describe('time focus default for a logical-day host', () => {
    const focusAt = (now: Date): { date?: Date; time?: string } => {
      const emitted: { date?: Date; time?: string } = {};
      component.dateSelected.subscribe((d) => (emitted.date = d));
      component.timeChanged.subscribe((tm) => (emitted.time = tm ?? undefined));
      jasmine.clock().install();
      try {
        jasmine.clock().mockDate(now);
        component.onTimeFocus();
      } finally {
        jasmine.clock().uninstall();
      }
      return emitted;
    };

    beforeEach(() => {
      dateService.setStartOfNextDayDiff('04:00');
      fixture.componentRef.setInput('selectedDate', null);
      fixture.componentRef.setInput('selectedTime', null);
      fixture.componentRef.setInput('isLogicalDay', true);
    });

    it('defaults to the running logical day after midnight', () => {
      const { date, time } = focusAt(new Date(2026, 10, 28, 1, 30));
      expect(getDbDateStr(date!)).toBe('2026-11-27');
      expect(time).toBe('02:00');
    });

    it('uses the next hour for a picked day that is still today after midnight', () => {
      fixture.componentRef.setInput('selectedDate', new Date(2026, 10, 27));
      const { date, time } = focusAt(new Date(2026, 10, 28, 1, 30));
      expect(time).toBe('02:00');
      expect(date).toBeUndefined();
    });

    it('defaults to the new day when the hour ahead reaches the day start', () => {
      const { date, time } = focusAt(new Date(2026, 10, 28, 3, 30));
      expect(getDbDateStr(date!)).toBe('2026-11-28');
      expect(time).toBe('04:00');
    });
  });

  it('should not update activeDate when calendar is focused', () => {
    const calendar = component.calendar()!;
    const initialDate = new Date(2026, 4, 6);
    const differentDate = new Date(2026, 4, 7);

    fixture.componentRef.setInput('selectedDate', initialDate);
    fixture.detectChanges();
    expect(calendar.activeDate).toEqual(initialDate);

    // Mock calendar focus
    const calendarEl = fixture.nativeElement.querySelector('mat-calendar');
    spyOnProperty(document, 'activeElement', 'get').and.returnValue(calendarEl);
    spyOn(calendarEl, 'contains').and.returnValue(true);

    fixture.componentRef.setInput('selectedDate', differentDate);
    fixture.detectChanges();

    // Should NOT have updated activeDate because it was focused
    expect(calendar.activeDate).toEqual(initialDate);
  });

  it('should emit enterSubmit when Enter is pressed on the calendar and date matches', () => {
    spyOn(component.enterSubmit, 'emit');
    fixture.componentRef.setInput('selectedDate', new Date(2026, 4, 6));
    fixture.detectChanges();

    const calendar = component.calendar()!;
    calendar.activeDate = new Date(2026, 4, 6);

    const enterEvent = new KeyboardEvent('keydown', { code: 'Enter' });

    component.onKeyDownOnCalendar(enterEvent);
    expect(component.enterSubmit.emit).toHaveBeenCalled();
    expect(component.isShowEnterMsg).toBeTrue();
  });

  it('should require two Enter presses to emit enterSubmit on time input', () => {
    spyOn(component.enterSubmit, 'emit');
    fixture.componentRef.setInput('selectedTime', '10:30');
    fixture.detectChanges();

    const enterEvent = new KeyboardEvent('keydown', { key: 'Enter' });

    // First press
    component.onTimeKeyDown(enterEvent);
    expect(component.enterSubmit.emit).not.toHaveBeenCalled();
    expect(component.isShowEnterMsg).toBeTrue();

    // Second press
    component.onTimeKeyDown(enterEvent);
    expect(component.enterSubmit.emit).toHaveBeenCalled();
  });

  it('should focus the active calendar cell after view init', fakeAsync(() => {
    // Create an element that querySelector will find
    const activeCell = document.createElement('div');
    activeCell.classList.add('mat-calendar-body-active');
    activeCell.tabIndex = 0;
    fixture.nativeElement.appendChild(activeCell);

    spyOn(activeCell, 'focus');
    // Mock querySelector on the native element
    spyOn(fixture.nativeElement, 'querySelector').and.returnValue(activeCell);

    component.ngAfterViewInit();
    tick(50);
    expect(activeCell.focus).toHaveBeenCalled();
  }));

  it('should enable isKeyboardNavigating when the mouse leaves the host', () => {
    fixture.detectChanges();
    // Simulate mousemove to disable keyboard nav first
    fixture.nativeElement.dispatchEvent(
      new MouseEvent('mousemove', { clientX: 30, clientY: 40, bubbles: true }),
    );
    fixture.detectChanges();
    expect(component.isKeyboardNavigating).toBeFalse();

    // Trigger mouseleave
    fixture.nativeElement.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));
    fixture.detectChanges();
    expect(component.isKeyboardNavigating).toBeTrue();
  });
  describe('quick access', () => {
    const getQuickAccessBtns = (): HTMLButtonElement[] =>
      Array.from(fixture.nativeElement.querySelectorAll('.quick-access button'));

    // No translations are loaded in the test bed, so the pipe echoes the key —
    // which makes these assertions pin the exact keys, not just "some text".
    it('should render each shortcut with its label as the visible text', () => {
      fixture.detectChanges();
      const labels = getQuickAccessBtns().map((btn) =>
        btn.querySelector('.quick-access-label')?.textContent?.trim(),
      );

      expect(labels).toEqual(['G.TODAY', 'G.TOMORROW', 'G.NEXT_WEEK', 'G.NEXT_MONTH']);
    });

    it('should not set an aria-label that could diverge from the visible label', () => {
      fixture.detectChanges();

      getQuickAccessBtns().forEach((btn) => {
        expect(btn.getAttribute('aria-label')).toBeNull();
      });
    });

    it('should emit the shortcut id on click', () => {
      fixture.detectChanges();
      const emitted: string[] = [];
      component.quickAccessClick.subscribe((v) => emitted.push(v));

      getQuickAccessBtns().forEach((btn) => btn.click());

      expect(emitted).toEqual(['today', 'tomorrow', 'nextWeek', 'nextMonth']);
    });
  });
});

describe('DateTimePickerComponent time field clock format (#8565)', () => {
  let fixture: ComponentFixture<DateTimePickerComponent>;

  const setup = async (uiLang: string, dateTimeLocale: string): Promise<void> => {
    TestBed.resetTestingModule();
    await TestBed.configureTestingModule({
      imports: [DateTimePickerComponent, NoopAnimationsModule, MatNativeDateModule],
      providers: [
        provideTranslateService(),
        {
          provide: DateService,
          useValue: jasmine.createSpyObj('DateService', ['isToday', 'todayStr']),
        },
        {
          provide: GlobalConfigService,
          useValue: { localization: signal({ dateTimeLocale }), cfg: signal({}) },
        },
        { provide: DateAdapter, useClass: CustomDateAdapter },
        // the native time input would render 12h AM/PM here
        { provide: SYSTEM_USES_24H_CLOCK, useValue: false },
        { provide: IS_ELECTRON_TOKEN, useValue: false },
        { provide: IS_ANDROID_WEB_VIEW_TOKEN, useValue: false },
        TranslateService,
        TranslateStore,
      ],
    }).compileComponents();

    TestBed.inject(DateTimeFormatService).setUiLanguage(uiLang);
    fixture = TestBed.createComponent(DateTimePickerComponent);
    fixture.componentRef.setInput('selectedTime', '14:30');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
  };

  const getTimeInput = (): HTMLInputElement =>
    fixture.nativeElement.querySelector('.time-form-field input');

  ['en', 'de'].forEach((uiLang) => {
    describe(`with ISO 8601 (24h) and a "${uiLang}" UI`, () => {
      beforeEach(() => setup(uiLang, DateTimeLocales.sv));

      it('shows the time in 24h', () => {
        expect(getTimeInput().type).not.toBe('time');
        expect(getTimeInput().value).toBe('14:30');
      });

      it('emits a typed 24h time as HH:mm, including hours 20-23', () => {
        const emitted: (string | null)[] = [];
        fixture.componentInstance.timeChanged.subscribe((v) => emitted.push(v));

        const input = getTimeInput();
        input.value = '2215';
        input.dispatchEvent(new Event('input'));

        expect(emitted).toEqual(['22:15']);
      });
    });
  });

  it('shows the time defaulted on focus while the field keeps focus', async () => {
    await setup('en', DateTimeLocales.sv);
    // the parent dialogs feed timeChanged back into selectedTime
    fixture.componentInstance.timeChanged.subscribe((v) => {
      fixture.componentRef.setInput('selectedTime', v);
    });
    fixture.componentRef.setInput('selectedTime', null);
    fixture.detectChanges();
    const input = getTimeInput();

    input.focus();
    input.dispatchEvent(new Event('focus'));
    fixture.detectChanges();
    await fixture.whenStable();

    expect(document.activeElement).toBe(input);
    expect(input.value).toMatch(/^\d{2}:00$/);
  });

  it('clears unreadable text on blur, matching the cleared time', async () => {
    await setup('en', DateTimeLocales.sv);
    const emitted: (string | null)[] = [];
    fixture.componentInstance.timeChanged.subscribe((v) => emitted.push(v));
    const input = getTimeInput();

    input.focus();
    input.value = '25';
    input.dispatchEvent(new Event('input'));
    // the app flushes effects while the field still has focus
    fixture.detectChanges();
    input.blur();
    input.dispatchEvent(new Event('blur'));
    fixture.detectChanges();

    expect(emitted).toEqual([null]);
    expect(input.value).toBe('');
  });

  it('does not submit on Enter while the time list is open', async () => {
    await setup('en', DateTimeLocales.sv);
    let submits = 0;
    fixture.componentInstance.enterSubmit.subscribe(() => submits++);
    const input = getTimeInput();
    // MatTimepicker reads the legacy keyCode
    const press = (key: string, keyCode: number): void => {
      input.dispatchEvent(
        new KeyboardEvent('keydown', {
          key,
          keyCode,
          bubbles: true,
        } as KeyboardEventInit),
      );
      fixture.detectChanges();
    };

    press('Enter', 13);
    press('ArrowDown', 40); // opens the list
    expect(document.querySelector('mat-option')).toBeTruthy();
    press('Enter', 13); // picks the active option, must not submit the old time

    expect(submits).toBe(0);
  });

  it('keeps the native input when the configured clock matches the system', async () => {
    await setup('en', DateTimeLocales.en_us);
    expect(getTimeInput().type).toBe('time');
  });
});
