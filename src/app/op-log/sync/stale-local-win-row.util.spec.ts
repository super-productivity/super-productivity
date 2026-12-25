import {
  staleLocalWinRowPatches,
  tasksPlannedOnOtherCopyOnly,
} from './stale-local-win-row.util';
import {
  ActionType,
  EntityConflict,
  LwwUpdatePayload,
  Operation,
  OpType,
} from '../core/operation.types';

describe('staleLocalWinRowPatches', () => {
  const snapshot = {
    id: 't1',
    title: 'Write report',
    isDone: false,
    projectId: 'INBOX_PROJECT',
    timeSpent: 1000,
    modified: 1,
  };
  const row = (payload: Partial<LwwUpdatePayload> = {}): Operation => ({
    id: 'row-1',
    actionType: '[TASK] LWW Update' as ActionType,
    opType: OpType.Update,
    entityType: 'TASK',
    entityId: 't1',
    payload: {
      actionPayload: snapshot,
      entityChanges: [],
      lwwUpdateMode: 'replace',
      ...payload,
    },
    clientId: 'client-c',
    vectorClock: { clientA: 3, clientC: 2 },
    timestamp: 300,
    schemaVersion: 4,
  });
  const doneOp: Operation = {
    id: 'done-1',
    actionType: ActionType.TASK_SHARED_UPDATE,
    opType: OpType.Update,
    entityType: 'TASK',
    entityId: 't1',
    payload: { actionPayload: { task: { id: 't1', changes: { isDone: true } } } },
    clientId: 'client-a',
    vectorClock: { clientA: 1 },
    timestamp: 100,
    schemaVersion: 4,
  };
  const otherTaskOp: Operation = { ...doneOp, id: 'other-1', entityId: 't2' };
  otherTaskOp.payload = {
    actionPayload: { task: { id: 't2', changes: { isDone: true } } },
  };
  const stateOf = (state: unknown) => async (): Promise<unknown> => state;

  it('returns the post-apply values a whole snapshot would revert', async () => {
    const live = { ...snapshot, isDone: true, doneOn: 200, timeSpent: 3000, modified: 9 };

    const result = await staleLocalWinRowPatches([row()], [doneOp], stateOf(live));

    // Time and noise stay out; the missing-before `doneOn` is carried too.
    expect(result).toEqual([
      { row: row(), touchingOps: [doneOp], fields: { isDone: true, doneOn: 200 } },
    ]);
  });

  it('returns nothing when no applied op touches the row entity', async () => {
    const live = { ...snapshot, isDone: true };

    const result = await staleLocalWinRowPatches([row()], [otherTaskOp], stateOf(live));

    expect(result).toEqual([]);
  });

  it('returns nothing when the row already carries the post-apply state', async () => {
    const result = await staleLocalWinRowPatches(
      [row()],
      [doneOp],
      stateOf({ ...snapshot, timeSpent: 3000 }),
    );

    expect(result).toEqual([]);
  });

  it('compares only the fields and clears a patch row writes', async () => {
    const patchRow = row({
      actionPayload: { id: 't1', title: 'Write report' },
      lwwUpdateMode: 'patch',
      clearedFields: ['notes'],
    });
    const live = { ...snapshot, isDone: true, notes: 'added remotely' };

    const result = await staleLocalWinRowPatches([patchRow], [doneOp], stateOf(live));

    expect(result.map((patch) => patch.fields)).toEqual([{ notes: 'added remotely' }]);
  });

  it('ignores an op that only names the task in its payload', async () => {
    const childOp: Operation = {
      ...otherTaskOp,
      payload: { actionPayload: { task: { id: 't2', changes: { parentId: 't1' } } } },
    };

    const result = await staleLocalWinRowPatches(
      [row()],
      [childOp],
      stateOf({ ...snapshot, isDone: true }),
    );

    expect(result).toEqual([]);
  });

  it('leaves rows of other entity types alone', async () => {
    const noteRow: Operation = { ...row(), entityType: 'NOTE' };
    const noteOp: Operation = { ...doneOp, entityType: 'NOTE' };

    const result = await staleLocalWinRowPatches(
      [noteRow],
      [noteOp],
      stateOf({ ...snapshot, isDone: true }),
    );

    expect(result).toEqual([]);
  });

  it('counts only the ops applied after a row that was itself applied', async () => {
    const live = { ...snapshot, isDone: true };
    const fieldsAfter = async (appliedOps: Operation[]): Promise<unknown[]> =>
      (await staleLocalWinRowPatches([row()], appliedOps, stateOf(live))).map(
        ({ touchingOps, fields }) => ({ touchingOps, fields }),
      );

    expect(await fieldsAfter([otherTaskOp, row(), doneOp])).toEqual([
      { touchingOps: [doneOp], fields: { isDone: true } },
    ]);
    // Applied before the row, so the row's own values are what the others get.
    expect(await fieldsAfter([doneOp, row(), otherTaskOp])).toEqual([]);
  });

  it('skips an applied row that recreates the task', async () => {
    const recreation = row({ recreatesEntityAfterDelete: true });

    const result = await staleLocalWinRowPatches(
      [recreation],
      [recreation, doneOp],
      stateOf({ ...snapshot, isDone: true }),
    );

    expect(result).toEqual([]);
  });

  it('skips a row whose entity is gone after the apply', async () => {
    const result = await staleLocalWinRowPatches([row()], [doneOp], stateOf(undefined));

    expect(result).toEqual([]);
  });

  describe('a repeat copy that only the other device planned (#12926)', () => {
    const planOp: Operation = {
      ...doneOp,
      id: 'plan-1',
      actionType: ActionType.PLANNER_PLAN_TASK_FOR_DAY,
      entityType: 'PLANNER',
      payload: { actionPayload: { task: { id: 't1' }, day: '2030-01-02' } },
    };
    const create = (id: string): Operation => ({
      ...doneOp,
      id,
      actionType: ActionType.TASK_SHARED_ADD,
      opType: OpType.Create,
      payload: { actionPayload: { task: { id: 't1' } } },
    });
    const conflict = (
      localOps: Operation[],
      remoteOps: Operation[],
      entityType: EntityConflict['entityType'] = 'TASK',
    ): { conflict: EntityConflict; winner: 'local' } => ({
      conflict: { entityType, entityId: 't1', localOps, remoteOps },
      winner: 'local',
    });
    const live = { ...snapshot, dueDay: '2030-01-02', isDone: true };

    it('re-sends the schedule only', async () => {
      const args = [[row()], [planOp], stateOf(live)] as const;

      expect(
        await staleLocalWinRowPatches(
          [...args[0]],
          [...args[1]],
          args[2],
          new Set(['t1']),
        ),
      ).toEqual([
        { row: row(), touchingOps: [planOp], fields: { dueDay: '2030-01-02' } },
      ]);
      expect(await staleLocalWinRowPatches([...args[0]], [...args[1]], args[2])).toEqual(
        [],
      );
    });

    it('applies when this device only created or finished its copy', () => {
      const finished: Operation = {
        ...doneOp,
        payload: {
          actionPayload: { task: { id: 't1', changes: { isDone: true } } },
          entityChanges: [],
        },
      };
      for (const localOps of [[create('b')], [create('b'), finished]]) {
        expect(tasksPlannedOnOtherCopyOnly([conflict(localOps, [create('a')])])).toEqual(
          new Set(['t1']),
        );
      }
    });

    it('does not apply when this device planned its copy too, or only one created it', () => {
      const appointment: Operation = {
        ...doneOp,
        actionType: ActionType.TASK_SHARED_SCHEDULE_WITH_TIME,
        payload: { actionPayload: { task: { id: 't1' }, dueWithTime: 5 } },
      };
      const both = conflict([create('b')], [create('a')]);

      for (const resolutions of [
        [conflict([create('b'), appointment], [create('a')])],
        [both, conflict([planOp], [planOp], 'PLANNER')],
        [conflict([doneOp], [create('a')])],
        [conflict([create('b')], [doneOp])],
      ]) {
        expect(tasksPlannedOnOtherCopyOnly(resolutions).size).toBe(0);
      }
    });
  });
});
