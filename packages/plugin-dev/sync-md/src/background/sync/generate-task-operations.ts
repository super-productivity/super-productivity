import {
  BatchOperation,
  BatchTaskCreate,
  BatchTaskUpdate,
  Task,
} from '@super-productivity/plugin-api';
import { groupBy, isSameList } from '../helper/list-utils';
import { getRowRef, TaskRow } from './match-tasks';

type TaskUpdates = BatchTaskUpdate['updates'];

const toCreate = (row: TaskRow): BatchTaskCreate => ({
  type: 'create',
  tempId: getRowRef(row),
  data: {
    title: row.title,
    isDone: row.completed,
    notes: row.notes,
    ...(row.parentId && { parentId: row.parentId }),
  },
});

const getUpdates = (row: TaskRow, task: Task, subTaskIds: string[]): TaskUpdates => {
  const parentId = row.parentId ?? null;
  return {
    ...(row.title !== task.title && { title: row.title }),
    ...(row.completed !== task.isDone && { isDone: row.completed }),
    ...((row.notes || '') !== (task.notes || '') && { notes: row.notes || '' }),
    ...(parentId !== (task.parentId || null) && { parentId }),
    ...(!isSameList(subTaskIds, task.subTaskIds ?? []) && { subTaskIds }),
  };
};

/** The changes of the tasks that have a row. */
const toUpdates = (
  rows: TaskRow[],
  rowsByParent: Map<string | null, TaskRow[]>,
  tasks: Task[],
): BatchTaskUpdate[] => {
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const rowIds = new Set(rows.map((row) => row.id));
  return rows.flatMap((row): BatchTaskUpdate[] => {
    const task = row.id && taskById.get(row.id);
    if (!task) {
      return [];
    }
    const updates = getUpdates(row, task, [
      ...(rowsByParent.get(task.id) ?? []).map(getRowRef),
      // A listed `subTaskIds` detaches every subtask that it leaves out.
      ...(task.subTaskIds ?? []).filter((id) => !rowIds.has(id)),
    ]);
    return Object.keys(updates).length
      ? [{ type: 'update', taskId: task.id, updates }]
      : [];
  });
};

/**
 * Generate the batch operations that give the app's tasks the content and the order of
 * the rows. A row without an ID becomes a new task; tasks without a row stay as they are.
 */
export const generateTaskOperations = (
  rows: TaskRow[],
  tasks: Task[],
): BatchOperation[] => {
  const rowsByParent = groupBy(rows, (row) => row.parentId ?? null);
  const updates = toUpdates(rows, rowsByParent, tasks);
  const isMove = (op: BatchTaskUpdate): boolean => op.updates.parentId !== undefined;
  // The app applies long batches in several steps. Creating or moving a subtask appends
  // it to its parent's list, so the final lists have to come after that.
  const operations: BatchOperation[] = [
    ...rows.filter((row) => !row.id).map(toCreate),
    ...updates.filter(isMove),
    ...updates.filter((op) => !isMove(op)),
  ];

  const order = (rowsByParent.get(null) ?? []).map(getRowRef);
  const currentOrder = tasks.filter((task) => !task.parentId).map((task) => task.id);
  // Every batch resets the order of the project's tasks, so it always has to contain it.
  return operations.length || !isSameList(order, currentOrder)
    ? [...operations, { type: 'reorder', taskIds: order }]
    : [];
};
