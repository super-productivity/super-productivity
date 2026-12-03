import { ActionType, OpType, type Operation } from '../core/operation.types';
import type { CheckpointPendingEdit } from '../core/checkpoint-rebase.types';
import {
  checkpointReceiptMatches,
  collectCheckpointEditRuns,
  planCheckpointEdit,
} from './checkpoint-rebase-plan';

describe('checkpoint rebase plan', () => {
  const op: Operation = {
    id: 'offline-1',
    clientId: 'offline',
    actionType: ActionType.TASK_SHARED_UPDATE,
    opType: OpType.Update,
    entityType: 'TASK',
    entityId: 'task',
    payload: { task: { id: 'task', changes: { title: 'Local', notes: 'Offline note' } } },
    vectorClock: { offline: 3 },
    timestamp: 300,
    schemaVersion: 4,
  };
  const pending: CheckpointPendingEdit = {
    op,
    checkpointBasis: {
      beforeEntity: { id: 'task', created: 1 },
      afterEntity: { id: 'task', created: 1 },
      edits: [
        { field: 'title', before: 'Original', after: 'Local' },
        { field: 'notes', before: '', after: 'Offline note' },
      ],
    },
  };

  it('replays the independent fields of the same operation before asking about its conflicting field', () => {
    const result = planCheckpointEdit(
      pending,
      { created: 1, title: 'Peer', notes: '' },
      true,
    );
    expect(result.fields).toEqual({ notes: 'Offline note' });
    expect(
      result.review.map((item) => [item.reason, item.edit?.field, item.remote]),
    ).toEqual([['field', 'title', 'Peer']]);
  });

  it('converges without prompting when both sides chose the same value', () => {
    expect(
      planCheckpointEdit(pending, { created: 1, title: 'Local', notes: '' }, true),
    ).toEqual({ fields: { notes: 'Offline note' }, review: [] });
  });

  it('distinguishes a remote deletion from an unverified origin', () => {
    expect(planCheckpointEdit(pending, null, true).review[0].reason).toBe('entity');
    expect(planCheckpointEdit(pending, null, false).review[0].reason).toBe('unverified');
    expect(planCheckpointEdit({ op }, null, true).review[0].reason).toBe('unverified');
  });

  it('preserves a possibly accepted operation until its exact receipt is found', () => {
    const ambiguous = { ...pending, checkpointSent: true as const };
    expect(
      planCheckpointEdit(ambiguous, { created: 1, title: 'Original', notes: '' }, true),
    ).toEqual({
      review: [jasmine.objectContaining({ reason: 'unverified', pending: ambiguous })],
    });
    expect(
      checkpointReceiptMatches(op, { ...op, vectorClock: { offline: 3, peer: 5 } }),
    ).toBeTrue();
    expect(checkpointReceiptMatches(op, { ...op, payload: {} })).toBeFalse();
  });

  it('never applies an offline edit across an explicit state replacement', () => {
    expect(
      planCheckpointEdit(pending, { created: 1, title: 'Original', notes: '' }, false)
        .fields,
    ).toBeUndefined();
  });

  it('does not ask about a field the user already changed back while offline', () => {
    const later: CheckpointPendingEdit = {
      op: { ...op, id: 'later' },
      checkpointBasis: {
        beforeEntity: { id: 'task', created: 1 },
        afterEntity: { id: 'task', created: 1 },
        edits: [{ field: 'title', before: 'Local', after: 'Original' }],
      },
    };
    const grouped = collectCheckpointEditRuns([pending, later], new Map());
    expect(grouped).toHaveSize(1);
    expect(
      planCheckpointEdit(grouped[0], { created: 1, title: 'Peer', notes: '' }, true),
    ).toEqual({ fields: { notes: 'Offline note' }, review: [] });
  });

  it('replays a provably new timer delta once, but parks an uncertain or overlapping delta', () => {
    const clocked = {
      ...pending,
      checkpointBasis: {
        ...pending.checkpointBasis!,
        edits: [],
        timeDelta: { day: '2026-01-02', before: 1000 },
      },
    };
    const day = '2026-01-02';
    const unchangedDay = { created: 1, timeSpentOnDay: { [day]: 1000 } };
    expect(planCheckpointEdit(clocked, unchangedDay, true).replay).toBeTrue();
    expect(
      planCheckpointEdit({ ...clocked, checkpointSent: true }, unchangedDay, true)
        .review[0].reason,
    ).toBe('unverified');
    expect(
      planCheckpointEdit(clocked, { ...unchangedDay, timeSpentOnDay: {} }, true).review[0]
        .reason,
    ).toBe('unverified');
    expect(
      collectCheckpointEditRuns(
        [{ ...clocked, checkpointSent: true }],
        new Map([[op.id, op]]),
      ),
    ).toEqual([]);
  });
});
