import { compareVectorClocks, VectorClockComparison } from '../../core/util/vector-clock';
import type { Task } from '../../features/tasks/task.model';
import {
  ActionType,
  ConflictResult,
  extractActionPayload,
  Operation,
} from '../core/operation.types';
import type { OperationLogStoreService } from '../persistence/operation-log-store.service';
import { isTaskDeleteOp } from '../apply/bulk-archive-filter.util';
import { getOpEntityIds } from '../util/get-op-entity-ids.util';
import { markLwwDeleteRecreation } from './conflict-resolution.util';
import { createLWWUpdateOp } from './lww-update-op.util';

type GetTask = (taskId: string) => Promise<unknown>;
type Crossing = { taskId: string; parentId: string; deleteOp: Operation };
type MovePayload = { srcTaskId: string; targetTaskId: string };
type DeletePayload = { task?: Task; tasks?: Task[] };

const isConcurrent = (a: Operation, b: Operation): boolean =>
  compareVectorClocks(a.vectorClock, b.vectorClock) === VectorClockComparison.CONCURRENT;

const isBefore = (a: Operation, b: Operation): boolean =>
  compareVectorClocks(a.vectorClock, b.vectorClock) === VectorClockComparison.LESS_THAN;

/** Task deletes that will apply: no local edit of the same task is newer. */
const getEffectiveDeletes = ({
  nonConflicting,
  conflicts,
}: ConflictResult): Operation[] => [
  ...nonConflicting.filter(isTaskDeleteOp),
  ...conflicts.flatMap(({ localOps, remoteOps }) =>
    remoteOps.filter(
      (op) =>
        isTaskDeleteOp(op) && localOps.every((local) => local.timestamp < op.timestamp),
    ),
  ),
];

/** The deleted tasks and the subtasks the deleting device knew them to have. */
const getNamedTaskIds = (deleteOp: Operation): Set<string> => {
  const { task, tasks } = extractActionPayload(deleteOp.payload) as DeletePayload;
  return new Set([
    ...getOpEntityIds(deleteOp),
    ...(task?.subTaskIds ?? []),
    ...(tasks ?? []).map(({ id }) => id),
  ]);
};

/** Subtasks the delete takes along here although the deleting device named none of them. */
const findUnnamedSubtasks = async (
  deletes: readonly Operation[],
  getTask: GetTask,
): Promise<Crossing[]> => {
  const found: Crossing[] = [];
  for (const deleteOp of deletes) {
    const named = getNamedTaskIds(deleteOp);
    for (const parentId of getOpEntityIds(deleteOp)) {
      const parent = (await getTask(parentId)) as Task | undefined;
      for (const taskId of parent?.subTaskIds ?? []) {
        if (!named.has(taskId)) found.push({ taskId, parentId, deleteOp });
      }
    }
  }
  return found;
};

/**
 * Whether the delete was made without the move. A concurrent clock proves it.
 * A delete that won a conflict was written again with a clock that covers the
 * move; its task list still shows that the subtask was not there, unless the
 * other device had moved the subtask on before it deleted the task.
 */
const isDeleteUnawareOfMove = (
  deleteOp: Operation,
  move: Operation,
  remoteOps: readonly Operation[],
): boolean => {
  if (isConcurrent(move, deleteOp)) return true;
  // A bulk delete from an old release lists no subtasks, so it proves nothing.
  const { task, tasks } = extractActionPayload(deleteOp.payload) as DeletePayload;
  const taskId = getOpEntityIds(move)[0];
  return (
    (!!task || !!tasks) &&
    !remoteOps.some(
      (op) =>
        getOpEntityIds(op).includes(taskId) &&
        isBefore(move, op) &&
        isBefore(op, deleteOp),
    )
  );
};

/**
 * Finds subtasks this device moved into a task that another device deleted
 * without knowing of the move, and returns rows that put them back under the
 * task they came from. Write and apply them before the delete.
 *
 * The move declares only the subtask and the delete only the task. Conflicts
 * are found per declared entity, so the two never meet: here the delete would
 * take the subtask along, while the deleting device ignores the move and keeps
 * the subtask where it was (#12633).
 *
 * The row recreates the subtask, so it also brings it back on a device that
 * replays the move and then the delete, on releases without this fix too. Its
 * timestamp is that of the move, so a newer edit of the subtask still wins.
 *
 * shortcut: only the moving device writes the row, from its own log. A move
 * that compaction already removed is not seen.
 */
export const createRowsForSubtasksMovedIntoDeletedTask = async (
  conflictResult: ConflictResult,
  store: Pick<OperationLogStoreService, 'getOpsAfterSeq'>,
  clientId: string | null,
  getTask: GetTask,
): Promise<Operation[]> => {
  const crossings = await findUnnamedSubtasks(
    getEffectiveDeletes(conflictResult),
    getTask,
  );
  if (!clientId || crossings.length === 0) return [];

  // The whole log, not only the ops since the last snapshot: an app start saves
  // one, and the delete may arrive days after the move was uploaded.
  const ownMoves = new Map<string, Operation>();
  for (const { op } of await store.getOpsAfterSeq(0)) {
    if (op.clientId === clientId && op.actionType === ActionType.TASK_MOVE_SUB) {
      ownMoves.set(getOpEntityIds(op)[0], op);
    }
  }

  const remoteOps = [
    ...conflictResult.nonConflicting,
    ...conflictResult.conflicts.flatMap((conflict) => conflict.remoteOps),
  ];
  const rows: Operation[] = [];
  for (const { taskId, parentId, deleteOp } of crossings) {
    const move = ownMoves.get(taskId);
    if (!move) continue;
    const { srcTaskId, targetTaskId } = extractActionPayload(move.payload) as MovePayload;
    const isCrossed =
      targetTaskId === parentId && isDeleteUnawareOfMove(deleteOp, move, remoteOps);
    const task = (await getTask(taskId)) as Task | undefined;
    const source = (await getTask(srcTaskId)) as Task | undefined;
    if (!isCrossed || !task || !source || source.parentId) continue;
    rows.push(
      markLwwDeleteRecreation(
        createLWWUpdateOp(
          'TASK',
          taskId,
          { ...task, parentId: source.id, projectId: source.projectId },
          clientId,
          move.vectorClock,
          move.timestamp,
        ),
      ),
    );
  }
  return rows;
};
