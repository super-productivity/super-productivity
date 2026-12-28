import { EMPTY_SIMPLE_COUNTER } from '../../features/simple-counter/simple-counter.const';
import { SimpleCounter } from '../../features/simple-counter/simple-counter.model';
import { ActionType, EntityConflict, Operation, OpType } from '../core/operation.types';
import { createLWWUpdateOp } from './lww-update-op.util';
import { mergeDuplicateCounterCreate } from './duplicate-counter-create.util';

describe('mergeDuplicateCounterCreate', () => {
  const ID = 'daily-commits';
  let seq = 0;

  const op = (
    actionType: ActionType,
    opType: OpType,
    actionPayload: Record<string, unknown>,
    extra: Partial<Operation> = {},
  ): Operation => ({
    id: `op-${seq++}`,
    actionType,
    opType,
    entityType: 'SIMPLE_COUNTER',
    entityId: ID,
    payload: { actionPayload, entityChanges: [] },
    clientId: 'client',
    vectorClock: { client: seq },
    timestamp: seq,
    schemaVersion: 1,
    ...extra,
  });
  const counter = (
    countOnDay: Record<string, number>,
    changes: Partial<SimpleCounter> = {},
  ): SimpleCounter => ({
    ...EMPTY_SIMPLE_COUNTER,
    id: ID,
    title: ID,
    isEnabled: true,
    countOnDay,
    ...changes,
  });
  const create = (simpleCounter: SimpleCounter): Operation =>
    op(ActionType.COUNTER_ADD, OpType.Create, { simpleCounter });
  const setDay = (date: string, newVal: number): Operation =>
    op(ActionType.COUNTER_SET_FOR_DATE, OpType.Update, { id: ID, date, newVal });
  const rename = (title: string): Operation =>
    op(ActionType.COUNTER_UPDATE, OpType.Update, {
      simpleCounter: { id: ID, changes: { title } },
    });
  const conflict = (localOps: Operation[], remoteOps: Operation[]): EntityConflict => ({
    entityType: 'SIMPLE_COUNTER',
    entityId: ID,
    localOps,
    remoteOps,
  });
  const merge = (
    c: EntityConflict,
    local: SimpleCounter,
    winner: 'local' | 'remote',
  ): Record<string, unknown> | undefined =>
    mergeDuplicateCounterCreate(c, local as unknown as Record<string, unknown>, winner);

  const D1 = '2026-01-05';
  const D2 = '2026-01-06';
  const D3 = '2026-01-07';
  const days = (d1: number, d2: number, d3?: number): Record<string, number> => ({
    [D1]: d1,
    [D2]: d2,
    ...(d3 === undefined ? {} : { [D3]: d3 }),
  });

  it('keeps every day of both sides, with the higher count of a shared day', () => {
    const sides = conflict(
      [create(counter({ [D2]: 2 })), setDay(D3, 3)],
      [create(counter({ [D1]: 4 })), setDay(D2, 7)],
    );
    const local = counter({ [D2]: 2, [D3]: 3 });

    expect(merge(sides, local, 'local')?.['countOnDay']).toEqual(days(4, 7, 3));
    expect(merge(sides, local, 'remote')?.['countOnDay']).toEqual(days(4, 7, 3));
  });

  it('gives both devices the same counter', () => {
    const opsA = [create(counter({ [D1]: 4 })), rename('Commits')];
    const opsB = [create(counter({ [D1]: 1 })), setDay(D2, 2)];

    const onA = merge(
      conflict(opsA, opsB),
      counter({ [D1]: 4 }, { title: 'Commits' }),
      'local',
    );
    const onB = merge(conflict(opsB, opsA), counter(days(1, 2)), 'remote');

    expect(onA).toEqual(onB);
    expect(onA).toEqual({ ...counter(days(4, 2), { title: 'Commits' }) });
  });

  it('reads the merge another device already sent', () => {
    const row = createLWWUpdateOp(
      'SIMPLE_COUNTER',
      ID,
      counter(days(4, 7)),
      'other',
      { other: 9 },
      9,
      'patch',
    );
    const local = counter({ [D3]: 3 });
    const sides = conflict([create(local)], [create(counter({ [D1]: 1 })), row]);

    expect(merge(sides, local, 'remote')?.['countOnDay']).toEqual(days(4, 7, 3));
  });

  it('leaves every other conflict to whole-entity LWW', () => {
    const local = counter({ [D1]: 1 });
    const remote = create(counter({ [D1]: 4 }));
    const remove = op(ActionType.COUNTER_DELETE, OpType.Delete, { id: ID });

    expect(merge(conflict([setDay(D1, 1)], [remote]), local, 'local')).toBeUndefined();
    expect(
      merge(conflict([create(local)], [setDay(D1, 1)]), local, 'local'),
    ).toBeUndefined();
    expect(
      merge(conflict([create(local)], [remote, remove]), local, 'remote'),
    ).toBeUndefined();
    expect(
      merge(
        { ...conflict([create(local)], [remote]), entityType: 'TASK' },
        local,
        'local',
      ),
    ).toBeUndefined();
  });
});
