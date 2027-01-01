import { createFeatureSelector, createSelector, MemoizedSelector } from '@ngrx/store';
import { WorkContext, WorkContextState, WorkContextType } from '../work-context.model';
import {
  computeOrderedTaskIdsForTag,
  selectTagById,
  selectTagFeatureState,
} from '../../tag/store/tag.reducer';
import {
  selectMapOfAllTasksInActiveProjects,
  selectAllTasksInActiveProjects,
  selectTaskEntities,
  selectTaskFeatureState,
  selectTaskSchedulingSnapshotRecord,
  getLogicalTodayStartMs,
  isTaskDeadlineMissed,
  isTaskOverdueByThreshold,
} from '../../tasks/store/task.selectors';
import { Task, TaskWithDueTime, TaskWithSubTasks } from '../../tasks/task.model';
import { devError } from '../../../util/dev-error';
import { selectProjectFeatureState } from '../../project/store/project.selectors';
import { selectNoteTodayOrder } from '../../note/store/note.reducer';
import { TODAY_TAG } from '../../tag/tag.const';
import { selectIsOverdueByDeadlineOnly } from '../../config/store/global-config.reducer';
import { Log } from '../../../core/log';
import { isTodayWithOffset } from '../../../util/is-today.util';
import { getNestTarget } from '../../../util/nested-task';
import { Tag } from '../../tag/tag.model';
import {
  selectStartOfNextDayDiffMs,
  selectTodayStr,
} from '../../../root-store/app-state/app-state.selectors';

export const WORK_CONTEXT_FEATURE_NAME = 'workContext';

/**
 * Deadline-only mode: a task planned for an earlier day belongs to Today until its
 * deadline has passed. Today only shows it while it is unfinished; a finished one
 * just keeps its place in the stored order in case it is reopened.
 */
const isCarriedOverToToday = (
  task: Pick<Task, 'dueDay' | 'dueWithTime' | 'deadlineDay' | 'deadlineWithTime'>,
  todayStr: string,
  todayStartMs: number,
): boolean =>
  isTaskOverdueByThreshold(task, todayStr, todayStartMs) &&
  !isTaskDeadlineMissed(task, todayStr, todayStartMs);

/**
 * Computes ordered task IDs for TODAY_TAG from the planned date.
 *
 * TODAY_TAG is a "virtual tag" - membership is determined by planned dates,
 * NOT by task.tagIds. In deadline-only mode, unfinished past plans without a
 * missed deadline are also included. TODAY_TAG.taskIds only stores ordering.
 * Tasks with dueWithTime for today are included even if dueDay is stale.
 *
 * See: ARCHITECTURE-DECISIONS.md Decision #2
 */
export const computeOrderedTaskIdsForToday = (
  todayTag: Pick<Tag, 'taskIds'> | undefined,
  taskEntities: Record<
    string,
    | {
        id: string;
        isDone?: boolean;
        dueDay?: string | null;
        dueWithTime?: number | null;
        deadlineDay?: string | null;
        deadlineWithTime?: number | null;
        parentId?: string | null;
      }
    | undefined
  >,
  todayStr: string,
  startOfNextDayDiffMs: number = 0,
  isOverdueByDeadlineOnly: boolean = false,
): string[] => {
  const storedOrder = todayTag?.taskIds || [];
  const todayStartMs = isOverdueByDeadlineOnly
    ? getLogicalTodayStartMs(todayStr, startOfNextDayDiffMs)
    : 0;

  // IMPORTANT: Implements dueDay/dueWithTime mutual exclusivity pattern
  // - Check dueWithTime FIRST (it takes priority over dueDay)
  // - Only check dueDay if dueWithTime is not set
  // - If dueWithTime is set, do NOT check dueDay (even for legacy data with both fields)
  // - This ensures correct behavior with both new data (only one field set) and legacy data (both fields set)
  // See: ARCHITECTURE-DECISIONS.md Decision #1
  const tasksForToday: string[] = [];
  for (const taskId of Object.keys(taskEntities)) {
    const task = taskEntities[taskId];
    if (task) {
      // Check dueWithTime first (takes priority - mutual exclusivity)
      const isPlannedToday = task.dueWithTime
        ? isTodayWithOffset(task.dueWithTime, todayStr, startOfNextDayDiffMs)
        : task.dueDay === todayStr;
      if (
        isPlannedToday ||
        (isOverdueByDeadlineOnly &&
          !task.isDone &&
          isCarriedOverToToday(task, todayStr, todayStartMs))
      ) {
        tasksForToday.push(taskId);
      }
    }
  }

  if (tasksForToday.length === 0) {
    return [];
  }

  // Filter out subtasks whose parent is also in TODAY
  // (subtasks should only appear nested under their parent, not as separate top-level items)
  const tasksForTodaySet = new Set(tasksForToday);
  const topLevelTasksForToday = tasksForToday.filter((taskId) => {
    const task = taskEntities[taskId];
    return !task?.parentId || !tasksForTodaySet.has(task.parentId);
  });

  if (topLevelTasksForToday.length === 0) {
    return [];
  }

  // Order tasks according to TODAY_TAG.taskIds, with unordered tasks appended
  // PERF: Use Map for O(1) lookup instead of indexOf which is O(n) per task
  const topLevelTasksSet = new Set(topLevelTasksForToday);
  const storedOrderMap = new Map(storedOrder.map((id, idx) => [id, idx]));
  const orderedTasks: (string | undefined)[] = [];
  const unorderedTasks: string[] = [];

  for (const taskId of topLevelTasksForToday) {
    const orderIndex = storedOrderMap.get(taskId);
    if (orderIndex !== undefined) {
      orderedTasks[orderIndex] = taskId;
    } else {
      unorderedTasks.push(taskId);
    }
  }

  return [
    ...orderedTasks.filter(
      (id): id is string => id !== undefined && topLevelTasksSet.has(id),
    ),
    ...unorderedTasks,
  ];
};

export const selectContextFeatureState = createFeatureSelector<WorkContextState>(
  WORK_CONTEXT_FEATURE_NAME,
);
export const selectActiveContextId = createSelector(
  selectContextFeatureState,
  (state) => state.activeId,
);

export const selectActiveContextTypeAndId = createSelector(
  selectContextFeatureState,
  (
    state: WorkContextState,
  ): {
    activeId: string;
    activeType: WorkContextType;
    // additional entities state properties
  } => ({
    activeType: state.activeType as WorkContextType,
    activeId: state.activeId as string,
  }),
);

// Fed by the scheduling snapshot (as a Record) instead of the active-project
// task entities: membership and order read only id/tagIds/dueDay/dueWithTime/
// deadline fields/isDone/parentId, so a `timeSpent`-only tick skips this selector.
export const selectActiveWorkContext = createSelector(
  selectActiveContextTypeAndId,
  selectProjectFeatureState,
  selectTagFeatureState,
  selectTaskSchedulingSnapshotRecord,
  selectNoteTodayOrder,
  selectTodayStr,
  selectStartOfNextDayDiffMs,
  selectIsOverdueByDeadlineOnly,
  (
    { activeId, activeType },
    projectState,
    tagState,
    // Typed by the fields read, so a snapshot Record and plain task entities fit.
    activeTaskEntities: Record<
      string,
      | {
          id: string;
          tagIds: string[];
          isDone?: boolean;
          dueDay?: string | null;
          dueWithTime?: number | null;
          deadlineDay?: string | null;
          deadlineWithTime?: number | null;
          parentId?: string | null;
        }
      | undefined
    >,
    todayOrder,
    todayStr,
    startOfNextDayDiffMs,
    isOverdueByDeadlineOnly = false,
  ): WorkContext => {
    if (activeType === WorkContextType.TAG) {
      const tag = selectTagById.projector(tagState, { id: activeId });

      // TODAY_TAG uses planned dates (and the optional deadline-only setting)
      // Regular tags use task.tagIds for membership (board-style pattern)
      const orderedTaskIds =
        activeId === TODAY_TAG.id
          ? computeOrderedTaskIdsForToday(
              tag,
              activeTaskEntities,
              todayStr,
              startOfNextDayDiffMs,
              isOverdueByDeadlineOnly,
            )
          : computeOrderedTaskIdsForTag(activeId, tag, activeTaskEntities);

      return {
        ...tag,
        taskIds: orderedTaskIds,
        type: WorkContextType.TAG,
        routerLink: `tag/${tag.id}`,
        noteIds: todayOrder,
      };
    }
    if (activeType === WorkContextType.PROJECT) {
      const project = projectState.entities[activeId];
      if (!project) {
        // This should not happen, but if it does, we don't want to crash the app
        // This might happen during import when the active context is set to a project that is not yet imported
        Log.err('Project not found: ' + activeId);
        const tag = tagState.entities[TODAY_TAG.id];
        if (!tag) {
          throw new Error('Today tag not found');
        }
        // Fallback to TODAY tag - use dueDay for membership (virtual tag pattern)
        const orderedTaskIds = computeOrderedTaskIdsForToday(
          tag,
          activeTaskEntities,
          todayStr,
          startOfNextDayDiffMs,
          isOverdueByDeadlineOnly,
        );
        return {
          ...tag,
          taskIds: orderedTaskIds,
          type: WorkContextType.TAG,
          routerLink: `tag/${tag.id}`,
          noteIds: todayOrder,
        };
      }
      return {
        ...project,
        // Keep the project's own icon so consumers (e.g. the header title icon)
        // match the side nav; fall back to null when unset. `...project` already
        // carries `icon`, but stay explicit since this used to force null.
        icon: project.icon ?? null,
        taskIds: project.taskIds || [],
        isEnableBacklog: project.isEnableBacklog,
        backlogTaskIds: project.backlogTaskIds || [],
        type: WorkContextType.PROJECT,
        routerLink: `project/${project.id}`,
      };
    }
    throw new Error(
      'Unable to select active work context: ' + activeType + ' ' + activeId,
    );
  },
);

const sortDoneLast = (a: Task, b: Task): number => {
  if (a.isDone && !b.isDone) {
    return 1;
  }
  if (!a.isDone && b.isDone) {
    return -1;
  }
  return 0;
};

export const selectTrackableTasksForActiveContext = createSelector(
  selectActiveWorkContext,
  selectTaskEntities,
  (activeContext, entities): Task[] => {
    let trackableTasks: Task[] = [];
    activeContext.taskIds.forEach((id) => {
      const task: Task | undefined = entities[id];
      if (!task) {
        // NOTE: there is the rare chance that activeWorkContext$ and selectTaskEntities
        // are out of sync, due to activeWorkContext taking an extra step, this is why we
        // only use devError
        devError('Task not found');
      } else if (task.subTaskIds && task.subTaskIds.length) {
        trackableTasks = trackableTasks.concat(
          task.subTaskIds.map((sid) => entities[sid]).filter((t): t is Task => !!t),
        );
      } else {
        trackableTasks.push(task);
      }
    });
    return trackableTasks.sort(sortDoneLast);
  },
);

export const selectStartableTasksForActiveContext = createSelector(
  selectTrackableTasksForActiveContext,
  (trackableTasks): Task[] => {
    return trackableTasks.filter((task) => !task.isDone);
  },
);

export const selectTrackableTasksActiveContextFirst = createSelector(
  selectAllTasksInActiveProjects,
  selectStartableTasksForActiveContext,
  (allActiveTasks, forActiveContext): Task[] => {
    // Use Set for O(1) lookup instead of O(n) .includes() in filter
    const activeContextIdSet = new Set(forActiveContext.map((item) => item.id));
    const otherTasks = allActiveTasks.filter(
      (task): task is Task =>
        (!!task.parentId || !task.subTaskIds?.length) && !activeContextIdSet.has(task.id),
    );
    return [...forActiveContext, ...otherTasks].sort(sortDoneLast);
  },
);

export const selectStartableTasksActiveContextFirst = createSelector(
  selectTrackableTasksActiveContextFirst,
  (trackableTasks): Task[] => {
    return trackableTasks.filter((task) => !task.isDone);
  },
);

/**
 * Ids of the NOT-done tasks in the active context — the move-up/down reducers
 * skip over everything absent from this list. Historically misnamed
 * `selectDoneTaskIdsForActiveContext`; the matching `doneTaskIds` op payload
 * field keeps the old name because released clients replay it (see
 * work-context-meta.actions.ts).
 */
export const selectUndoneTaskIdsForActiveContext = createSelector(
  selectActiveWorkContext,
  selectTaskEntities,
  (activeContext, entities): string[] => {
    const undoneIds = activeContext.taskIds.filter((id: string) => {
      const task: Task | undefined = entities[id];
      if (!task) {
        // NOTE: there is the rare chance that activeWorkContext$ and selectTaskEntities
        // are out of sync, due to activeWorkContext taking an extra step, this is why we
        // only use devError
        devError('Task not found');
      }
      return !task?.isDone;
    });
    // A nested subtask shown under a listed one has no row a move could pass.
    return undoneIds.filter((id) => {
      const task = entities[id];
      const targetId = task && getNestTarget(task, entities);
      return !targetId || !undoneIds.includes(targetId);
    });
  },
);

/** Backlog counterpart of selectUndoneTaskIdsForActiveContext (NOT-done ids). */
export const selectUndoneBacklogTaskIdsForActiveContext = createSelector(
  selectActiveWorkContext,
  selectTaskEntities,
  (activeContext, entities): string[] | undefined => {
    return activeContext.backlogTaskIds?.filter((id: string) => {
      const task: Task | undefined = entities[id];
      if (!task) {
        // NOTE: there is the rare chance that activeWorkContext$ and selectTaskEntities
        // are out of sync, due to activeWorkContext taking an extra step, this is why we
        // only use devError
        devError('Task not found');
      }
      return !task?.isDone;
    });
  },
);

/**
 * Selects ordered task IDs for the TODAY work context.
 *
 * TODAY_TAG is a "virtual tag" - membership is derived from planned dates,
 * NOT by task.tagIds (TODAY_TAG should NEVER be in task.tagIds). The optional
 * deadline-only setting also includes unfinished past plans without a missed deadline.
 * TODAY_TAG.taskIds only stores the ordering.
 *
 * See: ARCHITECTURE-DECISIONS.md Decision #2
 */
// SPAP-20: fed by the scheduling snapshot (as a Record) instead of the full
// active-project task entities, so a `timeSpent`-only tick — which does not
// change any field computeOrderedTaskIdsForToday reads — leaves the snapshot ref stable.
export const selectTodayTaskIds = createSelector(
  selectTagFeatureState,
  selectTaskSchedulingSnapshotRecord,
  selectTodayStr,
  selectStartOfNextDayDiffMs,
  selectIsOverdueByDeadlineOnly,
  (
    tagState,
    activeTaskEntities,
    todayStr,
    startOfNextDayDiffMs,
    isOverdueByDeadlineOnly = false,
  ): string[] => {
    const todayTag = tagState.entities[TODAY_TAG.id];
    return computeOrderedTaskIdsForToday(
      todayTag,
      activeTaskEntities,
      todayStr,
      startOfNextDayDiffMs,
      isOverdueByDeadlineOnly,
    );
  },
);

/**
 * Today's task ids judged against the given day/offset instead of the store's.
 * For callers that captured the logical day from the clock: the store's
 * `todayStr` follows it only after the sync window closes, and mixing the two
 * days makes tasks due today look like they are missing from Today.
 */
export const selectTodayTaskIdsForDay = (
  todayStr: string,
  startOfNextDayDiffMs: number,
): MemoizedSelector<object, string[]> =>
  createSelector(
    selectTagFeatureState,
    selectTaskSchedulingSnapshotRecord,
    (tagState, activeTaskEntities): string[] =>
      computeOrderedTaskIdsForToday(
        tagState.entities[TODAY_TAG.id],
        activeTaskEntities,
        todayStr,
        startOfNextDayDiffMs,
      ),
  );

export const selectUndoneTodayTaskIds = createSelector(
  selectTodayTaskIds,
  selectTaskFeatureState,
  (todayTaskIds, taskState): string[] => {
    // selectTodayTaskIds already uses board-style pattern
    return todayTaskIds.filter((taskId) => taskState.entities[taskId]?.isDone === false);
  },
);

/**
 * Done vs total count of today's top-level tasks, from a single composed
 * selector so `done`/`total` are always read from the SAME settled state.
 * Deriving them from two separate store.select subscriptions (combineLatest)
 * glitches: a task-add emits the new total with a stale undone count,
 * transiently inflating `done`. Since `undone ⊆ all`, `done` never goes
 * negative. Used by the rating-prompt "productive win" signal.
 */
export const selectTodayProgress = createSelector(
  selectTodayTaskIds,
  selectUndoneTodayTaskIds,
  (allIds, undoneIds): { done: number; total: number } => ({
    done: allIds.length - undoneIds.length,
    total: allIds.length,
  }),
);

export const selectTimelineTasks = createSelector(
  selectTodayTaskIds,
  selectMapOfAllTasksInActiveProjects,
  (
    todayIds,
    activeTaskMap,
  ): {
    planned: TaskWithDueTime[];
    unPlanned: TaskWithSubTasks[];
  } => {
    const allPlannedTasks: TaskWithDueTime[] = [];
    activeTaskMap.forEach((t) => {
      if (!t.isDone && t.dueWithTime) {
        allPlannedTasks.push(t as TaskWithDueTime);
      }
    });
    // Use Set for O(1) lookup instead of O(n) .includes() in filter
    const allPlannedIdSet = new Set(allPlannedTasks.map((t) => t.id));

    // Helper used to convert an array of taskIds to their Task counterpart removing
    // tasks not found in the task map
    const taskIdsToTasks = (taskIds: string[]): Task[] =>
      taskIds.map((id) => activeTaskMap.get(id)).filter((t): t is Task => !!t);

    return {
      planned: allPlannedTasks,
      unPlanned: taskIdsToTasks(todayIds)
        .map(
          (t): TaskWithSubTasks => ({
            ...t,
            subTasks: taskIdsToTasks(t.subTaskIds),
          }),
        )
        .filter((t) => !t.isDone && !allPlannedIdSet.has(t.id)),
    };
  },
);

/**
 * Detects if TODAY_TAG.taskIds is inconsistent with tasks planned for the
 * logical current day.
 * Returns the repaired taskIds if repair is needed, or null if consistent.
 *
 * This is used by ValidateStateService to repair state after sync, preventing
 * divergence caused by per-entity conflict resolution of multi-entity operations.
 *
 * See: ARCHITECTURE-DECISIONS.md Decision #2
 */
export const selectTodayTagRepair = createSelector(
  selectTagFeatureState,
  selectTaskFeatureState,
  selectTodayStr,
  selectStartOfNextDayDiffMs,
  selectIsOverdueByDeadlineOnly,
  (
    tagState,
    taskState,
    todayStr,
    startOfNextDayDiffMs,
    isOverdueByDeadlineOnly = false,
  ): { needsRepair: boolean; repairedTaskIds: string[] } | null => {
    const todayTag = tagState.entities[TODAY_TAG.id];
    if (!todayTag) {
      return null;
    }
    const storedTaskIds = todayTag.taskIds;

    // First pass: find all tasks (including subtasks) that are "due today"
    // Priority: dueWithTime takes precedence over dueDay (mutual exclusivity pattern)
    const allTasksWithDueToday = new Set<string>();
    for (const id of taskState.ids) {
      const task = taskState.entities[id];
      if (task) {
        // Check dueWithTime first (takes priority)
        if (task.dueWithTime) {
          if (isTodayWithOffset(task.dueWithTime, todayStr, startOfNextDayDiffMs)) {
            allTasksWithDueToday.add(task.id);
          }
          // If dueWithTime is set but not for today, skip (don't check dueDay)
        }
        // Fallback: check dueDay only if dueWithTime is not set
        else if (task.dueDay === todayStr) {
          allTasksWithDueToday.add(task.id);
        }
      }
    }

    // Second pass: find tasks that should appear as top-level items in Today list
    // This includes:
    // 1. Parent tasks that are "due today" (via dueWithTime or dueDay)
    // 2. Subtasks that are "due today" whose parent is NOT also "due today"
    const tasksForTodaySet = new Set<string>();
    for (const id of allTasksWithDueToday) {
      const task = taskState.entities[id];
      if (!task) continue;

      if (!task.parentId) {
        // Parent task with dueDay === today
        tasksForTodaySet.add(task.id);
      } else {
        // Subtask: only include if parent is NOT in today list
        // (otherwise it will appear nested under parent)
        if (!allTasksWithDueToday.has(task.parentId)) {
          tasksForTodaySet.add(task.id);
        }
      }
    }

    // Tasks carried over from earlier days keep their place, but are not added
    // here: see TagEffects.orderCarriedOverTasks$.
    const todayStartMs = isOverdueByDeadlineOnly
      ? getLogicalTodayStartMs(todayStr, startOfNextDayDiffMs)
      : 0;
    const isValidInStored = (id: string): boolean => {
      const task = taskState.entities[id];
      return (
        tasksForTodaySet.has(id) ||
        (isOverdueByDeadlineOnly &&
          !!task &&
          isCarriedOverToToday(task, todayStr, todayStartMs))
      );
    };

    // Check for inconsistencies:
    // 1. storedTaskIds contains IDs where task is not valid for today (invalid)
    // 2. tasksForTodaySet contains IDs not in storedTaskIds (missing)
    const invalidInStored = storedTaskIds.filter((id) => !isValidInStored(id));
    // Use Set for O(1) lookup instead of O(n) .includes()
    const storedTaskIdSet = new Set(storedTaskIds);
    const missingFromStored = [...tasksForTodaySet].filter(
      (id) => !storedTaskIdSet.has(id),
    );

    if (invalidInStored.length === 0 && missingFromStored.length === 0) {
      return null; // No repair needed
    }

    // Repair: keep valid IDs in their original order, append missing IDs
    const repairedTaskIds = [
      ...storedTaskIds.filter(isValidInStored),
      ...missingFromStored,
    ];

    return { needsRepair: true, repairedTaskIds };
  },
);

/**
 * Ids of the tasks that deadline-only mode carries over to Today and that have no
 * place in its stored order yet, for example right after the setting was turned on.
 */
export const selectCarriedOverIdsWithoutOrder = createSelector(
  selectTodayTaskIds,
  selectTagFeatureState,
  selectTaskSchedulingSnapshotRecord,
  selectTodayStr,
  selectStartOfNextDayDiffMs,
  (
    todayTaskIds,
    tagState,
    activeTaskEntities,
    todayStr,
    startOfNextDayDiffMs,
  ): string[] => {
    const storedIds = new Set(tagState.entities[TODAY_TAG.id]?.taskIds);
    const todayStartMs = getLogicalTodayStartMs(todayStr, startOfNextDayDiffMs);
    return todayTaskIds.filter((id) => {
      const task = activeTaskEntities[id];
      return (
        !storedIds.has(id) && !!task && isCarriedOverToToday(task, todayStr, todayStartMs)
      );
    });
  },
);
