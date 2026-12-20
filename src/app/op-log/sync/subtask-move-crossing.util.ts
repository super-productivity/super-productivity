import { uuidv7 } from '../../util/uuid-v7';
import { compareVectorClocks, VectorClockComparison } from '../../core/util/vector-clock';
import type { Task } from '../../features/tasks/task.model';
import {
  ActionType,
  ConflictResult,
  extractActionPayload,
  isLwwUpdatePayload,
  Operation,
  OpType,
} from '../core/operation.types';
import type { OperationLogStoreService } from '../persistence/operation-log-store.service';
import { isTaskDeleteOp } from '../apply/bulk-archive-filter.util';
import { getOpEntityIds } from '../util/get-op-entity-ids.util';
import { markLwwDeleteRecreation } from './conflict-resolution.util';
import { createLWWUpdateOp } from './lww-update-op.util';

type GetTask = (taskId: string) => Promise<unknown>;
type DeletedTask = { parentId: string; deleteOp: Operation };
type Crossing = DeletedTask & { taskId: string };
type MovePayload = { srcTaskId: string; targetTaskId: string };
type DeletePayload = { task?: Task };

const isConcurrent = (a: Operation, b: Operation): boolean =>
  compareVectorClocks(a.vectorClock, b.vectorClock) === VectorClockComparison.CONCURRENT;

const isBefore = (a: Operation, b: Operation): boolean =>
  compareVectorClocks(a.vectorClock, b.vectorClock) === VectorClockComparison.LESS_THAN;

const newest = (ops: readonly Operation[]): number =>
  Math.max(...ops.map(({ timestamp }) => timestamp));

/**
 * The tasks that remote deletes may remove here: all but those a newer local
 * edit keeps, which is decided per task, not per bulk delete. The client id
 * decides a tie; a row too many only moves the subtask back.
 */
const findDeletedTasks = (
  remoteOps: readonly Operation[],
  conflicts: ConflictResult['conflicts'],
): DeletedTask[] => {
  const kept = new Set(
    conflicts
      .filter(({ localOps, remoteOps: ops }) => newest(localOps) > newest(ops))
      .map(({ entityId }) => entityId),
  );
  return remoteOps.filter(isTaskDeleteOp).flatMap((deleteOp) =>
    getOpEntityIds(deleteOp)
      .filter((id) => !kept.has(id))
      .map((parentId) => ({ parentId, deleteOp })),
  );
};

/** The deleted tasks and the subtasks the deleting device knew them to have. */
const getNamedTaskIds = (deleteOp: Operation): Set<string> => {
  const { task } = extractActionPayload(deleteOp.payload) as DeletePayload;
  return new Set([...getOpEntityIds(deleteOp), ...(task?.subTaskIds ?? [])]);
};

/** Subtasks the delete takes along here although the deleting device named none of them. */
const findUnnamedSubtasks = async (
  deletedTasks: readonly DeletedTask[],
  getTask: GetTask,
): Promise<Crossing[]> => {
  const found: Crossing[] = [];
  for (const { parentId, deleteOp } of deletedTasks) {
    const named = getNamedTaskIds(deleteOp);
    const parent = (await getTask(parentId)) as Task | undefined;
    for (const taskId of parent?.subTaskIds ?? []) {
      if (!named.has(taskId)) found.push({ taskId, parentId, deleteOp });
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
  // A bulk delete is uploaded without its tasks, so it proves nothing.
  const { task } = extractActionPayload(deleteOp.payload) as DeletePayload;
  const taskId = getOpEntityIds(move)[0];
  return (
    !!task &&
    !remoteOps.some(
      (op) =>
        getOpEntityIds(op).includes(taskId) &&
        isBefore(move, op) &&
        isBefore(op, deleteOp),
    )
  );
};

const createRow = (
  task: Task,
  { clientId, vectorClock }: Operation,
  timestamp: number,
): Operation =>
  markLwwDeleteRecreation(
    createLWWUpdateOp('TASK', task.id, task, clientId, vectorClock, timestamp),
  );

/** This device's moves of subtasks to another parent, newest first. */
const getOwnMoves = async (
  store: Pick<OperationLogStoreService, 'getOpsAfterSeq'>,
  clientId: string,
): Promise<Operation[]> =>
  // The whole log, not only the ops since the last snapshot: an app start saves
  // one, and the delete may arrive days after the move was uploaded.
  (await store.getOpsAfterSeq(0))
    .map(({ op }) => op)
    .filter((op) => {
      if (op.clientId !== clientId || op.actionType !== ActionType.TASK_MOVE_SUB) {
        return false;
      }
      const { srcTaskId, targetTaskId } = extractActionPayload(op.payload) as MovePayload;
      // Reordering subtasks inside one task is the same action.
      return srcTaskId !== targetTaskId;
    })
    .reverse();

/**
 * Finds subtasks this device moved into a task that another device deleted
 * without knowing of the move, and returns rows that put them back under the
 * task they came from. Write and apply them before the delete, and replace them
 * with `createFinalOps` after it.
 *
 * The move declares only the subtask and the delete only the task. Conflicts
 * are found per declared entity, so the two never meet: here the delete would
 * take the subtask along, while the deleting device ignores the move and keeps
 * the subtask where it was (#12633).
 *
 * shortcut: only the moving device writes the row, from its own log. It does not
 * see a move that compaction removed, nor a bulk delete that won a conflict and
 * was written again. Covering those needs the deleting device to write the row.
 */
export const createRowsForSubtasksMovedIntoDeletedTask = async (
  { nonConflicting, conflicts }: ConflictResult,
  store: Pick<OperationLogStoreService, 'getOpsAfterSeq'>,
  clientId: string | null,
  getTask: GetTask,
): Promise<Operation[]> => {
  // A bulk delete that conflicts on several tasks is listed once per task.
  const remoteOps = [
    ...new Set([
      ...nonConflicting,
      ...conflicts.flatMap((conflict) => conflict.remoteOps),
    ]),
  ];
  const deletedTasks = findDeletedTasks(remoteOps, conflicts);
  const crossings = await findUnnamedSubtasks(deletedTasks, getTask);
  if (!clientId || crossings.length === 0) return [];

  const deletedIds = new Set(deletedTasks.map(({ parentId }) => parentId));
  const ownMoves = await getOwnMoves(store, clientId);
  const rows: Operation[] = [];
  for (const { taskId, parentId, deleteOp } of crossings) {
    const moves = ownMoves.filter((op) => getOpEntityIds(op)[0] === taskId);
    const payloads = moves.map((op) => extractActionPayload(op.payload) as MovePayload);
    if (
      payloads[0]?.targetTaskId !== parentId ||
      !isDeleteUnawareOfMove(deleteOp, moves[0], remoteOps)
    ) {
      continue;
    }
    // It may have come through another task that is deleted here too.
    const sourceId = payloads
      .map(({ srcTaskId }) => srcTaskId)
      .find((id) => !deletedIds.has(id));
    const source = sourceId && ((await getTask(sourceId)) as Task | undefined);
    const task = (await getTask(taskId)) as Task | undefined;
    // A task that became a subtask itself can't have subtasks again.
    if (!task || !source || source.parentId) continue;
    rows.push(
      createRow(
        { ...task, parentId: source.id, projectId: source.projectId },
        moves[0],
        moves[0].timestamp,
      ),
    );
  }
  return rows;
};

/** Rows that bring a subtask back and were written by an earlier download, but not uploaded. */
export const findWaitingRows = async (
  store: Pick<OperationLogStoreService, 'getUnsynced'>,
): Promise<Operation[]> =>
  (await store.getUnsynced())
    .map(({ op }) => op)
    .filter(
      ({ entityType, payload }) =>
        entityType === 'TASK' &&
        isLwwUpdatePayload(payload) &&
        payload.recreatesEntityAfterDelete === true &&
        !!(extractActionPayload(payload) as Partial<Task>).parentId,
    );

/**
 * The waiting rows that lost to an edit in this download. The device that made
 * the edit never saw the subtask go, so nothing else would tell a new device to
 * bring it back.
 */
export const findLostRows = async (
  waitingRows: readonly Operation[],
  store: Pick<OperationLogStoreService, 'getOpById'>,
): Promise<Operation[]> => {
  const entries = await Promise.all(waitingRows.map(({ id }) => store.getOpById(id)));
  return entries.flatMap((entry) => (entry?.rejectedAt ? [entry.op] : []));
};

/**
 * The ops to upload: the subtasks as the download left them. A row from before
 * it would compete with the edits in the same download. If it lost to one, it
 * would never reach the server, and a new device would not get the subtask.
 *
 * The row recreates the subtask, so it also brings it back on a device that
 * replays the move and then the delete, on releases without this fix too. It is
 * dated like the newest edit it contains, so a newer one still wins.
 *
 * The deleting device kept the subtask in its old place among its siblings; here
 * it was added last. The move after the row gives every device the same order.
 */
export const createFinalOps = async (
  rows: readonly Operation[],
  remoteOps: readonly Operation[],
  getTask: GetTask,
): Promise<Operation[]> => {
  const finalOps: Operation[] = [];
  for (const row of rows) {
    const taskId = getOpEntityIds(row)[0];
    const task = (await getTask(taskId)) as Task | undefined;
    // The download may have deleted the subtask itself.
    if (!task) continue;
    const edits = remoteOps.filter((op) => getOpEntityIds(op).includes(taskId));
    const finalRow = createRow(task, row, newest([row, ...edits]));
    finalOps.push(finalRow);

    const parent = task.parentId && ((await getTask(task.parentId)) as Task | undefined);
    if (!parent) continue;
    const afterTaskId = parent.subTaskIds[parent.subTaskIds.indexOf(taskId) - 1] ?? null;
    finalOps.push({
      ...finalRow,
      id: uuidv7(),
      actionType: ActionType.TASK_MOVE_SUB,
      opType: OpType.Move,
      payload: {
        actionPayload: {
          taskId,
          srcTaskId: parent.id,
          targetTaskId: parent.id,
          afterTaskId,
        },
        entityChanges: [],
      },
    });
  }
  return finalOps;
};
