import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { WorkContextService } from '../../work-context/work-context.service';
import { TaskService } from '../task.service';
import { MatDialog } from '@angular/material/dialog';
import { WorklogService } from '../../worklog/worklog.service';
// eslint-disable-next-line local-rules/no-sibling-feature-ui -- grandfathered feature-boundary debt (#8299)
import { DialogWorklogExportComponent } from '../../worklog/dialog-worklog-export/dialog-worklog-export.component';
import { Project, RoundTimeOption } from '../../project/project.model';
import { Task } from '../task.model';
import { T } from 'src/app/t.const';
import { ProjectService } from '../../project/project.service';
import { unique } from '../../../util/unique';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import {
  mapToProjectWithTasks,
  ProjectWithTasks,
} from './map-to-project-with-tasks.util';
import { DateService } from 'src/app/core/date/date.service';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { parseDbDateStr } from '../../../util/parse-db-date-str';
import { MatIcon } from '@angular/material/icon';
import { TaskSummaryTableComponent } from '../task-summary-table/task-summary-table.component';
import { MatButton } from '@angular/material/button';
import {
  MatMenu,
  MatMenuContent,
  MatMenuItem,
  MatMenuTrigger,
} from '@angular/material/menu';
import { AsyncPipe, NgTemplateOutlet } from '@angular/common';
import { MsToClockStringPipe } from '../../../ui/duration/ms-to-clock-string.pipe';
import { toSignal } from '@angular/core/rxjs-interop';
import { CollapsibleComponent } from '../../../ui/collapsible/collapsible.component';
import { withProjectDisplayTitle } from '../../../util/get-project-display-title.util';

@Component({
  selector: 'task-summary-tables',
  templateUrl: './task-summary-tables.component.html',
  styleUrls: ['./task-summary-tables.component.scss'],
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    MatIcon,
    TaskSummaryTableComponent,
    MatButton,
    MatMenuTrigger,
    MatMenu,
    MatMenuContent,
    MatMenuItem,
    AsyncPipe,
    NgTemplateOutlet,
    CollapsibleComponent,
    MsToClockStringPipe,
    TranslatePipe,
  ],
})
export class TaskSummaryTablesComponent {
  readonly workContextService = inject(WorkContextService);
  private readonly _taskService = inject(TaskService);
  private readonly _translateService = inject(TranslateService);
  private readonly _matDialog = inject(MatDialog);
  private readonly _worklogService = inject(WorklogService);
  private readonly _projectService = inject(ProjectService);
  private _dateService = inject(DateService);

  T: typeof T = T;

  readonly dayStr = input<string>(this._dateService.todayStr());

  readonly flatTasks = input<Task[]>([]);
  readonly isForToday = input<boolean>(true);

  readonly isShowYesterday = input<boolean>(false);

  // View-only state: all projects start expanded each time the summary opens.
  readonly collapsedProjectIds = signal<(string | null)[]>([]);

  readonly projectIds = computed(() => {
    return unique(
      this.flatTasks()
        .map((t) => t.projectId)
        .filter((pid) => typeof pid === 'string'),
    ) as string[];
  });

  private readonly _allProjects = toSignal(this._projectService.list$, {
    initialValue: [],
  });

  readonly projects = computed(() => {
    const allProjects = this._allProjects();
    // NOTE: the order is like the ones in the menu
    const mappedProjects = allProjects
      .filter((project) => this.projectIds().includes(project.id))
      .map((project) =>
        this._mapToProjectWithTasks(
          withProjectDisplayTitle(project, this._translateService),
        ),
      );

    if (this.flatTasks().find((task) => !task.projectId)) {
      const noProjectProject: ProjectWithTasks = this._mapToProjectWithTasks({
        id: null,
        title: this._translateService.instant(T.G.WITHOUT_PROJECT),
      });

      return [...mappedProjects, noProjectProject];
    }
    return mappedProjects;
  });

  toggleProjectExpanded(projectId: string | null): void {
    this.collapsedProjectIds.update((ids) =>
      ids.includes(projectId)
        ? ids.filter((id) => id !== projectId)
        : [...ids, projectId],
    );
  }

  onTaskSummaryEdit(): void {
    this._worklogService.refreshWorklog();
  }

  showExportModal(projectId?: string | null): void {
    const day = parseDbDateStr(this.dayStr());
    this._matDialog.open(DialogWorklogExportComponent, {
      restoreFocus: true,
      panelClass: 'big',
      data: {
        projectId,
        rangeStart: new Date(day).setHours(0, 0, 0, 0),
        rangeEnd: new Date(day).setHours(23, 59, 59),
      },
    });
  }

  async roundTimeForTasks(
    projectId: string | null,
    roundTo: RoundTimeOption,
    isRoundUp: boolean = false,
  ): Promise<void> {
    const taskIds = this.flatTasks().map((task) => task.id);
    await this._taskService.roundTimeSpentForDayEverywhere({
      day: this.dayStr(),
      taskIds,
      roundTo,
      isRoundUp,
      projectId,
    });
    this._worklogService.refreshWorklog();
  }

  private _mapToProjectWithTasks(
    project: Project | { id: string | null; title: string },
  ): ProjectWithTasks {
    let yesterdayStr: string | undefined;
    if (this.isShowYesterday() && this.isForToday()) {
      // Counted back from the summary's day, which can differ from the calendar day.
      const yesterday = parseDbDateStr(this.dayStr());
      yesterday.setDate(yesterday.getDate() - 1);
      yesterdayStr = getDbDateStr(yesterday);
    }

    return mapToProjectWithTasks(project, this.flatTasks(), this.dayStr(), yesterdayStr);
  }
}
