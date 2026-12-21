import { Action, ActionReducer, MetaReducer } from '@ngrx/store';
import { EntityAdapter, Update } from '@ngrx/entity';
import { RootState } from '../../root-state';
import {
  getEntityConfig,
  isAdapterEntity,
  isArrayEntity,
  isSingletonEntity,
} from '../../../op-log/core/entity-registry';
import { getLwwEntityType } from '../../../op-log/core/lww-update-action-types';
import { devError } from '../../../util/dev-error';
import {
  PROJECT_FEATURE_NAME,
  projectAdapter,
} from '../../../features/project/store/project.reducer';
import { Project } from '../../../features/project/project.model';
import { NOTE_FEATURE_NAME } from '../../../features/note/store/note.reducer';
import { TAG_FEATURE_NAME, tagAdapter } from '../../../features/tag/store/tag.reducer';
import { Tag } from '../../../features/tag/tag.model';
import { TODAY_TAG } from '../../../features/tag/tag.const';
import {
  TASK_FEATURE_NAME,
  taskAdapter,
} from '../../../features/tasks/store/task.reducer';
import {
  reCalcTimeEstimateForParentIfParent,
  reCalcTimeSpentForParentIfParent,
} from '../../../features/tasks/store/task.reducer.util';
import { Task, TaskState, TimeSpentOnDay } from '../../../features/tasks/task.model';
import { calcTotalTimeSpent } from '../../../features/tasks/util/calc-total-time-spent';
import { INBOX_PROJECT } from '../../../features/project/project.const';
import { RECREATE_FALLBACK } from '../../../op-log/core/recreate-fallback.const';
import { OpLog } from '../../../core/log';
import { filterTaskIdArraysFromTagOrProjectPayload } from '../../../op-log/apply/bulk-archive-filter.util';
import { appStateFeatureKey } from '../../app-state/app-state.reducer';
import { getDbDateStr, isDBDateStr } from '../../../util/get-db-date-str';
import { isTodayWithOffset } from '../../../util/is-today.util';
import {
  getProjectOrUndefined,
  parseMoveFootprint,
  repairTaskProjectForLww,
} from './task-shared-helpers';
import { withLocalOnlySyncSettings } from '../../../features/config/local-only-sync-settings.util';
import { SyncConfig } from '../../../features/config/global-config.model';
import { LwwUpdateMode } from '../../../op-log/core/operation.types';
import { ENVELOPE_SHADOWED_KEYS } from '../../../op-log/core/persistent-action.interface';

/**
 * Removes a task that an LWW Update made (or kept) a subtask from its old
 * project's taskIds and backlogTaskIds: subtasks are listed under their parent,
 * not the project.
 *
 * This is necessary because the original actions update both the task and
 * project entities atomically, but LWW Update only syncs the TASK entity state.
 * Root tasks go through repairTaskProjectForLww instead.
 */
const syncProjectTaskIds = (
  state: RootState,
  taskId: string,
  oldProjectId: string | undefined,
): RootState => {
  let projectState = state[PROJECT_FEATURE_NAME];

  // Remove from old project's taskIds. The id equality check rejects
  // inherited Object.prototype members that a bare entities[id] lookup
  // returns truthy for when the id originates from a remote op.
  const oldProjectCandidate = oldProjectId
    ? (projectState.entities[oldProjectId] as Project | undefined)
    : undefined;
  const oldProject =
    oldProjectCandidate?.id === oldProjectId ? oldProjectCandidate : undefined;

  if (oldProjectId && oldProject) {
    const filteredTaskIds = oldProject.taskIds.filter((id) => id !== taskId);
    const filteredBacklogTaskIds = oldProject.backlogTaskIds.filter(
      (id) => id !== taskId,
    );

    // Only update if the task was actually in the list
    if (
      filteredTaskIds.length !== oldProject.taskIds.length ||
      filteredBacklogTaskIds.length !== oldProject.backlogTaskIds.length
    ) {
      projectState = projectAdapter.updateOne(
        {
          id: oldProjectId,
          changes: {
            taskIds: filteredTaskIds,
            backlogTaskIds: filteredBacklogTaskIds,
          },
        },
        projectState,
      );
    }
  } else if (oldProjectId) {
    // Old project was deleted before LWW update arrived - benign race condition
    OpLog.warn(
      `lwwUpdateMetaReducer: syncProjectTaskIds: old project ${oldProjectId} not found for task ${taskId}`,
    );
  }

  return projectState === state[PROJECT_FEATURE_NAME]
    ? state
    : {
        ...state,
        [PROJECT_FEATURE_NAME]: projectState,
      };
};

/**
 * Updates tag.taskIds arrays when a task's tagIds changes via LWW Update.
 *
 * When LWW conflict resolution updates a task's tagIds, we must also update
 * the corresponding tag.taskIds arrays to maintain bidirectional consistency:
 * - Remove task from tags that were removed from the task's tagIds
 * - Add task to tags that were added to the task's tagIds
 *
 * This is necessary because the original updateTags action updates both
 * the task and tag entities atomically, but LWW Update only syncs the TASK
 * entity state.
 */
const syncTagTaskIds = (
  state: RootState,
  taskId: string,
  oldTagIds: string[],
  newTagIds: string[],
): RootState => {
  // Find tags that were removed and added
  const oldTagSet = new Set(oldTagIds);
  const newTagSet = new Set(newTagIds);

  const removedTags = oldTagIds.filter((id) => !newTagSet.has(id));
  const addedTags = newTagIds.filter((id) => !oldTagSet.has(id));

  // If no changes, nothing to do
  if (removedTags.length === 0 && addedTags.length === 0) {
    return state;
  }

  let tagState = state[TAG_FEATURE_NAME];

  // Remove task from removed tags' taskIds
  for (const tagId of removedTags) {
    const tagCandidate = tagState.entities[tagId] as Tag | undefined;
    const tag = tagCandidate?.id === tagId ? tagCandidate : undefined;
    if (tag) {
      if (tag.taskIds.includes(taskId)) {
        tagState = tagAdapter.updateOne(
          {
            id: tagId,
            changes: {
              taskIds: tag.taskIds.filter((id) => id !== taskId),
            },
          },
          tagState,
        );
      }
    } else {
      // Tag was deleted before LWW update arrived - benign race condition
      OpLog.warn(
        `lwwUpdateMetaReducer: syncTagTaskIds: removed tag ${tagId} not found for task ${taskId}`,
      );
    }
  }

  // Add task to added tags' taskIds
  for (const tagId of addedTags) {
    const tagCandidate = tagState.entities[tagId] as Tag | undefined;
    const tag = tagCandidate?.id === tagId ? tagCandidate : undefined;
    if (tag) {
      if (!tag.taskIds.includes(taskId)) {
        tagState = tagAdapter.updateOne(
          {
            id: tagId,
            changes: {
              taskIds: [...tag.taskIds, taskId],
            },
          },
          tagState,
        );
      }
    } else {
      // Tag was deleted before LWW update arrived - benign race condition
      OpLog.warn(
        `lwwUpdateMetaReducer: syncTagTaskIds: added tag ${tagId} not found for task ${taskId}`,
      );
    }
  }

  return {
    ...state,
    [TAG_FEATURE_NAME]: tagState,
  };
};

/**
 * Updates TODAY_TAG.taskIds when a task's dueDay or dueWithTime changes via LWW Update.
 *
 * TODAY_TAG is a virtual tag where membership is determined by task.dueDay OR
 * task.dueWithTime (mutually exclusive). When LWW Update recreates a task or
 * changes either field, we must update TODAY_TAG.taskIds accordingly.
 *
 * See: ARCHITECTURE-DECISIONS.md Decision #2
 */
const syncTodayTagTaskIds = (
  state: RootState,
  taskId: string,
  oldDueDay: string | undefined,
  newDueDay: string | undefined,
  oldDueWithTime: number | undefined,
  newDueWithTime: number | undefined,
): RootState => {
  const todayStr = state[appStateFeatureKey]?.todayStr ?? getDbDateStr();
  const offsetMs = state[appStateFeatureKey]?.startOfNextDayDiffMs ?? 0;

  const isDueToday = (
    dueDay: string | undefined,
    dueWithTime: number | undefined,
  ): boolean =>
    dueDay === todayStr ||
    (!!dueWithTime && isTodayWithOffset(dueWithTime, todayStr, offsetMs));

  const wasToday = isDueToday(oldDueDay, oldDueWithTime);
  const isNowToday = isDueToday(newDueDay, newDueWithTime);

  // No change in TODAY membership
  if (wasToday === isNowToday) {
    return state;
  }

  let tagState = state[TAG_FEATURE_NAME];
  const todayTag = tagState.entities[TODAY_TAG.id] as Tag | undefined;

  if (!todayTag) {
    // TODAY_TAG doesn't exist yet (shouldn't happen in normal operation)
    return state;
  }

  if (!wasToday && isNowToday) {
    // Task moved to today (or recreated with dueDay = today)
    if (!todayTag.taskIds.includes(taskId)) {
      tagState = tagAdapter.updateOne(
        {
          id: TODAY_TAG.id,
          changes: {
            taskIds: [...todayTag.taskIds, taskId],
          },
        },
        tagState,
      );
    }
  } else if (wasToday && !isNowToday) {
    // Task moved away from today
    if (todayTag.taskIds.includes(taskId)) {
      tagState = tagAdapter.updateOne(
        {
          id: TODAY_TAG.id,
          changes: {
            taskIds: todayTag.taskIds.filter((id) => id !== taskId),
          },
        },
        tagState,
      );
    }
  }

  return {
    ...state,
    [TAG_FEATURE_NAME]: tagState,
  };
};

/**
 * Updates parent task's subTaskIds arrays when a task's parentId changes via LWW Update.
 *
 * When LWW conflict resolution updates a task's parentId (making it a subtask or
 * moving it to a different parent), we must also update the corresponding parent
 * task's subTaskIds arrays to maintain bidirectional consistency:
 * - Remove task from old parent's subTaskIds (if it was a subtask)
 * - Add task to new parent's subTaskIds (if it becomes a subtask)
 *
 * This is necessary because the original moveToOtherProject or convertToSubtask
 * actions update both the task and parent entities atomically, but LWW Update
 * only syncs the TASK entity state.
 */
const syncParentSubTaskIds = (
  state: RootState,
  taskId: string,
  oldParentId: string | undefined,
  newParentId: string | undefined,
): RootState => {
  // If parentId didn't change, nothing to do
  if (oldParentId === newParentId) {
    return state;
  }

  let taskState = state[TASK_FEATURE_NAME];

  // Remove from old parent's subTaskIds
  const oldParentCandidate = oldParentId
    ? (taskState.entities[oldParentId] as Task | undefined)
    : undefined;
  const oldParent =
    oldParentCandidate?.id === oldParentId ? oldParentCandidate : undefined;
  if (oldParentId && oldParent) {
    if (oldParent.subTaskIds.includes(taskId)) {
      taskState = taskAdapter.updateOne(
        {
          id: oldParentId,
          changes: {
            subTaskIds: oldParent.subTaskIds.filter((id) => id !== taskId),
          },
        },
        taskState,
      );
    }
  } else if (oldParentId) {
    // Old parent was deleted before LWW update arrived - benign race condition
    OpLog.warn(
      `lwwUpdateMetaReducer: syncParentSubTaskIds: old parent ${oldParentId} not found for task ${taskId}`,
    );
  }

  // Add to new parent's subTaskIds
  const newParentCandidate = newParentId
    ? (taskState.entities[newParentId] as Task | undefined)
    : undefined;
  const newParent =
    newParentCandidate?.id === newParentId ? newParentCandidate : undefined;
  if (newParentId && newParent) {
    // Only add if not already present
    if (!newParent.subTaskIds.includes(taskId)) {
      taskState = taskAdapter.updateOne(
        {
          id: newParentId,
          changes: {
            subTaskIds: [...newParent.subTaskIds, taskId],
          },
        },
        taskState,
      );
    }
  } else if (newParentId) {
    // New parent was deleted before LWW update arrived - benign race condition
    OpLog.warn(
      `lwwUpdateMetaReducer: syncParentSubTaskIds: new parent ${newParentId} not found for task ${taskId}`,
    );
  }

  return {
    ...state,
    [TASK_FEATURE_NAME]: taskState,
  };
};

const getSubTaskTimeOnDay = (parentId: string, taskState: TaskState): TimeSpentOnDay =>
  reCalcTimeSpentForParentIfParent(parentId, taskState).entities[parentId]
    ?.timeSpentOnDay ?? {};

/**
 * Moves a parent's time from the subtask sum `before` a row to the sum `after`
 * it. A stored total above `before` is never lowered: it holds time tracked on
 * the parent itself, or the parent's own row arrived first and already counts
 * this one. Adding the difference on top would count that row twice.
 */
const getParentTimeOnDay = (
  stored: TimeSpentOnDay,
  before: TimeSpentOnDay,
  after: TimeSpentOnDay,
): TimeSpentOnDay => {
  const timeSpentOnDay: Record<string, number> = {};
  for (const day of new Set([...Object.keys(stored), ...Object.keys(after)])) {
    const isAbove = (stored[day] ?? 0) > (before[day] ?? 0);
    const total = Math.max(after[day] ?? 0, isAbove ? stored[day] : 0);
    if (total > 0) timeSpentOnDay[day] = total;
  }
  return timeSpentOnDay;
};

/**
 * Updates the totals a parent stores for its subtasks. The task reducers keep
 * them in step for ordinary edits, but an LWW row writes only the subtask, so
 * every receiver kept the old totals (#12609).
 *
 * As in those reducers, tracked time alone does not change a parent's estimate:
 * recalculating it here would part receivers from the device that tracked.
 */
const syncParentTotals = (
  before: RootState,
  after: RootState,
  taskId: string,
): RootState => {
  const tasksBefore = before[TASK_FEATURE_NAME];
  let taskState = after[TASK_FEATURE_NAME];
  const oldTask = tasksBefore.entities[taskId];
  const newTask = taskState.entities[taskId];
  const isMoved = oldTask?.parentId !== newTask?.parentId;
  const isTimeWritten = isMoved || oldTask?.timeSpentOnDay !== newTask?.timeSpentOnDay;
  const isEstimateChanged =
    isMoved ||
    oldTask?.timeEstimate !== newTask?.timeEstimate ||
    oldTask?.isDone !== newTask?.isDone;

  for (const parentId of new Set([oldTask?.parentId, newTask?.parentId])) {
    const parent = parentId ? taskState.entities[parentId] : undefined;
    // A parent deleted before the row arrived is a benign race.
    if (!parentId || parent?.id !== parentId) continue;
    if (isTimeWritten) {
      const timeSpentOnDay = getParentTimeOnDay(
        parent.timeSpentOnDay ?? {},
        getSubTaskTimeOnDay(parentId, tasksBefore),
        getSubTaskTimeOnDay(parentId, taskState),
      );
      const changes = { timeSpentOnDay, timeSpent: calcTotalTimeSpent(timeSpentOnDay) };
      taskState = taskAdapter.updateOne({ id: parentId, changes }, taskState);
    }
    if (isEstimateChanged) {
      taskState = reCalcTimeEstimateForParentIfParent(parentId, taskState);
    }
  }
  return { ...after, [TASK_FEATURE_NAME]: taskState };
};

/**
 * Filters orphaned taskIds (and backlogTaskIds for PROJECT) from entity data
 * before applying LWW updates. This prevents TAG and PROJECT entities from
 * referencing tasks that no longer exist in the store.
 *
 * This is necessary because LWW conflict resolution replaces entire entities
 * without checking whether referenced tasks still exist locally.
 *
 * Wraps the shared `filterTaskIdArraysFromTagOrProjectPayload` helper. The
 * sibling filter for in-batch archives is `stripBatchArchivedTaskIdsFromLwwPayload`
 * in op-log/apply/bulk-archive-filter.util.ts — the two run at different
 * layers because their predicates resolve at different times.
 */
const filterOrphanedTaskIdsFromEntityData = (
  entityData: Record<string, unknown>,
  entityType: string,
  rootState: RootState,
  requiresMatchingProjectMembership: boolean,
): Record<string, unknown> => {
  const taskState = rootState[TASK_FEATURE_NAME];
  if (!taskState) return entityData;
  const projectId = entityData['id'];
  const cleaned = filterTaskIdArraysFromTagOrProjectPayload(
    entityData,
    entityType,
    (id) => {
      const task = taskState.entities[id] as Task | undefined;
      if (!task) return true;
      return (
        entityType === 'PROJECT' &&
        requiresMatchingProjectMembership &&
        (task.projectId !== projectId || !!task.parentId)
      );
    },
    {
      warnMessage: `lwwUpdateMetaReducer: Filtered orphaned taskIds from ${entityType} LWW Update`,
      entityId:
        typeof entityData['id'] === 'string' ? (entityData['id'] as string) : undefined,
    },
  );
  return cleaned ?? entityData;
};

/**
 * A NOTE recreated by an LWW Update (a local delete lost to a remote edit,
 * #10380) rejoins the lists `deleteNote` removed it from: its project's
 * `noteIds` and, when pinned, `todayOrder`. It is appended, so its position
 * there may differ from the other devices (order only, accepted on #10393).
 * Like `deleteNote` and the TASK recreate, this writes PROJECT without
 * declaring it (a rule 13 exception decided on #10393).
 */
const restoreRecreatedNoteMembership = (
  state: RootState,
  note: Record<string, unknown>,
): RootState => {
  const noteId = note['id'] as string;
  let nextState = state;
  const projectId = note['projectId'];
  const project =
    typeof projectId === 'string'
      ? (state[PROJECT_FEATURE_NAME].entities[projectId] as Project | undefined)
      : undefined;
  if (project && !project.noteIds.includes(noteId)) {
    nextState = {
      ...nextState,
      [PROJECT_FEATURE_NAME]: projectAdapter.updateOne(
        { id: project.id, changes: { noteIds: [...project.noteIds, noteId] } },
        nextState[PROJECT_FEATURE_NAME],
      ),
    };
  }
  const noteState = nextState[NOTE_FEATURE_NAME];
  if (note['isPinnedToToday'] === true && !noteState.todayOrder.includes(noteId)) {
    nextState = {
      ...nextState,
      [NOTE_FEATURE_NAME]: {
        ...noteState,
        todayOrder: [...noteState.todayOrder, noteId],
      },
    };
  }
  return nextState;
};

/**
 * An LWW Update that replaces an existing NOTE keeps `todayOrder` in step with
 * the winner's `isPinnedToToday`, the list `updateNote` maintains locally
 * (#10379): a pinned note absent from it is prepended, as `updateNote` does,
 * and an unpinned one is removed. A note that stays pinned keeps its position.
 */
const syncExistingNoteTodayOrder = (
  state: RootState,
  note: Record<string, unknown>,
): RootState => {
  const noteId = note['id'] as string;
  const noteState = state[NOTE_FEATURE_NAME];
  const isListed = noteState.todayOrder.includes(noteId);
  if (note['isPinnedToToday'] === true && !isListed) {
    return {
      ...state,
      [NOTE_FEATURE_NAME]: {
        ...noteState,
        todayOrder: [noteId, ...noteState.todayOrder],
      },
    };
  }
  if (note['isPinnedToToday'] === false && isListed) {
    return {
      ...state,
      [NOTE_FEATURE_NAME]: {
        ...noteState,
        todayOrder: noteState.todayOrder.filter((id) => id !== noteId),
      },
    };
  }
  return state;
};

/**
 * An LWW Update that replaces an existing NOTE keeps `noteIds` in step with
 * the winner's `projectId`, as `moveNoteToOtherProject` does locally (#11656):
 * the owner lists the note, appended if absent, and no other project does.
 * `moveToEnd` appends it even when listed: a note re-homed to the Inbox goes
 * last, as the retargeted move on the other device puts it. This writes
 * PROJECT without declaring it, a recorded rule 13 exception
 * (docs/sync-and-op-log/contributor-sync-model.md).
 */
const syncExistingNoteProjectMembership = (
  state: RootState,
  note: Record<string, unknown>,
  moveToEnd: boolean,
): RootState => {
  const noteId = note['id'] as string;
  const projectState = state[PROJECT_FEATURE_NAME];
  const updates: Update<Project>[] = [];
  for (const id of projectState.ids as string[]) {
    const { noteIds } = projectState.entities[id] as Project;
    const isOwner = id === note['projectId'];
    const isMisplaced =
      !noteIds.includes(noteId) || (moveToEnd && noteIds.at(-1) !== noteId);
    if (isOwner && isMisplaced) {
      const others = noteIds.filter((n) => n !== noteId);
      updates.push({ id, changes: { noteIds: [...others, noteId] } });
    } else if (!isOwner && noteIds.includes(noteId)) {
      updates.push({ id, changes: { noteIds: noteIds.filter((n) => n !== noteId) } });
    }
  }
  if (!updates.length) return state;
  return {
    ...state,
    [PROJECT_FEATURE_NAME]: projectAdapter.updateMany(updates, projectState),
  };
};

/**
 * Applies an LWW Update to an array-pattern feature state (BOARD, REMINDER,
 * PLUGIN_USER_DATA, PLUGIN_METADATA): items live in a plain array — the feature
 * state itself for `arrayKey: null`, else under `arrayKey` — addressed by their
 * `id` field. Before #9526 these ops fell into the "Unsupported storage
 * pattern" bail and every conflict winner for these entities was silently
 * dropped on receiving clients.
 *
 * Semantics vs the adapter branch:
 * - An existing item is shallow-MERGED in both modes. Entity fields named
 *   `type` or `meta` cannot survive the action representation (the action
 *   envelope shadows them — e.g. `Reminder.type`), so a raw replace would
 *   silently drop them; these models are fixed-shape, so for real full-snapshot
 *   payloads merge and replace produce the same result.
 * - A missing item is appended for `'replace'` snapshots (the delete-vs-update
 *   heal, mirroring the adapter recreate path) but skipped for `'patch'` deltas
 *   — a partial delta cannot recreate a schema-valid item. Types listed in
 *   ARRAY_RECREATE_UNSAFE_ENTITY_TYPES are skipped in BOTH modes: for them
 *   even a full snapshot cannot recreate a schema-valid item.
 * - No `modified` stamping: these models have no such field and a stray key
 *   would fail typia validation on hydration.
 *
 * Returns undefined when the update cannot be applied (caller passes the state
 * through unchanged).
 */
/**
 * Array entities whose model has a schema-REQUIRED field named `type` or
 * `meta`. The flat action envelope shadows those keys (see convertOpToAction),
 * so a recreate-append could only ever produce an item that fails typia
 * validation on the next hydration — the "Repair attempted but failed"
 * dead-end that RECREATE_FALLBACK exists to prevent for adapter entities
 * (SIMPLE_COUNTER precedent). Skipping the append instead is deterministic
 * (pure reducer, every client skips identically) and safe: the item stays
 * deleted on this client while the updating device keeps its copy — the same
 * accepted divergence shape as SIMPLE_COUNTER's documented `type` limitation.
 * A RECREATE_FALLBACK entry is deliberately NOT the fix: membership there
 * also opts the type into SPAP-14 disjoint-merge, and inventing a Reminder
 * `type` would misfire notifications rather than heal anything.
 */
const ARRAY_RECREATE_UNSAFE_ENTITY_TYPES: ReadonlySet<string> = new Set(['REMINDER']);

const applyArrayEntityLwwUpdate = (options: {
  rootState: RootState;
  featureName: string;
  featureState: unknown;
  arrayKey: string | null | undefined;
  entityType: string;
  entityData: Record<string, unknown>;
  lwwUpdateMode?: LwwUpdateMode;
}): RootState | undefined => {
  const { rootState, featureName, featureState, arrayKey, entityType, entityData } =
    options;
  const id = entityData['id'];
  if (typeof id !== 'string' || !id) {
    OpLog.warn(`lwwUpdateMetaReducer: ${entityType} LWW Update payload has no id`);
    return undefined;
  }
  const items =
    arrayKey === null || arrayKey === undefined
      ? featureState
      : (featureState as Record<string, unknown>)[arrayKey];
  if (!Array.isArray(items)) {
    OpLog.warn(`lwwUpdateMetaReducer: ${entityType} feature state is not an array`);
    return undefined;
  }
  const index = items.findIndex((item) => (item as { id?: unknown })?.id === id);
  if (index === -1 && options.lwwUpdateMode === 'patch') {
    OpLog.log(`lwwUpdateMetaReducer: Ignoring ${entityType} patch for absent item ${id}`);
    return undefined;
  }
  if (index === -1 && ARRAY_RECREATE_UNSAFE_ENTITY_TYPES.has(entityType)) {
    OpLog.warn(
      `lwwUpdateMetaReducer: Skipping ${entityType} recreate for absent item — ` +
        'the action envelope cannot carry its required `type` field, so the ' +
        'appended item would fail schema validation',
    );
    return undefined;
  }
  const updatedItems =
    index === -1
      ? [...items, entityData]
      : items.map((item, i) => (i === index ? { ...item, ...entityData } : item));
  const updatedFeatureState =
    arrayKey === null || arrayKey === undefined
      ? updatedItems
      : { ...(featureState as Record<string, unknown>), [arrayKey]: updatedItems };
  return { ...rootState, [featureName]: updatedFeatureState };
};

/**
 * Meta-reducer that handles LWW (Last-Write-Wins) Update actions.
 *
 * When a LWW conflict is resolved and local state wins, a `[ENTITY_TYPE] LWW Update`
 * operation is created and synced to other clients. This meta-reducer applies those
 * operations by REPLACING the entire entity with the winning state.
 *
 * Unlike regular update actions that merge changes, LWW Update replaces the entity
 * entirely because it represents the "winning" state after conflict resolution.
 *
 * The action payload has entity fields spread at the top level:
 * ```
 * {
 *   type: '[TASK] LWW Update',
 *   id: 'xxx',
 *   title: 'Winning title',
 *   ... other entity fields
 *   meta: { isPersistent: true, ... }
 * }
 * ```
 */
export const lwwUpdateMetaReducer: MetaReducer = (
  reducer: ActionReducer<any, Action>,
) => {
  return (state: unknown, action: Action) => {
    if (!state) return reducer(state, action);

    const entityType = getLwwEntityType(action.type);
    if (!entityType) {
      // Not an LWW Update action, pass through
      return reducer(state, action);
    }
    const config = getEntityConfig(entityType);

    if (!config) {
      OpLog.warn(`lwwUpdateMetaReducer: Unknown entity type: ${entityType}`);
      devError(`lwwUpdateMetaReducer: Unknown entity type: ${entityType}`);
      return reducer(state, action);
    }

    const { featureName } = config;
    if (!featureName) {
      OpLog.warn(`lwwUpdateMetaReducer: Missing featureName for: ${entityType}`);
      devError(`lwwUpdateMetaReducer: Missing featureName for: ${entityType}`);
      return reducer(state, action);
    }

    const rootState = state as RootState;
    const featureState = rootState[featureName as keyof RootState];

    if (!featureState) {
      OpLog.warn(`lwwUpdateMetaReducer: Feature state not found: ${featureName}`);
      devError(`lwwUpdateMetaReducer: Feature state not found: ${featureName}`);
      return reducer(state, action);
    }

    // Extract entity data from action (exclude 'type' and 'meta').
    // Entity fields named 'type'/'meta' are shadowed by the envelope: adapter
    // entities restore them from meta.lwwShadowedFields (below), array items
    // keep theirs by merging, a singleton with such a key would still lose it.
    const actionAny = action as unknown as Record<string, unknown>;
    const actionMeta = actionAny['meta'] as
      | {
          lwwUpdateMode?: LwwUpdateMode;
          isApplyingFromOtherClient?: boolean;
          recreatesEntityAfterDelete?: boolean;
          projectMoveFootprint?: readonly string[];
          lwwShadowedFields?: Readonly<Record<string, unknown>>;
        }
      | undefined;
    let entityData: Record<string, unknown> = {};
    for (const key of Object.keys(actionAny)) {
      if (key !== 'type' && key !== 'meta') {
        entityData[key] = actionAny[key];
      }
    }

    // Filter orphaned taskIds/backlogTaskIds for TAG and PROJECT entities
    entityData = filterOrphanedTaskIdsFromEntityData(
      entityData,
      entityType,
      rootState,
      actionMeta?.recreatesEntityAfterDelete === true,
    );

    // Singleton entities: replace entire feature state with the winning data
    if (isSingletonEntity(config)) {
      if (Object.keys(entityData).length === 0) {
        OpLog.warn(`lwwUpdateMetaReducer: Empty singleton data for: ${entityType}`);
        devError(`lwwUpdateMetaReducer: Empty singleton data for: ${entityType}`);
        return reducer(state, action);
      }
      // 'patch' payloads carry a partial delta (disjoint merges); replacing the
      // whole feature state with one would wipe every untouched section. Apply
      // as a shallow merge instead — the singleton analogue of updateOne. No
      // current producer emits patch-mode singleton ops; this is a guard.
      if (actionMeta?.lwwUpdateMode === 'patch') {
        entityData = {
          ...(featureState as Record<string, unknown>),
          ...entityData,
        };
      }
      if (
        entityType === 'GLOBAL_CONFIG' &&
        actionMeta?.isApplyingFromOtherClient === true
      ) {
        const localSync = (featureState as Record<string, unknown>)['sync'];
        if (
          typeof localSync === 'object' &&
          localSync !== null &&
          !Array.isArray(localSync)
        ) {
          const incomingSync = entityData['sync'];
          entityData = {
            ...entityData,
            sync:
              typeof incomingSync === 'object' &&
              incomingSync !== null &&
              !Array.isArray(incomingSync)
                ? withLocalOnlySyncSettings(
                    incomingSync as SyncConfig,
                    localSync as SyncConfig,
                  )
                : localSync,
          };
        }
      }
      const updatedState: RootState = {
        ...rootState,
        [featureName]: { ...entityData },
      };
      return reducer(updatedState, action);
    }

    // Array entities (#9526): BOARD, REMINDER, PLUGIN_USER_DATA, PLUGIN_METADATA.
    if (isArrayEntity(config)) {
      const updatedState = applyArrayEntityLwwUpdate({
        rootState,
        featureName,
        featureState,
        arrayKey: config.arrayKey,
        entityType,
        entityData,
        lwwUpdateMode: actionMeta?.lwwUpdateMode,
      });
      return reducer(updatedState ?? state, action);
    }

    // Only 'map' (PLANNER) remains unsupported: its LWW wire payload is a
    // spread string[] day (numeric keys, no real `id` addressing), so applying
    // it needs a producer-side payload redesign first — tracked separately
    // from #9526.
    if (!isAdapterEntity(config)) {
      OpLog.warn(`lwwUpdateMetaReducer: Unsupported storage pattern for: ${entityType}`);
      devError(`lwwUpdateMetaReducer: Unsupported storage pattern for: ${entityType}`);
      return reducer(state, action);
    }

    const { adapter } = config;
    if (!adapter) {
      OpLog.warn(`lwwUpdateMetaReducer: Missing adapter for: ${entityType}`);
      devError(`lwwUpdateMetaReducer: Missing adapter for: ${entityType}`);
      return reducer(state, action);
    }

    // Note (#7330): backfill of payload.id for adapter LWW Updates lives in
    // convertOpToAction at the apply boundary — every applied op has its id
    // set from op.entityId before reaching this reducer. Producers also
    // force the canonical id on-disk. The check below remains as a hard
    // guard for actions arriving with no usable id at all.
    if (typeof entityData['id'] !== 'string' || !entityData['id']) {
      OpLog.warn('lwwUpdateMetaReducer: Entity data has no id');
      return reducer(state, action);
    }

    const entityId = entityData['id'] as string;
    if (Object.prototype.hasOwnProperty.call(Object.prototype, entityId)) {
      OpLog.warn(`lwwUpdateMetaReducer: Unsafe entity id: ${entityId}`);
      return reducer(state, action);
    }

    // The sender's own `type`/`meta` fields (SimpleCounter.type), which the
    // action envelope shadows; convertOpToAction carries them in meta.
    const shadowedFields = actionMeta?.lwwShadowedFields;
    for (const key of ENVELOPE_SHADOWED_KEYS) {
      if (shadowedFields && Object.hasOwn(shadowedFields, key)) {
        entityData[key] = shadowedFields[key];
      }
    }

    // Sanitize date string fields to prevent corrupted data from sync (#6908)
    if (entityType === 'TASK') {
      for (const field of ['dueDay', 'deadlineDay'] as const) {
        const val = entityData[field];
        if (typeof val === 'string' && !isDBDateStr(val)) {
          entityData[field] = undefined;
          devError(
            `lwwUpdateMetaReducer: Invalid ${field} "${val}" on task ${entityId}, clearing`,
          );
        }
      }
      // TODAY_TAG membership is virtual (derived from dueDay/dueWithTime) and
      // must never be stored in task.tagIds. A replace-mode snapshot from a
      // legacy or corrupt producer would otherwise persist a stray 'TODAY' and
      // updateTagTaskIds would sync the task into TODAY_TAG.taskIds.
      const tagIds = entityData['tagIds'];
      if (Array.isArray(tagIds) && tagIds.includes(TODAY_TAG.id)) {
        entityData['tagIds'] = tagIds.filter((id) => id !== TODAY_TAG.id);
        devError(
          `lwwUpdateMetaReducer: Stripped virtual TODAY tag from task ${entityId}`,
        );
      }
      if (
        actionMeta?.recreatesEntityAfterDelete === true &&
        actionMeta.lwwUpdateMode === 'patch' &&
        Array.isArray(entityData['subTaskIds'])
      ) {
        const parentId = entityData['id'];
        const parentProjectId = entityData['projectId'];
        entityData['subTaskIds'] = entityData['subTaskIds'].filter((id) => {
          if (typeof id !== 'string') return false;
          const child = rootState[TASK_FEATURE_NAME].entities[id] as Task | undefined;
          return child?.parentId === parentId && child.projectId === parentProjectId;
        });
      }
    }

    const existingEntityCandidate = (
      featureState as unknown as {
        entities?: Record<string, Record<string, unknown>>;
      }
    ).entities?.[entityId];
    const existingEntity =
      existingEntityCandidate?.['id'] === entityId ? existingEntityCandidate : undefined;

    if (
      entityType === 'TASK' &&
      Object.prototype.hasOwnProperty.call(entityData, 'parentId') &&
      typeof entityData['parentId'] === 'string' &&
      Object.prototype.hasOwnProperty.call(Object.prototype, entityData['parentId'])
    ) {
      entityData['parentId'] = existingEntity?.parentId;
    }

    // A remote projectId pointing at a project this client deleted would
    // orphan an existing task from every project list. Archived projects are
    // still valid owners: their archive op can race with the task update.
    // Recreated tasks deliberately keep out-of-order project references so a
    // later project op can complete the relationship.
    if (
      entityType === 'TASK' &&
      existingEntity &&
      actionMeta?.recreatesEntityAfterDelete !== true &&
      Object.prototype.hasOwnProperty.call(entityData, 'projectId')
    ) {
      const requestedProjectId = entityData['projectId'];
      const currentProjectId = existingEntity?.projectId;
      const fallbackProjectId =
        typeof currentProjectId === 'string' &&
        (currentProjectId === '' || getProjectOrUndefined(rootState, currentProjectId))
          ? currentProjectId
          : undefined;

      // Any invalid destination — null/undefined, a non-string, or an unknown
      // project id — falls back to the task's current project (or undefined only
      // when that is itself invalid), mirroring the local `handleUpdateTask`
      // strip so the local and LWW-replay paths stay symmetric (#9025). This
      // applies in every mode: tasks use '' for "no project", so an explicit
      // null — even in an authoritative replace snapshot — is a malformed value
      // to sanitize, not a signal to orphan the task. '' stays valid.
      if (
        typeof requestedProjectId !== 'string' ||
        (requestedProjectId !== '' &&
          !getProjectOrUndefined(rootState, requestedProjectId))
      ) {
        entityData['projectId'] = fallbackProjectId;
      }
    }

    // A winning note can name a project this client deleted, e.g. a move that
    // beat a local edit (#11656). It goes to the Inbox, where a move replayed
    // after the delete puts it too (#10744); independent of local state, so
    // every device agrees.
    let isNoteRehomed = false;
    if (
      entityType === 'NOTE' &&
      existingEntity &&
      typeof entityData['projectId'] === 'string' &&
      !getProjectOrUndefined(rootState, entityData['projectId']) &&
      getProjectOrUndefined(rootState, INBOX_PROJECT.id)
    ) {
      entityData['projectId'] = INBOX_PROJECT.id;
      isNoteRehomed = true;
    }

    // Marked patch rows reconcile relationships after a full replacement. If
    // pagination/conflict resolution delivers one without that replacement,
    // it must not synthesize a partial TASK/PROJECT from relationship fields.
    if (
      !existingEntity &&
      actionMeta?.recreatesEntityAfterDelete === true &&
      actionMeta.lwwUpdateMode === 'patch'
    ) {
      OpLog.log(
        `lwwUpdateMetaReducer: Ignoring delayed ${entityType} relationship patch ${entityId} because the entity is absent`,
      );
      return reducer(state, action);
    }

    // Recreate-after-delete rows can be uploaded independently from the parent
    // recovery that made them valid. If that project (or subtask parent) is no
    // longer present, a delayed row must not create an orphan or move an
    // existing task back underneath the deleted parent.
    const recreationProjectId = entityData['projectId'];
    const recreationParentId = entityData['parentId'];
    const recreationParent =
      typeof recreationParentId === 'string'
        ? (rootState[TASK_FEATURE_NAME].entities[recreationParentId] as Task | undefined)
        : undefined;
    const hasInvalidRecreationParent =
      entityType === 'TASK' &&
      actionMeta?.recreatesEntityAfterDelete === true &&
      ((typeof recreationProjectId === 'string' &&
        !rootState[PROJECT_FEATURE_NAME].entities[recreationProjectId]) ||
        (typeof recreationParentId === 'string' &&
          (!recreationParent || recreationParent.projectId !== recreationProjectId)));
    if (hasInvalidRecreationParent) {
      OpLog.log(
        `lwwUpdateMetaReducer: Ignoring delayed TASK recreation ${entityId} because its parent relationship is no longer valid`,
      );
      return reducer(state, action);
    }

    let updatedFeatureState: unknown;

    if (!existingEntity) {
      // Entity was deleted locally but UPDATE won via LWW.
      // This means another client's update beat our delete, so we need to
      // recreate the entity with the winning state.
      OpLog.log(
        `lwwUpdateMetaReducer: Entity ${entityType}:${entityId} not found, recreating from LWW update`,
      );

      // Issue #7330: An LWW Update payload from a partial-delta producer
      // (e.g. _convertToLWWUpdatesIfNeeded fallback) can lack required fields.
      // Calling adapter.addOne with such a payload creates an entity that fails
      // Typia validation (e.g. task with undefined `title` / `timeSpentOnDay`),
      // which dataRepair has no rule for, leaving the user stuck on the
      // "Repair attempted but failed" dialog. For TASK entities we merge with
      // DEFAULT_TASK so the recreated entity is always schema-valid.
      //
      // INTENTIONAL: We set modified to Date.now() (local time), not the original timestamp.
      // Rationale:
      // - Vector clocks are the authoritative conflict resolution mechanism, not `modified`
      // - The `modified` field is used for UI display ("last edited X minutes ago")
      // - Setting it to local time reflects when THIS client applied the winning state
      // - The original timestamp from the winning client is preserved in entityData but
      //   gets overwritten here because local display should show local application time
      let entityToAdd: Record<string, unknown>;
      const fallback = RECREATE_FALLBACK[entityType];
      if (fallback) {
        // null and undefined both count as "missing": producers that emit
        // explicit `null` for a required field would otherwise slip past the
        // warn AND have `null` overwrite the default in the spread below.
        const partialKeys = fallback.requiredKeys.filter((k) => entityData[k] == null);
        if (partialKeys.length > 0) {
          OpLog.warn(
            `lwwUpdateMetaReducer: ${entityType} LWW Update payload missing required ` +
              `fields [${partialKeys.join(', ')}] for ${entityId} — backfilling from ` +
              `defaults. Likely cause: the local DELETE op carried only {id} ` +
              `(or a similarly minimal payload), so _convertToLWWUpdatesIfNeeded ` +
              `produced a partial merged entity on its happy path.`,
          );
        }
        // A whole entity (a delete snapshot) needs no backfill and must not
        // gain optional fields the original lacks (#11496). `null` counts as
        // missing, as for the warn above, unless the field's default is `null`
        // itself (`icon`): a `type: null` payload still gets the #7330 backfill.
        const isWholeEntity =
          fallback.wholeEntityKeys?.every(
            (k) =>
              entityData[k] != null ||
              (entityData[k] === null && fallback.defaults[k] === null),
          ) ?? false;
        if (isWholeEntity) {
          entityToAdd = { ...entityData, modified: Date.now() };
        } else {
          // Spread does not skip null/undefined-valued keys; strip them so they
          // can't clobber a backfilled default.
          const stripped: Record<string, unknown> = { modified: Date.now() };
          for (const k of Object.keys(entityData)) {
            if (entityData[k] != null) stripped[k] = entityData[k];
          }
          entityToAdd = { ...fallback.defaults, ...stripped };
        }

        // INBOX_PROJECT may legitimately be missing from state (corrupted
        // import, partial migration). Mirror normalizeRestoredTask's guard at
        // task-shared-lifecycle.reducer.ts:110 so the recreated task points
        // at a project that actually exists.
        if (entityType === 'TASK' && entityToAdd['projectId'] === INBOX_PROJECT.id) {
          const projectEntities =
            (state[PROJECT_FEATURE_NAME] as { entities?: Record<string, unknown> })
              ?.entities ?? {};
          if (!projectEntities[INBOX_PROJECT.id]) {
            const firstProjectId = Object.keys(projectEntities)[0];
            if (firstProjectId) entityToAdd['projectId'] = firstProjectId;
          }
        }
      } else {
        entityToAdd = { ...entityData, modified: Date.now() };
      }
      updatedFeatureState = (adapter as EntityAdapter<any>).addOne(
        entityToAdd as any,
        featureState as any,
      );
    } else {
      const entityWithLocalModified = {
        ...entityData,
        // INTENTIONAL: We set modified to Date.now() (local time), not the original timestamp.
        // See comment above for rationale - vector clocks drive conflict resolution,
        // `modified` is for UI display of "when this client last saw this change"
        modified: Date.now(),
      };
      // An op that carried no `type`/`meta` of its own keeps the existing
      // values: a replace must not drop them (SimpleCounter.type would fail
      // validation and repair would reset e.g. a Stopwatch habit).
      for (const key of ENVELOPE_SHADOWED_KEYS) {
        if (
          !Object.prototype.hasOwnProperty.call(entityData, key) &&
          Object.prototype.hasOwnProperty.call(existingEntity, key)
        ) {
          entityWithLocalModified[key] = existingEntity[key];
        }
      }
      updatedFeatureState =
        actionMeta?.lwwUpdateMode === 'replace'
          ? (adapter as EntityAdapter<any>).setOne(
              entityWithLocalModified as any,
              featureState as any,
            )
          : (adapter as EntityAdapter<any>).updateOne(
              {
                id: entityId,
                changes: entityWithLocalModified,
              },
              featureState as any,
            );
    }

    let updatedState: RootState = {
      ...rootState,
      [featureName]: updatedFeatureState,
    };
    const updatedEntity = (
      updatedFeatureState as unknown as {
        entities?: Record<string, Record<string, unknown>>;
      }
    ).entities?.[entityId];

    if (entityType === 'NOTE' && updatedEntity) {
      updatedState = existingEntity
        ? syncExistingNoteProjectMembership(
            syncExistingNoteTodayOrder(updatedState, updatedEntity),
            updatedEntity,
            isNoteRehomed,
          )
        : restoreRecreatedNoteMembership(updatedState, updatedEntity);
    }

    // For TASK entities, sync related entities when relationships change
    if (entityType === 'TASK' && updatedEntity) {
      // Sync project.taskIds when projectId changes
      const oldProjectId = existingEntity?.projectId as string | undefined;
      let newProjectId = updatedEntity.projectId as string | undefined;
      const newParentId = updatedEntity.parentId as string | undefined;
      const newIsSubTask = !!newParentId;

      // Subtasks inherit their project from the parent — a snapshot carrying
      // a diverging projectId (split state from an older client) is corrected
      // rather than applied.
      if (newParentId) {
        const parentCandidate = updatedState[TASK_FEATURE_NAME].entities[newParentId] as
          | Task
          | undefined;
        const parent = parentCandidate?.id === newParentId ? parentCandidate : undefined;
        if (parent && parent.projectId !== newProjectId) {
          newProjectId = parent.projectId;
          updatedState = {
            ...updatedState,
            [TASK_FEATURE_NAME]: taskAdapter.updateOne(
              { id: entityId, changes: { projectId: newProjectId } },
              updatedState[TASK_FEATURE_NAME],
            ),
          };
        }
      }

      // Use the AUTHENTICATED move footprint (from the encrypted payload,
      // surfaced onto meta.projectMoveFootprint), NOT the plaintext, server-tamperable
      // meta.entityIds envelope — otherwise a compromised sync server could
      // relocate arbitrary tasks (GHSA-8pxh-mgc7-gp3g).
      const authFootprint = parseMoveFootprint(actionMeta?.projectMoveFootprint);

      if (!newIsSubTask) {
        // Root snapshots repair every project list, even when projectId is
        // unchanged. New synthetic LWW ops replay their authenticated footprint;
        // old ops without a footprint retain receiving-state repair behavior.
        updatedState = repairTaskProjectForLww(
          updatedState,
          updatedEntity as unknown as Task,
          newProjectId,
          authFootprint,
        );
      } else {
        updatedState = syncProjectTaskIds(updatedState, entityId, oldProjectId);
      }

      // Sync tag.taskIds when tagIds changes
      const oldTagIds = (existingEntity?.tagIds as string[]) || [];
      const newTagIds = (updatedEntity.tagIds as string[]) || [];

      updatedState = syncTagTaskIds(updatedState, entityId, oldTagIds, newTagIds);

      // Sync TODAY_TAG.taskIds when dueDay or dueWithTime changes (virtual tag based on dueDay/dueWithTime)
      const oldDueDay = existingEntity?.dueDay as string | undefined;
      const newDueDay = updatedEntity.dueDay as string | undefined;
      const oldDueWithTime = existingEntity?.dueWithTime as number | undefined;
      const newDueWithTime = updatedEntity.dueWithTime as number | undefined;
      updatedState = syncTodayTagTaskIds(
        updatedState,
        entityId,
        oldDueDay,
        newDueDay,
        oldDueWithTime,
        newDueWithTime,
      );

      // Sync parent.subTaskIds when parentId changes
      const oldParentId = existingEntity?.parentId as string | undefined;
      updatedState = syncParentSubTaskIds(
        updatedState,
        entityId,
        oldParentId,
        newParentId,
      );
      updatedState = syncParentTotals(rootState, updatedState, entityId);
    }

    return reducer(updatedState, action);
  };
};
