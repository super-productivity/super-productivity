import { Injectable, inject } from '@angular/core';
import { MatDialog } from '@angular/material/dialog';
import { PluginBridgeService } from '../../../plugins/plugin-bridge.service';
import { Action, Store } from '@ngrx/store';
import { createEffect, ofType } from '@ngrx/effects';
import { EMPTY, Observable, combineLatest, from, of } from 'rxjs';
import {
  catchError,
  concatMap,
  debounceTime,
  filter,
  first,
  groupBy,
  map,
  mergeMap,
  pairwise,
  withLatestFrom,
} from 'rxjs/operators';
import { LOCAL_ACTIONS } from '../../../util/local-actions.token';
import { TaskService } from '../../tasks/task.service';
import { Task } from '../../tasks/task.model';
import { isCompletedTask } from '../../tasks/util/is-wont-do-task';
import { isUnscheduledByShortSyntax } from '../../tasks/util/is-unscheduled-by-short-syntax';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { PlannerActions } from '../../planner/store/planner.actions';
import { PluginHttpService } from '../../../plugins/issue-provider/plugin-http.service';
import { PluginIssueProviderRegistryService } from '../../../plugins/issue-provider/plugin-issue-provider-registry.service';
import { selectEnabledIssueProviders } from '../../issue/store/issue-provider.selectors';
import { ICAL_TYPE } from '../../issue/issue.const';
import { IssueProviderActions } from '../../issue/store/issue-provider.actions';
import { SnackParams } from '../../../core/snack/snack.model';
import { SnackService } from '../../../core/snack/snack.service';
import { getErrorTxt } from '../../../util/get-error-text';
import { TimeBlockDeleteSidecarService } from './time-block-delete-sidecar.service';
import { isAutomaticAction } from './automatic-actions';
import { createTimeBlockContext, TimeBlockContext } from './time-block-context';
import {
  selectAllTasksWithDueTimeSorted,
  selectAllUndoneTasksWithDueDay,
  selectTaskEntities,
} from '../../tasks/store/task.selectors';
import { addSubTask } from '../../tasks/store/task.actions';
import { DateService } from '../../../core/date/date.service';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { T } from '../../../t.const';
import { Log } from '../../../core/log';
import { shouldScopePluginOAuth } from '../../../plugins/oauth/plugin-oauth-token-key.util';

/**
 * - `upsert` / `upsertIfScheduled`: write the task's current block, if it has one.
 * - `upsertIfTimed` (a poll changed the task): write its timed block only, so a
 *   poll never creates an all-day block.
 * - `resync` (a task's day changed): like `upsertIfScheduled`, and while all-day
 *   blocks are on (`isAutoTimeBlockAllDay`) it deletes the block of a task left
 *   with neither a time nor a day, or moved to a past day.
 * - `delete`: remove the block (while all-day blocks are on, a task left with a
 *   day gets its all-day block instead).
 */
type TimeBlockOperation =
  | 'upsert'
  | 'upsertIfScheduled'
  | 'upsertIfTimed'
  | 'resync'
  | 'delete';

/** Well-known plugin config key: also write tasks planned for a day (no time). */
const ALL_DAY_CONFIG_KEY = 'isAutoTimeBlockAllDay';

interface TimeBlockQueueRequest {
  taskId: string;
  operation: TimeBlockOperation;
}

interface TimeBlockQueuedOperation {
  type: TimeBlockOperation;
  ctx?: TimeBlockContext;
}

interface TimeBlockTaskQueue {
  isRunning: boolean;
  pending: TimeBlockQueuedOperation | null;
  resolvers: Array<() => void>;
}

/**
 * Time-block writes for the same task are coalesced over this window. A single
 * user edit dispatches several actions (e.g. applyShortSyntax + updateTask);
 * without coalescing each fires its own Google Calendar write, bursting past
 * Google's per-event write rate limit. One settled edit = one write.
 */
export const COALESCE_MS = 1000;

/**
 * Cap on parallel HTTP writes across tasks. Each task's queue is already
 * serialized internally; this limits cross-task fan-out (bulk delete, backfill,
 * task import) to stay under Google Calendar's per-user QPS while still being
 * faster than strictly sequential.
 */
const MAX_PARALLEL_TIME_BLOCK_HTTP = 3;

@Injectable()
export class TimeBlockSyncEffects {
  private readonly _actions$ = inject(LOCAL_ACTIONS);
  private readonly _store = inject(Store);
  private readonly _taskService = inject(TaskService);
  private readonly _pluginRegistry = inject(PluginIssueProviderRegistryService);
  private readonly _matDialog = inject(MatDialog);
  private readonly _pluginBridge = inject(PluginBridgeService);
  private readonly _pluginHttpService = inject(PluginHttpService);
  private readonly _snackService = inject(SnackService);
  private readonly _deletesSidecar = inject(TimeBlockDeleteSidecarService);
  private readonly _dateService = inject(DateService);
  private readonly _taskWriteQueues = new Map<string, TimeBlockTaskQueue>();

  /**
   * When a task is scheduled, rescheduled, or a synced field (title,
   * timeEstimate, isDone) changes, create/update its time-block event.
   *
   * A single user edit dispatches several of these actions in quick
   * succession (e.g. applyShortSyntax + updateTask). They are coalesced per
   * task over COALESCE_MS so one edit produces a single calendar write. The
   * latest task state is re-read after the debounce, so the write always
   * reflects the final state (and is skipped if the task is no longer
   * scheduled — the delete effects handle that case).
   */
  upsertOnTaskChange$: Observable<unknown> = createEffect(
    () =>
      this._actions$.pipe(
        ofType(
          TaskSharedActions.scheduleTaskWithTime,
          TaskSharedActions.reScheduleTaskWithTime,
          TaskSharedActions.applyShortSyntax,
          TaskSharedActions.updateTask,
          PlannerActions.planTaskForDay,
          PlannerActions.moveBeforeTask,
          PlannerActions.transferTask,
          TaskSharedActions.planTasksForToday,
          TaskSharedActions.addTask,
          addSubTask,
        ),
        mergeMap((action): TimeBlockQueueRequest[] => {
          // Only the user's own actions write to the calendar. Add to Today and
          // creating a task on a day share their actions with automatic
          // dispatches, which are told apart below and skipped.
          if (isAutomaticAction(action)) {
            return [];
          }
          if (action.type === TaskSharedActions.planTasksForToday.type) {
            const a = action as ReturnType<typeof TaskSharedActions.planTasksForToday>;
            return a.taskIds.map((taskId) => ({ taskId, operation: 'resync' }));
          }
          if (
            action.type === TaskSharedActions.addTask.type ||
            action.type === addSubTask.type
          ) {
            const a = action as ReturnType<
              typeof TaskSharedActions.addTask | typeof addSubTask
            >;
            // A new task with a time or a day gets its block. The write reads both from
            // the task: the reducer may set the day itself (a deadline today). Repeat
            // instances (repeatCfgId) and tasks created from an issue or a calendar
            // import (issueId) are created automatically, so they get none.
            const isAutoCreated = !!a.task.repeatCfgId || !!a.task.issueId;
            return isAutoCreated
              ? []
              : [{ taskId: a.task.id, operation: 'upsertIfScheduled' }];
          }
          const request = this._toQueueRequest(action);
          return request ? [request] : [];
        }),
        // The state around the action, see deleteOnTimeCleared$.
        withLatestFrom(this._store.pipe(pairwise())),
        concatMap(([request, [before, after]]) =>
          this._withTimeBlockContext$((ctx) =>
            this._isFirstPlannedWithoutBlock(request, before, after, ctx)
              ? EMPTY
              : of(request),
          ),
        ),
        // Coalesce rapid changes to the same task; idle groups auto-complete.
        // Polls get their own group, so one right after a user edit can't replace it.
        groupBy(({ taskId, operation }) => `${operation === 'upsertIfTimed'}:${taskId}`, {
          duration: (g) => g.pipe(debounceTime(COALESCE_MS * 5)),
        }),
        mergeMap((request$) => request$.pipe(debounceTime(COALESCE_MS))),
        mergeMap(
          ({ taskId, operation }) =>
            this._queueTimeBlockOperation(taskId, { type: operation }),
          MAX_PARALLEL_TIME_BLOCK_HTTP,
        ),
      ),
    { dispatch: false },
  );

  /**
   * When a task is unscheduled or transferred (which clears dueWithTime),
   * delete the time-block event.
   */
  deleteOnUnschedule$: Observable<unknown> = createEffect(
    () =>
      this._actions$.pipe(
        ofType(TaskSharedActions.unscheduleTask, PlannerActions.transferTask),
        map((action): string | null => {
          if (action.type === TaskSharedActions.unscheduleTask.type) {
            return (action as ReturnType<typeof TaskSharedActions.unscheduleTask>).id;
          }
          // transferTask clears dueWithTime in the reducer
          const a = action as ReturnType<typeof PlannerActions.transferTask>;
          return a.task.dueWithTime ? a.task.id : null;
        }),
        filter((taskId): taskId is string => taskId !== null),
        concatMap((taskId) => this._queueDeleteTimeBlock$(taskId)),
      ),
    { dispatch: false },
  );

  /**
   * When planning a task for a day, dragging a subtask to the Done list or a plain
   * update (plugin, REST API) clears its time, delete the timed block.
   *
   * Compares the state around the action: the payloads can't tell whether the
   * reducer dropped a time ("Add to Today" keeps one that is already today).
   */
  deleteOnTimeCleared$: Observable<unknown> = createEffect(
    () =>
      this._actions$.pipe(
        ofType(
          PlannerActions.planTaskForDay,
          PlannerActions.moveBeforeTask,
          TaskSharedActions.applyShortSyntax,
          TaskSharedActions.planTasksForToday,
          TaskSharedActions.convertToMainTask,
          TaskSharedActions.updateTask,
        ),
        // The raw store emits once per action, before the action reaches effects.
        // A selector would skip unchanged states and leave an older pair here.
        withLatestFrom(this._store.pipe(pairwise())),
        filter(
          ([action]) =>
            !isAutomaticAction(action) &&
            // A poll, see _toQueueRequest.
            !(
              action.type === TaskSharedActions.updateTask.type &&
              action.task.changes.issueWasUpdated
            ),
        ),
        concatMap(([action, [before, after]]) => {
          const tasksBefore = selectTaskEntities(before);
          const tasksAfter = selectTaskEntities(after);
          const clearedTasks = this._getPlannedTaskIds(action)
            .filter((id) => tasksBefore[id]?.dueWithTime && !tasksAfter[id]?.dueWithTime)
            .map((id) => tasksBefore[id] as Task);
          if (!clearedTasks.length) return EMPTY;
          // `upsertOnTaskChange$` handles the other actions while all-day blocks are on.
          const isAllDayHandled =
            action.type === TaskSharedActions.updateTask.type
              ? !!action.task.changes.dueDay
              : action.type !== TaskSharedActions.convertToMainTask.type;
          return this._queueDeleteOfClearedTasks$(clearedTasks, isAllDayHandled);
        }),
      ),
    { dispatch: false },
  );

  /**
   * When a single task is deleted, delete its time-block event and those of the
   * subtasks deleted with it.
   */
  deleteOnTaskDelete$: Observable<unknown> = createEffect(
    () =>
      this._actions$.pipe(
        ofType(TaskSharedActions.deleteTask),
        mergeMap(({ task }) => {
          // Deleting a subtask by keyboard passes its raw entity without subTasks (#9280)
          const tasks = [task, ...(task.subTasks ?? [])];
          return this._queueDeleteTimeBlocks$(
            tasks.filter((t) => t.dueWithTime).map((t) => t.id),
            tasks.filter((t) => !t.dueWithTime && t.dueDay).map((t) => t.id),
          );
        }),
      ),
    { dispatch: false },
  );

  /**
   * When tasks are bulk-deleted, delete their time-block events.
   * Task IDs with dueWithTime are captured by the sidecar before dispatch.
   */
  deleteOnBulkTaskDelete$: Observable<unknown> = createEffect(
    () =>
      this._actions$.pipe(
        ofType(TaskSharedActions.deleteTasks),
        concatMap(() => {
          const taskIds = this._deletesSidecar.consume();
          const dayOnlyTaskIds = this._deletesSidecar.consumeDayOnly();
          if (!taskIds.length && !dayOnlyTaskIds.length) return EMPTY;
          return this._queueDeleteTimeBlocks$(taskIds, dayOnlyTaskIds);
        }),
      ),
    { dispatch: false },
  );

  /**
   * Backfill only the kinds of blocks that this local edit switched on.
   */
  backfillOnAutoTimeBlockEnabled$: Observable<unknown> = createEffect(
    () =>
      this._actions$.pipe(
        ofType(
          IssueProviderActions.addIssueProvider,
          IssueProviderActions.updateIssueProvider,
        ),
        filter(
          (action) =>
            action.type === IssueProviderActions.addIssueProvider.type ||
            'pluginConfig' in action.issueProvider.changes,
        ),
        withLatestFrom(this._store.select(selectEnabledIssueProviders).pipe(pairwise())),
        concatMap(([action, [before]]) =>
          this._withTimeBlockContext$((ctx) => {
            // Only backfill the calendar that later edits and deletes maintain.
            if (ctx.providerId !== action.issueProvider.id) return EMPTY;
            const previous = before.find((p) => p.id === ctx.providerId);
            const config =
              previous && 'pluginConfig' in previous ? previous.pluginConfig : undefined;
            const wasTimed = !!config?.['isAutoTimeBlock'];
            const isAllDayDue =
              this._isAllDayEnabled(ctx) && (!wasTimed || !config?.[ALL_DAY_CONFIG_KEY]);
            if (wasTimed && !isAllDayDue) return EMPTY;

            const syncRangeWeeks =
              parseInt(
                (ctx.config as Record<string, unknown>)['syncRangeWeeks'] as string,
                10,
              ) || 2;
            const now = Date.now();
            const rangeMs = syncRangeWeeks * 7 * 24 * 60 * 60 * 1000;
            const rangeEnd = now + rangeMs;
            const todayStr = this._dateService.todayStr();
            const rangeEndDay = getDbDateStr(rangeEnd);

            return combineLatest([
              this._store.select(selectAllTasksWithDueTimeSorted),
              this._store.select(selectAllUndoneTasksWithDueDay),
            ]).pipe(
              first(),
              concatMap(([timedTasks, dayTasks]) => {
                const tasksInRange: { id: string }[] = [
                  ...(wasTimed
                    ? []
                    : timedTasks.filter(
                        (t) => t.dueWithTime >= now && t.dueWithTime <= rangeEnd,
                      )),
                  ...(isAllDayDue
                    ? dayTasks.filter(
                        (t) =>
                          !t.dueWithTime &&
                          t.dueDay >= todayStr &&
                          t.dueDay <= rangeEndDay,
                      )
                    : []),
                ];
                if (!tasksInRange.length) return EMPTY;
                Log.log(
                  `[TimeBlock] Backfilling ${tasksInRange.length} existing scheduled tasks`,
                );
                return from(tasksInRange).pipe(
                  mergeMap(
                    (task) =>
                      from(
                        this._queueTimeBlockOperation(task.id, {
                          type: 'upsertIfScheduled',
                          ctx,
                        }),
                      ),
                    MAX_PARALLEL_TIME_BLOCK_HTTP,
                  ),
                );
              }),
            );
          }),
        ),
      ),
    { dispatch: false },
  );

  // --- Helpers ---

  private _toQueueRequest(action: Action): TimeBlockQueueRequest | null {
    if (action.type === TaskSharedActions.applyShortSyntax.type) {
      const a = action as ReturnType<typeof TaskSharedActions.applyShortSyntax>;
      if (a.schedulingInfo?.dueWithTime) {
        return { taskId: a.task.id, operation: 'upsert' };
      }
      // "@none": deletes an all-day block, deleteOnTimeCleared$ a timed one.
      return a.schedulingInfo?.day || isUnscheduledByShortSyntax(a.taskChanges)
        ? { taskId: a.task.id, operation: 'resync' }
        : null;
    }
    if (action.type === TaskSharedActions.updateTask.type) {
      const a = action as ReturnType<typeof TaskSharedActions.updateTask>;
      const changes = a.task.changes;
      // An issue or calendar poll, not the user (see base-issue-provider.service).
      const isPoll = changes.issueWasUpdated === true;
      if ('dueDay' in changes && !isPoll) {
        return { taskId: a.task.id as string, operation: 'resync' };
      }
      const isRelevant =
        'title' in changes ||
        'timeEstimate' in changes ||
        'isDone' in changes ||
        // deleteOnTimeCleared$ handles a cleared time.
        (!!changes.dueWithTime && !isPoll);
      return isRelevant
        ? {
            taskId: a.task.id as string,
            operation: isPoll ? 'upsertIfTimed' : 'upsertIfScheduled',
          }
        : null;
    }
    if (action.type === PlannerActions.planTaskForDay.type) {
      const a = action as ReturnType<typeof PlannerActions.planTaskForDay>;
      return { taskId: a.task.id, operation: 'resync' };
    }
    if (action.type === PlannerActions.moveBeforeTask.type) {
      const a = action as ReturnType<typeof PlannerActions.moveBeforeTask>;
      return { taskId: a.fromTask.id, operation: 'resync' };
    }
    if (action.type === PlannerActions.transferTask.type) {
      const a = action as ReturnType<typeof PlannerActions.transferTask>;
      // A timed task's transfer is handled by deleteOnUnschedule$.
      return a.task.dueWithTime ? null : { taskId: a.task.id, operation: 'resync' };
    }
    const a = action as ReturnType<typeof TaskSharedActions.scheduleTaskWithTime>;
    return { taskId: a.task.id, operation: 'upsert' };
  }

  /**
   * Whether the change gave a task without a block its first day or time, and that gets
   * none either: it is past or the task is finished (e.g. a task import), or a poll set
   * the time. A block the task may already have still has to be updated or deleted.
   */
  private _isFirstPlannedWithoutBlock(
    { taskId, operation }: TimeBlockQueueRequest,
    before: object,
    after: object,
    ctx: TimeBlockContext,
  ): boolean {
    const taskBefore = selectTaskEntities(before)[taskId];
    const task = selectTaskEntities(after)[taskId];
    const hadBlock =
      !!taskBefore?.dueWithTime ||
      (!!taskBefore?.dueDay &&
        this._isAllDayEnabled(ctx) &&
        !this._isCalendarEventTask(taskBefore, ctx));
    // `upsert`: a time the user picks in the app gets its block, even a past one.
    if (!task || hadBlock || operation === 'upsert') return false;
    if (task.dueWithTime) {
      // A slot that is still running isn't past: a script may schedule a task for now.
      const end = task.dueWithTime + this._calcDurationMs(task);
      return operation === 'upsertIfTimed' || task.isDone || end < Date.now();
    }
    return !!task.dueDay && (task.isDone || this._isPastDay(task.dueDay));
  }

  private _isPastDay(day: string): boolean {
    return day < this._dateService.todayStr();
  }

  private _queueTimeBlockOperation(
    taskId: string,
    operation: TimeBlockQueuedOperation,
  ): Promise<void> {
    let queue = this._taskWriteQueues.get(taskId);
    if (!queue) {
      queue = { isRunning: false, pending: null, resolvers: [] };
      this._taskWriteQueues.set(taskId, queue);
    }

    const done = new Promise<void>((resolve) => queue.resolvers.push(resolve));

    // A pending delete already re-checks the task's day while all-day blocks are on,
    // and every pending write re-reads the task, so a poll never has to replace one.
    const isKeepPending =
      queue.pending?.type === 'delete'
        ? operation.type !== 'upsert' && operation.type !== 'delete'
        : !!queue.pending && operation.type === 'upsertIfTimed';
    if (!isKeepPending) {
      queue.pending = operation;
    }
    if (queue.isRunning) {
      return done;
    }

    queue.isRunning = true;
    void this._drainTimeBlockQueue(taskId, queue);
    return done;
  }

  private async _drainTimeBlockQueue(
    taskId: string,
    queue: TimeBlockTaskQueue,
  ): Promise<void> {
    try {
      while (queue.pending) {
        const operation = queue.pending;
        const resolvers = queue.resolvers;
        queue.pending = null;
        queue.resolvers = [];
        await this._runQueuedTimeBlockOperation(taskId, operation);
        resolvers.forEach((resolve) => resolve());
      }
    } finally {
      queue.isRunning = false;
      if (this._taskWriteQueues.get(taskId) === queue) {
        this._taskWriteQueues.delete(taskId);
      }
    }
  }

  private _runQueuedTimeBlockOperation(
    taskId: string,
    operation: TimeBlockQueuedOperation,
  ): Promise<void> {
    return new Promise((resolve) => {
      const op$ =
        operation.type === 'delete'
          ? this._deleteTimeBlockOnce$(taskId, operation.ctx)
          : this._upsertLatestTaskOnce$(taskId, operation.type, operation.ctx);
      op$.pipe(catchError((err) => this._handleError(err))).subscribe({
        complete: resolve,
        error: () => resolve(),
      });
    });
  }

  private _upsertLatestTaskOnce$(
    taskId: string,
    type: Exclude<TimeBlockOperation, 'delete'>,
    queuedCtx?: TimeBlockContext,
  ): Observable<unknown> {
    const runWithCtx = (ctx: TimeBlockContext): Observable<unknown> => {
      const isAllDay = this._isAllDayEnabled(ctx);
      // Re-read the latest task when the queued write actually starts. If
      // edits arrived while a previous HTTP write was in flight, this makes
      // the trailing write reflect the final settled state.
      return this._taskService.getByIdOnce$(taskId).pipe(
        concatMap((task) => {
          if (task?.dueWithTime) {
            return from(this._upsertEvent(ctx, task, task.dueWithTime)).pipe(
              catchError((err) => this._handleError(err, ctx)),
            );
          }
          if (type === 'upsertIfTimed') return EMPTY;
          // Setting a past day deletes the block, also when the day is unchanged: making
          // an overdue task repeatable sets its day again, and an import does that too.
          // Completing or renaming an overdue task still writes its block (or creates
          // it: the providers insert a missing event).
          const isMovedToPast =
            type === 'resync' && !!task?.dueDay && this._isPastDay(task.dueDay);
          if (isAllDay && task?.dueDay && !isMovedToPast) {
            return from(this._upsertAllDayEvent(ctx, task, task.dueDay)).pipe(
              catchError((err) => this._handleError(err, ctx)),
            );
          }
          return isAllDay && type === 'resync' ? this._deleteEvent$(taskId, ctx) : EMPTY;
        }),
      );
    };

    return queuedCtx ? runWithCtx(queuedCtx) : this._withTimeBlockContext$(runWithCtx);
  }

  private _deleteTimeBlockOnce$(
    taskId: string,
    queuedCtx?: TimeBlockContext,
  ): Observable<unknown> {
    const runWithCtx = (ctx: TimeBlockContext): Observable<unknown> =>
      this._isAllDayEnabled(ctx)
        ? // Unscheduling can leave the task on a day (e.g. kept in Today) and a
          // planner transfer moves it to one: write the all-day block instead.
          this._taskService.getByIdOnce$(taskId).pipe(
            concatMap((task) => {
              if (task?.issueId && task.issueProviderId === ctx.providerId) return EMPTY;
              return task &&
                !task.dueWithTime &&
                task.dueDay &&
                !this._isCalendarEventTask(task, ctx)
                ? from(this._upsertAllDayEvent(ctx, task, task.dueDay)).pipe(
                    catchError((err) => this._handleError(err, ctx)),
                  )
                : this._deleteEvent$(taskId, ctx);
            }),
          )
        : this._deleteEvent$(taskId, ctx);

    return queuedCtx ? runWithCtx(queuedCtx) : this._withTimeBlockContext$(runWithCtx);
  }

  private _deleteEvent$(taskId: string, ctx: TimeBlockContext): Observable<unknown> {
    return from(ctx.definition.timeBlock!.deleteEvent(taskId, ctx.config, ctx.http)).pipe(
      catchError((err) => this._handleError(err, ctx)),
    );
  }

  private _queueDeleteTimeBlock$(taskId: string): Observable<unknown> {
    return this._withTimeBlockContext$((ctx) => {
      void this._queueTimeBlockOperation(taskId, { type: 'delete', ctx });
      return EMPTY;
    });
  }

  private _getPlannedTaskIds(
    action: ReturnType<
      | typeof PlannerActions.planTaskForDay
      | typeof PlannerActions.moveBeforeTask
      | typeof TaskSharedActions.applyShortSyntax
      | typeof TaskSharedActions.planTasksForToday
      | typeof TaskSharedActions.convertToMainTask
      | typeof TaskSharedActions.updateTask
    >,
  ): string[] {
    if ('taskIds' in action) return action.taskIds;
    return ['fromTask' in action ? action.fromTask.id : (action.task.id as string)];
  }

  private _queueDeleteOfClearedTasks$(
    tasks: Task[],
    isAllDayHandled: boolean,
  ): Observable<unknown> {
    return this._withTimeBlockContext$((ctx) => {
      const replacesTimedBlock = isAllDayHandled && this._isAllDayEnabled(ctx);
      tasks
        // A task imported from this calendar has no block of its own.
        .filter((task) => !(task.issueId && task.issueProviderId === ctx.providerId))
        // Imports from other calendars can have a timed mirror but never an all-day one.
        .filter((task) => !replacesTimedBlock || this._isCalendarEventTask(task, ctx))
        .forEach(
          (task) => void this._queueTimeBlockOperation(task.id, { type: 'delete', ctx }),
        );
      return EMPTY;
    });
  }

  /** `dayOnlyTaskIds`: tasks with a day but no time, so they only have an all-day block. */
  private _queueDeleteTimeBlocks$(
    taskIds: string[],
    dayOnlyTaskIds: string[] = [],
  ): Observable<unknown> {
    return this._withTimeBlockContext$((ctx) =>
      from([...taskIds, ...(this._isAllDayEnabled(ctx) ? dayOnlyTaskIds : [])]).pipe(
        mergeMap(
          (taskId) =>
            from(this._queueTimeBlockOperation(taskId, { type: 'delete', ctx })),
          MAX_PARALLEL_TIME_BLOCK_HTTP,
        ),
      ),
    );
  }

  private _isAllDayEnabled(ctx: TimeBlockContext): boolean {
    return (
      !!ctx.config[ALL_DAY_CONFIG_KEY] && !!ctx.definition.timeBlock?.upsertAllDayEvent
    );
  }

  /**
   * Find an enabled plugin provider with timeBlock support and
   * isAutoTimeBlock config, create an authenticated HTTP helper, and run the callback.
   * Returns EMPTY if no matching provider is configured.
   */
  private _withTimeBlockContext$<T>(
    fn: (ctx: TimeBlockContext) => Observable<T>,
  ): Observable<T> {
    return this._store.select(selectEnabledIssueProviders).pipe(
      first(),
      concatMap((providers) => {
        const ctx = createTimeBlockContext({
          providers,
          configKey: 'isAutoTimeBlock',
          registry: this._pluginRegistry,
          httpService: this._pluginHttpService,
        });
        return ctx ? fn(ctx) : EMPTY;
      }),
    );
  }

  private async _upsertEvent(
    ctx: TimeBlockContext,
    task: Task,
    dueWithTime: number,
  ): Promise<void> {
    // An imported task is already represented by its source calendar event.
    // Writing a second, task-id-based time block to the same provider duplicates it.
    if (task.issueId && task.issueProviderId === ctx.providerId) {
      return;
    }

    const durationMs = this._calcDurationMs(task);
    await ctx.definition.timeBlock!.upsertEvent(
      task.id,
      {
        title: task.title,
        dueWithTime,
        durationMs,
        // A won't-do task wasn't completed, so its block gets no done marker.
        isDone: isCompletedTask(task),
      },
      ctx.config,
      ctx.http,
    );
  }

  private _isCalendarEventTask(task: Task, ctx: TimeBlockContext): boolean {
    if (!task.issueId) {
      return false;
    }
    if (task.issueProviderId === ctx.providerId || task.issueType === ICAL_TYPE) {
      return true;
    }
    if (!task.issueType) {
      return false;
    }
    const provider = this._pluginRegistry.getProvider(task.issueType);
    return !!(provider?.useAgendaView || provider?.definition.timeBlock);
  }

  private async _upsertAllDayEvent(
    ctx: TimeBlockContext,
    task: Task,
    dueDay: string,
  ): Promise<void> {
    // A task created from a calendar event is already on a calendar.
    if (this._isCalendarEventTask(task, ctx)) {
      return;
    }
    await ctx.definition.timeBlock!.upsertAllDayEvent!(
      task.id,
      { title: task.title, dueDay, isDone: isCompletedTask(task) },
      ctx.config,
      ctx.http,
    );
  }

  /**
   * Duration of the calendar block for a task.
   *
   * - Active task: the *remaining* estimated work (`timeEstimate - timeSpent`),
   *   mirroring the in-app schedule view (planner.selectors.ts).
   * - Done task: "remaining work" is meaningless once finished, so reflect the
   *   *actual* time spent instead. Otherwise completing a task would shrink the
   *   block to a leftover sliver (estimate > spent) or collapse to 0 and hit the
   *   default (spent >= estimate) — see #7949.
   *
   * Falls back to a sensible non-zero default so the event is never zero-length.
   */
  private _calcDurationMs(task: Task): number {
    const DEFAULT_DURATION_MS = 30 * 60 * 1000;
    if (task.isDone) {
      return task.timeSpent || task.timeEstimate || DEFAULT_DURATION_MS;
    }
    return Math.max(task.timeEstimate - task.timeSpent, 0) || DEFAULT_DURATION_MS;
  }

  private async _handleError(err: unknown, ctx?: TimeBlockContext): Promise<void> {
    Log.err('[TimeBlock] Failed to sync time block', err);
    const snack: SnackParams = {
      type: 'ERROR',
      msg: T.F.CALENDARS.S.TIME_BLOCK_ERROR,
      translateParams: { errTxt: getErrorTxt(err) },
    };
    if (
      ctx &&
      this._pluginRegistry
        .getConfigFields(ctx.issueProvider.issueProviderKey)
        .some((field) => field.type === 'oauthButton') &&
      !(await this._pluginBridge.restoreAndCheckOAuthTokens(
        ctx.pluginId,
        shouldScopePluginOAuth(ctx.pluginId) ? ctx.providerId : undefined,
      ))
    ) {
      snack.actionStr = T.F.CALENDARS.S.CONNECT;
      snack.actionFn = async () => {
        // Lazy: this effect is registered at startup, and a static import would
        // pull the provider settings dialog and its form deps into the initial bundle.
        const { DialogEditIssueProviderComponent } =
          await import('../../issue/dialog-edit-issue-provider/dialog-edit-issue-provider.component');
        this._matDialog.open(DialogEditIssueProviderComponent, {
          restoreFocus: true,
          data: { issueProvider: ctx.issueProvider },
        });
      };
    }
    this._snackService.open(snack);
  }
}
