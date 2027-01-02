import {
  AfterViewInit,
  ChangeDetectionStrategy,
  ChangeDetectorRef,
  Component,
  computed,
  effect,
  ElementRef,
  HostBinding,
  HostListener,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MatCalendar, MatCalendarView } from '@angular/material/datepicker';
import { MatIcon } from '@angular/material/icon';
import {
  MatFormField,
  MatLabel,
  MatPrefix,
  MatSuffix,
} from '@angular/material/form-field';
import { MatInput } from '@angular/material/input';
import { MatSelect } from '@angular/material/select';
import { MatOption } from '@angular/material/core';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { T } from '../../t.const';
import { getWeekNumber } from '../../util/get-week-number';
import { DEFAULT_FIRST_DAY_OF_WEEK } from '../../core/locale.constants';
import { DateService } from '../../core/date/date.service';
import { getDbDateStr } from '../../util/get-db-date-str';
import { dateStrToUtcDate } from '../../util/date-str-to-utc-date';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- grandfathered layer-boundary debt
import { GlobalConfigService } from '../../features/config/global-config.service';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- grandfathered layer-boundary debt
import {
  TaskReminderOption,
  TaskReminderOptionId,
} from '../../features/tasks/task.model';
// eslint-disable-next-line @typescript-eslint/no-restricted-imports -- grandfathered layer-boundary debt
import { TASK_REMINDER_OPTIONS } from '../../features/planner/dialog-schedule-task/task-reminder-options.const';
import { TimeStepDirective } from '../time-step/time-step.directive';
import { TimeHourTypeaheadDirective } from '../time-hour-typeahead/time-hour-typeahead.directive';
import { MatTimepicker, MatTimepickerInput } from '@angular/material/timepicker';
import { TimepickerClockStrDirective } from '../timepicker-clock-str/timepicker-clock-str.directive';
import { DateTimeFormatService } from '../../core/date-time-format/date-time-format.service';
import { expandFadeAnimation } from '../animations/expand.ani';
import { fadeAnimation } from '../animations/fade.ani';
import { IS_ELECTRON_TOKEN } from '../../app.constants';
import { IS_ANDROID_WEB_VIEW_TOKEN } from '../../util/is-android-web-view';
import { isImeKeyEvent } from '../../util/is-ime-key-event';

const DEFAULT_TIME = '09:00';

export type QuickAccessId = 'today' | 'tomorrow' | 'nextWeek' | 'nextMonth';

/**
 * Quick access shortcuts, rendered as icon + visible label. The label doubles as
 * the accessible name — an aria-label with richer wording ("Schedule next week")
 * would diverge from the visible text in every locale that translates one string
 * and falls back to English for the other, failing WCAG 2.5.3 (Label in Name).
 */
const QUICK_ACCESS_ITEMS = [
  { id: 'today', icon: 'wb_sunny', label: T.G.TODAY },
  { id: 'tomorrow', icon: 'wb_twilight', label: T.G.TOMORROW },
  { id: 'nextWeek', icon: 'next_week', label: T.G.NEXT_WEEK },
  { id: 'nextMonth', icon: 'bedtime', label: T.G.NEXT_MONTH },
] as const satisfies readonly { id: QuickAccessId; icon: string; label: string }[];

@Component({
  selector: 'datetime-picker',
  standalone: true,
  imports: [
    FormsModule,
    MatCalendar,
    MatIcon,
    MatFormField,
    MatLabel,
    MatPrefix,
    MatSuffix,
    MatInput,
    MatSelect,
    MatOption,
    TranslatePipe,
    TimeStepDirective,
    TimeHourTypeaheadDirective,
    MatTimepicker,
    MatTimepickerInput,
    TimepickerClockStrDirective,
  ],
  templateUrl: './datetime-picker.component.html',
  styleUrl: './datetime-picker.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  animations: [expandFadeAnimation, fadeAnimation],
})
export class DateTimePickerComponent implements AfterViewInit {
  private _dateService = inject(DateService);
  private _globalConfigService = inject(GlobalConfigService);
  private readonly _translate = inject(TranslateService);
  private readonly _cdr = inject(ChangeDetectorRef);
  private _el = inject(ElementRef);
  private readonly _isElectron = inject(IS_ELECTRON_TOKEN);
  private readonly _isAndroidWebView = inject(IS_ANDROID_WEB_VIEW_TOKEN);
  readonly useNativeTimeInput = inject(DateTimeFormatService).useNativeTimeInput;

  // Inputs
  selectedDate = input<Date | null>(null);
  selectedTime = input<string | null>(null);
  selectedReminderCfgId = input<TaskReminderOptionId>(TaskReminderOptionId.DoNotRemind);
  reminderOptions = input<TaskReminderOption[]>(TASK_REMINDER_OPTIONS);
  minDate = input<Date | null>(null);
  timeLabel = input<string>('Time');
  reminderLabel = input<string>(T.F.TASK.D_SCHEDULE_TASK.REMIND_AT);
  showQuickAccess = input<boolean>(true);
  /**
   * The host combines the picked date and time as a logical day (#12012), so a
   * defaulted date must be the logical day the defaulted time belongs to.
   */
  isLogicalDay = input<boolean>(false);
  /**
   * Start the calendar on today when the initial date is overdue, so that Enter
   * reschedules the task instead of saving the old day again (#12434).
   */
  isOpenOnTodayIfPast = input<boolean>(false);

  // Outputs
  dateSelected = output<Date>();
  timeChanged = output<string | null>();
  reminderChanged = output<TaskReminderOptionId>();
  quickAccessClick = output<QuickAccessId>();
  enterSubmit = output<void>();

  // Template variables
  T: typeof T = T;
  quickAccessItems = QUICK_ACCESS_ITEMS;
  isInitValOnTimeFocus = true;
  isShowEnterMsg = false;
  @HostBinding('class.sp-hide-cursor') isKeyboardNavigating = false;
  @HostBinding('class.sp-initial-focus') isInitialFocus = true;

  readonly calendar = viewChild(MatCalendar);
  private readonly _timepicker = viewChild(MatTimepicker);

  readonly isConfigReady = computed(
    () => this._globalConfigService.localization() !== undefined,
  );

  // Week numbers should only be shown when explicitly enabled (iso/us)
  // null/undefined = "none (system default)" = hide week column entirely
  readonly showWeekNumbers = computed(() => {
    const localization = this._globalConfigService.localization();
    const weekNumberSystem = localization?.weekNumberSystem;
    return weekNumberSystem === 'iso' || weekNumberSystem === 'us';
  });

  private _lastView: MatCalendarView | null = null;
  private _viewChangeEffect = effect((onCleanup) => {
    const cal = this.calendar();
    if (cal) {
      this._lastView = cal.currentView;
      // Track localization to re-render when config changes
      this._globalConfigService.localization();
      setTimeout(() => this._renderWeekNumbers(cal));
      const sub = cal.stateChanges.subscribe(() => {
        const viewChanged = cal.currentView !== this._lastView;
        this._lastView = cal.currentView;
        if (viewChanged) {
          this.isInitialFocus = true;
        }
        // Material emits stateChanges before the new month rows have finished
        // rendering. Recompute on the next task rather than observing private
        // DOM mutations for the lifetime of the component.
        setTimeout(() => this._renderWeekNumbers(cal));
        this._cdr.markForCheck();
      });
      onCleanup(() => sub.unsubscribe());
    }
  });

  private _isDayPicked = false;
  private _lastSyncedDate: number | null = null;
  private _syncActiveDateEffect = effect(() => {
    const date = this.selectedDate();
    const dateMs = date ? new Date(date).getTime() : null;

    const cal = this.calendar();
    if (cal) {
      const activeEl = document.activeElement;
      const isCalendarFocused =
        activeEl &&
        this._el.nativeElement.querySelector('mat-calendar')?.contains(activeEl);

      if (!isCalendarFocused) {
        if (dateMs === this._lastSyncedDate) {
          return;
        }
        const isInitialDate = this._lastSyncedDate === null && !this._isDayPicked;
        this._lastSyncedDate = dateMs;

        const todayStr = this._dateService.todayStr();
        const isStartOnToday =
          isInitialDate &&
          this.isOpenOnTodayIfPast() &&
          !!date &&
          getDbDateStr(date) < todayStr;
        const newActiveDate = isStartOnToday
          ? dateStrToUtcDate(todayStr)
          : new Date(date || new Date());
        if (cal.activeDate.getTime() !== newActiveDate.getTime()) {
          cal.activeDate = newActiveDate;
        }
      }
    }
  });

  onDaySelected(date: Date): void {
    this._isDayPicked = true;
    this.dateSelected.emit(date);
  }

  private _timeCheckVal: string | null = null;

  onKeyDownOnCalendar(ev: KeyboardEvent): void {
    this._timeCheckVal = null;
    this.isInitialFocus = false;
    if (ev.code === 'Enter' || ev.code === 'Space') {
      this.isShowEnterMsg = true;
      const cal = this.calendar();
      const selDate = this.selectedDate();
      if (
        cal &&
        selDate &&
        new Date(selDate).getTime() === new Date(cal.activeDate).getTime()
      ) {
        this.enterSubmit.emit();
      }
    } else {
      this.isShowEnterMsg = false;
    }

    if (
      [
        'ArrowUp',
        'ArrowDown',
        'ArrowLeft',
        'ArrowRight',
        'Home',
        'End',
        'PageUp',
        'PageDown',
      ].includes(ev.key)
    ) {
      this.isKeyboardNavigating = true;
      this._cdr.markForCheck();
    }
  }

  onTimeFocus(): void {
    if (!this.selectedTime() && this.isInitValOnTimeFocus) {
      this.isInitValOnTimeFocus = false;

      const now = new Date();
      const inAnHour = new Date(now);
      inAnHour.setHours(inAnHour.getHours() + 1, 0, 0, 0);
      const selDate = this.selectedDate();
      // A picked cell already names a logical day. Shifting its local midnight
      // by the day-start offset would count it as the previous day.
      const targetTime =
        selDate && getDbDateStr(selDate) !== this._dateService.todayStr()
          ? DEFAULT_TIME
          : inAnHour.toTimeString().slice(0, 5);

      if (!selDate) {
        let targetDate = now;
        if (this.isLogicalDay()) {
          targetDate = inAnHour;
          // Invert the host's calendar-day shift using the local clock, including
          // half-hour DST transitions where the next full hour becomes 02:30.
          const hourMinutes = inAnHour.getHours() * 60;
          const clockMinutes = hourMinutes + inAnHour.getMinutes();
          if (clockMinutes * 60_000 < this._dateService.getStartOfNextDayDiffMs()) {
            targetDate.setDate(targetDate.getDate() - 1);
          }
        }
        // mark as synced so the defaulted date doesn't pull the calendar back
        // from the month the user is browsing (#10528)
        this._lastSyncedDate = targetDate.getTime();
        this.dateSelected.emit(targetDate);
      }
      this.timeChanged.emit(targetTime);
    }
  }

  onTimeChange(newTime: string | null): void {
    this.timeChanged.emit(newTime);
  }

  onTimeInputClick(ev: PointerEvent): void {
    // Electron touch (#8986) and the Android WebView (#9956) both focus the
    // native time input without ever opening a picker or raising the IME, so
    // the value is unreachable until we ask for the picker ourselves. Measured
    // on Android 16 / WebView 149: a tap on <input type="time"> leaves
    // mInputShown=false while a text input right next to it raises the
    // keyboard, and showPicker() opens the native clock dialog. Mobile
    // browsers open their own picker on tap, so they keep the default.
    if ((!this._isElectron && !this._isAndroidWebView) || ev.pointerType !== 'touch') {
      return;
    }

    const timeInput = ev.currentTarget;
    if (
      !(timeInput instanceof HTMLInputElement) ||
      typeof timeInput.showPicker !== 'function'
    ) {
      return;
    }

    try {
      timeInput.showPicker();
    } catch {
      // Keep the focused native input as the fallback when no picker is available.
    }
  }

  onReminderChange(newReminder: TaskReminderOptionId): void {
    this.reminderChanged.emit(newReminder);
  }

  onTimeKeyDown(ev: KeyboardEvent): void {
    if (isImeKeyEvent(ev)) return;
    if (ev.key === 'Enter') {
      // Enter in the open list picks an option; the overlay applies it after
      // this handler, so submitting here would save the previous time.
      if (this._timepicker()?.isOpen()) return;
      this.isShowEnterMsg = true;
      if (this._timeCheckVal === this.selectedTime()) {
        this.enterSubmit.emit();
      }
      this._timeCheckVal = this.selectedTime();
    } else {
      this.isShowEnterMsg = false;
    }
  }

  onTimeClear(ev: MouseEvent): void {
    ev.stopPropagation();
    this.timeChanged.emit(null);
    this.reminderChanged.emit(TaskReminderOptionId.DoNotRemind);
    this.isInitValOnTimeFocus = true;
    this._timeCheckVal = null;
  }

  quickAccessBtnClick(ev: MouseEvent, val: QuickAccessId): void {
    ev.preventDefault();
    this.quickAccessClick.emit(val);
  }

  // Week numbers attach to each week row's <tr> as an absolutely positioned
  // cell hanging outside the table's left edge. Row heights come from
  // percentage padding that scales with the table width, so a cell sharing
  // its row aligns at any picker width — a separate fixed-height column
  // cannot.
  private _renderWeekNumbers(cal: MatCalendar<Date>): void {
    const calendarEl = this._el.nativeElement.querySelector(
      '.mat-calendar',
    ) as HTMLElement | null;
    if (!calendarEl) {
      return;
    }

    // null / undefined / 'none' = hide the week column entirely;
    // year and multi-year views have no week rows to attach to.
    const show = this.showWeekNumbers() && cal.currentView === 'month';
    calendarEl.classList.toggle('sp-week-numbers', show);

    const weekRows = Array.from(
      calendarEl.querySelectorAll<HTMLElement>('.mat-calendar-body tr[role="row"]'),
    );
    if (!show || weekRows.length === 0) {
      calendarEl.querySelectorAll('.wk-cell').forEach((cell) => cell.remove());
      return;
    }

    const weekNumbers = this._computeWeekNumbers(cal, weekRows.length);
    weekRows.forEach((row, i) => {
      // Upsert, never skip-if-present: Angular re-renders the rows when the
      // month changes and can reuse <tr> elements.
      let cell = row.querySelector<HTMLElement>(':scope > .wk-cell');
      if (!cell) {
        cell = document.createElement('td');
        cell.className = 'wk-cell';
        cell.setAttribute('aria-hidden', 'true'); // visual aid only
        row.appendChild(cell);
      }
      const num = weekNumbers[i];
      cell.textContent = num === null || num === undefined ? '' : String(num);
    });

    // Header label on the weekday-name row only (the divider row is untouched)
    const headerRow = calendarEl.querySelector('.mat-calendar-table-header tr');
    if (headerRow) {
      let headCell = headerRow.querySelector(':scope > .wk-cell');
      if (!headCell) {
        headCell = document.createElement('th');
        headCell.className = 'wk-cell';
        headCell.setAttribute('aria-hidden', 'true');
        headerRow.appendChild(headCell);
      }
      headCell.textContent = this._translate.instant(T.G.WEEK);
    }
  }

  // Calculate week numbers from MatCalendar's actual month state, deriving
  // each row's dates from the active month instead of parsing localized
  // aria-label text (which fails for non-English locales).
  private _computeWeekNumbers(
    cal: MatCalendar<Date>,
    rowCount: number,
  ): (number | null)[] {
    const localization = this._globalConfigService.localization();
    const weekNumberSystem = localization?.weekNumberSystem as 'iso' | 'us';
    const firstDayOfWeek = this.getFirstDayOfWeek();

    const month = cal.activeDate.getMonth();
    const firstOfMonth = new Date(cal.activeDate.getFullYear(), month, 1);

    // Days to go back to reach the first day of the week containing the 1st
    const daysToWeekStart = (firstOfMonth.getDay() - firstDayOfWeek + 7) % 7;
    const firstWeekRowStart = new Date(firstOfMonth);
    firstWeekRowStart.setDate(firstOfMonth.getDate() - daysToWeekStart);

    const weekNumbers: (number | null)[] = [];
    for (let i = 0; i < rowCount; i++) {
      const daysIntoGrid = i * 7;
      const weekStart = new Date(firstWeekRowStart);
      weekStart.setDate(firstWeekRowStart.getDate() + daysIntoGrid);
      const weekEnd = new Date(weekStart);
      weekEnd.setDate(weekStart.getDate() + 6);
      // Only number rows that contain a date in the current month
      const inCurrentMonth =
        weekStart.getMonth() === month ||
        weekEnd.getMonth() === month ||
        (weekStart.getMonth() < month && weekEnd.getMonth() > month);
      weekNumbers.push(
        inCurrentMonth
          ? getWeekNumber(weekStart, firstDayOfWeek, weekNumberSystem)
          : null,
      );
    }
    return weekNumbers;
  }

  // Get the first day of week from config or default
  private getFirstDayOfWeek(): number {
    const cfg = this._globalConfigService.localization()?.firstDayOfWeek;
    return cfg !== null && cfg !== undefined ? cfg : DEFAULT_FIRST_DAY_OF_WEEK;
  }

  private _lastMouseCoords: { x: number; y: number } | null = null;

  ngAfterViewInit(): void {
    // Focus the active calendar cell when the picker opens
    setTimeout(() => {
      const activeCell = this._el.nativeElement.querySelector(
        '.mat-calendar-body-active',
      ) as HTMLElement;
      if (activeCell) {
        activeCell.focus();
      }
    }, 50);
  }

  @HostListener('mousemove', ['$event'])
  onHostMouseMove(ev: MouseEvent): void {
    this.isInitialFocus = false;
    this._resetKeyboardNav(ev);
  }

  @HostListener('mouseleave', ['$event'])
  onHostMouseLeave(ev: MouseEvent): void {
    this.isKeyboardNavigating = true;
    this._cdr.markForCheck();
  }

  private _resetKeyboardNav(ev: MouseEvent): boolean {
    const coords = { x: ev.clientX, y: ev.clientY };
    if (
      this._lastMouseCoords &&
      this._lastMouseCoords.x === coords.x &&
      this._lastMouseCoords.y === coords.y
    ) {
      return false;
    }
    this._lastMouseCoords = coords;

    if (this.isKeyboardNavigating) {
      this.isKeyboardNavigating = false;
      this._cdr.markForCheck();
    }
    return true;
  }
}
