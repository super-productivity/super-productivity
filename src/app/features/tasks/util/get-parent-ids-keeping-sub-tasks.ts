import { Dictionary } from '@ngrx/entity';
import { Task } from '../task.model';

/**
 * Parents of deleted subtasks that keep a subtask outside the delete. Recorded
 * on `deleteTasks` so a receiver never copies a deleted subtask's time onto
 * such a parent, also where a concurrent delete emptied it.
 */
export const getParentIdsKeepingSubTasks = (
  taskIds: readonly string[],
  entities: Dictionary<Task>,
): string[] => {
  const deletedIds = new Set(
    taskIds.flatMap((id) => [id, ...(entities[id]?.subTaskIds ?? [])]),
  );
  const parentIds = new Set(
    taskIds
      .map((id) => entities[id]?.parentId)
      .filter((id): id is string => !!id && !deletedIds.has(id)),
  );
  return [...parentIds].filter((parentId) =>
    (entities[parentId]?.subTaskIds ?? []).some((subId) => !deletedIds.has(subId)),
  );
};
