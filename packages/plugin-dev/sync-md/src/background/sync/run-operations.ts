import { BatchOperation, Task } from '@super-productivity/plugin-api';

/**
 * The app ignores updates of a task created in the same batch. The plugin sends one to
 * set the subtask order of a new parent that also gets existing tasks.
 */
const hasUpdateOfNewTask = (operations: BatchOperation[], spTasks: Task[]): boolean => {
  const spIds = new Set(spTasks.map((task) => task.id));
  return operations.some((op) => op.type === 'update' && !spIds.has(op.taskId));
};

/** Replace the temp IDs of tasks created by an earlier batch. */
const resolveTempIds = (
  op: BatchOperation,
  resolve: (id: string) => string,
): BatchOperation => {
  if (op.type === 'reorder') {
    return { ...op, taskIds: op.taskIds.map(resolve) };
  }
  if (op.type !== 'update') {
    return op;
  }
  const { parentId, subTaskIds } = op.updates;
  return {
    ...op,
    taskId: resolve(op.taskId),
    updates: {
      ...op.updates,
      ...(parentId ? { parentId: resolve(parentId) } : {}),
      ...(subTaskIds ? { subTaskIds: subTaskIds.map(resolve) } : {}),
    },
  };
};

const runBatch = async (
  projectId: string,
  operations: BatchOperation[],
): Promise<Record<string, string>> => {
  const result = await PluginAPI.batchUpdateForProject({ projectId, operations });
  if (!result.success && result.errors && result.errors.length > 0) {
    const errorSummary = result.errors
      .map((e) => `Op ${e.operationIndex}: ${e.message}`)
      .slice(0, 3)
      .join('; ');
    throw new Error(`Batch operations failed: ${errorSummary}`);
  }
  return result.createdTaskIds;
};

/**
 * Apply the operations in one batch if possible, otherwise create the new tasks first.
 * Stopping in between leaves extra tasks behind but never loses one.
 */
export const runOperations = async (
  projectId: string,
  operations: BatchOperation[],
  spTasks: Task[],
): Promise<void> => {
  if (!hasUpdateOfNewTask(operations, spTasks)) {
    await runBatch(projectId, operations);
    return;
  }

  // Both batches need the order: the app falls back to its own order without one
  const createdTaskIds = await runBatch(
    projectId,
    operations.filter((op) => op.type === 'create' || op.type === 'reorder'),
  );
  await runBatch(
    projectId,
    operations
      .filter((op) => op.type !== 'create')
      .map((op) => resolveTempIds(op, (id) => createdTaskIds[id] ?? id)),
  );
};
