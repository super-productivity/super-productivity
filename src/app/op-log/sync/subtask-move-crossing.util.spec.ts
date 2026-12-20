import { Task } from '../../features/tasks/task.model';
import {
  ActionType,
  ConflictResult,
  extractActionPayload,
  Operation,
  OperationLogEntry,
  OpType,
} from '../core/operation.types';
import {
  createFinalOps,
  createRowsForSubtasksMovedIntoDeletedTask,
  findLostRows,
  findWaitingRows,
} from './subtask-move-crossing.util';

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

/** A bulk delete as uploaded: without the data of the deleted tasks. */
const bulkDelete = (over: Partial<Operation> = {}): Operation =>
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

  it('goes back past a task that is deleted as well', async () => {
    const first = moveOp({
      payload: payload({ taskId: 's1', srcTaskId: 'r1', targetTaskId: 'x1' }),
      vectorClock: { clientA: 4 },
    });
    const second = moveOp({
      payload: payload({ taskId: 's1', srcTaskId: 'x1', targetTaskId: 'q1' }),
    });
    const rows = await rowsFor(
      { nonConflicting: [deleteOp(), deleteOp({ id: 'delete2', entityId: 'x1' })] },
      { ops: [first, second], tasks: { ...TASKS, x1: { id: 'x1', subTaskIds: [] } } },
    );
    expect(extractActionPayload(rows[0].payload)['parentId']).toBe('r1');
  });

  it('ignores a later reorder inside the new parent', async () => {
    const reorder = moveOp({
      payload: payload({ taskId: 's1', srcTaskId: 'q1', targetTaskId: 'q1' }),
      vectorClock: { clientA: 6 },
      timestamp: 150,
    });
    const rows = await rowsFor(
      { nonConflicting: [deleteOp()] },
      { ops: [moveOp(), reorder] },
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
    expect(await rowsFor({ nonConflicting: [single] })).toEqual([]);
  });

  it('goes by the clock alone for a bulk delete', async () => {
    const knowing = bulkDelete({ vectorClock: { clientA: 5, clientB: 1 } });
    expect((await rowsFor({ nonConflicting: [bulkDelete()] })).length).toBe(1);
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
    // The client id decides a tie, and the delete may win it.
    expect((await rowsFor({ conflicts: conflict(200) })).length).toBe(1);
  });

  it('writes nothing for a move of another device or if the old parent cannot take it', async () => {
    const remote = { nonConflicting: [deleteOp()] };
    expect(await rowsFor(remote, { ops: [moveOp({ clientId: 'clientC' })] })).toEqual([]);
    expect(await rowsFor(remote, { tasks: { ...TASKS, r1: undefined } })).toEqual([]);
    const r1 = { ...TASKS['r1'], parentId: 'x1' };
    expect(await rowsFor(remote, { tasks: { ...TASKS, r1 } })).toEqual([]);
  });
});

describe('createFinalOps (#12633)', () => {
  const edit = (entityId: string, timestamp: number): Operation =>
    moveOp({ actionType: ActionType.TASK_SHARED_UPDATE, entityId, timestamp });

  const r1 = { id: 'r1', projectId: 'p1', subTaskIds: ['s2', 's1'] };
  const live = { ...TASKS['s1'], title: 'new', parentId: 'r1', projectId: 'p1' };
  const opsFor = (
    remoteOps: Operation[],
    tasks: Record<string, Partial<Task>> = { r1, s1: live },
  ): Promise<Operation[]> =>
    createFinalOps([moveOp()], remoteOps, async (id) => tasks[id]);

  it('writes the live subtask and then its place among its siblings', async () => {
    const [row, place] = await opsFor([]);
    expect(extractActionPayload(row.payload)).toEqual(
      jasmine.objectContaining({ title: 'new', parentId: 'r1', projectId: 'p1' }),
    );
    // Without it, a device that replays move and delete would not recreate s1.
    expect(row.payload).toEqual(
      jasmine.objectContaining({ recreatesEntityAfterDelete: true }),
    );
    expect([place.actionType, place.opType, place.entityId]).toEqual([
      ActionType.TASK_MOVE_SUB,
      OpType.Move,
      's1',
    ]);
    expect(extractActionPayload(place.payload)).toEqual({
      taskId: 's1',
      srcTaskId: 'r1',
      targetTaskId: 'r1',
      afterTaskId: 's2',
    });
    expect(place.id).not.toBe(row.id);
  });

  it('puts a subtask without earlier siblings first', async () => {
    const [, place] = await opsFor([], { r1: { ...r1, subTaskIds: ['s1'] }, s1: live });
    expect(extractActionPayload(place.payload)['afterTaskId']).toBeNull();
  });

  it('dates both like the newest edit of the subtask they contain', async () => {
    const times = async (remoteOps: Operation[]): Promise<number[]> =>
      (await opsFor(remoteOps)).map(({ timestamp }) => timestamp);
    expect(await times([edit('s1', 300), edit('s1', 250), edit('s2', 400)])).toEqual([
      300, 300,
    ]);
    // The move itself is from 100.
    expect(await times([edit('s1', 50)])).toEqual([100, 100]);
  });

  it('writes nothing for a subtask the download deleted', async () => {
    expect(await opsFor([], { r1 })).toEqual([]);
  });
});

describe('rows that wait for upload (#12633)', () => {
  const entry = (op: Operation, rejectedAt?: number): OperationLogEntry =>
    ({ op, seq: 1, rejectedAt }) as OperationLogEntry;

  it('finds the pending rows that bring a subtask back', async () => {
    const [row] = await rowsFor({ nonConflicting: [deleteOp()] });
    const { payload: rowPayload } = row as { payload: Record<string, unknown> };
    const { recreatesEntityAfterDelete, ...plainPayload } = rowPayload;
    expect(recreatesEntityAfterDelete).toBeTrue();
    const mainTask = { ...rowPayload, actionPayload: { id: 'r1', title: 'r1' } };
    const pending = [
      moveOp(),
      { ...row, id: 'plain', payload: plainPayload },
      { ...row, id: 'main', payload: mainTask },
      row,
    ];
    const getUnsynced = async (): Promise<OperationLogEntry[]> =>
      pending.map((op) => entry(op));
    expect((await findWaitingRows({ getUnsynced })).map(({ id }) => id)).toEqual([
      row.id,
    ]);
  });

  it('returns only those that lost in the meantime', async () => {
    const log: Record<string, OperationLogEntry> = {
      kept: entry(moveOp({ id: 'kept' })),
      lost: entry(moveOp({ id: 'lost' }), 300),
    };
    const getOpById = async (id: string): Promise<OperationLogEntry | undefined> =>
      log[id];
    const rows = ['kept', 'lost', 'gone'].map((id) => moveOp({ id }));
    expect((await findLostRows(rows, { getOpById })).map(({ id }) => id)).toEqual([
      'lost',
    ]);
  });
});
