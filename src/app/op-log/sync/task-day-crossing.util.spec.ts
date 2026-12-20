import { ActionType, Operation, OpType } from '../core/operation.types';
import { dropOutdatedDayPlans } from './task-day-crossing.util';

const planForDay = (over: Partial<Operation> = {}): Operation => ({
  id: 'plan',
  actionType: ActionType.PLANNER_PLAN_TASK_FOR_DAY,
  opType: OpType.Update,
  entityType: 'PLANNER',
  entityId: 't1',
  payload: {},
  clientId: 'clientB',
  vectorClock: { clientB: 1 },
  timestamp: 200,
  schemaVersion: 1,
  ...over,
});

const planForToday = (over: Partial<Operation> = {}): Operation => ({
  ...planForDay(),
  id: 'today',
  actionType: ActionType.TASK_SHARED_PLAN_FOR_TODAY,
  entityType: 'TASK',
  clientId: 'clientC',
  vectorClock: { clientC: 1 },
  timestamp: 100,
  ...over,
});

const localPlans = (...ops: Operation[]): Map<string, Operation[]> =>
  new Map([['PLANNER:t1', ops]]);

const droppedIds = (remoteOps: Operation[], local = localPlans()): string[] => {
  const kept = dropOutdatedDayPlans(remoteOps, local);
  return remoteOps.filter((op) => !kept.includes(op)).map((op) => op.id);
};

describe('dropOutdatedDayPlans (#12623)', () => {
  it('drops a remote plan for today older than the local plan for another day', () => {
    expect(droppedIds([planForToday()], localPlans(planForDay()))).toEqual(['today']);
  });

  it('drops a remote plan for another day older than the local plan for today', () => {
    const local = new Map([['TASK:t1', [planForToday({ timestamp: 300 })]]]);
    expect(droppedIds([planForDay()], local)).toEqual(['plan']);
  });

  it('keeps the remote plan when it is the newer one', () => {
    const remote = planForToday({ timestamp: 300 });
    expect(droppedIds([remote], localPlans(planForDay()))).toEqual([]);
  });

  it('drops the older of two plans that arrive together, in either order', () => {
    expect(droppedIds([planForDay(), planForToday()])).toEqual(['today']);
    // Applied in this order the newer one already lands last.
    expect(droppedIds([planForToday(), planForDay()])).toEqual([]);
  });

  it('decides two plans of the same millisecond the same way on both devices', () => {
    const today = planForToday({ timestamp: 200 });
    expect(droppedIds([today], localPlans(planForDay()))).toEqual([]);
    expect(droppedIds([planForDay()], new Map([['TASK:t1', [today]]]))).toEqual(['plan']);
  });

  it('keeps a plan made with knowledge of the newer-stamped one', () => {
    const remote = planForToday({ vectorClock: { clientB: 1, clientC: 1 } });
    expect(droppedIds([remote], localPlans(planForDay()))).toEqual([]);
  });

  it('keeps ops that write more than one task or more than the day', () => {
    const several = planForToday({ entityId: undefined, entityIds: ['t1', 't2'] });
    const edit = planForToday({ actionType: ActionType.TASK_SHARED_UPDATE });
    const schedule = planForToday({
      actionType: ActionType.TASK_SHARED_SCHEDULE_WITH_TIME,
    });
    expect(droppedIds([several, edit, schedule], localPlans(planForDay()))).toEqual([]);
  });

  it('leaves two ops of one declared entity to regular conflict detection', () => {
    const remote = planForDay({
      id: 'other',
      clientId: 'clientC',
      vectorClock: { clientC: 1 },
      timestamp: 100,
    });
    expect(droppedIds([remote], localPlans(planForDay()))).toEqual([]);
  });

  it('ignores a newer plan of another task', () => {
    const remote = planForToday({ entityId: 't2' });
    expect(droppedIds([remote], localPlans(planForDay()))).toEqual([]);
  });
});
