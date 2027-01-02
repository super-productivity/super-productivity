import { Action, MetaReducer } from '@ngrx/store';
import { Update } from '@ngrx/entity';
import { RootState } from '../../root-state';
import { TaskSharedActions } from '../task-shared.actions';
import { PROJECT_FEATURE_NAME } from '../../../features/project/store/project.reducer';
import {
  TASK_FEATURE_NAME,
  taskAdapter,
} from '../../../features/tasks/store/task.reducer';
import { Task } from '../../../features/tasks/task.model';
import { TODAY_TAG } from '../../../features/tag/tag.const';
import { isUnscheduledByShortSyntax } from '../../../features/tasks/util/is-unscheduled-by-short-syntax';
import { unique } from '../../../util/unique';
import { isTodayWithOffset } from '../../../util/is-today.util';
import { getDbDateStr } from '../../../util/get-db-date-str';
import { appStateFeatureKey } from '../../app-state/app-state.reducer';
import {
  ActionHandlerMap,
  createActionHandlerMetaReducer,
  addTaskToList,
  addTaskToPlannerDay,
  filterOutTodayTag,
  getProject,
  getProjectOrUndefined,
  getTag,
  handleTagUpdates,
  hasInvalidTodayTag,
  removeTaskFromPlannerDays,
  removeTasksFromList,
  updateProject,
  updateTags,
} from './task-shared-helpers';
import { filterOutId } from '../../../util/filter-out-id';
import {
  reCalcTimeEstimateForParentIfParent,
  updateTimeSpentForTask,
} from '../../../features/tasks/store/task.reducer.util';

// Type for mutable task changes within the reducer
type MutableTaskChanges = { -readonly [K in keyof Task]?: Task[K] };

interface SchedulingResult {
  state: RootState;
  additionalChanges: MutableTaskChanges;
}

// =============================================================================
// ACTION HANDLERS
// =============================================================================

/**
 * Handles the applyShortSyntax action atomically.
 *
 * This combines multiple operations that were previously dispatched separately:
 * 1. Task field updates (title, timeEstimate, etc.)
 * 2. Project move (if targetProjectId specified)
 * 3. Scheduling (planTaskForDay or scheduleTaskWithTime based on schedulingInfo),
 *    or unscheduling ("@none", see isUnscheduledByShortSyntax)
 * 4. Tag associations (via taskChanges.tagIds)
 *
 * By handling these atomically in a meta-reducer, we ensure:
 * - State consistency during sync
 * - Single operation in the operation log
 * - No intermediate inconsistent states
 */
const handleApplyShortSyntax = (
  state: RootState,
  task: Task,
  taskChanges: Partial<Task>,
  targetProjectId?: string,
  schedulingInfo?: {
    day?: string;
    isAddToTop?: boolean;
    dueWithTime?: number;
    remindAt?: number | null;
    isMoveToBacklog?: boolean;
  },
  isAddToBottom?: boolean,
): RootState => {
  let updatedState = state;
  const currentTask = state[TASK_FEATURE_NAME].entities[task.id] as Task;

  if (!currentTask) {
    return state;
  }

  // Collect all task changes (start with provided changes)
  const finalTaskChanges: MutableTaskChanges = { ...taskChanges };

  // Step 1: Handle project move if requested
  if (targetProjectId && targetProjectId !== currentTask.projectId) {
    updatedState = moveTaskToProject(
      updatedState,
      task,
      currentTask.projectId,
      targetProjectId,
      isAddToBottom,
    );
    finalTaskChanges.projectId = targetProjectId;
  }

  // Step 2: Handle scheduling
  if (schedulingInfo) {
    if (schedulingInfo.dueWithTime) {
      // Schedule with specific time
      const result = handleScheduleWithTime(
        updatedState,
        task,
        schedulingInfo.dueWithTime,
        schedulingInfo.remindAt ?? undefined,
        schedulingInfo.isMoveToBacklog,
        isAddToBottom,
      );
      updatedState = result.state;
      Object.assign(finalTaskChanges, result.additionalChanges);
    } else if (schedulingInfo.day) {
      // Plan for a specific day
      const result = handlePlanForDay(
        updatedState,
        task,
        schedulingInfo.day,
        schedulingInfo.isAddToTop,
        isAddToBottom,
      );
      updatedState = result.state;
      Object.assign(finalTaskChanges, result.additionalChanges);
    }
  } else if (isUnscheduledByShortSyntax(taskChanges)) {
    // `taskChanges` itself clears the day and the time, so released clients, which
    // don't know this branch, clear them too. They keep the reminder and the entry in
    // `planner.days`: an op can't carry a cleared `remindAt`, which has no null.
    updatedState = removeFromTodayAndPlanner(updatedState, task.id);
    finalTaskChanges.remindAt = undefined;
  }

  // Step 3: Apply all task changes
  // Handle timeSpentOnDay separately to ensure proper timeSpent calculation and parent updates
  let taskState = updatedState[TASK_FEATURE_NAME];

  if (finalTaskChanges.timeSpentOnDay) {
    // Merge with existing timeSpentOnDay
    const mergedTimeSpentOnDay = {
      ...(currentTask.timeSpentOnDay || {}),
      ...finalTaskChanges.timeSpentOnDay,
    };
    // Use updateTimeSpentForTask which calculates timeSpent and handles parent aggregation
    taskState = updateTimeSpentForTask(task.id, mergedTimeSpentOnDay, taskState);
    // Remove timeSpentOnDay from finalTaskChanges since it's been handled
    delete finalTaskChanges.timeSpentOnDay;
  }

  // Track if timeEstimate is being updated (for parent recalculation)
  const hasTimeEstimateChange = 'timeEstimate' in finalTaskChanges;

  // Apply remaining changes
  if (Object.keys(finalTaskChanges).length > 0) {
    taskState = taskAdapter.updateOne(
      { id: task.id, changes: finalTaskChanges },
      taskState,
    );
  }

  // Recalculate parent's timeEstimate if this task has a parent and timeEstimate was changed
  if (hasTimeEstimateChange && currentTask.parentId) {
    taskState = reCalcTimeEstimateForParentIfParent(currentTask.parentId, taskState);
  }

  updatedState = { ...updatedState, [TASK_FEATURE_NAME]: taskState };

  // Step 4: Keep the order of the added and removed tags in step
  return finalTaskChanges.tagIds
    ? handleTagUpdates(
        updatedState,
        task.id,
        currentTask.tagIds,
        finalTaskChanges.tagIds,
        isAddToBottom,
      )
    : updatedState;
};

/**
 * Move task from one project to another: to the end of it, unless it is a new task
 * added to the top.
 */
const moveTaskToProject = (
  state: RootState,
  task: Task,
  currentProjectId: string | null | undefined,
  targetProjectId: string,
  isAddToBottom: boolean = true,
): RootState => {
  let updatedState = state;
  const allTaskIds = unique([task.id, ...(task.subTaskIds ?? [])]);

  // Remove from current project if exists
  if (currentProjectId && state[PROJECT_FEATURE_NAME].entities[currentProjectId]) {
    const currentProject = getProject(state, currentProjectId);
    updatedState = updateProject(updatedState, currentProjectId, {
      taskIds: removeTasksFromList(currentProject.taskIds, allTaskIds),
      backlogTaskIds: removeTasksFromList(currentProject.backlogTaskIds, allTaskIds),
    });
  }

  // Add to target project if exists
  if (state[PROJECT_FEATURE_NAME].entities[targetProjectId]) {
    const targetProject = getProject(updatedState, targetProjectId);
    updatedState = updateProject(updatedState, targetProjectId, {
      taskIds: unique(addTaskToList(targetProject.taskIds, task.id, isAddToBottom)),
    });
  }

  // Update subtasks projectId
  if (task.subTaskIds?.length) {
    const subTaskUpdates: Update<Task>[] = task.subTaskIds.map((id) => ({
      id,
      changes: { projectId: targetProjectId },
    }));
    updatedState = {
      ...updatedState,
      [TASK_FEATURE_NAME]: taskAdapter.updateMany(
        subTaskUpdates,
        updatedState[TASK_FEATURE_NAME],
      ),
    };
  }

  return updatedState;
};

/**
 * Handle scheduling with specific time (dueWithTime).
 * Returns updated state and additional task changes to apply.
 */
const handleScheduleWithTime = (
  state: RootState,
  task: Task,
  dueWithTime: number,
  remindAt: number | undefined,
  isMoveToBacklog: boolean | undefined,
  isAddToBottom: boolean = false,
): SchedulingResult => {
  let updatedState = state;
  const currentTask = state[TASK_FEATURE_NAME].entities[task.id] as Task;

  // Collect additional task changes
  const additionalChanges: MutableTaskChanges = {
    dueWithTime,
    dueDay: undefined,
    // also when undefined: the old reminder belonged to the old time
    remindAt,
  };

  // Handle backlog move if requested
  if (isMoveToBacklog && currentTask.projectId) {
    const project = getProjectOrUndefined(updatedState, currentTask.projectId);
    if (project && project.isEnableBacklog) {
      const todaysTaskIdsBefore = project.taskIds;
      const backlogIdsBefore = project.backlogTaskIds;

      if (!backlogIdsBefore.includes(task.id)) {
        updatedState = updateProject(updatedState, currentTask.projectId, {
          taskIds: todaysTaskIdsBefore.filter(filterOutId(task.id)),
          backlogTaskIds: [task.id, ...backlogIdsBefore],
        });
      }
    }
  }

  // Handle today tag update
  const todayTag = getTag(updatedState, TODAY_TAG.id);
  const todayStr = state[appStateFeatureKey]?.todayStr ?? getDbDateStr();
  const startOfNextDayDiffMs = state[appStateFeatureKey]?.startOfNextDayDiffMs ?? 0;
  const isScheduledForToday = isTodayWithOffset(
    dueWithTime,
    todayStr,
    startOfNextDayDiffMs,
  );
  const isCurrentlyInToday = todayTag.taskIds.includes(task.id);

  if (isScheduledForToday !== isCurrentlyInToday) {
    // Update TODAY_TAG.taskIds only (TODAY_TAG should NOT be in task.tagIds)
    const newTaskIds = isScheduledForToday
      ? unique(addTaskToList(todayTag.taskIds, task.id, isAddToBottom))
      : todayTag.taskIds.filter((id) => id !== task.id);

    updatedState = updateTags(updatedState, [
      {
        id: TODAY_TAG.id,
        changes: { taskIds: newTaskIds },
      },
    ]);
  }

  return { state: updatedState, additionalChanges };
};

/** Takes an unscheduled task ("@none") out of the lists that order planned tasks. */
const removeFromTodayAndPlanner = (state: RootState, taskId: string): RootState => {
  const { taskIds } = getTag(state, TODAY_TAG.id);
  const updatedState = taskIds.includes(taskId)
    ? updateTags(state, [
        {
          id: TODAY_TAG.id,
          changes: { taskIds: taskIds.filter((id) => id !== taskId) },
        },
      ])
    : state;
  return removeTaskFromPlannerDays(updatedState, taskId);
};

/**
 * Handle planning for a specific day (without specific time).
 * Returns updated state and additional task changes to apply.
 */
const handlePlanForDay = (
  state: RootState,
  task: Task,
  day: string,
  isAddToTop: boolean | undefined,
  isAddToBottom: boolean = false,
): SchedulingResult => {
  let updatedState = state;
  const todayStr = state[appStateFeatureKey]?.todayStr ?? getDbDateStr();
  const isForToday = day === todayStr;
  const currentTask = state[TASK_FEATURE_NAME].entities[task.id] as Task;

  // Collect additional task changes
  const additionalChanges: MutableTaskChanges = {
    dueDay: day,
    dueWithTime: undefined,
    remindAt: undefined,
  };

  const todayTag = getTag(updatedState, TODAY_TAG.id);
  const isCurrentlyInToday = todayTag.taskIds.includes(task.id);
  const currentTagIds = currentTask?.tagIds || [];
  const hasTaskTodayTag = hasInvalidTodayTag(currentTagIds);

  if (isForToday) {
    // Adding to today - update TODAY_TAG.taskIds for ordering
    // IMPORTANT: TODAY_TAG should NEVER be in task.tagIds (virtual tag pattern)
    // Membership is determined by task.dueDay. See: ARCHITECTURE-DECISIONS.md Decision #2
    const newTagTaskIds = unique(
      isAddToTop
        ? [task.id, ...todayTag.taskIds.filter((tid) => tid !== task.id)]
        : [...todayTag.taskIds.filter((tid) => tid !== task.id), task.id],
    );

    updatedState = updateTags(updatedState, [
      {
        id: TODAY_TAG.id,
        changes: { taskIds: newTagTaskIds },
      },
    ]);

    // Ensure TODAY_TAG is NOT in task.tagIds (cleanup if present from legacy data)
    if (hasTaskTodayTag) {
      additionalChanges.tagIds = filterOutTodayTag(currentTagIds);
    }

    // Remove from planner days if present
    updatedState = removeTaskFromPlannerDays(updatedState, task.id);
  } else {
    // Moving away from today or scheduling for future
    if (isCurrentlyInToday) {
      // Remove from TODAY_TAG.taskIds
      updatedState = updateTags(updatedState, [
        {
          id: TODAY_TAG.id,
          changes: { taskIds: todayTag.taskIds.filter((id) => id !== task.id) },
        },
      ]);
    }

    // Ensure TODAY_TAG is NOT in task.tagIds (cleanup if present from legacy data)
    if (hasTaskTodayTag) {
      additionalChanges.tagIds = filterOutTodayTag(currentTagIds);
    }

    // Add to planner for the target day
    updatedState = addTaskToPlannerDay(
      updatedState,
      task.id,
      day,
      isAddToBottom ? Infinity : 0,
    );
  }

  return { state: updatedState, additionalChanges };
};

// =============================================================================
// META REDUCER
// =============================================================================

const createActionHandlers = (state: RootState, action: Action): ActionHandlerMap => ({
  [TaskSharedActions.applyShortSyntax.type]: () => {
    const { task, taskChanges, targetProjectId, schedulingInfo, isAddToBottom } =
      action as ReturnType<typeof TaskSharedActions.applyShortSyntax>;
    return handleApplyShortSyntax(
      state,
      task,
      taskChanges,
      targetProjectId,
      schedulingInfo,
      isAddToBottom,
    );
  },
});

export const shortSyntaxSharedMetaReducer: MetaReducer =
  createActionHandlerMetaReducer(createActionHandlers);
