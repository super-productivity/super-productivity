import { ActionType, Operation, OpType } from '../core/operation.types';
import { orderReplacementDeletes } from './lww-compensation-selection.util';

const makeOp = (over: Partial<Operation>): Operation => ({
  id: 'op',
  actionType: ActionType.TASK_SHARED_UPDATE,
  opType: OpType.Update,
  entityType: 'TASK',
  entityId: 'task',
  payload: {},
  clientId: 'A',
  vectorClock: { A: 1 },
  timestamp: 100,
  schemaVersion: 1,
  ...over,
});

describe('orderReplacementDeletes', () => {
  it('reorders deletes by ascending timestamp while keeping non-delete ops in place', () => {
    const delLater = makeOp({
      id: 'del-later',
      opType: OpType.Delete,
      timestamp: 300,
    });
    const updateEarlier = makeOp({
      id: 'upd-earlier',
      opType: OpType.Update,
      timestamp: 50,
    });
    const delEarlier = makeOp({
      id: 'del-earlier',
      opType: OpType.Delete,
      timestamp: 100,
    });
    const updateLatest = makeOp({
      id: 'upd-latest',
      opType: OpType.Update,
      timestamp: 500,
    });

    const input = [delLater, updateEarlier, delEarlier, updateLatest];
    const result = orderReplacementDeletes(input);

    expect(result.map((op) => op.id)).toEqual([
      'del-earlier',
      'upd-earlier',
      'del-later',
      'upd-latest',
    ]);
    // Does not mutate the input array
    expect(input.map((op) => op.id)).toEqual([
      'del-later',
      'upd-earlier',
      'del-earlier',
      'upd-latest',
    ]);
  });

  it('preserves input order for deletes with equal timestamps', () => {
    const delFirst = makeOp({
      id: 'del-1',
      opType: OpType.Delete,
      timestamp: 200,
    });
    const delSecond = makeOp({
      id: 'del-2',
      opType: OpType.Delete,
      timestamp: 200,
    });

    const result = orderReplacementDeletes([delFirst, delSecond]);

    expect(result.map((op) => op.id)).toEqual(['del-1', 'del-2']);
  });
});
