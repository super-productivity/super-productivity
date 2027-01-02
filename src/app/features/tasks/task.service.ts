import { countDisplayRows } from '../../util/nested-task';
import { nanoid } from 'nanoid';
import typia from 'typia';
import { distinctUntilChanged, first, map, take, withLatestFrom } from 'rxjs/operators';
import { computed, effect, inject, Injectable, untracked } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { firstValueFrom, merge, Observable } from 'rxjs';
import {
  findTaskFocusTarget,
  REPLACEMENT_TASK_ID_PREFIX,
} from '../../core-ui/layout/layout.service';
import { pageHidden$ } from '../../util/page-hidden';
import { RepeatSeriesOfferService } from '../task-repeat-cfg/repeat-series-offer.service';
import {
  DEFAULT_TASK,
  DropListModelSource,
  HideSubTasksMode,
  Task,
  TaskCopy,
  TaskDetailTargetPanel,
  TaskState,
  TaskWithSubTasks,
} from './task.model';
import { select, Store } from '@ngrx/store';
import {
  moveSubTask,
  moveSubTaskDown,
  moveSubTaskToBottom,
  moveSubTaskToTop,
  moveSubTaskUp,
  removeTimeSpent,
  roundTimeSpentForDay,
  setCurrentTask,
  setSelectedTask,
  toggleStart,
  unsetCurrentTask,
  updateTaskUi,
} from './store/task.actions';
import { createAddSubTaskAction } from './util/create-add-sub-task-action';
import { calcAppliedTimeRemoval } from './util/calc-applied-time-removal';
import { calcAbsoluteTimeSpentReductions } from './util/calc-absolute-time-spent-reductions';
import { manualTimeSpentEditRemovedTime } from '../focus-mode/store/focus-mode.actions';
import { getIdsShownWithRow } from './util/get-ids-shown-with-row';
import { getNextHideSubTasksMode } from './util/get-next-hide-sub-tasks-mode';
import { withStoredSubTasks } from './util/with-stored-sub-tasks';
import { GlobalTrackingIntervalService } from '../../core/global-tracking-interval/global-tracking-interval.service';
import {
  selectAllTasks,
  selectCurrentTask,
  selectCurrentTaskId,
  selectCurrentTaskParentOrCurrent,
  selectIsTaskDataLoaded,
  selectMainTasksWithoutTag,
  selectSelectedTask,
  selectSelectedTaskId,
  selectStartableTasks,
  selectTaskById,
  selectTaskByIdWithSubTaskData,
  selectTaskDetailTargetPanel,
  selectTaskEntities,
  selectTaskFeatureState,
  selectTasksByIdFactory,
  selectTasksByRepeatConfigId,
  selectTasksByTag,
  selectTaskWithSubTasksByRepeatConfigId,
  selectTimeConflictTaskIds,
} from './store/task.selectors';
import { selectTodayTaskIds } from '../work-context/store/work-context.selectors';
import { RoundTimeOption } from '../project/project.model';
import { WorkContextService } from '../work-context/work-context.service';
import { WorkContextType } from '../work-context/work-context.model';
import {
  moveTaskDownInTodayList,
  moveTaskInTodayList,
  moveTaskToBottomInTodayList,
  moveTaskToTopInTodayList,
  moveTaskUpInTodayList,
} from '../work-context/store/work-context-meta.actions';
import { getAnchorFromDragDrop } from '../work-context/store/work-context-meta.helper';
import { Router } from '@angular/router';
import { unique } from '../../util/unique';
import { ImexViewService } from '../../imex/imex-meta/imex-view.service';
import {
  moveProjectTaskDownInBacklogList,
  moveProjectTaskInBacklogList,
  moveProjectTaskToBacklogList,
  moveProjectTaskToBottomInBacklogList,
  moveProjectTaskToRegularList,
  moveProjectTaskToTopInBacklogList,
  moveProjectTaskUpInBacklogList,
} from '../project/store/project.actions';
import { RootState } from '../../root-store/root-state';
import { DateService } from '../../core/date/date.service';
import {
  TimeTrackingActions,
  syncTimeSpent,
  syncTimeTracking,
} from '../time-tracking/store/time-tracking.actions';
import { selectTimeTrackingState } from '../time-tracking/store/time-tracking.selectors';
import { TaskArchiveService } from '../archive/task-archive.service';
import { TODAY_TAG } from '../tag/tag.const';
import { getParentIdsKeepingSubTasks } from './util/get-parent-ids-keeping-sub-tasks';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { isDBDateStr } from '../../util/get-db-date-str';
import { INBOX_PROJECT } from '../project/project.const';
import { GlobalConfigService } from '../config/global-config.service';
import { TaskLog } from '../../core/log';
import { devError } from '../../util/dev-error';
import { TaskFocusService } from './task-focus.service';
import { DeletedTaskIssueSidecarService } from '../issue/two-way-sync/deleted-task-issue-sidecar.service';
import { TimeBlockDeleteSidecarService } from '../calendar-integration/time-block/time-block-delete-sidecar.service';
import { getDeadlineAutoPlanFields } from './util/get-deadline-auto-plan-fields';
import { TaskTimeSyncService } from './task-time-sync.service';

@Injectable({
  providedIn: 'root',
})
export class TaskService {
  private readonly _store = inject<Store<RootState>>(Store);
  private readonly _workContextService = inject(WorkContextService);
  private readonly _repeatSeriesOffer = inject(RepeatSeriesOfferService);
  private readonly _imexMetaService = inject(ImexViewService);
  private readonly _timeTrackingService = inject(GlobalTrackingIntervalService);
  private readonly _dateService = inject(DateService);
  private readonly _router = inject(Router);
  private readonly _taskArchiveService = inject(TaskArchiveService);
  private readonly _globalConfigService = inject(GlobalConfigService);
  private readonly _taskFocusService = inject(TaskFocusService);
  private readonly _deletedTaskIssueSidecar = inject(DeletedTaskIssueSidecarService);
  private readonly _timeBlockDeleteSidecar = inject(TimeBlockDeleteSidecarService);
  private readonly _taskTimeSync = inject(TaskTimeSyncService);

  currentTaskId$: Observable<string | null> = this._store.pipe(
    select(selectCurrentTaskId),
    distinctUntilChanged(),
  );
  currentTaskId = toSignal(this.currentTaskId$, { initialValue: null });

  currentTask$: Observable<Task | null> = this._store.pipe(
    select(selectCurrentTask),
    // NOTE: we can't use share here, as we need the last emitted value
  );

  currentTaskParentOrCurrent$: Observable<Task | undefined> = this._store.pipe(
    select(selectCurrentTaskParentOrCurrent),
    // NOTE: we can't use share here, as we need the last emitted value
  );

  selectedTaskId = toSignal(
    this._store.pipe(select(selectSelectedTaskId), distinctUntilChanged()),
    { initialValue: null },
  );

  // Shared signal to avoid creating 200+ subscriptions in task components
  // Uses selectTodayTaskIds which computes membership from task.dueDay (virtual tag pattern)
  todayList = toSignal(this._store.pipe(select(selectTodayTaskIds)), {
    initialValue: [] as string[],
  });

  // Set version for O(1) lookup - used by task components to check membership
  todayListSet = computed(() => new Set(this.todayList()));

  // Shared signal to avoid one store subscription per rendered task component
  timeConflictTaskIds = toSignal(this._store.pipe(select(selectTimeConflictTaskIds)), {
    initialValue: new Set<string>(),
  });

  selectedTask$: Observable<TaskWithSubTasks | null> = this._store.pipe(
    select(selectSelectedTask),
    // NOTE: we can't use share here, as we need the last emitted value
  );

  taskDetailPanelTargetPanel$: Observable<TaskDetailTargetPanel | null | undefined> =
    this._store.pipe(select(selectTaskDetailTargetPanel), distinctUntilChanged());

  isTaskDataLoaded$: Observable<boolean> = this._store.pipe(
    select(selectIsTaskDataLoaded),
  );

  taskFeatureState$: Observable<TaskState> = this._store.pipe(
    select(selectTaskFeatureState),
  );

  allTasks$: Observable<Task[]> = this._store.pipe(select(selectAllTasks));

  allStartableTasks$: Observable<Task[]> = this._store.pipe(select(selectStartableTasks));

  isTimeTrackingEnabled = computed(
    () => this._globalConfigService.appFeatures().isTimeTrackingEnabled,
  );

  // META FIELDS
  // -----------
  currentTaskProgress$: Observable<number> = this.currentTask$.pipe(
    map((task) =>
      task && task.timeEstimate > 0 ? task.timeSpent / task.timeEstimate : 0,
    ),
  );

  private _lastFocusedTaskEl: WeakRef<HTMLElement> | null = null;
  private _taskEntities = this._store.selectSignal(selectTaskEntities);
  /** Ticked, not yet dispatched. Kept here as leaving a view destroys its rows. */
  private _pendingDoneIds = new Set<string>();

  private _unsyncedContexts: Map<
    string,
    { contextType: 'TAG' | 'PROJECT'; contextId: string; date: string }
  > = new Map();

  constructor() {
    document.addEventListener(
      'focus',
      (ev) => {
        if (
          ev.target instanceof HTMLElement &&
          (ev.target.tagName === 'TASK' ||
            ev.target.id.startsWith(REPLACEMENT_TASK_ID_PREFIX))
        ) {
          this._lastFocusedTaskEl = new WeakRef(ev.target);
        }
      },
      true,
    );

    // time tracking with batch sync
    this._timeTrackingService.tick$
      .pipe(
        withLatestFrom(this.currentTask$, this._imexMetaService.isDataImportInProgress$),
      )
      .subscribe(([tick, currentTask, isImportInProgress]) => {
        if (currentTask?.id && !isImportInProgress) {
          // Update local state immediately (existing behavior)
          this.addTimeSpent(currentTask, tick.duration, tick.date, false, false, true);

          // Accumulate for batch sync
          this._taskTimeSync.accumulate(currentTask.id, tick.duration, tick.date);

          // Track contexts for TIME_TRACKING sync
          this._trackContextsForSync(currentTask, tick.date);

          // Check if it's time to sync (every 5 minutes)
          if (this._taskTimeSync.shouldFlush()) {
            this._flushAccumulatedTimeSpent();
          }
        }
      });

    // Flush after the task stops or changes (with its cause) and when the page is hidden
    merge(this._taskTimeSync.taskChange$, pageHidden$())
      .pipe(takeUntilDestroyed())
      .subscribe(() => this._flushAccumulatedTimeSpent());

    effect(() => {
      if (!this.isTimeTrackingEnabled() && untracked(this.currentTaskId) != null) {
        this.toggleStartTask();
      }
    });
  }

  /**
   * Tracks contexts (tags and project) that need TIME_TRACKING sync.
   */
  private _trackContextsForSync(task: Task, date: string): void {
    // Track project context
    if (task.projectId) {
      const key = `PROJECT:${task.projectId}:${date}`;
      this._unsyncedContexts.set(key, {
        contextType: 'PROJECT',
        contextId: task.projectId,
        date,
      });
    }

    // Track tag contexts (including TODAY_TAG)
    for (const tagId of [TODAY_TAG.id, ...task.tagIds]) {
      const key = `TAG:${tagId}:${date}`;
      this._unsyncedContexts.set(key, {
        contextType: 'TAG',
        contextId: tagId,
        date,
      });
    }
  }

  /**
   * Dispatches syncTimeSpent for all accumulated time and resets accumulators.
   */
  private _flushAccumulatedTimeSpent(): void {
    // Sync task.timeSpent totals
    this._taskTimeSync.flush();

    // Sync TIME_TRACKING session data (start/end times)
    if (this._unsyncedContexts.size > 0) {
      this._store
        .pipe(select(selectTimeTrackingState), take(1))
        .subscribe((timeTrackingState) => {
          this._unsyncedContexts.forEach(({ contextType, contextId, date }) => {
            const prop = contextType === 'TAG' ? 'tag' : 'project';
            const data = timeTrackingState?.[prop]?.[contextId]?.[date];
            if (data) {
              this._store.dispatch(
                syncTimeTracking({ contextType, contextId, date, data }),
              );
            }
          });
          this._unsyncedContexts.clear();
        });
    }
  }

  /**
   * Flush accumulated time tracking data to sync.
   * Called before app goes to background or closes.
   */
  flushAccumulatedTimeSpent(): void {
    this._flushAccumulatedTimeSpent();
  }

  getAllParentWithoutTag$(tagId: string): Observable<Task[]> {
    return this._store.pipe(select(selectMainTasksWithoutTag, { tagId }));
  }

  // META

  // ----
  setCurrentId(id: string | null): void {
    if (id) {
      this._store.dispatch(setCurrentTask({ id }));
    } else {
      this._store.dispatch(unsetCurrentTask());
    }
  }

  setSelectedId(
    id: string | null,
    taskDetailTargetPanel: TaskDetailTargetPanel = TaskDetailTargetPanel.Default,
  ): void {
    this._store.dispatch(setSelectedTask({ id, taskDetailTargetPanel }));
  }

  /** @param shownParentId the middle task for a nested subtask, else the stored parent */
  async setSelectedIdToParentAndSwitchContextIfNecessary(
    task: TaskCopy,
    shownParentId: string | undefined = task.parentId,
  ): Promise<void> {
    if (!task.parentId || !shownParentId) {
      throw new Error('No task with parent task given');
    }
    const parentTask = await this.getByIdOnce$(task.parentId).toPromise();
    const activeContext = await this._workContextService.activeWorkContext$
      .pipe(first())
      .toPromise();

    if (!activeContext) {
      throw new Error('No active work context');
    }

    // Check if parent task is actually visible in the current context. A middle
    // task is listed on its own (e.g. on Today) or in its stored parent's row.
    const isParentVisibleInCurrentContext =
      activeContext.taskIds.includes(shownParentId) ||
      activeContext.taskIds.includes(task.parentId);

    if (!isParentVisibleInCurrentContext) {
      // Navigate to the context where the parent task belongs
      if (parentTask.projectId) {
        await this._router.navigate([`project/${parentTask.projectId}/tasks`]);
      } else if (parentTask.tagIds[0]) {
        await this._router.navigate([`tag/${parentTask.tagIds[0]}/tasks`]);
      } else {
        throw new Error('No valid context found for parent task');
      }
    }

    this._store.dispatch(
      setSelectedTask({
        id: shownParentId,
        taskDetailTargetPanel: TaskDetailTargetPanel.Default,
      }),
    );
  }

  startFirstStartable(): void {
    this._workContextService.startableTasksForActiveContext$
      .pipe(take(1))
      .subscribe((tasks) => {
        if (tasks[0] && !this.currentTaskId()) {
          this.setCurrentId(tasks[0].id);
        }
      });
  }

  pauseCurrent(): void {
    this._store.dispatch(unsetCurrentTask());
  }

  // Tasks
  // -----
  add(
    title: string | null,
    isAddToBacklog: boolean = false,
    additional: Partial<Task> = {},
    isAddToBottom: boolean = false,
    // Set for tasks built from untrusted/external content (e.g. an imported
    // email subject) so the ShortSyntaxEffects don't parse #tag/@date/+project
    // tokens out of the title. Only spread when true to keep the dispatched
    // action byte-identical for all existing callers.
    isIgnoreShortSyntax: boolean = false,
  ): string {
    const workContextId = this._workContextService.activeWorkContextId as string;
    const workContextType = this._workContextService
      .activeWorkContextType as WorkContextType;
    const task = this.createNewTaskWithDefaults({
      title,
      additional,
      workContextType,
      workContextId,
    });

    TaskLog.log('addTask', { taskId: task.id, workContextId, workContextType });

    this._store.dispatch(
      TaskSharedActions.addTask({
        task,
        workContextId,
        workContextType,
        isAddToBacklog,
        isAddToBottom,
        ...(isIgnoreShortSyntax ? { isIgnoreShortSyntax: true } : {}),
        ...getDeadlineAutoPlanFields(
          this._dateService,
          task.deadlineDay,
          task.deadlineWithTime,
        ),
      }),
    );
    return task && task.id;
  }

  addToToday(task: TaskWithSubTasks): void {
    this._store.dispatch(
      TaskSharedActions.planTasksForToday({
        taskIds: [task.id],
        today: this._dateService.todayStr(),
        startOfNextDayDiffMs: this._dateService.getStartOfNextDayDiffMs(),
      }),
    );
  }

  /**
   * Schedules a task for today by id (same effect as the "Add to My Day"
   * button / Schedule → Today). Used by the id-based schedule-today shortcut
   * path so it works from views without a live `<task>` component (e.g. the
   * Planner overdue list, which renders `<planner-task>`). (#8851)
   */
  scheduleForTodayById(taskId: string): void {
    const task = this._taskEntities()[taskId];
    this._store.dispatch(
      TaskSharedActions.planTasksForToday({
        taskIds: [taskId],
        today: this._dateService.todayStr(),
        startOfNextDayDiffMs: this._dateService.getStartOfNextDayDiffMs(),
        parentTaskMap: task ? { [taskId]: task.parentId } : undefined,
      }),
    );
  }

  remove(task: TaskWithSubTasks): void {
    // Go by subTaskIds, not subTasks: the keyboard-delete path passes the row's task,
    // whose subTasks can be shortened (a view's done row) or undefined (see #9280).
    [task.id, ...task.subTaskIds].forEach((id) => this._taskTimeSync.clearOne(id));
    const entities = this._taskEntities();
    const parent = task.parentId ? entities[task.parentId] : undefined;
    const hadSiblings = !!parent && parent.subTaskIds.length > 1;
    this._store.dispatch(
      TaskSharedActions.deleteTask({
        task: withStoredSubTasks(task, entities),
        hadSiblings,
      }),
    );
  }

  removeMultipleTasks(taskIds: string[]): void {
    // Store issue metadata in the sidecar *before* dispatching, so the
    // deleteIssueOnBulkTaskDelete$ effect can pick it up.
    const entities = this._taskEntities();
    const affectedTaskIds = Array.from(
      new Set(taskIds.flatMap((id) => [id, ...(entities[id]?.subTaskIds ?? [])])),
    );
    const tasks = affectedTaskIds
      .map((id) => entities[id])
      .filter((task): task is Task => !!task);
    affectedTaskIds.forEach((id) => this._taskTimeSync.clearOne(id));
    this._deletedTaskIssueSidecar.set(
      tasks
        .filter((t) => !!t.issueId && !!t.issueType && !!t.issueProviderId)
        .map((t) => ({
          issueId: t.issueId!,
          issueType: t.issueType!,
          issueProviderId: t.issueProviderId!,
        })),
    );
    this._timeBlockDeleteSidecar.set(tasks);
    this._store.dispatch(
      TaskSharedActions.deleteTasks({
        taskIds,
        tasks,
        parentIdsKeepingSubTasks: getParentIdsKeepingSubTasks(taskIds, entities),
      }),
    );
  }

  update(id: string, changedFields: Partial<Task>, isIgnoreShortSyntax = false): void {
    if (Object.prototype.hasOwnProperty.call(changedFields, 'timeSpentOnDay')) {
      this._taskTimeSync.flushOne(id);
    }

    const entities = this._taskEntities();
    const task = entities[id];
    const projectMoveSubTaskIds =
      Object.prototype.hasOwnProperty.call(changedFields, 'projectId') &&
      task &&
      !task.parentId
        ? unique([
            ...task.subTaskIds,
            ...Object.values(entities)
              .filter(
                (candidate): candidate is Task =>
                  !!candidate && candidate.parentId === id,
              )
              .map((subTask) => subTask.id),
          ])
        : undefined;

    // An absolute timeSpentOnDay edit (the time-estimate dialog) replaces
    // a day's total outright. Lowering it removes that much time from the
    // task, so a focus session discarded afterwards must not remove it
    // again from pre-existing or hand-logged time (#13052). The entities
    // above were read after flushOne, so pending tracking-tick credits
    // are already in the previous totals. Report each day's reduction to
    // the session ledger, which debits only its own same task/day entry;
    // raising a total reports nothing, because the session credit is
    // still in there for discard to remove. The report goes out before
    // the updateTask below, carrying the new total: the focus reducer
    // also debits absolute replacements it sees with no report (a synced
    // remote updateTask, a worklog edit), and reporting first is what
    // stops it debiting this edit's reduction a second time.
    const absoluteTimeReductions = Object.prototype.hasOwnProperty.call(
      changedFields,
      'timeSpentOnDay',
    )
      ? calcAbsoluteTimeSpentReductions(
          task?.timeSpentOnDay,
          changedFields.timeSpentOnDay,
        )
      : [];

    absoluteTimeReductions.forEach(({ date, appliedDurationMs }) =>
      this._store.dispatch(
        manualTimeSpentEditRemovedTime({
          taskId: id,
          date,
          appliedDurationMs,
          newDayTotalMs: Math.max(
            +(changedFields.timeSpentOnDay?.[date] ?? 0) || 0,
            0,
          ),
        }),
      ),
    );

    this._store.dispatch(
      TaskSharedActions.updateTask({
        task: { id, changes: changedFields },
        ...(projectMoveSubTaskIds !== undefined && { projectMoveSubTaskIds }),
        ...(isIgnoreShortSyntax && { isIgnoreShortSyntax }),
      }),
    );
  }

  /**
   * A user's tag edit; the one place that offers it to a repeating series, so
   * every tag UI gets the offer. Tag writes that only track this copy's state
   * (series sync, move to the current list, board columns) bypass it. A board
   * move offers urgent/important itself (`PanelTaskChangesService`).
   */
  updateTags(task: Task, newTagIds: string[]): void {
    this._repeatSeriesOffer.offerTagChange(task, newTagIds);
    this.update(task.id, { tagIds: unique(newTagIds) });
  }

  /** A user's notes edit; offers it to a repeating series, as updateTags does. */
  updateNotes(task: Task, notes: string): void {
    this._repeatSeriesOffer.offerNotesChange(task, notes);
    this.update(task.id, { notes });
  }

  removeTagsForAllTask(tagsToRemove: string[]): void {
    this._store.dispatch(
      TaskSharedActions.removeTagsForAllTasks({
        tagIdsToRemove: tagsToRemove,
      }),
    );
  }

  updateUi(id: string, changes: Partial<Task>): void {
    this._store.dispatch(
      updateTaskUi({
        task: { id, changes },
      }),
    );
  }

  move(
    taskId: string,
    src: DropListModelSource,
    target: DropListModelSource,
    newOrderedIds: string[],
  ): void {
    const isSrcTodayList = src === 'DONE' || src === 'UNDONE';
    const isTargetTodayList = target === 'DONE' || target === 'UNDONE';
    const workContextId = this._workContextService.activeWorkContextId as string;

    if (isSrcTodayList && isTargetTodayList) {
      // move inside today
      const workContextType = this._workContextService
        .activeWorkContextType as WorkContextType;
      const afterTaskId = getAnchorFromDragDrop(taskId, newOrderedIds);
      this._store.dispatch(
        moveTaskInTodayList({
          taskId,
          afterTaskId,
          src,
          target,
          workContextId,
          workContextType,
        }),
      );
    } else if (src === 'BACKLOG' && target === 'BACKLOG') {
      // move inside backlog
      const afterTaskId = getAnchorFromDragDrop(taskId, newOrderedIds);
      this._store.dispatch(
        moveProjectTaskInBacklogList({ taskId, afterTaskId, workContextId }),
      );
    } else if (src === 'BACKLOG' && isTargetTodayList) {
      // move from backlog to today
      const afterTaskId = getAnchorFromDragDrop(taskId, newOrderedIds);
      this._store.dispatch(
        moveProjectTaskToRegularList({
          taskId,
          afterTaskId,
          src,
          target,
          workContextId,
        }),
      );
    } else if (isSrcTodayList && target === 'BACKLOG') {
      // move from today to backlog
      const afterTaskId = getAnchorFromDragDrop(taskId, newOrderedIds);
      this._store.dispatch(
        moveProjectTaskToBacklogList({ taskId, afterTaskId, workContextId }),
      );
    } else {
      // move sub task
      const afterTaskId = getAnchorFromDragDrop(taskId, newOrderedIds);
      this._store.dispatch(
        moveSubTask({ taskId, srcTaskId: src, targetTaskId: target, afterTaskId }),
      );
    }
  }

  async moveUp(
    id: string,
    parentId: string | null = null,
    isBacklog: boolean,
    row?: HTMLElement | null,
  ): Promise<void> {
    const allMainTaskIds = [
      ...(await this._workContextService.mainListTaskIds$.pipe(first()).toPromise()),
      ...(await this._workContextService.backlogTaskIds$.pipe(first()).toPromise()),
    ];
    const isSubTaskAsMain = parentId && allMainTaskIds.includes(id);

    if (parentId && !isSubTaskAsMain) {
      // At the edge of its family the row never gets here: `moveInDisplay()`
      // of NestedTaskService moves the parent instead.
      this._store.dispatch(moveSubTaskUp({ id, parentId }));
    } else {
      const workContextId = this._workContextService.activeWorkContextId as string;
      const workContextType = this._workContextService
        .activeWorkContextType as WorkContextType;

      const undoneIds = await this._getPassableIds(isBacklog, row);
      this._store.dispatch(
        isBacklog
          ? moveProjectTaskUpInBacklogList({
              taskId: id,
              workContextId,
              doneBacklogTaskIds: undoneIds,
            })
          : moveTaskUpInTodayList({
              taskId: id,
              workContextType,
              workContextId,
              doneTaskIds: undoneIds,
            }),
      );
    }
  }

  async moveDown(
    id: string,
    parentId: string | null = null,
    isBacklog: boolean,
    row?: HTMLElement | null,
  ): Promise<void> {
    const allMainTaskIds = [
      ...(await this._workContextService.mainListTaskIds$.pipe(first()).toPromise()),
      ...(await this._workContextService.backlogTaskIds$.pipe(first()).toPromise()),
    ];
    const isSubTaskAsMain = parentId && allMainTaskIds.includes(id);

    if (parentId && !isSubTaskAsMain) {
      this._store.dispatch(moveSubTaskDown({ id, parentId }));
    } else {
      const workContextId = this._workContextService.activeWorkContextId as string;
      const workContextType = this._workContextService
        .activeWorkContextType as WorkContextType;

      const undoneIds = await this._getPassableIds(isBacklog, row);
      this._store.dispatch(
        isBacklog
          ? moveProjectTaskDownInBacklogList({
              taskId: id,
              workContextId,
              doneBacklogTaskIds: undoneIds,
            })
          : moveTaskDownInTodayList({
              taskId: id,
              workContextType,
              workContextId,
              doneTaskIds: undoneIds,
            }),
      );
    }
  }

  /** What a move by one row can pass: the open tasks shown in the same list. */
  private async _getPassableIds(
    isBacklog: boolean,
    row?: HTMLElement | null,
  ): Promise<string[]> {
    const { undoneBacklogTaskIds$, undoneTaskIds$ } = this._workContextService;
    const ids = await firstValueFrom<string[] | undefined>(
      isBacklog ? undoneBacklogTaskIds$ : undoneTaskIds$,
    );
    if (!ids) {
      throw new Error('No undone task ids found');
    }
    return row ? getIdsShownWithRow(ids, row) : ids;
  }

  moveToTop(id: string, parentId: string | null = null, isBacklog: boolean): void {
    if (parentId) {
      this._store.dispatch(moveSubTaskToTop({ id, parentId }));
    } else {
      const workContextId = this._workContextService.activeWorkContextId as string;
      const workContextType = this._workContextService
        .activeWorkContextType as WorkContextType;

      if (isBacklog) {
        this._workContextService.undoneBacklogTaskIds$
          .pipe(take(1))
          .subscribe((undoneBacklogTaskIds) => {
            if (!undoneBacklogTaskIds) {
              throw new Error('No undoneBacklogTaskIds found');
            }
            this._store.dispatch(
              moveProjectTaskToTopInBacklogList({
                taskId: id,
                workContextId,
                doneBacklogTaskIds: undoneBacklogTaskIds,
              }),
            );
          });
      } else {
        this._workContextService.undoneTaskIds$
          .pipe(take(1))
          .subscribe((undoneTaskIds) => {
            this._store.dispatch(
              moveTaskToTopInTodayList({
                taskId: id,
                workContextType,
                workContextId,
                doneTaskIds: undoneTaskIds,
              }),
            );
          });
      }
    }
  }

  moveToBottom(id: string, parentId: string | null = null, isBacklog: boolean): void {
    if (parentId) {
      this._store.dispatch(moveSubTaskToBottom({ id, parentId }));
    } else {
      const workContextId = this._workContextService.activeWorkContextId as string;
      const workContextType = this._workContextService
        .activeWorkContextType as WorkContextType;

      if (isBacklog) {
        this._workContextService.undoneBacklogTaskIds$
          .pipe(take(1))
          .subscribe((undoneBacklogTaskIds) => {
            if (!undoneBacklogTaskIds) {
              throw new Error('No undoneBacklogTaskIds found');
            }
            this._store.dispatch(
              moveProjectTaskToBottomInBacklogList({
                taskId: id,
                workContextId,
                doneBacklogTaskIds: undoneBacklogTaskIds,
              }),
            );
          });
      } else {
        this._workContextService.undoneTaskIds$
          .pipe(take(1))
          .subscribe((undoneTaskIds) => {
            this._store.dispatch(
              moveTaskToBottomInTodayList({
                taskId: id,
                workContextType,
                workContextId,
                doneTaskIds: undoneTaskIds,
              }),
            );
          });
      }
    }
  }

  addSubTaskTo(parentId: string, additional: Partial<Task> = {}): string {
    const task = this.createNewTaskWithDefaults({
      title: additional.title || '',
      additional: { dueDay: additional.dueDay || undefined, ...additional },
    });
    TaskLog.log('addSubTaskTo', { taskId: task.id, parentId });

    this._store.dispatch(createAddSubTaskAction(this._store, { task, parentId }));

    if (!task.title?.trim().length) {
      this.focusTaskById(task.id, true);
    }

    return task.id;
  }

  /**
   * Focus a task element by id, deferred via double-RAF so it runs after
   * Angular renders the next frame. When `shouldStartEditing` is true and
   * the task's title is empty at the time of focus, also enter title edit
   * mode. Used both by newly-created tasks and by callers that want to
   * focus an existing task (e.g. an empty sibling on Mod+Enter).
   */
  focusTaskById(taskId: string, shouldStartEditing: boolean): void {
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        // Prefer the in-panel instance when both the main list and the side
        // detail panel render the same task (e.g. a just-created sub-task in
        // the parent's sub-task list). Focusing the panel copy preserves the
        // user's current context (parent stays selected) and on mobile lands
        // on a visible input rather than the main-list copy that the panel
        // overlays (#7120). Fall back to an earlier copy when the last one
        // can't take focus — e.g. the side panel's sub-task section is
        // collapsed, so its copy is in the DOM but not focusable.
        const allEls = document.querySelectorAll<HTMLElement>(`#t-${CSS.escape(taskId)}`);
        let taskElement: HTMLElement | undefined;
        for (let i = allEls.length - 1; i >= 0; i--) {
          allEls[i].focus();
          if (document.activeElement === allEls[i]) {
            taskElement = allEls[i];
            break;
          }
        }
        if (!taskElement) return;

        if (shouldStartEditing) {
          const taskComponent = this._taskFocusService.lastFocusedTaskComponent();
          if (
            taskComponent &&
            taskComponent.task().id === taskId &&
            !taskComponent.task().title?.trim().length
          ) {
            taskComponent.focusTitleForEdit();
          }
        }
      });
    });
  }

  addTimeSpent(
    task: Task,
    duration: number,
    date: string = this._dateService.todayStr(),
    isFromTrackingReminder = false,
    isBackfill = false,
    isFromTrackingTick = false,
  ): void {
    const props = {
      task,
      date,
      duration,
      isFromTrackingReminder,
      isBackfill,
      isFromTrackingTick,
    };
    this._store.dispatch(TimeTrackingActions.addTimeSpent(props));
  }

  /**
   * Adds time spent to a task AND dispatches the persistent syncTimeSpent action.
   * Use this instead of addTimeSpent when the caller is NOT using BatchedTimeSyncAccumulator
   * (e.g. idle dialog, tracking reminder). The tick path uses the accumulator instead.
   * A `date` other than today is back-filled (see `isBackfill` on `addTimeSpent`).
   */
  addTimeSpentAndSync(task: Task, duration: number, date?: string): void {
    if (duration <= 0) {
      return;
    }
    this._taskTimeSync.flushOne(task.id);
    const today = this._dateService.todayStr();
    const day = date ?? today;
    this.addTimeSpent(task, duration, day, false, day !== today);
    this._store.dispatch(syncTimeSpent({ taskId: task.id, date: day, duration }));
  }

  /**
   * Removes tracked time from one task on one day. The task reducer clamps
   * the removal to what that day actually holds, so the amount that really
   * comes off can be less than `duration` — after midnight, for example,
   * an idle removal attributed to today applies nothing to a session that
   * credited yesterday. Returns the applied amount, computed from the
   * task's current day balance, so callers that account for the removal
   * (the idle correction's focus-session ledger, #13052) debit only what
   * was actually removed, never the requested amount.
   */
  removeTimeSpent(
    id: string,
    duration: number,
    date: string = this._dateService.todayStr(),
  ): number {
    this._taskTimeSync.flushOne(id);
    const appliedDuration = calcAppliedTimeRemoval(
      this._taskEntities()[id]?.timeSpentOnDay,
      date,
      duration,
    );
    this._store.dispatch(removeTimeSpent({ id, date, duration }));
    return appliedDuration;
  }

  focusTask(id: string): void {
    const el = findTaskFocusTarget(id);
    if (!el) {
      throw new Error('Cannot find focus el');
    }
    el.focus();
  }

  focusLastFocusedTask(): void {
    this._lastFocusedTaskEl?.deref()?.focus();
  }

  focusTaskIfPossible(id: string): void {
    const tEl = findTaskFocusTarget(id);

    if (tEl) {
      tEl.focus();
    }
  }

  focusFirstTaskIfVisible(): void {
    const tEl = document.getElementsByTagName('task');
    if (tEl && tEl[0]) {
      (tEl[0] as HTMLElement).focus();
    }
  }

  moveToProject(task: TaskWithSubTasks, projectId: string): void {
    if (!!task.parentId) {
      throw new Error('Wrong task model');
    }
    this._store.dispatch(
      TaskSharedActions.moveToOtherProject({ task, targetProjectId: projectId }),
    );
  }

  moveToCurrentWorkContext(task: TaskWithSubTasks | Task): void {
    if (this._workContextService.activeWorkContextType === WorkContextType.TAG) {
      if (this._workContextService.activeWorkContextId === TODAY_TAG.id) {
        this._store.dispatch(
          TaskSharedActions.planTasksForToday({
            taskIds: [task.id],
            today: this._dateService.todayStr(),
            startOfNextDayDiffMs: this._dateService.getStartOfNextDayDiffMs(),
          }),
        );
      } else {
        // a move, not a tag edit: no series offer (and its own snack would replace one)
        this.update(task.id, {
          tagIds: [this._workContextService.activeWorkContextId as string],
        });
      }
    } else {
      if (!('subTasks' in task)) {
        throw new Error('Wrong task model');
      }
      this.moveToProject(task, this._workContextService.activeWorkContextId as string);
    }
  }

  toggleStartTask(): void {
    if (this.isTimeTrackingEnabled() || this.currentTaskId() != null) {
      this._store.dispatch(toggleStart());
    }
  }

  async roundTimeSpentForDayEverywhere({
    day,
    taskIds,
    roundTo,
    isRoundUp = false,
    projectId,
  }: {
    day: string;
    taskIds: string[];
    roundTo: RoundTimeOption;
    isRoundUp: boolean;
    projectId?: string | null;
  }): Promise<void> {
    // NOTE: doing it this way round is quicker since it only has to be calculated when the action is triggered
    const taskState = await this.taskFeatureState$.pipe(first()).toPromise();
    const archivedIds: string[] = [];
    const todayIds: string[] = [];
    taskIds.forEach((id) => {
      if (taskState.ids.includes(id)) {
        todayIds.push(id);
      } else {
        // NOTE we don't check if they actually exist there
        archivedIds.push(id);
      }
    });

    // today
    todayIds.forEach((taskId) => this._taskTimeSync.flushOne(taskId));
    this._store.dispatch(
      roundTimeSpentForDay({ day, taskIds: todayIds, roundTo, isRoundUp, projectId }),
    );

    // archive
    await this._taskArchiveService.roundTimeSpent({
      day,
      taskIds: archivedIds,
      roundTo,
      isRoundUp,
      projectId,
    });
  }

  getByIdOnce$(id: string): Observable<Task> {
    return this._store.pipe(select(selectTaskById, { id }), take(1));
  }

  getByIdLive$(id: string): Observable<Task> {
    return this._store.pipe(select(selectTaskById, { id }));
  }

  getByIdsLive$(ids: string[]): Observable<Task[]> {
    // SPAP-19: fresh per-call factory selector so concurrent subscribers with
    // different id-sets don't evict each other's memo.
    return this._store.pipe(select(selectTasksByIdFactory(ids)));
  }

  /** Emits `undefined` for an unknown id — always check before use (#9946). */
  getByIdWithSubTaskData$(id: string): Observable<TaskWithSubTasks | undefined> {
    return this._store.pipe(select(selectTaskByIdWithSubTaskData, { id }), take(1));
  }

  getTasksByRepeatCfgId$(repeatCfgId: string): Observable<Task[]> {
    return this._store.pipe(
      select(selectTasksByRepeatConfigId, { repeatCfgId }),
      take(1),
    );
  }

  getTasksWithSubTasksByRepeatCfgId$(
    repeatCfgId: string,
  ): Observable<TaskWithSubTasks[]> {
    if (!repeatCfgId) {
      throw new Error('No repeatCfgId');
    }
    return this._store.pipe(
      select(selectTaskWithSubTasksByRepeatConfigId, { repeatCfgId }),
    );
  }

  getTasksByTag(tagId: string): Observable<TaskWithSubTasks[]> {
    return this._store.pipe(select(selectTasksByTag, { tagId }));
  }

  setDone(id: string): void {
    this.update(id, { isDone: true });
  }

  markIssueUpdatesAsRead(id: string): void {
    this.update(id, { issueWasUpdated: false });
  }

  setUnDone(id: string): void {
    this.update(id, { isDone: false });
  }

  /** Toggle done state, skipping the 200ms checkmark delay when animations are off. */
  toggleDoneWithAnimation(
    taskId: string,
    isDone: boolean,
    setAnimation: (animate: boolean) => void,
  ): void {
    // A second toggle while the checkmark still animates unticks the task.
    if (this._pendingDoneIds.delete(taskId) && !isDone) return setAnimation(false);
    if (
      isDone ||
      this._globalConfigService.misc()?.isDisableAnimations ||
      globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
    ) {
      setAnimation(false);
      this.update(taskId, { isDone: !isDone });
      return;
    }
    setAnimation(true);
    this._pendingDoneIds.add(taskId);
    window.setTimeout(() => {
      const isPending = this._pendingDoneIds.delete(taskId);
      const isOpen = this._taskEntities()[taskId]?.isDone === false;
      if (isPending && isOpen) this.setDone(taskId);
    }, 200);
  }

  showSubTasks(id: string): void {
    this.updateUi(id, { _hideSubTasksMode: undefined });
  }

  toggleSubTaskMode(
    taskId: string,
    isShowLess: boolean = true,
    isEndless: boolean = false,
  ): void {
    const entities = this._taskEntities();
    const task = entities[taskId];
    if (!task) {
      return;
    }
    // A middle task collapses its nested children (display-only third level).
    const rows = countDisplayRows(task, entities);
    // Persist the resolved absolute value via updateTaskUi (replay-safe) rather
    // than a relative toggle command, so the collapse state survives a restart.
    // Replaying a relative command would recompute from live state and diverge
    // across devices. See issue #8781.
    this.updateUi(taskId, {
      _hideSubTasksMode: getNextHideSubTasksMode(
        task._hideSubTasksMode,
        rows.hiddenAsDone,
        rows.total,
        isShowLess,
        isEndless,
      ),
    });
  }

  hideSubTasks(id: string): void {
    this.updateUi(id, { _hideSubTasksMode: HideSubTasksMode.HideAll });
  }

  // GLOBAL TASK MODEL STUFF
  // -----------------------

  createNewTaskWithDefaults({
    title,
    id,
    additional = {},
    workContextType = this._workContextService.activeWorkContextType as WorkContextType,
    workContextId = this._workContextService.activeWorkContextId as string,
  }: {
    title: string | null;
    id?: string;
    additional?: Partial<Task>;
    workContextType?: WorkContextType;
    workContextId?: string;
  }): Task {
    const d1 = {
      // NOTE needs to be created every time
      ...DEFAULT_TASK,
      created: Date.now(),
      title: title as string,
      id: id || nanoid(),

      ...(workContextType === WorkContextType.PROJECT
        ? { projectId: workContextId }
        : {
            projectId:
              this._globalConfigService.cfg()?.tasks?.defaultProjectId ||
              INBOX_PROJECT.id,
          }),

      tagIds:
        workContextType === WorkContextType.TAG &&
        !additional.parentId &&
        workContextId !== TODAY_TAG.id
          ? [workContextId]
          : [],

      ...(workContextId === TODAY_TAG.id &&
      !additional.parentId &&
      !additional.dueWithTime &&
      !('dueDay' in additional)
        ? { dueDay: this._dateService.todayStr() }
        : {}),

      ...additional,
    };

    // Guard against corrupted date strings (#6908)
    if (d1.dueDay && typeof d1.dueDay === 'string' && !isDBDateStr(d1.dueDay)) {
      d1.dueDay = undefined;
      devError('createNewTaskWithDefaults: Invalid dueDay, clearing');
    }
    if (
      d1.deadlineDay &&
      typeof d1.deadlineDay === 'string' &&
      !isDBDateStr(d1.deadlineDay)
    ) {
      d1.deadlineDay = undefined;
      devError('createNewTaskWithDefaults: Invalid deadlineDay, clearing');
    }

    if (!d1.projectId) {
      d1.projectId =
        workContextType === WorkContextType.PROJECT
          ? workContextId
          : this._globalConfigService.cfg()?.tasks?.defaultProjectId || INBOX_PROJECT.id;
    }

    // Validate that we have a valid task before returning
    typia.assert<Task>(d1);

    if (d1.projectId === undefined) {
      return { ...d1, projectId: INBOX_PROJECT.id };
    }
    return d1;
  }
}
