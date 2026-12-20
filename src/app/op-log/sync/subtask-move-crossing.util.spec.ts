import { Task } from '../../features/tasks/task.model';
import {
  ActionType,
  ConflictResult,
  extractActionPayload,
  Operation,
  OperationLogEntry,
  OpType,
} from '../core/operation.types';
import { createRowsForSubtasksMovedIntoDeletedTask } from './subtask-move-crossing.util';

const payload = (actionPayload: Record<string, unknown>): Operation['payload'] => ({
  actionPayload,
  entityChanges: [],
});

/** This device (`clientA`) moved s1 from r1 into q1. */
const moveOp = (over: Partial<Operation> = {}): Operation => ({
  id: 'move',
  actionType: ActionType.TASK_MOVE_SUB,
  opType: OpType.Move,
  entityType: 'TASK',
  entityId: 's1',
  payload: payload({ taskId: 's1', srcTaskId: 'r1', targetTaskId: 'q1' }),
  clientId: 'clientA',
  vectorClock: { clientA: 5 },
  timestamp: 100,
  schemaVersion: 1,
  ...over,
});

/** Another device deleted q1, which had only y1 there. */
const deleteOp = (over: Partial<Operation> = {}): Operation => ({
  ...moveOp(),
  id: 'delete',
  actionType: ActionType.TASK_SHARED_DELETE,
  opType: OpType.Delete,
  entityId: 'q1',
  payload: payload({ task: { id: 'q1', subTaskIds: ['y1'] } }),
  clientId: 'clientB',
  vectorClock: { clientB: 1 },
  timestamp: 200,
  ...over,
});

const oldBulkDelete = (over: Partial<Operation> = {}): Operation =>
  deleteOp({
    actionType: ActionType.TASK_SHARED_DELETE_MULTIPLE,
    entityIds: ['q1'],
    payload: payload({ taskIds: ['q1'] }),
    ...over,
  });

const TASKS: Record<string, Partial<Task>> = {
  r1: { id: 'r1', projectId: 'p1', subTaskIds: [] },
  q1: { id: 'q1', projectId: 'p2', subTaskIds: ['y1', 's1'] },
  y1: { id: 'y1', projectId: 'p2', parentId: 'q1', subTaskIds: [] },
  s1: { id: 's1', title: 'live', projectId: 'p2', parentId: 'q1', subTaskIds: [] },
};

const rowsFor = (
  remote: Partial<ConflictResult>,
  local: { ops?: Operation[]; tasks?: Record<string, Partial<Task> | undefined> } = {},
): Promise<Operation[]> => {
  const entries = (local.ops ?? [moveOp()]).map(
    (op, seq) => ({ op, seq }) as OperationLogEntry,
  );
  return createRowsForSubtasksMovedIntoDeletedTask(
    { nonConflicting: [], conflicts: [], ...remote },
    { getOpsAfterSeq: async () => entries },
    'clientA',
    async (id) => (local.tasks ?? TASKS)[id],
  );
};

describe('createRowsForSubtasksMovedIntoDeletedTask (#12633)', () => {
  it('puts the subtask back under the task it came from, in that project', async () => {
    const rows = await rowsFor({ nonConflicting: [deleteOp()] });

    expect(rows.map((row) => [row.entityId, row.timestamp])).toEqual([['s1', 100]]);
    expect(extractActionPayload(rows[0].payload)).toEqual(
      jasmine.objectContaining({ title: 'live', parentId: 'r1', projectId: 'p1' }),
    );
    // Without it, a device that replays move and delete would not recreate s1.
    expect(rows[0].payload).toEqual(
      jasmine.objectContaining({ recreatesEntityAfterDelete: true }),
    );
  });

  it('goes by the newest of several own moves', async () => {
    const earlier = moveOp({
      payload: payload({ taskId: 's1', srcTaskId: 'r0', targetTaskId: 'r1' }),
      vectorClock: { clientA: 4 },
    });
    const rows = await rowsFor(
      { nonConflicting: [deleteOp()] },
      { ops: [earlier, moveOp()], tasks: { ...TASKS, r0: { id: 'r0', subTaskIds: [] } } },
    );
    expect(extractActionPayload(rows[0].payload)['parentId']).toBe('r1');
  });

  it('sees a delete that was written again with a clock covering the move', async () => {
    const rewritten = deleteOp({ vectorClock: { clientA: 6, clientB: 2 } });
    expect((await rowsFor({ nonConflicting: [rewritten] })).length).toBe(1);
  });

  it('leaves a subtask alone that the other device moved on before the delete', async () => {
    const movedOn = moveOp({
      payload: payload({ taskId: 's1', srcTaskId: 'q1', targetTaskId: 'r2' }),
      clientId: 'clientB',
      vectorClock: { clientA: 5, clientB: 1 },
    });
    const later = deleteOp({ vectorClock: { clientA: 5, clientB: 2 } });
    expect(await rowsFor({ nonConflicting: [movedOn, later] })).toEqual([]);
  });

  it('lets a delete take the subtask that was made with it in the task', async () => {
    const single = deleteOp({
      payload: payload({ task: { id: 'q1', subTaskIds: ['y1', 's1'] } }),
    });
    const bulk = oldBulkDelete({
      payload: payload({ taskIds: ['q1'], tasks: [{ id: 'q1' }, { id: 's1' }] }),
    });
    expect(await rowsFor({ nonConflicting: [single] })).toEqual([]);
    expect(await rowsFor({ nonConflicting: [bulk] })).toEqual([]);
  });

  it('goes by the clock alone for a bulk delete without task data', async () => {
    const knowing = oldBulkDelete({ vectorClock: { clientA: 5, clientB: 1 } });
    expect((await rowsFor({ nonConflicting: [oldBulkDelete()] })).length).toBe(1);
    expect(await rowsFor({ nonConflicting: [knowing] })).toEqual([]);
  });

  it('writes nothing if a newer local edit keeps the deleted task', async () => {
    const conflict = (timestamp: number): ConflictResult['conflicts'] => [
      {
        entityType: 'TASK',
        entityId: 'q1',
        localOps: [moveOp({ id: 'edit', entityId: 'q1', timestamp })],
        remoteOps: [deleteOp()],
      },
    ];
    expect(await rowsFor({ conflicts: conflict(300) })).toEqual([]);
    expect((await rowsFor({ conflicts: conflict(150) })).length).toBe(1);
  });

  it('writes nothing for a move of another device or if the old parent is gone', async () => {
    const remote = { nonConflicting: [deleteOp()] };
    expect(await rowsFor(remote, { ops: [moveOp({ clientId: 'clientC' })] })).toEqual([]);
    expect(await rowsFor(remote, { tasks: { ...TASKS, r1: undefined } })).toEqual([]);
  });
});
