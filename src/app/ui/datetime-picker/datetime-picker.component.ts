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
  ViewContainerRef,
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
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../t.const';
import { DateService } from '../../core/date/date.service';
import { getDbDateStr } from '../../util/get-db-date-str';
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
import { getWeekNumber } from '../../util/get-week-number';
import { DEFAULT_FIRST_DAY_OF_WEEK } from '../../core/locale.constants';
import { DateAdapter } from '@angular/material/core';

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
  private readonly _dateAdapter = inject(DateAdapter);
  private readonly _cdr = inject(ChangeDetectorRef);
  private readonly _viewContainerRef = inject(ViewContainerRef);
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

  // Week numbers for the calendar rows
  weekNumbers: number[] = [];

  private _lastView: MatCalendarView | null = null;
  private _viewChangeEffect = effect((onCleanup) => {
    const cal = this.calendar();
    if (cal) {
      this._lastView = cal.currentView;
      const sub = cal.stateChanges.subscribe(() => {
        if (cal.currentView !== this._lastView) {
          this._lastView = cal.currentView;
          this.isInitialFocus = true;
          this._cdr.markForCheck();
        }
      });
      onCleanup(() => sub.unsubscribe());
    }
  });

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
        this._lastSyncedDate = dateMs;

        const newActiveDate = new Date(date || new Date());
        if (cal.activeDate.getTime() !== newActiveDate.getTime()) {
          cal.activeDate = newActiveDate;
        }
      }
    }
  });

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

  // Calculate and render week numbers for the calendar
  private renderWeekNumbers(): void {
    const calendarEl = this._el.nativeElement.querySelector(
      '.mat-calendar',
    ) as HTMLElement;
    if (!calendarEl) return;

    const localization = this._globalConfigService.localization();
    const firstDayOfWeek = this.getFirstDayOfWeek();
    const weekNumberSystem = localization?.weekNumberSystem;

    // Check if week numbers should be shown
    // null / undefined = "System default" = hide week numbers
    // 'iso' or 'us' = show week numbers with the specified system
    const shouldShowWeekNumbers = weekNumberSystem === 'iso' || weekNumberSystem === 'us';

    if (!shouldShowWeekNumbers) {
      this.weekNumbers = [];
      this._cdr.markForCheck();
      return;
    }

    // Get all week rows (each week is a row in the calendar body)
    const weekRows = calendarEl.querySelectorAll('.mat-calendar-body tr');
    if (weekRows.length === 0) return;

    // Calculate week numbers for each row using DateAdapter arithmetic
    // to avoid locale-dependent parsing issues
    const newWeekNumbers: number[] = [];
    const cal = this.calendar();
    if (!cal) return;

    // Use the calendar's activeDate as the month reference
    const activeDate = cal.activeDate;
    const year = this._dateAdapter.getYear(activeDate);
    const month = this._dateAdapter.getMonth(activeDate);

    weekRows.forEach((row) => {
      // Find the first date cell in this row
      const firstDateCell = row.querySelector('.mat-calendar-body-cell');
      if (firstDateCell) {
        // Get the day number from the cell's text content
        const dayText = firstDateCell.textContent?.trim();
        if (dayText) {
          const day = parseInt(dayText, 10);
          if (!isNaN(day)) {
            // Use DateAdapter to create the date with proper locale handling
            const date = this._dateAdapter.createDate(year, month, day);
            // Verify the date is valid (cell might be from previous/next month)
            if (date && !isNaN(date.getTime())) {
              // Calculate week number for the first cell in the row
              // This ensures week numbers are based on the actual week, not
              // just dates from the current month
              newWeekNumbers.push(getWeekNumber(date, firstDayOfWeek, weekNumberSystem));
            }
          }
        }
      }
    });

    // Pad with empty values to ensure 6 rows for consistent alignment
    // (some months only have 5 weeks, calendar shows empty rows)
    while (newWeekNumbers.length < 6) {
      newWeekNumbers.push(-1); // -1 indicates a blank row
    }

    this.weekNumbers = newWeekNumbers;
    this._cdr.markForCheck();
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
      // Render week numbers after the calendar is rendered
      setTimeout(() => this.renderWeekNumbers(), 100);

      // Set up a MutationObserver to detect when the calendar view changes
      const calendarEl = this._el.nativeElement.querySelector('.mat-calendar');
      if (calendarEl) {
        const observer = new MutationObserver(() => {
          this.renderWeekNumbers();
        });
        observer.observe(calendarEl, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ['class'],
        });
        // Store the observer to disconnect later if needed
        (this as any)._weekNumberObserver = observer;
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
