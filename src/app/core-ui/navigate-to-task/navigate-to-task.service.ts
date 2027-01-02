import { inject, Injectable } from '@angular/core';
import { SearchQueryParams } from '../../features/search/search.model';
import { devError } from '../../util/dev-error';
import { TaskService } from '../../features/tasks/task.service';
import { TaskArchiveOrchestratorService } from '../../features/tasks/task-archive-orchestrator.service';
import { Router } from '@angular/router';
import { HideSubTasksMode, Task } from '../../features/tasks/task.model';
import { INBOX_PROJECT } from '../../features/project/project.const';
import { WorkContextType } from '../../features/work-context/work-context.model';
import { getCompleteStateForWorkContext } from '../../features/worklog/util/get-complete-state-for-work-context.util';
import { getWorklogTimeSpentOnDay } from '../../features/worklog/util/map-archive-to-worklog';
import { resolveDisplayTagIds } from '../../features/tasks/util/resolve-display-tag-ids.util';
import { taskAdapter } from '../../features/tasks/store/task.adapter';
import { getDbDateStr } from '../../util/get-db-date-str';
import { DateService } from '../../core/date/date.service';
import { TODAY_TAG } from '../../features/tag/tag.const';
import { SnackService } from '../../core/snack/snack.service';
import { T } from '../../t.const';
import { Log } from '../../core/log';
import { LayoutService } from '../layout/layout.service';
import { recordSearchNavDebug } from '../../util/search-nav-debug';
import { NestedTaskService } from '../../features/tasks/nested-task.service';
import { SubTaskVisibilityService } from '../../features/tasks/sub-task-visibility.service';
import { isHiddenAsDone } from '../../util/nested-task';
import { Store } from '@ngrx/store';
import { RootState } from '../../root-store/root-state';
import {
  selectCurrentTaskId,
  selectTaskEntities,
} from '../../features/tasks/store/task.selectors';
import { selectProjectFeatureState } from '../../features/project/store/project.selectors';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';

interface NavTarget {
  location: string;
  /** Project the task must be (re-)listed in, or `null` when nothing is broken. */
  repairTargetProjectId: string | null;
}

@Injectable({
  providedIn: 'root',
})
export class NavigateToTaskService {
  private _store = inject<Store<RootState>>(Store);
  private _taskService = inject(TaskService);
  private _taskArchiveOrchestrator = inject(TaskArchiveOrchestratorService);
  private _router = inject(Router);
  private _snackService = inject(SnackService);
  private _dateService = inject(DateService);
  private _layoutService = inject(LayoutService);
  private _nestedTaskService = inject(NestedTaskService);
  private _subTaskVisibility = inject(SubTaskVisibilityService);
  private _taskEntities = this._store.selectSignal(selectTaskEntities);
  private _currentTaskId = this._store.selectSignal(selectCurrentTaskId);
  private _projectState = this._store.selectSignal(selectProjectFeatureState);

  /**
   * @param isFromSearch the user navigated here from global search, i.e. asked
   * "where is this?" — the only caller that earns the attention highlight on the
   * revealed row. Threaded through as a query param on the route-change branch
   * so the destination view can honour it too. (#5476)
   * @returns `false` when the task could not be found or located (the error
   * snack has already been shown) or the route change was cancelled or
   * superseded; `true` once the jump has landed.
   */
  async navigate(
    taskId: string,
    isArchiveTask: boolean = false,
    { isFromSearch = false }: { isFromSearch?: boolean } = {},
  ): Promise<boolean> {
    try {
      const task = await this._taskArchiveOrchestrator.getByIdFromEverywhere(taskId);
      if (!task) {
        throw new Error(`Task with id ${taskId} not found`);
      }
      const contextTask = await this._getContextTask(task, isArchiveTask);
      const homeTarget = this._resolveNavTarget(contextTask, isArchiveTask);
      const { location, repairTargetProjectId } =
        isFromSearch && !isArchiveTask
          ? (this._getCurrentContextTarget(contextTask) ?? homeTarget)
          : homeTarget;
      if (!location) {
        // Never fall through with an empty location: `''.startsWith` would make
        // the same-context check below always true and swallow the navigation.
        throw new Error(`Could not resolve a location for task ${taskId}`);
      }
      // Perform the relationship self-heal here (not inside the resolver) so the
      // synced state mutation is an explicit navigation step, not a hidden side
      // effect of computing a URL. Must run before the same-context check below
      // so the task is added to its project list in either branch. (#8780)
      if (repairTargetProjectId) {
        this._repairProjectMembership(contextTask.id, repairTargetProjectId);
      }
      recordSearchNavDebug('navigateToTask:start', {
        taskId,
        isArchiveTask,
        currentUrl: this._router.url,
        location,
        parentId: task.parentId || null,
        projectId: task.projectId || null,
        firstTagId: task.tagIds?.[0] || null,
      });
      // After the `start` record so a captured trace reads in causal order, and
      // still well before the navigation below.
      this._expandCollapsedParent(task, isArchiveTask);

      const isSameContext = this._router.url.startsWith(location);
      const isRepeatedJump = isSameContext && this._isFocusItemInUrl(taskId);
      // Search always takes the route-change path, unless the URL already
      // carries this `focusItem`.
      if (
        isSameContext &&
        (!isFromSearch || isRepeatedJump) &&
        this._focusRenderedTask(taskId, isFromSearch)
      ) {
        recordSearchNavDebug('navigateToTask:sameContext', {
          taskId,
          currentUrl: this._router.url,
          location,
        });
        return true;
      }

      // Route-change path, also for a row of the current view that is not on
      // screen: the destination view reads the query params to open whatever hides
      // the row (backlog, section, done panel, History day), and owns the retry.
      if (isRepeatedJump) {
        // Query params that did not change are not emitted again, so the view would
        // not react. Drop them first; `false` means another navigation took over.
        const isCleared = await this._router.navigate([location], { replaceUrl: true });
        if (!isCleared) {
          return false;
        }
      }
      const queryParams: SearchQueryParams = { focusItem: taskId };
      if (isFromSearch) {
        queryParams.isFromSearch = true;
      }
      if (isArchiveTask) {
        queryParams.dateStr = await this._getArchivedDate(task, contextTask);
      } else {
        queryParams.isInBacklog = this._isInBacklog(contextTask);
      }
      recordSearchNavDebug('navigateToTask:routeChange', {
        taskId,
        location,
        queryParams,
      });
      // `false` when the route change was cancelled (e.g. FocusOverlayOpenGuard)
      // or superseded. Awaited so a rejection still reaches the catch below.
      return await this._router.navigate([location], {
        queryParams,
        // The cleared entry above is only a stopover: keep it out of the history.
        replaceUrl: isRepeatedJump,
      });
    } catch (err) {
      recordSearchNavDebug('navigateToTask:error', {
        taskId,
        isArchiveTask,
        error: err instanceof Error ? err.message : String(err),
      });
      Log.err(err);
      this._showNavErrorSnack();
      return false;
    }
  }

  /** For a subtask, the top-level parent that owns the destination context. */
  private async _getContextTask(task: Task, isArchiveTask: boolean): Promise<Task> {
    if (!task.parentId) {
      return task;
    }
    const parentTask = await this._taskArchiveOrchestrator.getByIdFromEverywhere(
      task.parentId,
      isArchiveTask,
    );
    if (!parentTask) {
      return task;
    }
    // A tag's History lists a subtask by its own tags, if it has any.
    return isArchiveTask
      ? { ...parentTask, tagIds: resolveDisplayTagIds(task, parentTask) }
      : parentTask;
  }

  /**
   * Pure resolver: computes the navigation location and any project relationship
   * that must be repaired — WITHOUT mutating state. The caller (`navigate`)
   * performs the repair, keeping this a side-effect-free "where does this task
   * live?" query.
   *
   * Only a location the task cannot render in warrants a repair, because the
   * repair is a synced write triggered by a read-only navigation. Today
   * membership comes from `dueDay`/`dueWithTime` and tag membership from
   * `task.tagIds` — neither depends on a project's ordering array — so those
   * routes are left untouched. (#8780)
   */
  private _resolveNavTarget(task: Task, isArchiveTask: boolean): NavTarget {
    const tasksOrWorklog = isArchiveTask ? 'history' : 'tasks';

    if (!isArchiveTask && this._isDueToday(task)) {
      return {
        location: `/tag/${TODAY_TAG.id}/${tasksOrWorklog}`,
        repairTargetProjectId: null,
      };
    }

    if (task.projectId) {
      // A project's main/backlog list renders from its ordering arrays, so a
      // task missing from both is unreachable there and must be re-listed.
      const repairTargetProjectId = isArchiveTask
        ? null
        : this._getProjectMembershipRepairTarget(task.id);
      return {
        location: `/project/${repairTargetProjectId ?? task.projectId}/${tasksOrWorklog}`,
        repairTargetProjectId,
      };
    }

    if (task.tagIds?.length > 0 && task.tagIds[0]) {
      return {
        location: `/tag/${task.tagIds[0]}/${tasksOrWorklog}`,
        repairTargetProjectId: null,
      };
    }

    if (!isArchiveTask) {
      // No project, no tag, and not due today: the task's id is in no work
      // context's ordering array, so it renders in no list view. Re-home it into
      // the Inbox so navigation can actually reveal it. An orphaned subtask whose
      // parent could not be loaded is routed but never re-homed as a top-level
      // task, which would corrupt the parent/child link. (#8780)
      return {
        location: `/project/${INBOX_PROJECT.id}/${tasksOrWorklog}`,
        repairTargetProjectId: task.parentId ? null : INBOX_PROJECT.id,
      };
    }

    devError("Couldn't find task location");
    return { location: '', repairTargetProjectId: null };
  }

  /**
   * Search opens over the current view. When that view lists the task too, the
   * jump stays there instead of moving to the task's home context: a search
   * narrowed to a tag lands in the tag, not in the task's project or Today.
   * `null` when the current view is not a project or tag list showing it.
   */
  private _getCurrentContextTarget(task: Task): NavTarget | null {
    const match = /^\/(project|tag)\/([^/?#]+)\/tasks(?:[/?#]|$)/.exec(this._router.url);
    if (!match) {
      return null;
    }
    const [, type, id] = match;
    const location = `/${type}/${id}/tasks`;
    const isShownHere =
      type === 'project'
        ? task.projectId === id && !this._getProjectMembershipRepairTarget(task.id)
        : // Today lists by due date, which the resolver already prefers.
          id !== TODAY_TAG.id && !!task.tagIds?.includes(id);
    return isShownHere ? { location, repairTargetProjectId: null } : null;
  }

  /**
   * Returns the project the task must be (re-)listed in, or `null` when its
   * project relationship is intact. Reads live store state synchronously so the
   * resolver and the repair below act on the very same snapshot — there is no
   * await in between for the task to move through.
   */
  private _getProjectMembershipRepairTarget(taskId: string): string | null {
    // Deliberately the LIVE entity, not the task handed to the resolver: that one
    // can come from the archive, which is legitimately absent from project lists.
    const task = this._taskEntities()[taskId];
    if (task?.id !== taskId || task.parentId || !task.projectId) {
      return null;
    }
    const candidate = this._projectState().entities[task.projectId];
    // Entity dictionaries inherit from Object.prototype — require the stored
    // entity to identify itself before trusting it.
    const owningProject = candidate?.id === task.projectId ? candidate : undefined;
    if (!owningProject) {
      // Dangling projectId: the owning project is gone, so re-home to the Inbox.
      return INBOX_PROJECT.id;
    }
    const isListed =
      (owningProject.taskIds ?? []).includes(taskId) ||
      (owningProject.backlogTaskIds ?? []).includes(taskId);
    return isListed ? null : owningProject.id;
  }

  /**
   * A collapsed parent renders NO row for its subtasks — `filterDoneTasks`
   * returns `[]` for `isHideAll` — so the reveal step would poll for an element
   * that can never appear and give up silently after ~5s. Since
   * `_hideSubTasksMode` is persisted (#8781), that made the search result
   * permanently unreachable, which is what the reporter's trace shows. (#8780)
   *
   * Expand only when the target really is hidden, so navigating never emits a
   * synced `updateTaskUi` op it doesn't need to.
   */
  private _expandCollapsedParent(task: Task, isArchiveTask: boolean): void {
    // Navigating into the archive must never write live task UI state.
    if (isArchiveTask || !task.parentId) {
      return;
    }
    const parent = this._taskEntities()[task.parentId];
    if (parent?.id !== task.parentId) {
      return;
    }
    // A sub-subtask renders inside its middle task's row, so the parent must
    // reveal that row and the middle task the sub-subtask. Exception: a
    // collapsed parent shows its tracked task as a flat row, nested or not
    // (`TaskListComponent.filteredTasks`).
    const middleId = this._nestedTaskService.targetById()[task.id];
    const middle = middleId ? this._taskEntities()[middleId] : undefined;
    const mode = this._subTaskVisibility.modeOf(parent);
    const isFlatTrackedRow =
      !!mode && mode !== HideSubTasksMode.HideDone && this._currentTaskId() === task.id;
    if (!middle || isFlatTrackedRow) {
      this._expandIfRowHidden(parent, task);
      return;
    }
    this._expandIfRowHidden(parent, middle);
    this._expandIfRowHidden(middle, task);
  }

  private _expandIfRowHidden(holder: Task, row: Task): void {
    // Mirrors `filterDoneTasks` together with the bindings that feed it
    // (`task.component.html`: isHideDone = mode === HideDone, isHideAll = !!mode,
    // and isHideDone wins): HideDone drops only done subtasks, any OTHER truthy
    // mode keeps just the currently TRACKED one. That exemption is why the
    // tracked-task pill — which navigates to exactly that task — must not expand
    // the parent on every device to reveal a row already on screen.
    //
    // Reading `!!mode` rather than `=== HideAll` matters for legacy or
    // out-of-enum values: the template hides those rows, but a strict enum check
    // would decide nothing was wrong and the reveal would fail exactly as it did
    // before this fix.
    const mode = this._subTaskVisibility.modeOf(holder);
    const isHiddenByHolder =
      mode === HideSubTasksMode.HideDone
        ? isHiddenAsDone(row, this._nestedTaskService.childrenById()[row.id])
        : !!mode && this._currentTaskId() !== row.id;
    if (!isHiddenByHolder) {
      return;
    }
    recordSearchNavDebug('navigateToTask:expandParent', {
      taskId: row.id,
      parentId: holder.id,
      hideSubTasksMode: mode ?? null,
    });
    this._taskService.showSubTasks(holder.id);
  }

  private _repairProjectMembership(taskId: string, targetProjectId: string): void {
    const task = this._taskEntities()[taskId];
    if (task?.id !== taskId || task.parentId) {
      return;
    }
    const targetProject = this._projectState().entities[targetProjectId];
    if (targetProject?.id !== targetProjectId) {
      return;
    }

    if (task.projectId === targetProjectId) {
      // Only the root-list relationship is broken. Omitting projectMoveSubTaskIds
      // keeps this a single-entity op AND leaves the synced move footprint
      // undefined, so replaying clients derive the task family from their own
      // state. Passing `[]` instead would mint a one-element footprint that means
      // "relocate the root alone" and would strand subtasks in the old project.
      this._store.dispatch(
        TaskSharedActions.updateTask({
          task: {
            id: taskId,
            changes: { projectId: targetProjectId },
          },
        }),
      );
      return;
    }

    // A real re-home must move the complete task family.
    this._taskService.update(taskId, { projectId: targetProjectId });
  }

  private _showNavErrorSnack(): void {
    this._snackService.open({
      type: 'ERROR',
      msg: T.GLOBAL_SNACK.NAVIGATE_TO_TASK_ERR,
    });
  }

  private _isDueToday(task: Task): boolean {
    if (task.dueWithTime) {
      return this._dateService.isToday(task.dueWithTime);
    }
    return task.dueDay === this._dateService.todayStr();
  }

  /** @returns `false` when the task has no row on screen right now. */
  private _focusRenderedTask(taskId: string, isFromSearch: boolean): boolean {
    const el = this._layoutService.focusTaskInViewIfPossible(taskId);
    if (el && isFromSearch) {
      this._layoutService.highlightTaskBriefly(el);
    }
    return !!el;
  }

  private _isFocusItemInUrl(taskId: string): boolean {
    const query = this._router.url.split('?')[1];
    return (
      !!query && new URLSearchParams(query.split('#')[0]).get('focusItem') === taskId
    );
  }

  private _isInBacklog(task: Task): boolean {
    if (!task.projectId) return false;
    const project = this._projectState().entities[task.projectId];
    return project?.id === task.projectId
      ? (project.backlogTaskIds ?? []).includes(task.id)
      : false;
  }

  // Asks the worklog's own code for the day, otherwise the history expands a day
  // without the task's row.
  private async _getArchivedDate(task: Task, contextTask: Task): Promise<string> {
    const emptyState = taskAdapter.getInitialState();
    const archivedTasks = await this._taskArchiveOrchestrator.getArchivedTasks();
    const { entities } = getCompleteStateForWorkContext(
      contextTask.projectId
        ? { id: contextTask.projectId, type: WorkContextType.PROJECT }
        : { id: contextTask.tagIds[0], type: WorkContextType.TAG },
      emptyState,
      taskAdapter.setAll(archivedTasks, emptyState),
    ).completeStateForWorkContext;

    const timeSpentOnDay = getWorklogTimeSpentOnDay(
      entities,
      entities[task.id] ?? task,
      // Calendar, not logical, today: the worklog places untracked tasks on calendar days.
      // eslint-disable-next-line local-rules/no-calendar-today -- see above
      getDbDateStr(),
    );
    // The worklog leaves out subtasks on days without time.
    const visibleDay = Object.keys(timeSpentOnDay).find(
      (day) => !task.parentId || timeSpentOnDay[day] > 0,
    );
    return visibleDay ?? getDbDateStr(contextTask.doneOn || contextTask.created);
  }
}
