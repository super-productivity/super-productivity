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

const onDay = (dueDay?: string) => async (): Promise<unknown> => ({ dueDay });

const crossedIds = async (
  remoteOps: Operation[],
  local: {
    ops?: Operation[];
    dueDay?: string;
    clientId?: string;
    entry?: Partial<OperationLogEntry>;
  } = {},
): Promise<string[]> => {
  const ops = local.ops ?? [planForDay()];
  const entries = ops.map(
    (op, seq) => ({ op, seq, ...local.entry }) as OperationLogEntry,
  );
  const crossed = await findCrossedDayPlans(
    remoteOps,
    { getOpsAfterSeq: async () => entries },
    local.clientId ?? 'clientB',
    onDay(local.dueDay ?? OTHER_DAY),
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

  it('reads the log only for a task the download moves to another day', async () => {
    const getOpsAfterSeq = jasmine.createSpy().and.resolveTo([]);
    const find = (op: Operation, dueDay?: string): Promise<unknown> =>
      findCrossedDayPlans([op], { getOpsAfterSeq }, 'clientB', onDay(dueDay));
    await find(planForToday({ actionType: ActionType.TASK_SHARED_UPDATE }), OTHER_DAY);
    await find(planForToday(), undefined);
    await find(planForToday(), TODAY);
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
  const crossed = [{ taskId: 't1', op: planForDay(), days: [OTHER_DAY, TODAY] }];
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
