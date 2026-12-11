import {
  ChangeDetectionStrategy,
  Component,
  computed,
  effect,
  inject,
} from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { expandFadeAnimation } from '../../ui/animations/expand.ani';
import { SimpleCounter } from '../simple-counter/simple-counter.model';
import { MatDialog } from '@angular/material/dialog';
import { Task, TaskCopy } from '../tasks/task.model';
import { TaskArchiveOrchestratorService } from '../tasks/task-archive-orchestrator.service';
import { RestoreArchivedTaskService } from '../tasks/restore-archived-task.service';
import { DialogWorklogExportComponent } from '../worklog/dialog-worklog-export/dialog-worklog-export.component';
import { ActivatedRoute, Router } from '@angular/router';
import { WorklogService } from '../worklog/worklog.service';
import { getDateRangeForMonth } from '../../util/get-date-range-for-month';
import { fadeInSlowAnimation } from '../../ui/animations/fade.ani';
import { T } from '../../t.const';
import { WorkContextService } from '../work-context/work-context.service';
import { SimpleCounterService } from '../simple-counter/simple-counter.service';
import { SearchQueryParams } from '../search/search.model';
import { Store } from '@ngrx/store';
import { selectAllProjectColorsAndTitles } from '../project/store/project.selectors';
import { FullPageSpinnerComponent } from '../../ui/full-page-spinner/full-page-spinner.component';
import { KeyValue, KeyValuePipe } from '@angular/common';
import { MatButton, MatIconButton } from '@angular/material/button';
import { MatTooltip } from '@angular/material/tooltip';
import { MatIcon } from '@angular/material/icon';
import { MsToStringPipe } from '../../ui/duration/ms-to-string.pipe';
import { ShortTimePipe } from '../../ui/pipes/short-time.pipe';
import { NumberToMonthPipe } from '../../ui/pipes/number-to-month.pipe';
import { SortPipe } from '../../ui/pipes/sort.pipe';
import { TranslatePipe } from '@ngx-translate/core';
import { DateTimeFormatService } from '../../core/date-time-format/date-time-format.service';
import { DialogViewArchivedTaskComponent } from '../tasks/dialog-view-archived-task/dialog-view-archived-task.component';
import { WorklogTaskRowComponent } from '../worklog/worklog-task-row/worklog-task-row.component';
import { HistoryDayMetaComponent } from './history-day-meta/history-day-meta.component';
import { HistoryDayLabelPipe, HistoryWeekRangePipe } from './history-date.pipes';
import { DateService } from '../../core/date/date.service';
import { GlobalTrackingIntervalService } from '../../core/global-tracking-interval/global-tracking-interval.service';
import { parseDbDateStr } from '../../util/parse-db-date-str';
import {
  WorklogDay,
  WorklogMonth,
  WorklogWeek,
  WorklogYear,
} from '../worklog/worklog.model';
import { sortWorklogDays } from '../worklog/worklog-week/worklog-week.component';
import { DialogRecentlyDeletedComponent } from '../tasks/recently-deleted/dialog-recently-deleted/dialog-recently-deleted.component';

@Component({
  selector: 'history',
  templateUrl: './history.component.html',
  styleUrls: ['./history.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  animations: [expandFadeAnimation, fadeInSlowAnimation],
  imports: [
    FullPageSpinnerComponent,
    MatButton,
    MatIconButton,
    MatTooltip,
    MatIcon,
    KeyValuePipe,
    MsToStringPipe,
    ShortTimePipe,
    NumberToMonthPipe,
    SortPipe,
    HistoryDayLabelPipe,
    HistoryWeekRangePipe,
    TranslatePipe,
    WorklogTaskRowComponent,
    HistoryDayMetaComponent,
  ],
})
export class HistoryComponent {
  private readonly _worklogService = inject(WorklogService);
  private readonly _workContextService = inject(WorkContextService);
  private readonly _simpleCounterService = inject(SimpleCounterService);
  private readonly _taskArchiveOrchestrator = inject(TaskArchiveOrchestratorService);
  private readonly _restoreArchivedTaskService = inject(RestoreArchivedTaskService);
  private readonly _matDialog = inject(MatDialog);
  private readonly _router = inject(Router);
  private readonly _route = inject(ActivatedRoute);
  private readonly _store = inject(Store);
  private readonly _dateService = inject(DateService);
  private readonly _dateTimeFormatService = inject(DateTimeFormatService);
  private readonly _globalTrackingIntervalService = inject(GlobalTrackingIntervalService);
  private readonly _queryParams = toSignal(this._route.queryParams, {
    initialValue: this._route.snapshot.queryParams,
  });

  T: typeof T = T;
  readonly textLocale = this._dateTimeFormatService.textLocale;
  // logical today, updated when the day changes while History stays open
  readonly todayStr = this._globalTrackingIntervalService.todayDateStr;
  readonly worklogData = toSignal(this._worklogService.worklogData$);
  // Under a minute the total renders as "-"; untracked done tasks add 1ms placeholders.
  readonly hasTrackedTime = computed(
    () => (this.worklogData()?.totalTimeSpent ?? 0) >= 60 * 1000,
  );
  readonly hasSeveralYears = computed(
    () => Object.keys(this.worklogData()?.worklog ?? {}).length > 1,
  );
  readonly enabledSimpleCounters = toSignal(
    this._simpleCounterService.enabledSimpleCounters$,
    { initialValue: [] as SimpleCounter[] },
  );
  private readonly _allProjectsColorAndTitle = this._store.selectSignal(
    selectAllProjectColorsAndTitles,
  );
  expanded: { [key: string]: boolean } = {};
  expandedMonths: { [key: string]: boolean } = (() => {
    const [year, month] = this._dateService.todayStr().split('-');
    return { [`${+year}-${+month}`]: true };
  })();

  constructor() {
    // Auto-expand the day (and its containing month) that a deep-link targets
    // via the `dateStr` query param. `_queryParams` is already a signal, so an
    // effect replaces the old subscription + lifecycle hooks.
    effect(() => {
      const { dateStr } = this._queryParams() as SearchQueryParams;
      if (!dateStr) {
        return;
      }
      this.expanded[dateStr] = true;
      const parts = dateStr.split('-');
      if (parts.length === 3) {
        this.expandedMonths[+parts[0] + '-' + +parts[1]] = true;
      }
    });
  }

  // a week crossing a month boundary is listed in both months (#9950)
  isOtherMonth(dateStr: string, monthKey: string): boolean {
    return +dateStr.split('-')[1] !== +monthKey;
  }

  exportData(year: string | number, month: string | number): void {
    const { rangeStart, rangeEnd } = getDateRangeForMonth(+year, +month);
    this._openExportDialog(rangeStart, rangeEnd);
  }

  exportYear(year: string | number): void {
    this._openExportDialog(new Date(+year, 0, 1), new Date(+year, 11, 31, 23, 59, 59));
  }

  // the full week, which can reach into the neighbouring month (#9950)
  exportWeek(week: WorklogWeek): void {
    this._openExportDialog(
      parseDbDateStr(week.startDateStr),
      parseDbDateStr(week.endDateStr),
    );
  }

  exportAllData(): void {
    const worklog = this.worklogData()?.worklog;
    if (!worklog) {
      return;
    }

    const dateStrings = (Object.values(worklog) as WorklogYear[])
      .flatMap((year) => Object.values(year.ent) as WorklogMonth[])
      .flatMap((month) => Object.values(month.ent) as WorklogDay[])
      .map((day) => day.dateStr)
      .sort();

    const firstDate = dateStrings[0];
    const lastDate = dateStrings[dateStrings.length - 1];
    if (!firstDate || !lastDate) {
      return;
    }

    this._openExportDialog(parseDbDateStr(firstDate), parseDbDateStr(lastDate));
  }

  private _openExportDialog(rangeStart: Date, rangeEnd: Date): void {
    this._matDialog.open(DialogWorklogExportComponent, {
      restoreFocus: true,
      panelClass: 'big',
      data: {
        rangeStart,
        rangeEnd,
      },
    });
  }

  openRecentlyDeleted(): void {
    this._matDialog.open(DialogRecentlyDeletedComponent, { restoreFocus: true });
  }

  viewTaskDetails(task: Task): void {
    this._matDialog.open(DialogViewArchivedTaskComponent, {
      restoreFocus: true,
      data: { task },
    });
  }

  // only show the project color dot on the combined "Today" list
  projectColorFor(task: Task): { title: string; color: string } | null {
    if (!this._workContextService.isTodayList) {
      return null;
    }
    return this._allProjectsColorAndTitle()[task.projectId] ?? null;
  }

  async restoreTask(task: TaskCopy): Promise<void> {
    if (await this._restoreArchivedTaskService.confirmAndRestore(task)) {
      // because we navigate away we don't need to worry about updating the worklog itself
      this._router.navigate(['/active/tasks']);
    }
  }

  toggleMonth(yearKey: string, monthKey: string): void {
    const key = yearKey + '-' + monthKey;
    this.expandedMonths[key] = !this.isMonthExpanded(yearKey, monthKey);
  }

  isMonthExpanded(yearKey: string, monthKey: string): boolean {
    return !!this.expandedMonths[yearKey + '-' + monthKey];
  }

  toggleDay(dateStr: string): void {
    this.expanded[dateStr] = !this.isDayExpanded(dateStr);
  }

  isDayExpanded(dateStr: string): boolean {
    return !!this.expanded[dateStr];
  }

  sortWorklogItems = <T extends KeyValue<string, unknown>>(a: T, b: T): number =>
    +b.key - +a.key;

  // newest first by date, as a week's day-of-month keys can cross a month boundary (#9950)
  sortWeekDays = (
    a: KeyValue<string, WorklogDay>,
    b: KeyValue<string, WorklogDay>,
  ): number => sortWorklogDays(b, a);

  async updateTimeSpentTodayForTask(
    task: Task,
    dateStr: string,
    newVal: number | string,
  ): Promise<void> {
    await this._taskArchiveOrchestrator.updateEverywhere(task.id, {
      timeSpentOnDay: {
        ...task.timeSpentOnDay,
        [dateStr]: +newVal,
      },
    });
    this._worklogService.refreshWorklog();
  }
}
