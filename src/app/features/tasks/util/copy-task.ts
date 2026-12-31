import { Action } from '@ngrx/store';
import { nanoid } from 'nanoid';
import { TaskSharedActions } from '../../../root-store/meta/task-shared.actions';
import { filterOutTodayTag } from '../../../root-store/meta/task-shared-meta-reducers/task-shared-helpers';
import { addSubTask } from '../store/task.actions';
import { Task, TaskCopy } from '../task.model';
import { isWontDoTask } from './is-wont-do-task';

type CopyRule<K extends keyof TaskCopy> =
  /** The copy gets the same value. */
  | 'copy'
  /** The copy starts without it, or the code that creates the copy sets it. */
  | 'reset'
  | ((task: Task, now: number) => TaskCopy[K]);

/** A time in the past would ring as soon as the copy exists. */
const ifFuture = (
  remindAt: number | null | undefined,
  now: number,
): number | undefined => (remindAt && remindAt > now ? remindAt : undefined);

/**
 * What a copy of a task keeps, for duplicated tasks and duplicated projects. It
 * lists every field, so the compiler asks for a decision when one is added.
 */
export const TASK_COPY_RULES: { [K in keyof Required<TaskCopy>]: CopyRule<K> } = {
  // The copy is a task of its own
  id: 'reset',
  created: 'reset',
  modified: 'reset',
  updated: 'reset',
  timeSpent: 'reset',
  timeSpentOnDay: 'reset',

  // Set by the code that creates the copy
  title: 'reset',
  projectId: 'reset',
  parentId: 'reset',
  subTaskIds: 'reset',
  nestedUnderId: 'reset',
  repeatCfgId: 'reset',

  notes: 'copy',
  attachments: 'copy',
  tagIds: (task) => filterOutTodayTag(task.tagIds ?? []),
  priority: 'copy',
  timeEstimate: 'copy',
  _hideSubTasksMode: 'copy',

  isDone: 'copy',
  doneOn: (task) => (task.isDone ? task.doneOn : undefined),
  wontDoOn: (task) => (isWontDoTask(task) ? task.wontDoOn : undefined),

  dueDay: 'copy',
  dueWithTime: 'copy',
  hasPlannedTime: 'copy',
  remindAt: (task, now) => ifFuture(task.remindAt, now),
  // Legacy, belongs to one task
  reminderId: 'reset',
  deadlineDay: 'copy',
  deadlineWithTime: 'copy',
  deadlineRemindAt: (task, now) => ifFuture(task.deadlineRemindAt, now),

  // An issue belongs to one task: a linked copy would send its own changes and
  // tracked time to the same issue.
  issueId: 'reset',
  issueProviderId: 'reset',
  issueType: 'reset',
  issueWasUpdated: 'reset',
  issueLastUpdated: 'reset',
  issueAttachmentNr: 'reset',
  issueTimeTracked: 'reset',
  issuePoints: 'reset',
  issueLastSyncedValues: 'reset',
};

/** The `additional` fields for creating a copy of `task`. */
export const getTaskCopyFields = (task: Task, now: number): Partial<Task> => {
  const entries = Object.entries(TASK_COPY_RULES)
    .map(([key, rule]) => [
      key,
      typeof rule === 'function'
        ? rule(task, now)
        : rule === 'copy'
          ? task[key as keyof Task]
          : undefined,
    ])
    .filter(([, value]) => value !== undefined && value !== null);
  // The key alone keeps an undated copy from getting today as its default date.
  return { dueDay: undefined, ...Object.fromEntries(entries) };
};

export interface SubTaskCopy {
  readonly original: Task;
  readonly id: string;
  readonly additional: Partial<Task>;
}

/**
 * New ids and fields for all subtasks of one parent. The ids come first, so a
 * nested subtask can point to the copy of the subtask it shows under.
 */
export const getSubTaskCopies = (
  subTasks: readonly Task[],
  newParentId: string,
  now: number,
): SubTaskCopy[] => {
  const newIds = new Map(subTasks.map((task) => [task.id, nanoid()]));
  return subTasks.map((original) => {
    const nestedUnderId = original.nestedUnderId && newIds.get(original.nestedUnderId);
    return {
      original,
      id: newIds.get(original.id) as string,
      additional: {
        ...getTaskCopyFields(original, now),
        parentId: newParentId,
        ...(nestedUnderId ? { nestedUnderId } : {}),
      },
    };
  });
};

/**
 * Adds a copied subtask. `addSubTask` drops the tags, and gives the first
 * subtask the estimate of its parent if it has none; a copy keeps its own.
 */
export const getAddSubTaskCopyActions = (task: Task, parentId: string): Action[] => [
  addSubTask({ task, parentId, isIgnoreParentTimes: true, isIgnoreShortSyntax: true }),
  ...(task.tagIds.length
    ? [
        TaskSharedActions.updateTask({
          task: { id: task.id, changes: { tagIds: task.tagIds } },
        }),
      ]
    : []),
];
