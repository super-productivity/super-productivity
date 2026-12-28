import { BatchOperation, Task } from '@super-productivity/plugin-api';

/**
 * The app applies a batch against the state from before it. So in a single batch, a new
 * parent can't list tasks moved below it.
 */
const needsSteps = (operations: BatchOperation[], spTasks: Task[]): boolean => {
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
 * Apply the operations in one batch if possible, otherwise create, then move. There are
 * no deletions among them, see `planDeletions`.
 */
export const runOperations = async (
  projectId: string,
  operations: BatchOperation[],
  spTasks: Task[],
): Promise<void> => {
  if (!needsSteps(operations, spTasks)) {
    await runBatch(projectId, operations);
    return;
  }

  // Every batch needs the order: the app falls back to its own order without one
  const reorder = operations.filter((op) => op.type === 'reorder');
  let createdTaskIds: Record<string, string> = {};
  for (const type of ['create', 'update']) {
    const step = operations.filter((op) => op.type === type);
    if (step.length > 0) {
      const resolved = [...step, ...reorder].map((op) =>
        resolveTempIds(op, (id) => createdTaskIds[id] ?? id),
      );
      createdTaskIds = { ...createdTaskIds, ...(await runBatch(projectId, resolved)) };
    }
  }
};
