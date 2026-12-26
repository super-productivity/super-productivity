import type { Task } from '../../features/tasks/task.model';
import { uuidv7 } from '../../util/uuid-v7';
import type { Operation, VectorClock } from '../core/operation.types';
import { CURRENT_SCHEMA_VERSION } from '../persistence/schema-migration.service';

/**
 * Re-creates a `restoreTask` that can't upload as it is, projected from live
 * state (the task and its current subtasks), so remote edits applied since
 * the restore ride along. An LWW Update would recreate the task on receivers
 * without the archive cleanup only the semantic restore triggers, leaving a
 * stale archived copy next to the active task (#10196).
 */
export const createLiveRestoreOp = async (
  sourceOp: Operation,
  liveTask: Task,
  getTask: (taskId: string) => Promise<unknown>,
  vectorClock: VectorClock,
  clientId: string,
): Promise<Operation> => {
  const subTasks: Task[] = [];
  for (const subTaskId of liveTask.subTaskIds ?? []) {
    const subTask = await getTask(subTaskId);
    if (subTask) subTasks.push(subTask as Task);
  }
  return {
    id: uuidv7(),
    actionType: sourceOp.actionType,
    opType: sourceOp.opType,
    entityType: sourceOp.entityType,
    entityId: sourceOp.entityId,
    entityIds: sourceOp.entityIds,
    // Scheduling is already materialized in liveTask. Replaying the original
    // restoreToToday would undo later Planner moves, whose PLANNER ops do not
    // share this restore's TASK conflict group.
    payload: { actionPayload: { task: liveTask, subTasks }, entityChanges: [] },
    clientId,
    vectorClock,
    timestamp: sourceOp.timestamp,
    schemaVersion: CURRENT_SCHEMA_VERSION,
  };
};
