import { BatchOperation, Task } from '@super-productivity/plugin-api';

interface Deletions {
  /** Deleted before the batch, which would move them: Undo restores their place. */
  first: Task[];
  /** Deleted after the batch, which moves a subtask out of them. */
  last: Task[];
  /** IDs of these tasks and of the subtasks that are deleted with them. */
  ids: Set<string>;
}

/** Take the deletions out of a batch: the user could not take those back. */
export const planDeletions = (operations: BatchOperation[], tasks: Task[]): Deletions => {
  const ids = new Set(
    operations.flatMap((op) => (op.type === 'delete' ? [op.taskId] : [])),
  );
  const parentIdsOfKept = new Set(
    tasks.filter((task) => !ids.has(task.id)).map((task) => task.parentId),
  );
  const roots = tasks.filter((task) => ids.has(task.id) && !ids.has(task.parentId ?? ''));
  return {
    first: roots.filter((task) => !parentIdsOfKept.has(task.id)),
    last: roots.filter((task) => parentIdsOfKept.has(task.id)),
    ids,
  };
};

/** The tasks as the app has them once those with the given IDs are deleted. */
export const withoutTasks = (tasks: Task[], ids: Set<string>): Task[] =>
  tasks
    .filter((task) => !ids.has(task.id))
    .map((task) => ({
      ...task,
      subTaskIds: (task.subTaskIds ?? []).filter((id) => !ids.has(id)),
    }));

export const deleteTasks = async (tasks: Task[]): Promise<void> => {
  for (const { id } of tasks) {
    await PluginAPI.deleteTask(id);
  }
};
