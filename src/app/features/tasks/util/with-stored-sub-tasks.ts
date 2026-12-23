import { Dictionary } from '@ngrx/entity';
import { Task, TaskWithSubTasks } from '../task.model';

/**
 * Returns the task with every subtask the store holds for it.
 *
 * A row's `subTasks` is not reliable for a delete: a view's done row leaves out
 * open subtasks that are rows of their own, and a raw entity has none (#9280).
 * The delete goes by `subTaskIds`, so what Undo restores has to as well.
 */
export const withStoredSubTasks = (
  task: TaskWithSubTasks,
  entities: Dictionary<Task>,
): TaskWithSubTasks => {
  const subTaskIds = entities[task.id]?.subTaskIds ?? task.subTaskIds ?? [];
  const subTasks = subTaskIds.flatMap((id) => entities[id] ?? []);
  return subTasks.length ? { ...task, subTasks } : task;
};
