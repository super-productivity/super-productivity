import { DEFAULT_TASK } from '../../features/tasks/task.model';
import {
  ActionType,
  EntityConflict,
  Operation,
  OperationLogEntry,
  OpType,
} from '../core/operation.types';
import { timeDeltasSurvivingLww } from './conflict-field-patch.util';
import { selectTaskReplacementCompensations } from './lww-compensation-selection.util';
import {
  acceptedTimelessSnapshotCoveringLoser,
  isTimePreservingTaskSnapshot,
  preserveTaskSnapshotTimes,
  reclassifyTaskConflicts,
  supersededTaskSnapshotIds,
  timePreservingTaskIds,
} from './time-preserving-task-snapshot.util';

const op = (over: Partial<Operation> = {}): Operation => ({
  id: 'local',
  actionType: ActionType.TIME_TRACKING_SYNC_TIME_SPENT,
  opType: OpType.Update,
  entityType: 'TASK',
  entityId: 'task',
  payload: { taskId: 'task', date: '2026-10-04', duration: 3000 },
  clientId: 'A',
  vectorClock: { A: 2 },
  timestamp: 20,
  schemaVersion: 1,
  ...over,
});
const plan = op({
  id: 'plan',
  actionType: ActionType.TASK_SHARED_PLAN_FOR_TODAY,
  payload: { taskIds: ['task'], today: '2026-10-04' },
});
const conflict: EntityConflict = {
  entityType: 'TASK',
  entityId: 'task',
  localOps: [plan, op()],
  remoteOps: [op({ ...plan, id: 'remote-plan', clientId: 'B', vectorClock: { B: 2 } })],
};
const snapshot = op({
  id: 'snapshot',
  actionType: '[TASK] LWW Update' as ActionType,
  payload: {
    entityChanges: [],
    actionPayload: { ...DEFAULT_TASK, id: 'task', projectId: '', timeSpent: 3000 },
    lwwUpdateMode: 'replace',
  },
});
const resolution = { conflict, localWinOp: snapshot, winner: 'local' as const };

describe('source task snapshots preserve additive time', () => {
  it('changes only the existing winner payload, retaining identity, stamp and position', () => {
    const [actual] = preserveTaskSnapshotTimes([resolution], []);
    expect(actual.conflict).toBe(conflict);
    expect(actual.winner).toBe('local');
    expect({ ...actual.localWinOp, payload: snapshot.payload }).toEqual(snapshot);
    expect(actual.localWinOp.payload).toEqual({
      entityChanges: [],
      actionPayload: jasmine.objectContaining({ id: 'task', title: '', projectId: '' }),
      lwwUpdateMode: 'patch',
      clearedFields: jasmine.arrayContaining(['notes', 'dueWithTime', 'remindAt']),
    });
    const payload = actual.localWinOp.payload as { actionPayload: object };
    expect('timeSpent' in payload.actionPayload).toBeFalse();
    expect('timeSpentOnDay' in payload.actionPayload).toBeFalse();
    expect(isTimePreservingTaskSnapshot(actual.localWinOp)).toBeTrue();
  });

  // v19.2.0 builds snapshots before `wontDoOn` existed, so it isn't in their clears.
  it('still recognises a snapshot whose clears predate wontDoOn', () => {
    const [actual] = preserveTaskSnapshotTimes([resolution], []);
    const payload = actual.localWinOp.payload as { clearedFields: string[] };
    const released = {
      ...actual.localWinOp,
      payload: {
        ...payload,
        clearedFields: payload.clearedFields.filter((field) => field !== 'wontDoOn'),
      },
    };
    expect(payload.clearedFields).toContain('wontDoOn');
    expect(isTimePreservingTaskSnapshot(released)).toBeTrue();
  });

  it('retains per-operation winners instead of choosing an aggregate winner', () => {
    const remote = { ...resolution, winner: 'remote' as const, localWinOp: undefined };
    const actual = preserveTaskSnapshotTimes([resolution, remote], []);
    expect(actual.map(({ winner }) => winner)).toEqual(['local', 'remote']);
    expect(actual[1]).toBe(remote);
  });

  for (const blocker of [
    op({ opType: OpType.Delete }),
    op({ entityIds: ['task', 'sibling'] }),
    op({ actionType: ActionType.TASK_REMOVE_TIME_SPENT }),
    snapshot,
    op({
      actionType: ActionType.TASK_SHARED_UPDATE,
      payload: { task: { id: 'task', changes: { timeSpentOnDay: {} } } },
    }),
    op({
      actionType: '[TASK] LWW Update' as ActionType,
      payload: {
        entityChanges: [],
        actionPayload: { id: 'task' },
        lwwUpdateMode: 'patch',
        clearedFields: ['timeSpent'],
      },
    }),
  ]) {
    it(`refuses a sibling conflict or incoming ${blocker.actionType}/${blocker.opType} time boundary`, () => {
      const sibling = { ...conflict, remoteOps: [blocker] };
      expect(timePreservingTaskIds([conflict, sibling]).size).toBe(0);
      expect(preserveTaskSnapshotTimes([resolution], [blocker])[0]).toBe(resolution);
      expect(timeDeltasSurvivingLww([resolution], 'task', [blocker])).toEqual([]);
    });
  }

  it('refuses a recreation row, even when its keys contain no time', () => {
    const recreation = op({
      actionType: '[TASK] LWW Update' as ActionType,
      payload: {
        entityChanges: [],
        actionPayload: { id: 'task' },
        lwwUpdateMode: 'patch',
        recreatesEntityAfterDelete: true,
      },
    });
    expect(timePreservingTaskIds([{ ...conflict, remoteOps: [recreation] }]).size).toBe(
      0,
    );
  });

  it('preserves the local delta beside an incoming non-time source snapshot', () => {
    const [source] = preserveTaskSnapshotTimes([resolution], []);
    const remote = { ...source.localWinOp, clientId: 'B', vectorClock: { B: 3 } };
    const crossing = {
      conflict: { ...conflict, remoteOps: [remote] },
      winner: 'remote' as const,
    };
    expect(timeDeltasSurvivingLww([crossing], 'task')[0].localOps).toEqual([
      conflict.localOps[1],
    ]);
  });

  it('compensates a losing source snapshot in the same durable order as a replacement', () => {
    const [source] = preserveTaskSnapshotTimes([resolution], []);
    const remote = { ...source.localWinOp, id: 'remote-snapshot' };
    expect(
      selectTaskReplacementCompensations([
        { ...source, conflict: { ...conflict, remoteOps: [remote] } },
      ]),
    ).toEqual([{ remoteOp: remote, localWinOpId: source.localWinOp.id }]);
  });
});

describe('acceptedTimelessSnapshotCoveringLoser & own-snapshot retirement (#12280)', () => {
  const [sourceRes] = preserveTaskSnapshotTimes([resolution], []);
  const timelessSnap = (
    id: string,
    vectorClock: Record<string, number>,
    over: Partial<Operation> = {},
  ): Operation => ({
    ...sourceRes.localWinOp,
    id,
    clientId: 'A',
    vectorClock,
    ...over,
  });
  const entryOf = (
    seq: number,
    opVal: Operation,
    over: Partial<OperationLogEntry> = {},
  ): OperationLogEntry => ({
    seq,
    op: opVal,
    source: 'local',
    appliedAt: seq,
    ...over,
  });

  const delta = op({ id: 'delta', clientId: 'A', vectorClock: { A: 12 } });
  const loserOp = op({
    id: 'remote-loser',
    clientId: 'C',
    actionType: ActionType.TASK_SHARED_UPDATE,
    payload: { task: { id: 'task', changes: { notes: 'C12' } } },
    vectorClock: { A: 9, C: 1 },
  });
  const loser = entryOf(15, loserOp, {
    source: 'remote',
    syncedAt: 15,
    rejectedAt: 15,
  });
  const covering = entryOf(16, timelessSnap('own-snap', { A: 15, C: 1 }), {
    syncedAt: 16,
  });

  it('returns the accepted own timeless snapshot covering a rejected remote loser', () => {
    expect(
      acceptedTimelessSnapshotCoveringLoser(delta, loser, [loser, covering], 'task', 12),
    ).toBe(covering);
  });

  it('also matches an earlier rejected own timeless snapshot covered by a later accepted one', () => {
    const earlierSnap = timelessSnap('snap-1', { A: 14, B: 1 });
    const secondLoser = entryOf(
      17,
      { ...loserOp, id: 'loser-2', vectorClock: { A: 9, C: 2 } },
      { source: 'remote', syncedAt: 17, rejectedAt: 17 },
    );
    const laterSnap = entryOf(18, timelessSnap('snap-2', { A: 16, B: 1, C: 2 }), {
      syncedAt: 18,
    });
    expect(
      acceptedTimelessSnapshotCoveringLoser(
        earlierSnap,
        secondLoser,
        [secondLoser, laterSnap],
        'task',
        12,
      ),
    ).toBe(laterSnap);

    const retired = supersededTaskSnapshotIds(
      [entryOf(12, delta), entryOf(16, earlierSnap)],
      [
        { opId: delta.id, op: delta },
        { opId: earlierSnap.id, op: earlierSnap },
      ],
      'A',
      (id) => (id === earlierSnap.id ? laterSnap : undefined),
    );
    expect([...retired]).toEqual([earlierSnap.id]);
  });

  for (const [label, fn] of [
    [
      'unaccepted snapshot',
      () =>
        acceptedTimelessSnapshotCoveringLoser(
          delta,
          loser,
          [loser, { ...covering, syncedAt: undefined }],
          'task',
          12,
        ),
    ],
    [
      'rejected snapshot',
      () =>
        acceptedTimelessSnapshotCoveringLoser(
          delta,
          loser,
          [loser, { ...covering, rejectedAt: 16 }],
          'task',
          12,
        ),
    ],
    [
      'replace snapshot',
      () =>
        acceptedTimelessSnapshotCoveringLoser(
          delta,
          loser,
          [
            loser,
            entryOf(16, { ...snapshot, vectorClock: { A: 15, C: 1 } }, { syncedAt: 16 }),
          ],
          'task',
          12,
        ),
    ],
    [
      'non-remote loser',
      () =>
        acceptedTimelessSnapshotCoveringLoser(
          delta,
          { ...loser, source: 'local' },
          [loser, covering],
          'task',
          12,
        ),
    ],
    [
      'unrejected loser',
      () =>
        acceptedTimelessSnapshotCoveringLoser(
          delta,
          { ...loser, rejectedAt: undefined },
          [loser, covering],
          'task',
          12,
        ),
    ],
    [
      'loser at or before minSeq',
      () =>
        acceptedTimelessSnapshotCoveringLoser(
          delta,
          loser,
          [loser, covering],
          'task',
          15,
        ),
    ],
    [
      'snapshot not dominating delta',
      () =>
        acceptedTimelessSnapshotCoveringLoser(
          delta,
          loser,
          [
            loser,
            entryOf(16, timelessSnap('own-snap', { A: 10, C: 2 }), { syncedAt: 16 }),
          ],
          'task',
          12,
        ),
    ],
  ] as const) {
    it(`returns undefined for ${label}`, () => {
      expect(fn()).toBeUndefined();
    });
  }
});

describe('reclassifyTaskConflicts (#12280)', () => {
  const patchOp = (id: string, vectorClock: Record<string, number>): Operation =>
    op({
      id,
      clientId: 'B',
      actionType: '[TASK] LWW Update' as ActionType,
      payload: {
        entityChanges: [],
        actionPayload: { id: 'task', notes: 'B4' },
        lwwUpdateMode: 'patch',
      },
      vectorClock,
    });
  const remoteSnap = op({
    ...snapshot,
    id: 'remote-snap',
    clientId: 'A',
    vectorClock: { A: 10, B: 3 },
  });
  const localPending = new Map<string, Operation[]>([['TASK:task', [plan, op()]]]);

  it('promotes a waived patch dominated by a conflicting snapshot in server order', () => {
    const dominated = patchOp('dominated-patch', { A: 5, B: 3 });
    const newer = patchOp('newer-patch', { A: 11, B: 3 });
    const snapConflict: EntityConflict = {
      entityType: 'TASK',
      entityId: 'task',
      localOps: [plan, op()],
      remoteOps: [remoteSnap],
    };

    const result = reclassifyTaskConflicts(
      [dominated, remoteSnap, newer],
      [dominated, newer],
      [snapConflict],
      localPending,
    );

    expect(result.nonConflicting).toEqual([newer]);
    expect(result.conflicts.map((c) => c.remoteOps[0].id)).toEqual([
      'dominated-patch',
      'remote-snap',
    ]);
  });

  describe('a project move', () => {
    const move = op({
      id: 'move',
      clientId: 'B',
      actionType: ActionType.TASK_SHARED_MOVE_TO_PROJECT,
      payload: {
        actionPayload: { task: { id: 'task' }, targetProjectId: 'P-new' },
        entityChanges: [],
      },
      vectorClock: { B: 3 },
    });
    const settledBy = (projectId: string): EntityConflict => ({
      ...conflict,
      remoteOps: [
        op({
          ...snapshot,
          id: 'remote-snap',
          clientId: 'C',
          vectorClock: { B: 3, C: 1 },
          payload: {
            entityChanges: [],
            actionPayload: { ...DEFAULT_TASK, id: 'task', projectId },
            lwwUpdateMode: 'replace',
          },
        }),
      ],
    });
    const reclassify = (
      conflicts: EntityConflict[],
      moveOp = move,
      pending = localPending,
    ): ReturnType<typeof reclassifyTaskConflicts> =>
      reclassifyTaskConflicts(
        [moveOp, ...conflicts.flatMap(({ remoteOps }) => remoteOps)],
        [moveOp],
        conflicts,
        pending,
      );

    it('joins a conflict of its task that does not know of it, in server order', () => {
      const result = reclassify([conflict]);
      expect(result.nonConflicting).toEqual([]);
      expect(result.conflicts.map((c) => c.remoteOps)).toEqual([
        [move],
        conflict.remoteOps,
      ]);
    });

    it('joins a later snapshot that names another project', () => {
      const result = reclassify([settledBy('P-other')]);
      expect(result.nonConflicting).toEqual([]);
      expect(result.conflicts.length).toBe(2);
    });

    it('stays apart from a later conflicting op that keeps its project', () => {
      const earlierMove = { ...move, vectorClock: { B: 1 } };
      expect(reclassify([conflict], earlierMove).nonConflicting).toEqual([earlierMove]);
      expect(reclassify([settledBy('P-new')]).nonConflicting).toEqual([move]);
    });

    it('stays apart when only another task conflicts or nothing local crosses it', () => {
      expect(reclassify([]).nonConflicting).toEqual([move]);
      expect(reclassify([{ ...conflict, entityId: 'other' }]).nonConflicting).toEqual([
        move,
      ]);
      expect(reclassify([conflict], move, new Map()).nonConflicting).toEqual([move]);
    });
  });

  it('leaves patches in nonConflicting when no conflicting snapshot dominates them', () => {
    const patch = patchOp('patch-only', { A: 5, B: 3 });
    const result = reclassifyTaskConflicts([patch], [patch], [], localPending);
    expect(result).toEqual({ nonConflicting: [patch], conflicts: [] });
  });
});
