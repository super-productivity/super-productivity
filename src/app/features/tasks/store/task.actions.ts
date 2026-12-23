import { createAction, props } from '@ngrx/store';
import { Update } from '@ngrx/entity';
import { Task, TaskDetailTargetPanel } from '../task.model';
import { RoundTimeOption } from '../../project/project.model';
import { PersistentActionMeta } from '../../../op-log/core/persistent-action.interface';
import { OpType } from '../../../op-log/core/operation.types';
import { clearedFieldsProps } from '../../../util/cleared-update-fields';

export const setCurrentTask = createAction(
  '[Task] SetCurrentTask',
  props<{
    id: string | null;
  }>(),
);

export const setSelectedTask = createAction(
  '[Task] SetSelectedTask',
  props<{
    id: string | null;
    taskDetailTargetPanel?: TaskDetailTargetPanel;
    isSkipToggle?: boolean;
  }>(),
);

export const unsetCurrentTask = createAction('[Task] UnsetCurrentTask');

export const __updateMultipleTaskSimple = createAction(
  '[Task] Update multiple Tasks (simple)',
  (taskProps: { taskUpdates: Update<Task>[]; isIgnoreShortSyntax?: boolean }) => ({
    ...taskProps,
    meta: {
      isPersistent: true,
      entityType: 'TASK',
      entityIds: taskProps.taskUpdates.map((u) => u.id as string),
      opType: OpType.Update,
      isBulk: true,
    } satisfies PersistentActionMeta,
  }),
);

// NOTE: despite the "Ui" name this carries _hideSubTasksMode, which is task
// data that must survive a restart. It is persisted (op-log) like updateTask so
// the collapse state is not lost on reload. See issue #8781.
// It is a plain field update: no effect and no task meta-reducer reacts to it.
// Two-way sync relies on that to write a post-push baseline together with the
// pushed fields' unchanged values, isDone included (#11034).
export const updateTaskUi = createAction(
  '[Task] Update Task Ui',
  (taskProps: { task: Update<Task> }) => ({
    ...taskProps,
    // `changes: { someField: undefined }` loses the key at JSON.stringify on
    // every sync path; list cleared keys out-of-band so replay restores them
    // (issue #9776 — e.g. expanding subtasks never synced).
    ...clearedFieldsProps(taskProps.task.changes),
    meta: {
      isPersistent: true,
      entityType: 'TASK',
      entityId: taskProps.task.id as string,
      opType: OpType.Update,
    } satisfies PersistentActionMeta,
  }),
);

export const removeTagsForAllTasks = createAction(
  '[Task] Remove Tags from all Tasks',
  props<{ tagIdsToRemove: string[] }>(),
);

export const moveSubTask = createAction(
  '[Task] Move sub task',
  (taskProps: {
    taskId: string;
    srcTaskId: string;
    targetTaskId: string;
    afterTaskId: string | null;
  }) => ({
    ...taskProps,
    meta: {
      isPersistent: true,
      entityType: 'TASK',
      entityId: taskProps.taskId,
      opType: OpType.Move,
    } satisfies PersistentActionMeta,
  }),
);

export const moveSubTaskUp = createAction(
  '[Task] Move up',
  (taskProps: { id: string; parentId: string }) => ({
    ...taskProps,
    meta: {
      isPersistent: true,
      entityType: 'TASK',
      entityId: taskProps.id,
      opType: OpType.Move,
    } satisfies PersistentActionMeta,
  }),
);

export const moveSubTaskDown = createAction(
  '[Task] Move down',
  (taskProps: { id: string; parentId: string }) => ({
    ...taskProps,
    meta: {
      isPersistent: true,
      entityType: 'TASK',
      entityId: taskProps.id,
      opType: OpType.Move,
    } satisfies PersistentActionMeta,
  }),
);

export const moveSubTaskToTop = createAction(
  '[Task] Move to top',
  (taskProps: { id: string; parentId: string }) => ({
    ...taskProps,
    meta: {
      isPersistent: true,
      entityType: 'TASK',
      entityId: taskProps.id,
      opType: OpType.Move,
    } satisfies PersistentActionMeta,
  }),
);

export const moveSubTaskToBottom = createAction(
  '[Task] Move to bottom',
  (taskProps: { id: string; parentId: string }) => ({
    ...taskProps,
    meta: {
      isPersistent: true,
      entityType: 'TASK',
      entityId: taskProps.id,
      opType: OpType.Move,
    } satisfies PersistentActionMeta,
  }),
);

export const removeTimeSpent = createAction(
  '[Task] Remove time spent',
  (taskProps: { id: string; date: string; duration: number }) => ({
    ...taskProps,
    meta: {
      isPersistent: true,
      entityType: 'TASK',
      entityId: taskProps.id,
      opType: OpType.Update,
    } satisfies PersistentActionMeta,
  }),
);

export const addSubTask = createAction(
  '[Task] Add SubTask',
  (taskProps: {
    task: Task;
    parentId: string;
    isIgnoreShortSyntax?: boolean;
    /**
     * The parent had subtasks when this one was added, so it never takes over
     * the parent's time and estimate, even if a concurrent delete of the last
     * other subtask replays first. Absent on ops of older clients.
     */
    isIgnoreParentTimes?: boolean;
    /** Keeps repeat-template tags when creating a recurring subtask. */
    isPreserveTagIds?: boolean;
  }) => ({
    ...taskProps,
    meta: {
      isPersistent: true,
      entityType: 'TASK',
      entityId: taskProps.task.id,
      opType: OpType.Create,
    } satisfies PersistentActionMeta,
  }),
);

export const toggleStart = createAction('[Task] Toggle start');

export const roundTimeSpentForDay = createAction(
  '[Task] RoundTimeSpentForDay',
  (taskProps: {
    day: string;
    taskIds: string[];
    roundTo: RoundTimeOption;
    isRoundUp: boolean;
    projectId?: string | null;
  }) => ({
    ...taskProps,
    meta: {
      isPersistent: true,
      entityType: 'TASK',
      entityIds: taskProps.taskIds,
      opType: OpType.Update,
      isBulk: true,
    } satisfies PersistentActionMeta,
  }),
);

export const addNewTagsFromShortSyntax = createAction(
  '[Task] Add new tags from short syntax',

  props<{
    taskId: string;
    newTitles: string[];
  }>(),
);
