import { BatchOperation } from '@super-productivity/plugin-api';
import { MAX_BATCH_OPERATIONS_SIZE } from '../../../op-log/core/operation-log.const';

const isRootCreate = (op: BatchOperation): boolean =>
  op.type === 'create' && !op.data.parentId;

const isMove = (op: BatchOperation): boolean =>
  op.type === 'update' && op.updates.parentId !== undefined;

const isMoveToTaskCreatedIn = (op: BatchOperation, chunk: BatchOperation[]): boolean =>
  op.type === 'update' &&
  chunk.some((other) => other.type === 'create' && other.tempId === op.updates.parentId);

const isNewChunkNeeded = (op: BatchOperation, chunk: BatchOperation[]): boolean =>
  chunk.length >= MAX_BATCH_OPERATIONS_SIZE ||
  isMoveToTaskCreatedIn(op, chunk) ||
  (op.type === 'delete' && chunk.some(isMove));

/**
 * Splits a plugin batch into the operation lists to dispatch one after the other.
 *
 * The reducer looks tasks up in the state from before its action, so two
 * combinations lose tasks inside one action: moving a task below a parent
 * created next to it, and moving a subtask out of a parent deleted next to it
 * (a delete takes the parent's old subtasks along). Splitting here instead of
 * changing the reducer keeps those tasks on released clients too, which replay
 * these ops with the old reducer.
 *
 * New parents go first, so that no part has a subtask or a move without its
 * parent. Deletes go after creates and updates so that one split covers all
 * moves. The reorder goes last because every action rebuilds the project's task
 * list.
 */
export const splitBatchOperations = (
  operations: BatchOperation[],
): BatchOperation[][] => {
  const ordered = [
    ...operations.filter(isRootCreate),
    ...operations.filter(
      (op) => (op.type === 'create' && !isRootCreate(op)) || op.type === 'update',
    ),
    ...operations.filter((op) => op.type === 'delete'),
    ...operations.filter((op) => op.type === 'reorder'),
  ];

  return ordered.reduce<BatchOperation[][]>(
    (chunks, op) => {
      const current = chunks[chunks.length - 1];
      if (isNewChunkNeeded(op, current)) {
        return [...chunks, [op]];
      }
      current.push(op);
      return chunks;
    },
    [[]],
  );
};
