import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  signal,
} from '@angular/core';
import { toObservable, toSignal } from '@angular/core/rxjs-interop';
import { WorklogService } from '../../worklog/worklog.service';
import { WorkContextService } from '../../work-context/work-context.service';
import { combineLatestWith, map, tap } from 'rxjs/operators';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { T } from '../../../t.const';
import { MatIconButton } from '@angular/material/button';
import { MatTooltip } from '@angular/material/tooltip';
import { MatIcon } from '@angular/material/icon';
import { DateService } from '../../../core/date/date.service';
import { SnackService } from '../../../core/snack/snack.service';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { ShareService } from '../../../core/share/share.service';
import {
  DayData,
  WeekData,
  HeatmapComponent,
} from '../../../ui/heatmap/heatmap.component';
import { DateAdapter } from '@angular/material/core';
import { Worklog } from '../../worklog/worklog.model';
import { Log } from '../../../core/log';

interface YearlyActivityData {
  dayMap: Map<string, DayData>;
  startDate: Date;
  endDate: Date;
}

@Component({
  selector: 'activity-heatmap',
  templateUrl: './activity-heatmap.component.html',
  styleUrls: ['./activity-heatmap.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [HeatmapComponent, TranslatePipe, MatIconButton, MatTooltip, MatIcon],
})
export class ActivityHeatmapComponent {
  private readonly _worklogService = inject(WorklogService);
  private readonly _workContextService = inject(WorkContextService);
  private readonly _snackService = inject(SnackService);
  private readonly _shareService = inject(ShareService);
  private readonly _dateAdapter = inject(DateAdapter);
  private readonly _translateService = inject(TranslateService);
  private readonly _userSelectedYear = signal<number | null>(null);
  readonly todayStr = inject(DateService).todayStr();
  availableYears = signal<number[]>([]);
  selectedYear = computed(() => {
    const userSelection = this._userSelectedYear();
    const availableYears = this.availableYears();
    // If user has made a selection and it's valid, use it
    if (userSelection !== null && availableYears.includes(userSelection)) {
      return userSelection;
    }
    // Otherwise, default to most recent year with data or the current year
    return availableYears.length > 0 ? availableYears[0] : new Date().getFullYear();
  });
  // The stepper skips years without worklog entries, which would show an empty grid.
  olderYear = computed(() => this._adjacentYear(1));
  newerYear = computed(() => this._adjacentYear(-1));
  T: typeof T = T;
  weeks: WeekData[] = [];
  isSharing = signal(false);
  private readonly _activeWorkContextTitle = toSignal(
    this._workContextService.activeWorkContextTitle$,
    { initialValue: '' },
  );

  onYearChange(year: number | null): void {
    if (year !== null) {
      this._userSelectedYear.set(year); // Only update user selection
    }
  }

  /** `offset` 1 is the next older year: `availableYears` is sorted newest first. */
  private _adjacentYear(offset: 1 | -1): number | null {
    const years = this.availableYears();
    const i = years.indexOf(this.selectedYear());
    return i === -1 ? null : (years[i + offset] ?? null);
  }

  /** Emits whenever the date locale changes so locale-derived labels re-compute. */
  private readonly _localeChange = toSignal(this._dateAdapter.localeChanges, {
    initialValue: null,
  });

  // Day labels adjusted for first day of week
  readonly dayLabels = computed(() => {
    this._localeChange();
    const allDays = this._dateAdapter.getDayOfWeekNames('short');
    const firstDay = this._dateAdapter.getFirstDayOfWeek();
    return [...allDays.slice(firstDay), ...allDays.slice(0, firstDay)];
  });

  // Raw data signals
  private readonly _rawHeatmapData = toSignal(
    this._worklogService.worklog$.pipe(
      combineLatestWith(toObservable(this.selectedYear)),
      tap(([worklog]) => {
        // Only side effect: update available years
        const yearsWithData = this._extractAvailableYearsFromWorklog(worklog);
        this.availableYears.set(yearsWithData);
        // No selectedYear mutation here!
      }),
      map(([worklog]) => {
        return this._buildHeatmapDataFromWorklog(worklog, this.selectedYear());
      }),
    ),
    { initialValue: null },
  );

  // Compute heatmap data - reacts to both data changes AND firstDayOfWeek setting changes
  heatmapData = computed(() => {
    const rawData = this._rawHeatmapData();
    this._localeChange();
    const firstDay = this._dateAdapter.getFirstDayOfWeek();

    if (!rawData || !rawData.dayMap) {
      return null;
    }

    // Rebuild the weeks grid with the current firstDayOfWeek setting
    return this._buildWeeksGrid(
      rawData.dayMap,
      rawData.startDate,
      rawData.endDate,
      firstDay,
    );
  });

  private _buildHeatmapDataFromWorklog(
    worklog: Worklog,
    year: number,
  ): YearlyActivityData | null {
    if (!worklog) {
      return null;
    }
    // Day map contains properties for each day of the year, regardless
    // whether that day has any logged work or not
    const dayMap = new Map<string, DayData>();
    const startDate = new Date(year, 0, 1);
    const endDate = new Date(year, 11, 31);

    // Initialize all days in the specified year
    const curDate = new Date(startDate);
    while (curDate <= endDate) {
      const dateStr = getDbDateStr(curDate);
      dayMap.set(dateStr, {
        date: new Date(curDate),
        dateStr,
        taskCount: 0,
        timeSpent: 0,
        level: 0,
      });
      curDate.setDate(curDate.getDate() + 1);
    }

    // Extract data from worklog for the specified year
    let maxTasks = 0;
    let maxTime = 0;
    const yearData = worklog[year];
    if (yearData && yearData.ent) {
      Object.keys(yearData.ent).forEach((monthKey) => {
        const month = +monthKey;
        const monthData = yearData.ent[month];
        if (monthData && monthData.ent) {
          Object.keys(monthData.ent).forEach((dayKey) => {
            const day = +dayKey;
            const dayData = monthData.ent[day];
            if (dayData) {
              const dateStr = dayData.dateStr;
              const existing = dayMap.get(dateStr);
              if (existing) {
                // Only count entries that are marked done or have tracked work time on this day,
                // ignoring synthetic placeholder entries created by mapArchiveToWorklog.
                const activeEntries = dayData.logEntries.filter(
                  (entry) =>
                    entry.task.isDone ||
                    (entry.task.timeSpentOnDay?.[dayData.dateStr] ?? 0) > 0,
                );
                const taskCount = activeEntries.length;
                const timeSpent = taskCount > 0 ? dayData.timeSpent : 0;
                existing.taskCount = taskCount;
                existing.timeSpent = timeSpent;
                maxTasks = Math.max(maxTasks, taskCount);
                maxTime = Math.max(maxTime, timeSpent);
              }
            }
          });
        }
      });
    }

    // Calculate levels
    dayMap.forEach((day) => {
      if (day.taskCount === 0 && day.timeSpent === 0) {
        day.level = 0;
      } else {
        const taskRatio = maxTasks > 0 ? day.taskCount / maxTasks : 0;
        const timeRatio = maxTime > 0 ? day.timeSpent / maxTime : 0;
        // eslint-disable-next-line no-mixed-operators
        const combinedRatio = timeRatio * 0.8 + taskRatio * 0.2;

        if (combinedRatio > 0.75) {
          day.level = 4;
        } else if (combinedRatio > 0.5) {
          day.level = 3;
        } else if (combinedRatio > 0.25) {
          day.level = 2;
        } else {
          day.level = 1;
        }
      }
    });
    return {
      dayMap,
      startDate,
      endDate,
    };
  }

  private _buildWeeksGrid(
    dayMap: Map<string, DayData>,
    startDate: Date,
    endDate: Date,
    firstDayOfWeek: number = 0,
  ): { weeks: WeekData[]; monthLabels: string[] } {
    const weeks: WeekData[] = [];
    const monthLabels: string[] = [];
    const monthNames = this._dateAdapter.getMonthNames('short');
    let currentMonth = -1;

    // Find the first day (based on firstDayOfWeek setting) before or on the start date
    const firstDay = new Date(startDate);
    const dayOfWeek = firstDay.getDay();
    // Calculate days to go back to reach the first day of the week
    const daysToGoBack = (dayOfWeek - firstDayOfWeek + 7) % 7;
    firstDay.setDate(firstDay.getDate() - daysToGoBack);

    // Build weeks
    const currentDate = new Date(firstDay);
    let weekCount = 0;

    while (currentDate <= endDate || weeks.length === 0) {
      const week: WeekData = { days: [] };

      // Add 7 days for this week
      for (let i = 0; i < 7; i++) {
        const dateStr = getDbDateStr(currentDate);
        const dayData = dayMap.get(dateStr);

        // Only include days within our range
        if (currentDate >= startDate && currentDate <= endDate) {
          week.days.push(dayData || null);

          // Track month changes for labels
          const month = currentDate.getMonth();
          if (month !== currentMonth && currentDate.getDate() <= 7 && weekCount > 0) {
            // Add month label at the start of the month
            monthLabels.push(monthNames[month]);
            currentMonth = month;
          } else if (monthLabels.length === 0 && weekCount === 0) {
            // Add first month
            monthLabels.push(monthNames[month]);
            currentMonth = month;
          }
        } else {
          week.days.push(null);
        }

        currentDate.setDate(currentDate.getDate() + 1);
      }

      weeks.push(week);
      weekCount++;

      // Safety limit
      if (weeks.length > 54) {
        break;
      }
    }

    return { weeks, monthLabels };
  }

  private _extractAvailableYearsFromWorklog(worklog: Worklog): number[] {
    if (!worklog) return [];
    const yearSet = new Set<number>();
    const curYear = new Date().getFullYear();
    Object.keys(worklog).forEach((key) => {
      const year = parseInt(key, 10);
      if (!isNaN(year) && year <= curYear) {
        // Check if this year has any data
        const yearData = worklog[year];
        if (yearData && yearData.ent && Object.keys(yearData.ent).length > 0) {
          yearSet.add(year);
        }
      }
    });
    return Array.from(yearSet).sort((a, b) => b - a);
  }

  async shareHeatmap(): Promise<void> {
    const data = this.heatmapData();
    if (!data) {
      return;
    }

    this.isSharing.set(true);

    try {
      // Render heatmap to canvas
      const contextTitle = this._activeWorkContextTitle();
      const canvas = this._renderToCanvas(data, contextTitle);

      const result = await this._shareService.shareCanvasImage({
        canvas,
        filename: 'activity-heatmap.png',
        shareTitle: this._translateService.instant(T.F.METRIC.CMP.ACTIVITY_HEATMAP),
      });

      if (result.success) {
        if (result.target === 'download') {
          const canOpen = this._shareService.canOpenDownloadResult(result);
          const actionConfig = canOpen
            ? {
                actionStr: T.GLOBAL_SNACK.FILE_DOWNLOADED_BTN,
                actionFn: () => {
                  void this._shareService.openDownloadResult(result);
                },
              }
            : {};
          this._snackService.open({
            type: 'SUCCESS',
            msg: result.path
              ? T.F.METRIC.CMP.HEATMAP_SHARED_TO_PATH
              : T.F.METRIC.CMP.HEATMAP_SHARED_TO_DEVICE,
            translateParams: result.path ? { path: result.path } : {},
            ...actionConfig,
          });
        }
      } else if (result.error && result.error !== 'Share cancelled') {
        Log.err('Share failed:', result.error);
        this._snackService.open({
          type: 'ERROR',
          msg: T.F.METRIC.CMP.HEATMAP_SHARE_FAILED,
        });
      }
    } catch (error: any) {
      const isAbort = error?.name === 'AbortError' || error?.error === 'Share cancelled';
      if (!isAbort) {
        Log.err('Share failed:', error);
        this._snackService.open({
          type: 'ERROR',
          msg: T.F.METRIC.CMP.HEATMAP_SHARE_FAILED,
        });
      }
    } finally {
      this.isSharing.set(false);
    }
  }

  private _renderToCanvas(
    data: {
      weeks: WeekData[];
      monthLabels: string[];
    },
    contextTitle: string,
  ): HTMLCanvasElement {
    const cellSize = 12;
    const gap = 2;
    const dayLabelWidth = 40;
    const monthLabelHeight = 20;
    const padding = 16;
    const weekHeight = 7 * (cellSize + gap);
    const doublePadding = padding * 2;
    const heatmapHeight = monthLabelHeight + weekHeight;
    const baseCanvasHeight = heatmapHeight + doublePadding;
    const taglineHeight = 32;

    // Calculate dimensions
    const numWeeks = data.weeks.length;
    const weeksWidth = numWeeks * (cellSize + gap);
    const canvasWidth = dayLabelWidth + weeksWidth + doublePadding;
    const canvasHeight = baseCanvasHeight + taglineHeight;

    // Create canvas
    const canvas = document.createElement('canvas');
    canvas.width = canvasWidth;
    canvas.height = canvasHeight;
    const ctx = canvas.getContext('2d')!;

    // Background
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvasWidth, canvasHeight);

    // Day labels (Sun, Mon, etc.)
    ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
    ctx.font = '10px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    const dayNames = this.dayLabels();
    dayNames.forEach((day, i) => {
      // eslint-disable-next-line no-mixed-operators
      const y = padding + monthLabelHeight + i * (cellSize + gap) + cellSize / 2;
      ctx.fillText(day, padding + dayLabelWidth - 4, y);
    });

    // Month labels
    ctx.font = '12px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    data.monthLabels.forEach((month, i) => {
      // eslint-disable-next-line no-mixed-operators
      const x = padding + dayLabelWidth + i * 4 * (cellSize + gap);
      ctx.fillText(month, x, padding);
    });

    // Get primary color from CSS variable or use default
    const primaryColor =
      getComputedStyle(document.documentElement).getPropertyValue('--c-primary').trim() ||
      '#3f51b5';

    // Draw heatmap cells
    data.weeks.forEach((week, weekIndex) => {
      week.days.forEach((day, dayIndex) => {
        if (day) {
          // eslint-disable-next-line no-mixed-operators
          const x = padding + dayLabelWidth + weekIndex * (cellSize + gap);
          // eslint-disable-next-line no-mixed-operators
          const y = padding + monthLabelHeight + dayIndex * (cellSize + gap);

          // Set color based on level
          if (day.level === 0) {
            ctx.fillStyle = 'rgba(0, 0, 0, 0.05)';
          } else {
            // Mix primary color with transparency
            const opacity = day.level * 0.2; // 0.2, 0.4, 0.6, 0.8, 1.0
            ctx.fillStyle = this._mixColor(primaryColor, opacity);
          }

          // Draw rounded rectangle
          this._roundRect(ctx, x, y, cellSize, cellSize, 2);
        }
      });
    });

    const normalizedTitle = contextTitle?.trim().length
      ? contextTitle.trim()
      : 'Super Productivity';
    const shareLabel = this._translateService.instant(
      T.F.METRIC.CMP.HEATMAP_SHARE_TAGLINE,
      { title: normalizedTitle },
    );

    ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
    ctx.font = '14px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const taglineOffset = taglineHeight / 2;
    const taglineY = baseCanvasHeight + taglineOffset;
    ctx.fillText(shareLabel, canvasWidth / 2, taglineY);

    return canvas;
  }

  private _mixColor(color: string, opacity: number): string {
    // Simple color mixing - assumes hex or rgb color
    if (color.startsWith('#')) {
      // Convert hex to rgb
      const r = parseInt(color.slice(1, 3), 16);
      const g = parseInt(color.slice(3, 5), 16);
      const b = parseInt(color.slice(5, 7), 16);
      return `rgba(${r}, ${g}, ${b}, ${opacity})`;
    }
    // Assume it's already in rgb/rgba format
    return color.replace(
      /rgba?\([^)]+\)/,
      `rgba(${color.match(/\d+/g)?.slice(0, 3).join(',')}, ${opacity})`,
    );
  }

  private _roundRect(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    width: number,
    height: number,
    radius: number,
  ): void {
    ctx.beginPath();
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + width - radius, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + radius);
    ctx.lineTo(x + width, y + height - radius);
    ctx.quadraticCurveTo(x + width, y + height, x + width - radius, y + height);
    ctx.lineTo(x + radius, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
    ctx.closePath();
    ctx.fill();
  }
}
