import { Update } from '@ngrx/entity';
import { Action, MetaReducer } from '@ngrx/store';
import { RootState } from '../../root-state';
import { Tag } from '../../../features/tag/tag.model';
import { Project } from '../../../features/project/project.model';
import { Task } from '../../../features/tasks/task.model';
import {
  TASK_FEATURE_NAME,
  taskAdapter,
} from '../../../features/tasks/store/task.reducer';
import {
  PROJECT_FEATURE_NAME,
  projectAdapter,
} from '../../../features/project/store/project.reducer';
import { TAG_FEATURE_NAME, tagAdapter } from '../../../features/tag/store/tag.reducer';
import {
  plannerFeatureKey,
  PlannerState,
} from '../../../features/planner/store/planner.reducer';
import { unique } from '../../../util/unique';
import { TODAY_TAG } from '../../../features/tag/tag.const';
import { TaskSharedActions } from '../task-shared.actions';

// =============================================================================
// TYPES
// =============================================================================

export type ProjectTaskList = 'backlogTaskIds' | 'taskIds';
export type TaskEntity = {
  id: string;
  projectId?: string | null;
  tagIds?: string[];
  subTaskIds?: string[];
};
export type TaskWithTags = Task & { tagIds: string[] };
export type ActionHandler = (state: RootState) => RootState;
export type ActionHandlerMap = Record<string, ActionHandler>;

// =============================================================================
// META-REDUCER FACTORY
// =============================================================================

/** Runs the handler `createActionHandlers` maps to the action's type, then the inner reducer. */
export const createActionHandlerMetaReducer =
  (
    createActionHandlers: (state: RootState, action: Action) => ActionHandlerMap,
  ): MetaReducer =>
  (reducer) =>
  (state, action) => {
    if (!state) return reducer(state, action);

    const rootState = state as RootState;
    const handler = createActionHandlers(rootState, action)[action.type];
    return reducer(handler ? handler(rootState) : rootState, action);
  };

// =============================================================================
// STATE UPDATE HELPERS
// =============================================================================

export const updateProject = (
  state: RootState,
  projectId: string,
  changes: Partial<Project>,
): RootState => ({
  ...state,
  [PROJECT_FEATURE_NAME]: projectAdapter.updateOne(
    { id: projectId, changes },
    state[PROJECT_FEATURE_NAME],
  ),
});

export const updateTags = (state: RootState, updates: Update<Tag>[]): RootState => ({
  ...state,
  [TAG_FEATURE_NAME]: tagAdapter.updateMany(updates, state[TAG_FEATURE_NAME]),
});

/** Keeps the task order of every tag in step with a change of `task.tagIds`. */
export const handleTagUpdates = (
  state: RootState,
  taskId: string,
  oldTagIds: string[],
  newTagIds: string[],
  isAddToBottom: boolean = false,
): RootState => {
  // PERF: Use Sets for O(1) lookups instead of O(n) Array.includes()
  const oldTagIdSet = new Set(oldTagIds);
  const newTagIdSet = new Set(newTagIds);
  // Filter TODAY_TAG from both sides - it's a virtual tag where membership is
  // determined by task.dueDay, not by being in tagIds
  const tagsToRemoveFrom = oldTagIds
    .filter((oldId) => !newTagIdSet.has(oldId))
    .filter((oldId) => oldId !== TODAY_TAG.id)
    .filter((tagId) => state[TAG_FEATURE_NAME].entities[tagId]); // Only existing tags
  const tagsToAddTo = newTagIds
    .filter((newId) => !oldTagIdSet.has(newId))
    .filter((newId) => newId !== TODAY_TAG.id)
    .filter((tagId) => state[TAG_FEATURE_NAME].entities[tagId]); // Only existing tags

  const removeUpdates = tagsToRemoveFrom.map(
    (tagId): Update<Tag> => ({
      id: tagId,
      changes: {
        taskIds: getTag(state, tagId).taskIds.filter((id) => id !== taskId),
      },
    }),
  );

  const addUpdates = tagsToAddTo.map(
    (tagId): Update<Tag> => ({
      id: tagId,
      changes: {
        taskIds: unique(
          isAddToBottom
            ? [...getTag(state, tagId).taskIds, taskId]
            : [taskId, ...getTag(state, tagId).taskIds],
        ),
      },
    }),
  );

  return updateTags(state, [...removeUpdates, ...addUpdates]);
};

/**
 * Collects parent task IDs plus children found through either side of the
 * parent/subtask relationship. The reverse lookup mirrors deleteTaskHelper's
 * protection against sync races where parent.subTaskIds is incomplete.
 * `payloadSubTaskIds` covers replay on clients where neither side of the
 * relationship has arrived yet (children only known from the action payload).
 */
export const collectTaskAndSubTaskIds = (
  state: RootState,
  parentTaskIds: string[],
  payloadSubTaskIds: string[] | undefined = [],
): string[] => {
  const parentIdSet = new Set(parentTaskIds);
  const taskIds = new Set([...parentTaskIds, ...(payloadSubTaskIds ?? [])]);
  const taskState = state[TASK_FEATURE_NAME];

  for (const parentTaskId of parentTaskIds) {
    const parentTask = taskState.entities[parentTaskId];
    for (const subTaskId of parentTask?.subTaskIds ?? []) {
      taskIds.add(subTaskId);
    }
  }

  for (const taskId of taskState.ids as string[]) {
    const task = taskState.entities[taskId];
    if (task?.parentId && parentIdSet.has(task.parentId)) {
      taskIds.add(taskId);
    }
  }

  return Array.from(taskIds);
};

export const isValidTaskProjectIdUpdate = (
  state: RootState,
  task: Task,
  projectId: string,
): boolean =>
  !task.parentId && (projectId === '' || !!getProjectOrUndefined(state, projectId));

/**
 * Removes the given task IDs from every tag's `taskIds`. Scans ALL tags from
 * the CURRENT state (not a payload-provided list or the task's own `tagIds`)
 * so sync replays with divergent tag associations are fully cleaned up: a
 * receiving client can hold a one-sided `tag.taskIds` → task reference even
 * when the task's own `tagIds` omits that tag, and only scanning `tagIds`
 * would leave it dangling. Uses a Set for O(1) lookup; tags that reference
 * none of the ids are left untouched.
 */
export const removeTasksFromAllTags = (
  state: RootState,
  taskIds: string[],
): RootState => {
  if (taskIds.length === 0) return state;

  const taskIdSet = new Set(taskIds);
  const tagUpdates = (state[TAG_FEATURE_NAME].ids as string[])
    .map((tagId) => state[TAG_FEATURE_NAME].entities[tagId])
    .filter((tag): tag is Tag => !!tag && tag.taskIds.some((id) => taskIdSet.has(id)))
    .map(
      (tag): Update<Tag> => ({
        id: tag.id,
        changes: {
          taskIds: tag.taskIds.filter((id) => !taskIdSet.has(id)),
        },
      }),
    );
  return updateTags(state, tagUpdates);
};

/**
 * Removes the given task IDs from every project's regular and backlog lists.
 * Scanning all projects also repairs one-sided references left by older clients
 * or partial updates where task.projectId no longer matches the containing list.
 */
export const removeTasksFromAllProjects = (
  state: RootState,
  taskIds: string[],
): RootState => {
  if (taskIds.length === 0) return state;

  const taskIdSet = new Set(taskIds);
  const projectUpdates = (state[PROJECT_FEATURE_NAME].ids as string[])
    .map((projectId) => state[PROJECT_FEATURE_NAME].entities[projectId])
    .filter(
      (project): project is Project =>
        !!project &&
        ((project.taskIds ?? []).some((id) => taskIdSet.has(id)) ||
          (project.backlogTaskIds ?? []).some((id) => taskIdSet.has(id))),
    )
    .map(
      (project): Update<Project> => ({
        id: project.id,
        changes: {
          taskIds: (project.taskIds ?? []).filter((id) => !taskIdSet.has(id)),
          backlogTaskIds: (project.backlogTaskIds ?? []).filter(
            (id) => !taskIdSet.has(id),
          ),
        },
      }),
    );

  if (projectUpdates.length === 0) {
    return state;
  }

  return {
    ...state,
    [PROJECT_FEATURE_NAME]: projectAdapter.updateMany(
      projectUpdates,
      state[PROJECT_FEATURE_NAME],
    ),
  };
};

/**
 * Parses the authenticated LWW move footprint surfaced onto an action's `meta`
 * (`meta.projectMoveFootprint`, sourced from the E2EE-encrypted `payload
 * .projectMoveFootprint`). Returns `undefined` for legacy/non-move ops that
 * carry no authenticated footprint, so callers fall back to receiving-state
 * repair. Both LWW-TASK trust sites (project repair + section membership) MUST
 * use this — never the plaintext `meta.entityIds` envelope, which a compromised
 * sync server can tamper with. GHSA-8pxh-mgc7-gp3g.
 */
export const parseMoveFootprint = (moveFootprint: unknown): string[] | undefined => {
  if (!Array.isArray(moveFootprint)) return undefined;
  const ids = moveFootprint.filter((id): id is string => typeof id === 'string');
  // Empty means "no usable footprint" → fall back to receiving-state repair,
  // never "relocate the root task alone" (which an empty array would imply).
  return ids.length > 0 ? ids : undefined;
};

/**
 * Repairs a root task's project relationship after an LWW update. New LWW
 * operations derived from project moves carry an authenticated move footprint
 * (`meta.projectMoveFootprint`), which is the deterministic set of tasks to relocate.
 * Legacy LWW operations have no such footprint and fall back to deriving
 * children from receiving state.
 *
 * Every project is scanned so stale one-sided references are removed. The
 * destination project's existing root placement (regular vs backlog) and
 * ordering are preserved when possible; subtasks never belong in either list.
 */
export const repairTaskProjectForLww = (
  state: RootState,
  task: Pick<Task, 'id' | 'projectId' | 'subTaskIds'>,
  targetProjectId: string | undefined,
  operationTaskIds?: string[],
): RootState => {
  const targetProject = targetProjectId
    ? getProjectOrUndefined(state, targetProjectId)
    : undefined;

  // Project creation can arrive after a task recreation LWW. Preserve that
  // out-of-order task snapshot until the referenced project is replayed.
  if (targetProjectId && !targetProject) return state;

  const allTaskIds = unique(
    operationTaskIds !== undefined
      ? [task.id, ...operationTaskIds]
      : collectTaskAndSubTaskIds(state, [task.id], task.subTaskIds),
  ).filter((id) => !Object.prototype.hasOwnProperty.call(Object.prototype, id));
  let updatedState = removeTasksFromAllProjects(state, allTaskIds);

  if (targetProjectId && targetProject) {
    const childIds = new Set(allTaskIds.filter((id) => id !== task.id));
    let taskIds = unique((targetProject.taskIds ?? []).filter((id) => !childIds.has(id)));
    let backlogTaskIds = unique(
      (targetProject.backlogTaskIds ?? []).filter((id) => !childIds.has(id)),
    );

    if (taskIds.includes(task.id)) {
      backlogTaskIds = backlogTaskIds.filter((id) => id !== task.id);
    } else if (!backlogTaskIds.includes(task.id)) {
      taskIds = [...taskIds, task.id];
    }

    updatedState = updateProject(updatedState, targetProjectId, {
      taskIds,
      backlogTaskIds,
    });
  }

  const taskUpdates: Update<Task>[] = allTaskIds.map((id) => ({
    id,
    changes: { projectId: targetProjectId },
  }));

  return {
    ...updatedState,
    [TASK_FEATURE_NAME]: taskAdapter.updateMany(
      taskUpdates,
      updatedState[TASK_FEATURE_NAME],
    ),
  };
};

// =============================================================================
// ENTITY GETTERS
// =============================================================================

/**
 * Gets a tag entity from state. Throws if tag doesn't exist.
 * Callers should check existence before calling if tag may not exist.
 */
export const getTag = (state: RootState, tagId: string): Tag => {
  const tag = getTagOrUndefined(state, tagId);
  if (!tag) {
    throw new Error(
      `Tag ${tagId} not found in state. This may indicate an out-of-order remote operation.`,
    );
  }
  return tag as Tag;
};

export const getTagOrUndefined = (state: RootState, tagId: string): Tag | undefined => {
  const tag = state[TAG_FEATURE_NAME].entities[tagId] as Tag | undefined;
  return tag?.id === tagId ? tag : undefined;
};

/**
 * Gets a project entity from state. Throws if project doesn't exist.
 * Callers should check existence before calling if project may not exist.
 */
export const getProject = (state: RootState, projectId: string): Project => {
  const project = state[PROJECT_FEATURE_NAME].entities[projectId];
  // The id equality check rejects inherited Object.prototype members
  // ('constructor', 'toString', …) that a bare entities[id] lookup returns
  // truthy for when the id comes from external input (REST API, remote ops).
  if (!project || project.id !== projectId) {
    throw new Error(
      `Project ${projectId} not found in state. This may indicate an out-of-order remote operation.`,
    );
  }
  return project as Project;
};

/**
 * Gets a project entity from state, or undefined if it doesn't exist.
 * Use this when the project may not exist (e.g., during remote sync).
 */
export const getProjectOrUndefined = (
  state: RootState,
  projectId: string,
): Project | undefined => {
  const project = state[PROJECT_FEATURE_NAME].entities[projectId] as Project | undefined;
  return project?.id === projectId ? project : undefined;
};

// =============================================================================
// LIST MANIPULATION HELPERS
// =============================================================================

export const addTaskToList = (
  taskIds: string[],
  taskId: string,
  isAddToBottom: boolean,
): string[] => {
  if (taskIds.includes(taskId)) return taskIds;
  return isAddToBottom ? [...taskIds, taskId] : [taskId, ...taskIds];
};

/**
 * Like `addTaskToList`, but when the list holds `anchorId` the task goes in at
 * the anchor's index, right above it.
 */
export const addTaskToListAtAnchor = (
  taskIds: string[],
  taskId: string,
  anchorId: string | undefined,
  isAddToBottom: boolean,
): string[] => {
  if (taskIds.includes(taskId)) return taskIds;
  const anchorIndex = anchorId ? taskIds.indexOf(anchorId) : -1;
  if (anchorIndex === -1) return addTaskToList(taskIds, taskId, isAddToBottom);
  return [...taskIds.slice(0, anchorIndex), taskId, ...taskIds.slice(anchorIndex)];
};

/**
 * The instance a new repeat instance follows: the most recently created other
 * main task of the same repeat config that is still in state. The new instance
 * takes its place in every list that holds it (#10812). Undefined for the first
 * instance, or when the previous one is already archived.
 */
export const getPreviousRepeatInstanceId = (
  state: RootState,
  task: Pick<Task, 'id' | 'repeatCfgId' | 'parentId'>,
): string | undefined => {
  if (!task.repeatCfgId || task.parentId) return undefined;
  const taskState = state[TASK_FEATURE_NAME];
  let previous: Task | undefined;
  for (const id of taskState.ids as string[]) {
    const candidate = taskState.entities[id];
    if (
      !candidate ||
      candidate.id === task.id ||
      candidate.parentId ||
      candidate.repeatCfgId !== task.repeatCfgId
    ) {
      continue;
    }
    if (!previous || candidate.created > previous.created) previous = candidate;
  }
  return previous?.id;
};

export const removeTasksFromList = (taskIds: string[], toRemove: string[]): string[] => {
  // Use Set for O(1) lookup instead of O(n) Array.includes
  // This changes overall complexity from O(n*m) to O(n+m)
  const removeSet = new Set(toRemove);
  return taskIds.filter((id) => !removeSet.has(id));
};

/**
 * A deleteProject captured from a stale client can omit task recreations that
 * have already reached this replay prefix. Expand only through the deleted
 * project's current root lists and those roots' canonical direct children.
 * Tasks merely carrying the projectId are deliberately excluded: scanning the
 * whole TASK store would turn a bounded relationship cascade into a global one.
 */
export const enrichDeleteProjectAction = (state: RootState, action: Action): Action => {
  if (action.type !== TaskSharedActions.deleteProject.type) return action;

  const deleteProjectAction = action as ReturnType<
    typeof TaskSharedActions.deleteProject
  >;
  const project = state[PROJECT_FEATURE_NAME].entities[deleteProjectAction.projectId];
  if (!project) return action;

  const rootTaskIds = unique([...project.taskIds, ...project.backlogTaskIds]);
  const childTaskIds = rootTaskIds.flatMap(
    (taskId) => state[TASK_FEATURE_NAME].entities[taskId]?.subTaskIds ?? [],
  );
  const allTaskIds = unique([
    ...deleteProjectAction.allTaskIds,
    ...rootTaskIds,
    ...childTaskIds,
  ]);
  const isUnchanged =
    allTaskIds.length === deleteProjectAction.allTaskIds.length &&
    allTaskIds.every((taskId, index) => taskId === deleteProjectAction.allTaskIds[index]);

  if (isUnchanged) return action;
  const enrichedAction = { ...deleteProjectAction, allTaskIds };
  return enrichedAction;
};

// =============================================================================
// PLANNER DAY HELPERS
// =============================================================================

/**
 * Removes a single task from all planner days.
 * @param state Root state
 * @param taskId Task ID to remove
 * @returns Updated state, or original state if no changes
 */
export const removeTaskFromPlannerDays = (
  state: RootState,
  taskId: string,
): RootState => {
  if (!state.planner?.days) {
    return state;
  }

  const plannerDaysCopy = { ...state.planner.days };
  let hasChanges = false;

  Object.keys(plannerDaysCopy).forEach((day) => {
    const filtered = plannerDaysCopy[day].filter((id) => id !== taskId);
    if (filtered.length !== plannerDaysCopy[day].length) {
      plannerDaysCopy[day] = filtered;
      hasChanges = true;
    }
  });

  if (!hasChanges) {
    return state;
  }

  return {
    ...state,
    [plannerFeatureKey]: {
      ...state.planner,
      days: plannerDaysCopy,
    },
  };
};

/**
 * Removes multiple tasks from all planner days.
 * @param state Root state
 * @param taskIds Task IDs to remove
 * @returns Updated state, or original state if no changes
 */
export const removeTasksFromPlannerDays = (
  state: RootState,
  taskIds: string[],
): RootState => {
  if (!state.planner?.days || taskIds.length === 0) {
    return state;
  }

  const taskIdSet = new Set(taskIds);
  const plannerDaysCopy = { ...state.planner.days };
  let hasChanges = false;

  Object.keys(plannerDaysCopy).forEach((day) => {
    const filtered = plannerDaysCopy[day].filter((id) => !taskIdSet.has(id));
    if (filtered.length !== plannerDaysCopy[day].length) {
      plannerDaysCopy[day] = filtered;
      hasChanges = true;
    }
  });

  if (!hasChanges) {
    return state;
  }

  return {
    ...state,
    [plannerFeatureKey]: {
      ...state.planner,
      days: plannerDaysCopy,
    },
  };
};

/**
 * Removes multiple tasks from a SINGLE planner day, leaving all other days
 * intact. Distinct from `removeTasksFromPlannerDays` (all days) — the scope
 * difference is data-loss-sensitive, hence the explicit name.
 * @param state Root state
 * @param taskIds Task IDs to remove
 * @param day Day (date string) to remove them from
 * @returns Updated state, or original state if no changes
 */
export const removeTasksFromSinglePlannerDay = (
  state: RootState,
  taskIds: string[],
  day: string,
): RootState => {
  const dayTasks = state.planner?.days?.[day];
  if (!dayTasks || taskIds.length === 0) {
    return state;
  }

  const filtered = removeTasksFromList(dayTasks, taskIds);
  if (filtered.length === dayTasks.length) {
    return state;
  }

  return {
    ...state,
    [plannerFeatureKey]: {
      ...state.planner,
      days: {
        ...state.planner.days,
        [day]: filtered,
      },
    },
  };
};

/**
 * Adds a task to a specific planner day.
 * Removes the task from all other days first (task can only be in one day).
 * @param state Root state
 * @param taskId Task ID to add
 * @param day Target day (date string)
 * @param position Optional position index (default: top of list)
 * @returns Updated state
 */
export const addTaskToPlannerDay = (
  state: RootState,
  taskId: string,
  day: string,
  position: number = 0,
): RootState => {
  const plannerState = state[
    plannerFeatureKey as keyof RootState
  ] as unknown as PlannerState;
  const daysCopy = { ...(plannerState?.days || {}) };

  // First remove from all days
  Object.keys(daysCopy).forEach((d) => {
    if (daysCopy[d].includes(taskId)) {
      daysCopy[d] = daysCopy[d].filter((id: string) => id !== taskId);
    }
  });

  // Add to target day at position
  const targetDays = daysCopy[day] || [];
  daysCopy[day] = unique([
    ...targetDays.slice(0, position),
    taskId,
    ...targetDays.slice(position),
  ]);

  return {
    ...state,
    [plannerFeatureKey]: {
      ...plannerState,
      days: daysCopy,
    },
  };
};

// =============================================================================
// TODAY_TAG HELPERS
// =============================================================================

/**
 * Removes TODAY_TAG from a task's tagIds if present.
 *
 * TODAY_TAG is a virtual tag where membership is determined by task.dueDay,
 * not by task.tagIds. This helper cleans up legacy data and ensures the
 * invariant that TODAY_TAG should NEVER be in task.tagIds.
 *
 * See: ARCHITECTURE-DECISIONS.md Decision #2
 *
 * @param tagIds Current task tagIds
 * @returns Updated tagIds with TODAY_TAG removed, or original if not present
 */
export const filterOutTodayTag = (tagIds: string[]): string[] =>
  tagIds.filter((id) => id !== TODAY_TAG.id);

/**
 * Checks if a task has TODAY_TAG in its tagIds (legacy/incorrect data).
 * @param tagIds Current task tagIds
 * @returns true if TODAY_TAG is incorrectly present
 */
export const hasInvalidTodayTag = (tagIds: string[]): boolean =>
  tagIds.includes(TODAY_TAG.id);
