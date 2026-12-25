import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import { CdkDrag, CdkDragDrop, CdkDropList } from '@angular/cdk/drag-drop';
import { SimpleCounter, SimpleCounterType } from '../simple-counter.model';
import { SimpleCounterService } from '../simple-counter.service';
import { DateService } from '../../../core/date/date.service';
import {
  getAvoidDayCleanCheck,
  getAvoidStartDayStr,
  isAvoidHabit,
} from '../get-simple-counter-streak-duration';
import { GlobalTrackingIntervalService } from '../../../core/global-tracking-interval/global-tracking-interval.service';
import { T } from '../../../t.const';
import { TranslatePipe } from '@ngx-translate/core';
import { MatButtonModule } from '@angular/material/button';
import { MatIconModule } from '@angular/material/icon';
import { MatDialog } from '@angular/material/dialog';
import { DialogSimpleCounterEditComponent } from '../dialog-simple-counter-edit/dialog-simple-counter-edit.component';
import { DialogSimpleCounterEditSettingsComponent } from '../dialog-simple-counter-edit-settings/dialog-simple-counter-edit-settings.component';
import { DialogConfirmComponent } from '../../../ui/dialog-confirm/dialog-confirm.component';
import { EMPTY_SIMPLE_COUNTER } from '../simple-counter.const';
import { MatTooltipModule } from '@angular/material/tooltip';
import { moveItemInArray } from '../../../util/move-item-in-array';
import { dragDelayForTouch } from '../../../util/input-intent';
import { LocaleDatePipe } from 'src/app/ui/pipes/locale-date.pipe';
import { DateTimeFormatService } from 'src/app/core/date-time-format/date-time-format.service';
import { DIALOG_AUTO_FOCUS_TYPING } from '../../../util/dialog-auto-focus';

import { DateAdapter } from '@angular/material/core';
import { toSignal } from '@angular/core/rxjs-interop';
import {
  HeatmapComponent,
  HeatmapData,
  HeatmapGoal,
} from '../../../ui/heatmap/heatmap.component';
import { SegmentedButtonGroupComponent } from '../../../ui/segmented-button-group/segmented-button-group.component';
import { msToString } from '../../../ui/duration/ms-to-string.pipe';
import { HeatmapLegendComponent } from '../../../ui/heatmap/heatmap-legend.component';

interface HabitDay {
  str: string;
  date: Date;
  dow: number;
  weekdayLabel?: string;
}

@Component({
  selector: 'habit-tracker',
  standalone: true,
  imports: [
    CommonModule,
    HeatmapComponent,
    HeatmapLegendComponent,
    SegmentedButtonGroupComponent,
    TranslatePipe,
    MatButtonModule,
    MatIconModule,
    MatTooltipModule,
    CdkDropList,
    CdkDrag,
    LocaleDatePipe,
  ],
  templateUrl: './habit-tracker.component.html',
  styleUrl: './habit-tracker.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HabitTrackerComponent {
  simpleCounters = input.required<SimpleCounter[]>();
  disabledSimpleCounters = input<SimpleCounter[]>([]);

  private _simpleCounterService = inject(SimpleCounterService);
  private _dateTimeFormatService = inject(DateTimeFormatService);
  private _dateService = inject(DateService);
  private _globalTrackingIntervalService = inject(GlobalTrackingIntervalService);
  private _matDialog = inject(MatDialog);

  // Exposed so templates can pass the reactive locale to the now-pure
  // `localeDate` pipe, preserving re-render on a locale change.
  readonly locale = this._dateTimeFormatService.currentLocale;

  showDisabled = signal(false);

  T = T;
  SimpleCounterType = SimpleCounterType;
  dragDelayForTouch = dragDelayForTouch;

  dayOffset = signal(0);
  readonly showHistory = signal(false);
  readonly views = [
    { id: 'weekly', labelKey: T.F.SIMPLE_COUNTER.HABIT_TRACKER.WEEKLY },
    { id: 'history', labelKey: T.MH.HISTORY },
  ];

  private readonly _adapter = inject(DateAdapter);
  private readonly _localeChange = toSignal(this._adapter.localeChanges);

  readonly histories = computed(() => {
    this._localeChange();
    this._globalTrackingIntervalService.todayDateStr();
    const today = this._dateService.getLogicalTodayDate();
    const first = new Date(today.getFullYear(), today.getMonth() - 11, 1);
    const leadingDays = (first.getDay() - this._adapter.getFirstDayOfWeek() + 7) % 7;
    const months = this._adapter.getMonthNames('short');
    const dates: HabitDay[] = [];
    const monthLabels: string[] = [];
    for (const cursor = first; cursor <= today; cursor.setDate(cursor.getDate() + 1)) {
      const date = new Date(cursor);
      const column = Math.floor((leadingDays + dates.length) / 7);
      if (date.getDate() === 1) {
        monthLabels[column] = months[date.getMonth()];
      } else {
        monthLabels[column] ??= '';
      }
      dates.push({ date, str: this._dateService.todayStr(date), dow: date.getDay() });
    }
    return this.simpleCounters().map((counter) => ({
      id: counter.id,
      title: counter.title,
      data: { weeks: this._historyWeeks(counter, dates, leadingDays), monthLabels },
    }));
  });

  private _historyWeeks(
    counter: SimpleCounter,
    dates: HabitDay[],
    leadingDays: number,
  ): HeatmapData['weeks'] {
    const clean = this._avoidDayCleanChecks().get(counter.id);
    const start = getAvoidStartDayStr(counter.countOnDay || {});
    const hasDailyGoal = !!clean || counter.streakMode !== 'weekly-frequency';
    const todayStr = this._globalTrackingIntervalService.todayDateStr();
    const target = counter.streakMinValue || 1;
    const formatValue = (value: number): string =>
      counter.type === SimpleCounterType.StopWatch
        ? msToString(value, true, true) || '0s'
        : String(value);
    const targetLabel = formatValue(target);
    const maxValue = Math.max(
      0,
      ...dates
        .filter((day) => this.isDayEnabled(counter, day.dow))
        .map((day) => this.getVal(counter, day.str)),
    );
    const weeks: HeatmapData['weeks'] = [{ days: Array(leadingDays).fill(null) }];
    for (const { date, str, dow } of dates) {
      if (weeks[weeks.length - 1].days.length === 7) {
        weeks.push({ days: [] });
      }
      const value = this.getVal(counter, str);
      const unscheduled = !this.isDayEnabled(counter, dow);
      const beforeStart = !!clean && (!start || str < start);
      // Scale each habit by its highest visible scheduled-day value.
      // Avoid days settle at day end.
      let level = 0;
      let goal: HeatmapGoal | undefined;
      if (!unscheduled && !beforeStart) {
        const reached = clean ? clean(str) : value >= target;
        if (clean) {
          level = reached ? 4 : 0;
        } else if (value > 0) {
          level = value >= maxValue ? 4 : Math.ceil((3 * value) / maxValue);
        }

        // Before the first entry we have no evidence that a goal was missed.
        if (
          counter.isTrackStreaks &&
          (hasDailyGoal || reached) &&
          (str === todayStr || (start && str >= start))
        ) {
          const pending = str === todayStr && (!clean || value < target);
          goal = {
            valueLabel: targetLabel,
            status: reached ? 'reached' : pending ? 'pending' : 'missed',
          };
        }
      }
      weeks[weeks.length - 1].days.push({
        date,
        dateStr: str,
        level,
        unscheduled,
        beforeStart,
        valueLabel: formatValue(value),
        goal,
      });
    }
    return weeks;
  }

  private _avoidDayCleanChecks = computed(() => {
    const todayStr = this._globalTrackingIntervalService.todayDateStr();
    return new Map(
      this.simpleCounters()
        .filter((counter) => isAvoidHabit(counter))
        .map((counter) => [counter.id, getAvoidDayCleanCheck(counter, todayStr)]),
    );
  });

  days = computed(() => {
    const days: HabitDay[] = [];
    const isoTextLocale = this._dateTimeFormatService.isoTextLocale();
    const weekdayFormatter = isoTextLocale
      ? new Intl.DateTimeFormat(isoTextLocale, { weekday: 'short' })
      : null;
    // Day-change dependency, so the window rolls over instead of freezing at first
    // render (#9072). Also covers sleep and tab throttling, via #5464.
    this._globalTrackingIntervalService.todayDateStr();
    const today = this._dateService.getLogicalTodayDate();
    const offset = this.dayOffset();
    for (let i = 6; i >= 0; i--) {
      const d = new Date(today);
      d.setDate(today.getDate() - i + offset);
      days.push({
        str: this._dateService.todayStr(d),
        date: d,
        dow: d.getDay(),
        weekdayLabel: weekdayFormatter?.format(d),
      });
    }
    return days;
  });

  prevWeek(): void {
    this.dayOffset.update((offset) => offset - 7);
  }

  nextWeek(): void {
    this.dayOffset.update((offset) => Math.min(0, offset + 7));
  }

  resetToToday(): void {
    this.dayOffset.set(0);
  }

  drop(event: CdkDragDrop<SimpleCounter[]>): void {
    if (event.previousIndex === event.currentIndex) {
      return;
    }
    const counters = this.simpleCounters();
    this._simpleCounterService.updateOrder(
      moveItemInArray(counters, event.previousIndex, event.currentIndex).map((c) => c.id),
    );
  }

  dateRangeLabel = computed(() => {
    const days = this.days();
    if (days.length === 0) return '';
    const first = days[0].date;
    const last = days[days.length - 1].date;

    // Spelled-out `month: 'short'` name follows the UI language under the ISO
    // 8601 option (the `sv` sentinel would otherwise leak Swedish). #8987 f/u.
    const locale = this._dateTimeFormatService.textLocale();
    const formatOptions: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric' };
    const firstStr = first.toLocaleDateString(locale, formatOptions);
    const lastStr = last.toLocaleDateString(locale, formatOptions);

    return `${firstStr} - ${lastStr}`;
  });

  private _longPressTimer?: number;
  private _isLongPress = false;
  private _isEditDialogOpen = false;
  private _pendingLongPressAction?: { counter: SimpleCounter; date: string };

  onCellClick(counter: SimpleCounter, date: string, dow: number): void {
    if (!this.isDayEnabled(counter, dow)) {
      return;
    }
    if (this._isLongPress) {
      this._isLongPress = false;
      return;
    }
    // An avoid streak starts at the first entry; a tap before it would move the
    // start back and turn the days in between into clean days.
    if (isAvoidHabit(counter)) {
      const startDayStr =
        getAvoidStartDayStr(counter.countOnDay || {}) ??
        this._globalTrackingIntervalService.todayDateStr();
      if (date < startDayStr) {
        return;
      }
    }

    const currentValue = this.getVal(counter, date);

    if (
      counter.type === SimpleCounterType.ClickCounter ||
      counter.type === SimpleCounterType.RepeatedCountdownReminder
    ) {
      // Simple completion habits toggle, so a mis-click can be undone by clicking
      // again (#9970). Goal-based counters keep incrementing past their goal;
      // exact corrections there go through the right-click/long-press dialog.
      const newVal =
        this.isSimpleCompletion(counter) && currentValue > 0 ? 0 : currentValue + 1;
      this._simpleCounterService.setCounterForDate(counter.id, date, newVal);
    } else {
      // For StopWatch or others, open dialog on left click
      this.openEditDialog(counter, date);
    }
  }

  onCellContextMenu(
    event: MouseEvent,
    counter: SimpleCounter,
    date: string,
    dow: number,
  ): void {
    event.preventDefault();
    if (!this.isDayEnabled(counter, dow)) {
      return;
    }
    this.openEditDialog(counter, date);
  }

  onPressStart(counter: SimpleCounter, date: string, dow: number): void {
    if (!this.isDayEnabled(counter, dow)) {
      return;
    }
    this._isLongPress = false;
    this._pendingLongPressAction = undefined;
    this._longPressTimer = window.setTimeout(() => {
      this._isLongPress = true;
      this._pendingLongPressAction = { counter, date };
    }, 700); // 700ms for long press
  }

  onPressEnd(): void {
    if (this._longPressTimer) {
      window.clearTimeout(this._longPressTimer);
      this._longPressTimer = undefined;
    }

    // If long press was triggered, open dialog on release
    if (this._pendingLongPressAction) {
      const { counter, date } = this._pendingLongPressAction;
      this._pendingLongPressAction = undefined;
      this.openEditDialog(counter, date);
    }
  }

  openEditDialog(counter: SimpleCounter, date: string): void {
    // Android fires a context menu during a long press, so both would open it.
    if (this._isEditDialogOpen) {
      return;
    }
    this._isEditDialogOpen = true;
    const counterCopy = {
      ...counter,
      countOnDay: { ...counter.countOnDay },
    };

    this._matDialog
      .open(DialogSimpleCounterEditComponent, {
        data: { simpleCounter: counterCopy, selectedDate: date },
        restoreFocus: true,
      })
      .afterClosed()
      .subscribe(() => (this._isEditDialogOpen = false));
  }

  isDayEnabled(counter: SimpleCounter, dow: number): boolean {
    if (!counter.isTrackStreaks || counter.streakMode === 'weekly-frequency') {
      return true;
    }
    // Default to 'specific-days' logic
    if (!counter.streakWeekDays) {
      return true;
    }
    return !!counter.streakWeekDays[dow];
  }

  isSimpleCompletion(counter: SimpleCounter): boolean {
    // Simple completion: a habit tracked as a streak whose goal is a single click.
    // Streak tracking is required because the settings dialog clears streakMinValue
    // whenever streaks are off, which would otherwise render plain tallies (the
    // shipped "Coffee Counter" default) as a checkmark and hide their count.
    return (
      counter.type === SimpleCounterType.ClickCounter &&
      !!counter.isTrackStreaks &&
      // in avoid mode a click is a slip, not a completion
      !isAvoidHabit(counter) &&
      (!counter.streakMinValue || counter.streakMinValue === 1)
    );
  }

  isDone(counter: SimpleCounter, day: string): boolean {
    const isAvoidDayClean = this._avoidDayCleanChecks().get(counter.id);
    if (isAvoidDayClean) {
      return isAvoidDayClean(day);
    }
    return this.getVal(counter, day) >= (counter.streakMinValue || 1);
  }

  getVal(counter: SimpleCounter, day: string): number {
    return counter.countOnDay?.[day] ?? 0;
  }

  getDisplayValue(counter: SimpleCounter, day: string): string {
    const value = this.getVal(counter, day);
    if (value === 0) return '';

    // For simple completion, just show checkmark (handled in template)
    if (this.isSimpleCompletion(counter)) {
      return '';
    }

    // For StopWatch, show time
    if (counter.type === SimpleCounterType.StopWatch) {
      // Convert ms to minutes for display
      const minutes = Math.round(value / 60000);
      if (minutes < 60) {
        return `${minutes}m`;
      } else {
        const hours = Math.floor(minutes / 60);
        const mins = minutes % 60;
        return mins > 0 ? `${hours}h${mins}m` : `${hours}h`;
      }
    }

    // For ClickCounter with specific values, show the count
    return value.toString();
  }

  getProgress(counter: SimpleCounter, day: string): number {
    const value = this.getVal(counter, day);
    if (value === 0) return 0;

    const goal = counter.streakMinValue || 1;
    return Math.min(100, (value / goal) * 100);
  }

  addHabit(): void {
    const newHabit = {
      ...EMPTY_SIMPLE_COUNTER,
      isEnabled: true,
    };

    this._matDialog.open(DialogSimpleCounterEditSettingsComponent, {
      autoFocus: DIALOG_AUTO_FOCUS_TYPING,
      data: { simpleCounter: newHabit },
      restoreFocus: true,
      width: '600px',
    });
  }

  openEditSettings(counter: SimpleCounter): void {
    const counterCopy = {
      ...counter,
      countOnDay: { ...counter.countOnDay },
    };

    this._matDialog.open(DialogSimpleCounterEditSettingsComponent, {
      data: { simpleCounter: counterCopy },
      restoreFocus: true,
      width: '600px',
    });
  }

  enableHabit(id: string): void {
    this._simpleCounterService.updateSimpleCounter(id, { isEnabled: true });
  }

  deleteHabit(counter: SimpleCounter): void {
    this._matDialog
      .open(DialogConfirmComponent, {
        restoreFocus: true,
        data: {
          message: T.F.SIMPLE_COUNTER.D_CONFIRM_REMOVE.MSG,
          okTxt: T.F.SIMPLE_COUNTER.D_CONFIRM_REMOVE.OK,
        },
      })
      .afterClosed()
      .subscribe((confirmed: boolean) => {
        if (confirmed) {
          this._simpleCounterService.deleteSimpleCounter(counter.id);
        }
      });
  }
}
