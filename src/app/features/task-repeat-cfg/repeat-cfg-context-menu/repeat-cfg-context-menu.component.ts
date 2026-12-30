import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  input,
} from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { MatDivider } from '@angular/material/divider';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import {
  MatMenu,
  MatMenuContent,
  MatMenuItem,
  MatMenuTrigger,
} from '@angular/material/menu';
import { TranslatePipe } from '@ngx-translate/core';
import { T } from '../../../t.const';
import { Log } from '../../../core/log';
import { DateService } from '../../../core/date/date.service';
import { ContextMenuComponent } from '../../../ui/context-menu/context-menu.component';
import { SelectOptionRowComponent } from '../../../ui/select-option-row/select-option-row.component';
import { ProjectTitlePipe } from '../../../ui/pipes/project-title.pipe';
import { TaskRepeatCfg } from '../task-repeat-cfg.model';
import { TaskRepeatCfgService } from '../task-repeat-cfg.service';
import { TaskRepeatCfgWriteService } from '../task-repeat-cfg-write.service';
import { isRepeatCfgPaused } from '../is-repeat-cfg-paused.util';
import { isRepeatPreviewSeparable } from '../is-repeat-preview-separable.util';
import { DialogEditTaskRepeatCfgComponent } from '../dialog-edit-task-repeat-cfg/dialog-edit-task-repeat-cfg.component';
import { DialogConfirmComponent } from '../../../ui/dialog-confirm/dialog-confirm.component';
import { DateTimeFormatService } from '../../../core/date-time-format/date-time-format.service';
import { ProjectService } from '../../project/project.service';
import { DEFAULT_PROJECT_ICON } from '../../project/project.const';
import { MenuTreeService } from '../../menu-tree/menu-tree.service';
import { TaskMoveToProjectService } from '../../tasks/task-move-to-project.service';
import { MenuTouchFixDirective } from '../../tasks/task-context-menu/menu-touch-fix.directive';
import { isDBDateStr } from '../../../util/get-db-date-str';
import { dateStrToUtcDate } from '../../../util/date-str-to-utc-date';
import { formatMonthDayWithYearIfNeeded } from '../../../util/format-month-day.util';

/**
 * Right-click / long-press menu for a recurring series: edit, move to another
 * project, pause or resume, delete, and for a future day of it (`targetDate`)
 * finish, skip or separate that day. Day actions come first, set apart, so the
 * series' "Delete" can't be read as deleting the day. Renders nothing visible;
 * `triggerEl` is the row it opens on.
 */
@Component({
  selector: 'repeat-cfg-context-menu',
  templateUrl: './repeat-cfg-context-menu.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ContextMenuComponent,
    MatMenu,
    MatMenuContent,
    MatMenuItem,
    MatMenuTrigger,
    MatDivider,
    MatIcon,
    MatTooltip,
    TranslatePipe,
    SelectOptionRowComponent,
    ProjectTitlePipe,
    MenuTouchFixDirective,
  ],
})
export class RepeatCfgContextMenuComponent {
  private readonly _matDialog = inject(MatDialog);
  private readonly _dateService = inject(DateService);
  private readonly _dateTimeFormatService = inject(DateTimeFormatService);
  private readonly _taskRepeatCfgService = inject(TaskRepeatCfgService);
  private readonly _taskRepeatCfgWriteService = inject(TaskRepeatCfgWriteService);
  private readonly _projectService = inject(ProjectService);
  private readonly _menuTreeService = inject(MenuTreeService);
  private readonly _taskMoveToProjectService = inject(TaskMoveToProjectService);

  readonly repeatCfg = input.required<TaskRepeatCfg>();
  readonly triggerEl = input.required<HTMLElement>();
  // The day the row stands for: enables the day actions and is passed to the dialog.
  readonly targetDate = input<string | undefined>();

  readonly T = T;
  readonly DEFAULT_PROJECT_ICON = DEFAULT_PROJECT_ICON;
  readonly moveToProjectList = computed(() =>
    this._projectService
      .listInTreeOrder()
      .filter((p) => p.id !== this.repeatCfg().projectId),
  );
  readonly projectFolderMap = computed(() => this._menuTreeService.projectFolderMap());

  // Read when the lazy menu content renders, i.e. on open: no per-row cost.
  isPausedToday(): boolean {
    return isRepeatCfgPaused(this.repeatCfg(), this._dateService.todayStr());
  }

  // As the dialog: today and past days already have their task.
  canSkipDay(): boolean {
    const day = this.targetDate();
    return !!day && isDBDateStr(day) && day > this._dateService.todayStr();
  }

  canCompleteDay(): boolean {
    return this._taskRepeatCfgService.isInstanceCompletable(
      this.repeatCfg(),
      this.targetDate(),
    );
  }

  canSeparateDay(): boolean {
    return (
      this.canSkipDay() &&
      isRepeatPreviewSeparable(
        this.repeatCfg(),
        this.targetDate(),
        this._dateService.todayStr(),
      )
    );
  }

  /** Same format as in the dialog's buttons and on the rows. */
  monthDay(): string {
    return formatMonthDayWithYearIfNeeded(
      dateStrToUtcDate(this.targetDate() ?? ''),
      this._dateTimeFormatService.currentLocale(),
      this._dateService.getLogicalTodayDate(),
      this._dateTimeFormatService.monthDayLocale(),
    );
  }

  edit(): void {
    this._matDialog.open(DialogEditTaskRepeatCfgComponent, {
      // as the rows' own click: the menu item that had focus is gone by close
      restoreFocus: false,
      data: { repeatCfg: this.repeatCfg(), targetDate: this.targetDate() },
    });
  }

  moveToProject(projectId: string): void {
    void this._taskMoveToProjectService.moveRepeatCfgToProject(
      this.repeatCfg().id,
      projectId,
    );
  }

  /**
   * Through the write service, as the plugin API and REST API do: pausing
   * clears a resume day (pause until resumed by hand), and resuming skips
   * the dates missed while paused, both in one op.
   */
  async setPaused(isPaused: boolean): Promise<void> {
    const id = this.repeatCfg().id;
    const result = await this._taskRepeatCfgWriteService.update(id, { isPaused });
    if (!result.ok) {
      Log.err('Could not pause/resume repeat cfg', { id, code: result.error.code });
    }
  }

  completeDay(): void {
    const day = this.targetDate();
    if (!day || !this.canCompleteDay()) {
      return;
    }
    void this._taskRepeatCfgService.completeTaskRepeatCfgInstance(
      this.repeatCfg().id,
      day,
    );
  }

  skipDay(): void {
    const day = this.targetDate();
    if (!day || !this.canSkipDay()) {
      return;
    }
    const id = this.repeatCfg().id;
    this._matDialog
      .open(DialogConfirmComponent, {
        restoreFocus: false,
        data: {
          message: T.F.TASK_REPEAT.D_SKIP_INSTANCE.MSG,
          translateParams: {
            date: dateStrToUtcDate(day).toLocaleDateString(
              this._dateTimeFormatService.currentLocale(),
            ),
          },
          okTxt: T.F.TASK_REPEAT.D_SKIP_INSTANCE.OK,
        },
      })
      .afterClosed()
      .subscribe((isConfirm: boolean) => {
        if (isConfirm) {
          void this._taskRepeatCfgService.deleteTaskRepeatCfgInstance(id, day);
        }
      });
  }

  separateDay(): void {
    const day = this.targetDate();
    if (!day || !this.canSeparateDay()) {
      return;
    }
    void this._taskRepeatCfgService.detachTaskRepeatCfgInstance(this.repeatCfg().id, day);
  }

  remove(): void {
    this._taskRepeatCfgService.deleteTaskRepeatCfgWithDialog(this.repeatCfg().id);
  }
}
