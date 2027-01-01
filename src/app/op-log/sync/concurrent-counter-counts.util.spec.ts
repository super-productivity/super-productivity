import { ActionType, EntityConflict, Operation, OpType } from '../core/operation.types';
import { createLWWUpdateOp } from './lww-update-op.util';
import { mergeConcurrentCounts } from './concurrent-counter-counts.util';

describe('mergeConcurrentCounts (#12925)', () => {
  const ID = 'habit';
  const D1 = '2026-01-05';
  const D2 = '2026-01-06';
  let seq = 0;

  const op = (
    clientId: string,
    actionType: ActionType,
    actionPayload: Record<string, unknown>,
  ): Operation => ({
    id: `op-${++seq}`,
    actionType,
    opType: OpType.Update,
    entityType: 'SIMPLE_COUNTER',
    entityId: ID,
    payload: { actionPayload: { id: ID, ...actionPayload }, entityChanges: [] },
    clientId,
    vectorClock: { [clientId]: seq },
    timestamp: seq,
    schemaVersion: 1,
  });
  const count = (clientId: string, newVal: number, increaseBy = 1, day = D1): Operation =>
    op(clientId, ActionType.COUNTER_SET_TODAY, { newVal, increaseBy, today: day });
  const setValue = (clientId: string, newVal: number): Operation =>
    op(clientId, ActionType.COUNTER_SET_FOR_DATE, { newVal, date: D1 });
  const row = (
    values: Record<string, unknown>,
    mode: 'patch' | 'replace' = 'patch',
  ): Operation =>
    createLWWUpdateOp('SIMPLE_COUNTER', ID, values, 'C', { C: ++seq }, seq, mode);
  const conflict = (localOps: Operation[], remoteOps: Operation[]): EntityConflict => ({
    entityType: 'SIMPLE_COUNTER',
    entityId: ID,
    localOps,
    remoteOps,
  });
  const days = (d1: number, d2?: number): Record<string, number> => ({
    [D1]: d1,
    ...(d2 === undefined ? {} : { [D2]: d2 }),
  });

  it('adds both sides to the count they started from, on either device', () => {
    const a = [count('A', 5), count('A', 6)];
    const b = [count('B', 5)];

    expect(mergeConcurrentCounts(conflict(a, b), days(6))).toEqual(days(7));
    expect(mergeConcurrentCounts(conflict(b, a), days(5))).toEqual(days(7));
  });

  it('adds up identical counts', () => {
    const sides = conflict([count('A', 1)], [count('B', 1)]);

    expect(mergeConcurrentCounts(sides, days(1))).toEqual(days(2));
  });

  it('keeps counts of different days', () => {
    const sides = conflict([count('A', 3, 1, D2)], [count('B', 2)]);

    expect(mergeConcurrentCounts(sides, days(1, 3))).toEqual(days(2, 3));
  });

  it('adds up a count that was taken back and never goes below zero', () => {
    const minusA = count('A', 1, -1);
    const minusB = count('B', 1, -1);

    expect(mergeConcurrentCounts(conflict([minusA], [minusB]), days(1))).toEqual(days(0));
    expect(
      mergeConcurrentCounts(conflict([count('A', 0, -1)], [count('B', 0, -1)]), days(0)),
    ).toEqual(days(0));
  });

  it("adds to a third device's merge, which has every count but this one", () => {
    const sides = conflict(
      [count('A', 1)],
      [count('B', 1), row({ countOnDay: days(2) })],
    );

    expect(mergeConcurrentCounts(sides, days(1))).toEqual(days(3));
  });

  it('leaves out a pending count that the remote side has seen', () => {
    const [a1, a2] = [count('A', 1), count('A', 2)];
    const merge = {
      ...row({ countOnDay: days(2) }),
      vectorClock: { ...a1.vectorClock, B: 1000 },
    };

    expect(mergeConcurrentCounts(conflict([a1, a2], [merge]), days(2))).toEqual(days(3));
  });

  it('ignores a row without counts, which dropped none', () => {
    const renamed = row({ title: 'New' });
    const merge = row({ countOnDay: days(2) });

    for (const [remoteOps, expected] of [
      [[renamed], 1],
      [[count('B', 1), renamed], 2],
      [[merge, renamed], 3],
      [[renamed, merge], 3],
    ] as const) {
      expect(
        mergeConcurrentCounts(conflict([count('A', 1)], [...remoteOps]), days(1)),
      ).toEqual(days(expected));
    }
  });

  it('stays total on a malformed row', () => {
    const malformed = row({ title: 'New' });
    (malformed.payload as unknown as Record<string, unknown>)['clearedFields'] = 5;

    expect(
      mergeConcurrentCounts(conflict([count('A', 1)], [malformed]), days(1)),
    ).toEqual(days(1));
  });

  it('leaves everything else to last-write-wins', () => {
    const rename = op('B', ActionType.COUNTER_UPDATE, {
      simpleCounter: { id: ID, changes: { title: 'New' } },
    });
    const seen = { ...count('B', 2), vectorClock: { A: 1000, B: 1 } };

    for (const [localOps, remoteOps] of [
      [[count('A', 1)], [setValue('B', 4)]],
      [[setValue('A', 4)], [count('B', 1)]],
      [[count('A', 1), setValue('A', 4)], [count('B', 1)]],
      [[count('A', 1)], [rename]],
      // These rows resolved something else and may have dropped counts already.
      [[count('A', 1)], [row({ id: ID, title: 'New', countOnDay: days(9) })]],
      [[count('A', 1)], [row({ countOnDay: days(9) }, 'replace')]],
      // The remote side has seen the local count, so its total includes it.
      [[count('A', 1)], [seen]],
    ]) {
      expect(
        mergeConcurrentCounts(conflict(localOps, remoteOps), days(1)),
      ).toBeUndefined();
    }
  });
});
