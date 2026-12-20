import {
  ActionType,
  Operation,
  OperationLogEntry,
  OpType,
} from '../core/operation.types';
import { OperationLogStoreService } from '../persistence/operation-log-store.service';
import { findCrossedDayPlans, reissueCrossedDayPlans } from './task-day-crossing.util';

const TODAY = '2026-12-20';
const OTHER_DAY = '2027-01-05';

/** The plan this device (`clientB`) made in the planner. */
const planForDay = (over: Partial<Operation> = {}): Operation => ({
  id: 'plan',
  actionType: ActionType.PLANNER_PLAN_TASK_FOR_DAY,
  opType: OpType.Update,
  entityType: 'PLANNER',
  entityId: 't1',
  payload: { actionPayload: { day: OTHER_DAY }, entityChanges: [] },
  clientId: 'clientB',
  vectorClock: { clientB: 1 },
  timestamp: 200,
  schemaVersion: 1,
  ...over,
});

/** The plan for today another device added when tracking started. */
const planForToday = (over: Partial<Operation> = {}): Operation => ({
  ...planForDay(),
  id: 'today',
  actionType: ActionType.TASK_SHARED_PLAN_FOR_TODAY,
  entityType: 'TASK',
  payload: { actionPayload: { today: TODAY }, entityChanges: [] },
  clientId: 'clientC',
  vectorClock: { clientC: 1 },
  timestamp: 100,
  ...over,
});

/** An appointment another device made. */
const scheduleAt = (dueWithTime: number, over: Partial<Operation> = {}): Operation => ({
  ...planForToday(),
  id: 'appointment',
  actionType: ActionType.TASK_SHARED_SCHEDULE_WITH_TIME,
  payload: { actionPayload: { dueWithTime }, entityChanges: [] },
  ...over,
});

/** Another device took the task off its day. */
const unschedule = (over: Partial<Operation> = {}): Operation => ({
  ...planForToday(),
  id: 'cleared',
  actionType: ActionType.TASK_SHARED_UNSCHEDULE,
  payload: { actionPayload: { today: TODAY }, entityChanges: [] },
  ...over,
});

const onDay = (dueDay?: string) => async (): Promise<unknown> => ({ dueDay });

const crossedIds = async (
  remoteOps: Operation[],
  local: {
    ops?: Operation[];
    dueDay?: string;
    dueWithTime?: number;
    clientId?: string;
    entry?: Partial<OperationLogEntry>;
  } = {},
): Promise<string[]> => {
  const ops = local.ops ?? [planForDay()];
  const entries = ops.map(
    (op, seq) => ({ op, seq, ...local.entry }) as OperationLogEntry,
  );
  const clientId = local.clientId ?? 'clientB';
  const { dueDay = OTHER_DAY, dueWithTime } = local;
  const crossed = await findCrossedDayPlans(
    remoteOps,
    {
      getOpsAfterSeq: async () => entries,
      getVectorClock: async () => ({ [clientId]: ops.length }),
    },
    clientId,
    async () => ({ dueDay: dueDay || undefined, dueWithTime }),
  );
  return crossed.map(({ op }) => op.id);
};

describe('findCrossedDayPlans (#12623)', () => {
  it('finds a plan for another day crossed by an older plan for today', async () => {
    expect(await crossedIds([planForToday()])).toEqual(['plan']);
  });

  it('finds a plan for today crossed by an older plan for another day', async () => {
    const local = {
      ops: [planForToday({ timestamp: 300 })],
      dueDay: TODAY,
      clientId: 'clientC',
    };
    expect(await crossedIds([planForDay()], local)).toEqual(['today']);
  });

  it('finds a plan for a day crossed by an older appointment or a cleared plan', async () => {
    for (const older of [
      scheduleAt(5000),
      scheduleAt(5000, { actionType: ActionType.TASK_SHARED_RESCHEDULE_WITH_TIME }),
      unschedule(),
    ]) {
      expect(await crossedIds([older])).toEqual(['plan']);
    }
  });

  it('finds an appointment or a cleared plan crossed by an older plan for a day', async () => {
    const own = { clientId: 'clientC', dueDay: '' };
    const appointment = scheduleAt(5000, { timestamp: 300 });
    expect(
      await crossedIds([planForDay()], { ...own, ops: [appointment], dueWithTime: 5000 }),
    ).toEqual(['appointment']);
    const cleared = unschedule({ timestamp: 300 });
    expect(await crossedIds([planForDay()], { ...own, ops: [cleared] })).toEqual([
      'cleared',
    ]);
  });

  it('writes an appointment again with the reminder the task has now', async () => {
    const payload = {
      actionPayload: { dueWithTime: 5000, remindAt: 5000 },
      entityChanges: [],
    };
    const own = scheduleAt(5000, { payload, timestamp: 300 });
    for (const remindAt of [undefined, 4000]) {
      const [{ op }] = await findCrossedDayPlans(
        [planForDay()],
        {
          getOpsAfterSeq: async () => [{ op: own, seq: 1 } as OperationLogEntry],
          getVectorClock: async () => ({ clientC: 1 }),
        },
        'clientC',
        async () => ({ dueWithTime: 5000, remindAt }),
      );
      expect(op).toEqual({
        ...own,
        payload: { actionPayload: { dueWithTime: 5000, remindAt }, entityChanges: [] },
      });
    }
  });

  it('takes a task cleared from its time of day as planned for today', async () => {
    const payload = {
      actionPayload: { isLeaveInToday: true, today: TODAY },
      entityChanges: [],
    };
    const local = {
      ops: [unschedule({ payload, timestamp: 300 })],
      clientId: 'clientC',
    };
    expect(await crossedIds([planForDay()], { ...local, dueDay: TODAY })).toEqual([
      'cleared',
    ]);
    expect(await crossedIds([planForDay()], { ...local, dueDay: '' })).toEqual([]);
  });

  it('finds a plan for today that kept the time of the task', async () => {
    const local = {
      ops: [planForToday({ timestamp: 300 })],
      dueDay: TODAY,
      dueWithTime: 5000,
      clientId: 'clientC',
    };
    expect(await crossedIds([planForDay()], local)).toEqual(['today']);
  });

  it('leaves a newer remote plan in place, also beside an older one', async () => {
    const newer = planForToday({ id: 'newer', timestamp: 300 });
    expect(await crossedIds([newer])).toEqual([]);
    expect(await crossedIds([newer, planForToday()])).toEqual([]);
  });

  it('lets exactly one of two plans of the same millisecond win', async () => {
    const today = planForToday({ timestamp: 200 });
    expect(await crossedIds([today])).toEqual([]);
    const local = { ops: [today], dueDay: TODAY, clientId: 'clientC' };
    expect(await crossedIds([planForDay()], local)).toEqual(['today']);
  });

  it('leaves a remote plan made with knowledge of the local one', async () => {
    const aware = planForToday({ vectorClock: { clientB: 1, clientC: 1 } });
    expect(await crossedIds([aware])).toEqual([]);
  });

  it('writes the plan again only once when the older one arrives twice', async () => {
    const again = planForDay({ id: 'again', vectorClock: { clientB: 2, clientC: 1 } });
    expect(await crossedIds([planForToday()], { ops: [planForDay(), again] })).toEqual(
      [],
    );
  });

  it('leaves it to the other device to write its own plan again', async () => {
    expect(await crossedIds([planForToday()], { clientId: 'clientD' })).toEqual([]);
  });

  it('does not bring back a day the task has left since', async () => {
    expect(await crossedIds([planForToday()], { dueDay: '2027-02-06' })).toEqual([]);
  });

  it('ignores a plan that was refused', async () => {
    for (const entry of [{ rejectedAt: 1 }, { reducerRejectedAt: 1 }]) {
      expect(await crossedIds([planForToday()], { entry })).toEqual([]);
    }
  });

  it('reads the log only for a task moved without knowing every op from here', async () => {
    const getOpsAfterSeq = jasmine.createSpy().and.resolveTo([]);
    const store = { getOpsAfterSeq, getVectorClock: async () => ({ clientB: 7 }) };
    const find = (op: Operation, dueDay?: string): Promise<unknown> =>
      findCrossedDayPlans([op], store, 'clientB', onDay(dueDay));
    await find(planForToday({ actionType: ActionType.TASK_SHARED_UPDATE }), OTHER_DAY);
    await find(unschedule(), undefined);
    await find(planForToday(), TODAY);
    await find(planForToday({ vectorClock: { clientB: 7, clientC: 1 } }), OTHER_DAY);
    await findCrossedDayPlans([planForToday()], store, 'clientB', async () => undefined);
    expect(getOpsAfterSeq).not.toHaveBeenCalled();
    await find(planForToday(), OTHER_DAY);
    expect(getOpsAfterSeq).toHaveBeenCalledTimes(1);
  });

  it('ignores plans for the same day, of another task or of one entity type', async () => {
    const sameDay = planForToday({
      payload: { actionPayload: { today: OTHER_DAY }, entityChanges: [] },
    });
    const otherTask = planForToday({ entityId: 't2' });
    const sameType = planForDay({
      id: 'other',
      payload: { actionPayload: { day: TODAY }, entityChanges: [] },
      clientId: 'clientC',
      vectorClock: { clientC: 1 },
      timestamp: 100,
    });
    expect(await crossedIds([sameDay])).toEqual([]);
    expect(await crossedIds([otherTask])).toEqual([]);
    expect(await crossedIds([sameType])).toEqual([]);
  });

  it('ignores ops that plan several tasks or write more than the day', async () => {
    const several = planForToday({ entityId: undefined, entityIds: ['t1', 't2'] });
    const edit = planForToday({ actionType: ActionType.TASK_SHARED_UPDATE });
    expect(await crossedIds([several, edit])).toEqual([]);
  });
});

describe('reissueCrossedDayPlans (#12623)', () => {
  const plans = [{ dueDay: OTHER_DAY }, { dueDay: TODAY }];
  const crossed = [{ taskId: 't1', op: planForDay(), plans }];
  let store: jasmine.SpyObj<OperationLogStoreService>;

  beforeEach(() => {
    store = jasmine.createSpyObj('OperationLogStoreService', [
      'appendMixedSourceBatchSkipDuplicates',
    ]);
    store.appendMixedSourceBatchSkipDuplicates.and.callFake(async ([batch]) => ({
      written: batch.ops.map((op, seq) => ({ op, seq, source: batch.source })),
      skippedCount: 0,
    }));
  });

  it('writes the plan again as a new local op with the time of the original', async () => {
    const ops = await reissueCrossedDayPlans(crossed, store, onDay(TODAY));
    expect(ops).toEqual([{ ...planForDay(), id: jasmine.any(String) }]);
    expect(ops[0].id).not.toBe('plan');
    expect(
      store.appendMixedSourceBatchSkipDuplicates.calls.mostRecent().args[0][0].source,
    ).toBe('local');
  });

  it('writes the plan again over an older appointment or a cleared plan', async () => {
    for (const [older, task] of [
      [{ dueWithTime: 5000 }, { dueWithTime: 5000 }],
      [{}, { dueDay: undefined, dueWithTime: undefined }],
    ]) {
      const over = [{ ...crossed[0], plans: [{ dueDay: OTHER_DAY }, older] }];
      expect((await reissueCrossedDayPlans(over, store, async () => task)).length).toBe(
        1,
      );
    }
  });

  it('writes nothing when something else moved or removed the task', async () => {
    for (const getTask of [
      onDay('2027-02-06'),
      onDay(undefined),
      async (): Promise<unknown> => undefined,
    ]) {
      expect(await reissueCrossedDayPlans(crossed, store, getTask)).toEqual([]);
    }
    expect(store.appendMixedSourceBatchSkipDuplicates).not.toHaveBeenCalled();
  });
});
