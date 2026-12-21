import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { ChartConfiguration, ChartType } from 'chart.js';
import { MetricService } from './metric.service';
import { toSignal } from '@angular/core/rxjs-interop';
import { fadeAnimation } from '../../ui/animations/fade.ani';
import { T } from '../../t.const';
import { ProjectMetricsService } from './project-metrics.service';
import { AllTasksMetricsService } from './all-tasks-metrics.service';
import { WorkContextService } from '../work-context/work-context.service';
import { WorkContextType } from '../work-context/work-context.model';
import { LazyChartComponent } from './lazy-chart/lazy-chart.component';
import { TranslatePipe } from '@ngx-translate/core';
import { ActivityHeatmapComponent } from './activity-heatmap/activity-heatmap.component';
import { ShareButtonComponent } from '../../core/share/share-button/share-button.component';
import { ShareFormatter } from '../../core/share/share-formatter';
import { SharePayload } from '../../core/share/share.model';
import { TODAY_TAG } from '../tag/tag.const';
import { Router } from '@angular/router';
import { MatButton } from '@angular/material/button';
import { GlobalConfigService } from '../config/global-config.service';
import { AppFeaturesConfig } from '../config/global-config.model';
import { MetricSummaryComponent } from './metric-summary/metric-summary.component';

@Component({
  selector: 'metric',
  templateUrl: './metric.component.html',
  styleUrls: ['./metric.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  animations: [fadeAnimation],
  providers: [ProjectMetricsService, AllTasksMetricsService],
  imports: [
    LazyChartComponent,
    TranslatePipe,
    ActivityHeatmapComponent,
    ShareButtonComponent,
    MatButton,
    MetricSummaryComponent,
  ],
})
export class MetricComponent {
  workContextService = inject(WorkContextService);
  metricService = inject(MetricService);
  projectMetricsService = inject(ProjectMetricsService);
  allTasksMetricsService = inject(AllTasksMetricsService);
  private readonly _globalConfigService = inject(GlobalConfigService);
  private readonly _router = inject(Router);

  T: typeof T = T;

  activeWorkContext = toSignal(this.workContextService.activeWorkContext$);

  /**
   * Whether the active work context is the global "Today / all tasks" view.
   * Drives the metrics service selection (AllTasks vs Project), the view title,
   * and whether the global charts are shown (global charts only make sense in Today).
   */
  isShowingAllTasks = computed(() => {
    const context = this.activeWorkContext();
    return context?.type === WorkContextType.TAG && context.id === TODAY_TAG.id;
  });

  /**
   * The button turns the synced daily-summary feature on when it is off, so the
   * label says so instead of promising only navigation.
   */
  dailySummaryBtnLabel = computed(() =>
    this._globalConfigService.appFeatures().isFinishDayEnabled
      ? this.T.F.METRIC.CMP.OPEN_DAILY_SUMMARY
      : this.T.F.METRIC.CMP.ENABLE_DAILY_SUMMARY,
  );

  /**
   * Dynamic title that changes based on context
   */
  metricsTitle = computed(() => {
    return this.isShowingAllTasks() ? this.T.PM.ALL_TASKS_TITLE : this.T.PM.TITLE;
  });

  simpleClickCounterData = toSignal(this.metricService.getSimpleClickCounterMetrics$());

  simpleCounterStopWatchData = toSignal(
    this.metricService.getSimpleCounterStopwatchMetrics$(),
  );

  focusSessionData = toSignal(this.metricService.getFocusSessionMetrics$());

  evaluationData = toSignal(this.metricService.getEvaluationMetrics$());

  lineChartOptions: ChartConfiguration<
    'line',
    (number | undefined)[],
    string
  >['options'] = {
    responsive: true,
    scales: {
      y: {
        ticks: {
          precision: 0,
        },
      },
    },
  };
  // Fixed 0-4 axis so the 1-4 impact and 1-3 energy ratings read on the same scale.
  evaluationChartOptions: ChartConfiguration<
    'line',
    (number | undefined)[],
    string
  >['options'] = {
    responsive: true,
    scales: {
      y: {
        min: 0,
        max: 4,
        ticks: {
          stepSize: 1,
        },
      },
    },
  };
  lineChartType: ChartType = 'line';

  /**
   * Simple metrics signal that switches between AllTasksMetricsService and ProjectMetricsService
   * based on the current context
   */
  simpleMetrics = computed(() => {
    return this.isShowingAllTasks()
      ? this.allTasksMetricsService.simpleMetrics()
      : this.projectMetricsService.simpleMetrics();
  });

  sharePayload = computed<SharePayload>(() => {
    const sm = this.simpleMetrics();
    const workContext = this.activeWorkContext();

    if (!sm) {
      return ShareFormatter.formatPromotion();
    }

    return ShareFormatter.formatWorkSummary(
      {
        totalTimeSpent: sm.timeSpent,
        tasksCompleted: sm.nrOfCompletedTasks,
        dateRange: {
          start: sm.start,
          end: sm.end,
        },
        projectName: workContext?.title,
        // only the numbers the page summary shows
        detailedMetrics: {
          totalTasks: sm.nrOfAllTasks,
          daysWorked: sm.daysWorked,
          avgTimeSpentOnDay: sm.avgTimeSpentOnDay,
          avgTimeSpentOnTask: sm.avgTimeSpentOnTask,
          avgBreakTime: sm.avgBreakTime,
        },
      },
      {
        includeUTM: true,
        includeHashtags: true,
      },
    );
  });

  /**
   * The evaluation form lives on the daily summary, which new installs ship
   * with turned off — enable it on the way so the empty state isn't a dead end.
   */
  openDailySummary(): void {
    if (!this._globalConfigService.appFeatures().isFinishDayEnabled) {
      this._globalConfigService.updateSection('appFeatures', {
        isFinishDayEnabled: true,
      } as Partial<AppFeaturesConfig>);
    }
    void this._router.navigate(['/active/daily-summary']);
  }
}
