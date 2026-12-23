import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  ElementRef,
  inject,
  input,
  viewChild,
  viewChildren,
  signal,
  linkedSignal,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { DateAdapter } from '@angular/material/core';
import { TranslateService, TranslateStore } from '@ngx-translate/core';
import { T } from '../../t.const';
import { getPluralKey } from '../../util/get-plural-key';
import { msToString } from '../duration/ms-to-string.pipe';
import { DateTimeFormatService } from '../../core/date-time-format/date-time-format.service';
import { safeFormatDate } from '../../util/safe-format-date';
import { HeatmapLegendComponent } from './heatmap-legend.component';

export interface DayData {
  date: Date;
  dateStr: string;
  taskCount: number;
  timeSpent: number;
  level: number; // 0-4 for color intensity
}

export interface HeatmapGoal {
  valueLabel: string;
  status: 'reached' | 'missed' | 'pending';
}

const GOAL_STATUS_LABELS: Record<HeatmapGoal['status'], string> = {
  reached: T.HEATMAP.GOAL_REACHED,
  missed: T.HEATMAP.GOAL_NOT_REACHED,
  pending: T.HEATMAP.GOAL_IN_PROGRESS,
};

type HeatmapDay =
  | DayData
  | (Pick<DayData, 'date' | 'dateStr' | 'level'> & {
      valueLabel: string;
      unscheduled: boolean;
      goal?: HeatmapGoal;
    });

export interface WeekData<D extends HeatmapDay = DayData> {
  days: (D | null)[];
}

export interface HeatmapData {
  weeks: WeekData<HeatmapDay>[];
  monthLabels: string[];
}

@Component({
  selector: 'heatmap',
  templateUrl: './heatmap.component.html',
  styleUrls: ['./heatmap.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  standalone: true,
  imports: [HeatmapLegendComponent],
})
export class HeatmapComponent {
  private readonly _dateAdapter = inject(DateAdapter);
  private readonly _translateService = inject(TranslateService);
  private readonly _translateStore = inject(TranslateStore);
  private readonly _dateTimeFormatService = inject(DateTimeFormatService);

  readonly data = input.required<HeatmapData | null>();
  readonly weeklyLabels = input(false);
  readonly label = input<string>('');
  readonly showLegend = input<boolean>(true);
  readonly showMissedGoalMarkers = input(false);
  readonly scrollToEnd = input<boolean>(false);
  /** `dateStr` of the day to bring into view, where the data has it. */
  readonly scrollToDay = input<string>();

  private readonly _scrollableContent =
    viewChild<ElementRef<HTMLElement>>('scrollableContent');
  private readonly _weekEls = viewChildren<ElementRef<HTMLElement>>('weekEl');
  // An index, so that new data for the same weeks doesn't scroll again.
  private readonly _scrollToWeekIndex = computed(() => {
    const dateStr = this.scrollToDay();
    const weeks = (dateStr && this.data()?.weeks) || [];
    return weeks.findIndex((week) => week.days.some((day) => day?.dateStr === dateStr));
  });

  // A running stopwatch changes the values every second. Keep the user's scroll
  // position and keyboard focus until the displayed range changes.
  private readonly _lastWeek = computed(() =>
    this.data()
      ?.weeks.at(-1)
      ?.days.map((day) => day?.dateStr)
      .join(),
  );

  constructor() {
    effect(() => {
      const lastWeek = this._lastWeek();
      const scrollEl = this._scrollableContent()?.nativeElement;
      if (lastWeek && scrollEl && this.scrollToEnd()) {
        // Use setTimeout to ensure DOM is updated
        setTimeout(() => {
          scrollEl.scrollTo({ left: scrollEl.scrollWidth, behavior: 'instant' });
        });
      }
    });

    afterRenderEffect(() => {
      const scrollEl = this._scrollableContent()?.nativeElement;
      const weekEl = this._weekEls()[this._scrollToWeekIndex()]?.nativeElement;
      if (scrollEl && weekEl) {
        // Not `scrollIntoView()`, which would scroll the page, too.
        const view = scrollEl.getBoundingClientRect();
        const week = weekEl.getBoundingClientRect();
        const left =
          Math.max(0, week.right - view.right) + Math.min(0, week.left - view.left);
        scrollEl.scrollBy({ left, behavior: 'instant' });
      }
    });
  }

  /** Emits whenever the date locale changes so locale-derived labels re-compute. */
  private readonly _localeChange = toSignal(this._dateAdapter.localeChanges, {
    initialValue: null,
  });

  /** Emits whenever the UI language changes so translated labels re-compute. */
  private readonly _langChange = toSignal(this._translateService.onLangChange, {
    initialValue: null,
  });

  readonly dayLabels = computed(() => {
    this._localeChange();
    const allDays = this._dateAdapter.getDayOfWeekNames('short');
    const firstDay = this._dateAdapter.getFirstDayOfWeek();
    return [...allDays.slice(firstDay), ...allDays.slice(0, firstDay)];
  });

  /**
   * Day tooltips keyed by `dateStr`. Pre-computed rather than resolved per cell so
   * a full year of days costs one translation pass instead of ~365 per render.
   */
  private readonly _dayTitles = computed(() => {
    this._langChange();
    const locale = this._dateTimeFormatService.currentLocale();
    const titles = new Map<string, string>();
    for (const week of this.data()?.weeks ?? []) {
      for (const day of week.days) {
        if (day) {
          titles.set(day.dateStr, this._buildDayTitle(day, locale));
        }
      }
    }
    return titles;
  });

  private readonly _cells = viewChildren<ElementRef<HTMLElement>>('cell');
  private readonly _initialIndex = computed(() => {
    const weeks = this.data()?.weeks ?? [];
    const weekIndex = this._scrollToWeekIndex();
    if (weekIndex >= 0) {
      const dayIndex = weeks[weekIndex].days.findIndex(
        (day) => day?.dateStr === this.scrollToDay(),
      );
      const weekStartIndex = weekIndex * 7;
      return weekStartIndex + dayIndex;
    }
    const lastWeekStart = (weeks.length - 1) * 7;
    return lastWeekStart + (weeks.at(-1)?.days.map(Boolean).lastIndexOf(true) ?? -1);
  });
  readonly activeIndex = linkedSignal(this._initialIndex);
  readonly inspected = signal<HeatmapDay | null>(null);

  readonly hovered = signal<{ day: HeatmapDay; top: number; position: number } | null>(
    null,
  );

  showHover(
    event: PointerEvent,
    cell: HTMLElement,
    container: HTMLElement,
    day: HeatmapDay | null,
  ): void {
    if (!this.weeklyLabels() || event.pointerType === 'touch') return;
    if (!day) {
      this.hovered.set(null);
      return;
    }
    const rect = cell.getBoundingClientRect();
    const bounds = container.getBoundingClientRect();
    // Align by the same fraction of the tooltip and the grid to stay inside either edge.
    const center = (rect.left + rect.right) / 2;
    this.hovered.set({
      day,
      top: rect.top - bounds.top,
      position: ((center - bounds.left) / bounds.width) * 100,
    });
  }

  moveFocus(event: KeyboardEvent, index: number): void {
    const offsets: Record<string, number> = {
      ArrowLeft: -7,
      ArrowRight: 7,
      ArrowUp: -1,
      ArrowDown: 1,
    };
    const offset = offsets[event.key];
    if (!offset) return;
    event.preventDefault();
    const next = index + offset;
    if (this.data()?.weeks[Math.floor(next / 7)]?.days[next % 7]) {
      this._cells()[next].nativeElement.focus();
    }
  }

  getDayClass(day: HeatmapDay | null): string {
    if (!day) {
      return 'day empty';
    }
    if ('unscheduled' in day && day.unscheduled) return 'day unscheduled';
    const missed =
      this.showMissedGoalMarkers() && 'goal' in day && day.goal?.status === 'missed';
    return `day level-${day.level}${missed ? ' goal-missed' : ''}`;
  }

  getDayTitle(day: HeatmapDay | null): string {
    if (!day) {
      return '';
    }
    return this._dayTitles().get(day.dateStr) ?? '';
  }

  private _buildDayTitle(day: HeatmapDay, locale: string): string {
    if ('valueLabel' in day) {
      const dateAndValue = `${safeFormatDate(day.date, 'mediumDate', locale)} · ${day.valueLabel}`;
      if (day.unscheduled) {
        return `${dateAndValue} · ${this._translateService.instant(T.HEATMAP.NOT_SCHEDULED)}`;
      }
      if (day.goal) {
        const status = this._translateService.instant(
          GOAL_STATUS_LABELS[day.goal.status],
        );
        return `${dateAndValue} / ${day.goal.valueLabel} · ${status}`;
      }
      return dateAndValue;
    }
    const key = getPluralKey(
      this._translateService,
      this._translateStore,
      day.taskCount,
      'HEATMAP.DAY_TOOLTIP',
    );
    return this._translateService.instant(key, {
      date: safeFormatDate(day.date, 'shortDate', locale),
      taskCount: day.taskCount,
      timeSpent: msToString(day.timeSpent),
    });
  }
}
