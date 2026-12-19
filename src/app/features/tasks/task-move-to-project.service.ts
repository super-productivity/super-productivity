import { inject, Injectable } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { firstValueFrom, forkJoin } from 'rxjs';
import { first } from 'rxjs/operators';
import { Update } from '@ngrx/entity';
import { TaskService } from './task.service';
import { TaskArchiveOrchestratorService } from './task-archive-orchestrator.service';
import { TaskRepeatCfgService } from '../task-repeat-cfg/task-repeat-cfg.service';
import { ProjectService } from '../project/project.service';
import { TaskCopy, TaskWithSubTasks } from './task.model';
import { TaskRepeatCfg } from '../task-repeat-cfg/task-repeat-cfg.model';
import { Project } from '../project/project.model';
import { DialogConfirmComponent } from '../../ui/dialog-confirm/dialog-confirm.component';
import { T } from '../../t.const';
import { _MISSING_PROJECT_ } from '../project/project.const';
import { TaskLog } from '../../core/log';

/**
 * Moves a top-level task or a recurring task series to another project. For
 * recurring tasks, the repeat config plus every existing instance (also
 * archived ones) move together after one confirmation. Shared by the task row,
 * the context menu, the repeat-cfg context menu, the edit dialog, and the bulk
 * action service so the branching lives in one place.
 */
@Injectable({
  providedIn: 'root',
})
export class TaskMoveToProjectService {
  private readonly _taskService = inject(TaskService);
  private readonly _taskArchiveOrchestrator = inject(TaskArchiveOrchestratorService);
  private readonly _taskRepeatCfgService = inject(TaskRepeatCfgService);
  private readonly _projectService = inject(ProjectService);
  private readonly _matDialog = inject(MatDialog);

  /**
   * @returns true when the task was moved, false when nothing changed (same
   *   project, or the user cancelled the recurring-task confirmation).
   * @param opts.isSkipConfirm move all recurring instances without asking —
   *   for callers with no user to answer the dialog (plugin API, #10489).
   */
  async moveToProject(
    task: TaskWithSubTasks,
    projectId: string,
    opts: { isSkipConfirm?: boolean } = {},
  ): Promise<boolean> {
    if (projectId === task.projectId || task.parentId) {
      return false;
    }
    if (!task.repeatCfgId) {
      this._taskService.moveToProject(task, projectId);
      return true;
    }

    const [repeatCfg, nonArchiveInstancesWithSubTasks, archiveInstances, targetProject] =
      await firstValueFrom(
        forkJoin([
          this._taskRepeatCfgService
            .getTaskRepeatCfgByIdAllowUndefined$(task.repeatCfgId)
            .pipe(first()),
          this._taskService
            .getTasksWithSubTasksByRepeatCfgId$(task.repeatCfgId)
            .pipe(first()),
          this._taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId(task.repeatCfgId),
          this._projectService.getByIdOnce$(projectId),
        ]),
      );
    TaskLog.log({
      hasReminderCfg: !!repeatCfg,
      nonArchiveInstanceCount: nonArchiveInstancesWithSubTasks.length,
      archiveInstanceCount: archiveInstances.length,
    });

    // Repeat config was deleted (e.g. via cross-client sync) but the task
    // still references it — treat it as a plain task move instead of
    // crashing on the missing config. (#8715)
    if (!repeatCfg) {
      this._taskService.moveToProject(task, projectId);
      return true;
    }

    return this._moveRepeatCfgWithInstances(
      repeatCfg,
      nonArchiveInstancesWithSubTasks,
      archiveInstances,
      targetProject,
      projectId,
      opts,
      task,
    );
  }

  /**
   * Moves a recurring task series to another project even when no live
   * instance exists, updating the repeat config and every live/archived
   * instance together.
   *
   * @returns true when the series was moved, false when nothing changed (empty
   *   target project, missing config, same project, or user cancelled).
   */
  async moveRepeatCfgToProject(
    repeatCfgId: string,
    projectId: string,
    opts: { isSkipConfirm?: boolean } = {},
  ): Promise<boolean> {
    if (!projectId) {
      return false;
    }

    const [repeatCfg, nonArchiveInstancesWithSubTasks, archiveInstances, targetProject] =
      await firstValueFrom(
        forkJoin([
          this._taskRepeatCfgService
            .getTaskRepeatCfgByIdAllowUndefined$(repeatCfgId)
            .pipe(first()),
          this._taskService.getTasksWithSubTasksByRepeatCfgId$(repeatCfgId).pipe(first()),
          this._taskArchiveOrchestrator.getArchiveTasksForRepeatCfgId(repeatCfgId),
          this._projectService.getByIdOnce$(projectId),
        ]),
      );
    TaskLog.log({
      hasReminderCfg: !!repeatCfg,
      nonArchiveInstanceCount: nonArchiveInstancesWithSubTasks.length,
      archiveInstanceCount: archiveInstances.length,
    });

    if (!repeatCfg || repeatCfg.projectId === projectId) {
      return false;
    }

    return this._moveRepeatCfgWithInstances(
      repeatCfg,
      nonArchiveInstancesWithSubTasks,
      archiveInstances,
      targetProject,
      projectId,
      opts,
    );
  }

  private async _moveRepeatCfgWithInstances(
    repeatCfg: TaskRepeatCfg,
    nonArchiveInstancesWithSubTasks: TaskWithSubTasks[],
    archiveInstances: TaskCopy[],
    targetProject: Project | undefined,
    projectId: string,
    opts: { isSkipConfirm?: boolean },
    fallbackTask?: TaskWithSubTasks,
  ): Promise<boolean> {
    const totalInstances =
      nonArchiveInstancesWithSubTasks.length + archiveInstances.length;

    if (totalInstances > 1 && !opts.isSkipConfirm) {
      const isConfirm = await firstValueFrom(
        this._matDialog
          .open(DialogConfirmComponent, {
            data: {
              okTxt: T.F.TASK_REPEAT.D_CONFIRM_MOVE_TO_PROJECT.OK,
              message: T.F.TASK_REPEAT.D_CONFIRM_MOVE_TO_PROJECT.MSG,
              translateParams: {
                projectName: targetProject?.title ?? _MISSING_PROJECT_,
                tasksNr: totalInstances,
              },
            },
          })
          .afterClosed(),
      );
      if (!isConfirm) {
        return false;
      }
    }

    this._taskRepeatCfgService.updateTaskRepeatCfg(repeatCfg.id, { projectId });
    if (nonArchiveInstancesWithSubTasks.length > 0) {
      nonArchiveInstancesWithSubTasks.forEach((instance) => {
        if (instance.projectId !== projectId) {
          this._taskService.moveToProject(instance, projectId);
        }
      });
    } else if (fallbackTask && fallbackTask.projectId !== projectId) {
      this._taskService.moveToProject(fallbackTask, projectId);
    }

    const archiveUpdates: Update<TaskCopy>[] = [];
    archiveInstances.forEach((archiveTask) => {
      archiveUpdates.push({ id: archiveTask.id, changes: { projectId } });
      archiveTask.subTaskIds.forEach((subId) => {
        archiveUpdates.push({ id: subId, changes: { projectId } });
      });
    });
    if (archiveUpdates.length) {
      await this._taskArchiveOrchestrator.updateArchiveTasks(archiveUpdates);
    }
    return true;
  }
}
