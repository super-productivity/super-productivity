import { describe, expect, it, vi } from 'vitest';
import {
  convertLocalDeleteRemoteUpdatesToLww,
  deepEqual,
  isIdenticalConflict,
  partitionLwwResolutions,
  planLwwConflictResolutions,
} from '../src/conflict-resolution';
import { adjustForClockCorruption, buildEntityFrontier } from '../src/entity-frontier';
import {
  extractActionPayload,
  extractEntityFromPayload,
  extractUpdateChanges,
  isLwwUpdatePayload,
  OpType,
} from '../src/operation.types';
import type { EntityConflict, Operation } from '../src/operation.types';
import type { SyncLogger } from '../src/sync-logger';

const createLogger = (): SyncLogger => ({
  log: vi.fn(),
  error: vi.fn(),
  err: vi.fn(),
  normal: vi.fn(),
  verbose: vi.fn(),
  info: vi.fn(),
  warn: vi.fn(),
  critical: vi.fn(),
  debug: vi.fn(),
});

const createOp = (overrides: Partial<Operation> = {}): Operation => ({
  id: 'op-1',
  actionType: '[Test] Action',
  opType: OpType.Update,
  entityType: 'TASK',
  entityId: 'task-1',
  payload: {},
  clientId: 'client-1',
  vectorClock: { client1: 1 },
  timestamp: 1_000,
  schemaVersion: 1,
  ...overrides,
});

const createConflict = (
  localOps: Operation[],
  remoteOps: Operation[],
  overrides: Partial<EntityConflict> = {},
): EntityConflict => ({
  entityType: 'TASK',
  entityId: 'task-1',
  localOps,
  remoteOps,
  ...overrides,
});

const ARCHIVE_ACTION = '[Task] Move to Archive';
const isArchiveAction = (op: Operation): boolean => op.actionType === ARCHIVE_ACTION;

describe('deepEqual', () => {
  it('compares primitives, objects, and arrays', () => {
    expect(deepEqual(1, 1)).toBe(true);
    expect(deepEqual('hello', 'hello')).toBe(true);
    expect(deepEqual(true, true)).toBe(true);
    expect(deepEqual(null, null)).toBe(true);
    expect(deepEqual(1, 2)).toBe(false);
    expect(deepEqual(true, false)).toBe(false);
    expect(deepEqual('a', 'b')).toBe(false);
    expect(deepEqual([{ a: 1 }], [{ a: 1 }])).toBe(true);
    expect(deepEqual({ a: 1, b: { c: [1, 2] } }, { a: 1, b: { c: [1, 2] } })).toBe(true);
    expect(deepEqual({ a: 1 }, { a: 2 })).toBe(false);
    expect(deepEqual([1, 2, 3], [1, 3, 2])).toBe(false);
  });

  it('requires matching object keys even when values are undefined', () => {
    expect(deepEqual({ a: undefined }, { b: undefined })).toBe(false);
    expect(deepEqual({ nested: { a: undefined } }, { nested: { b: undefined } })).toBe(
      false,
    );
  });

  it('returns false and logs for circular references', () => {
    const logger = createLogger();
    const a: Record<string, unknown> = { value: 1 };
    const b: Record<string, unknown> = { value: 1 };
    a['self'] = a;
    b['self'] = b;

    expect(deepEqual(a, b, { logger })).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      'sync-core.deepEqual detected circular reference, returning false',
    );
  });

  it('returns false and logs for circular arrays', () => {
    const logger = createLogger();
    const a: unknown[] = [1, 2];
    const b: unknown[] = [1, 2];
    a.push(a);
    b.push(b);

    expect(deepEqual(a, b, { logger })).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      'sync-core.deepEqual detected circular reference, returning false',
    );
  });

  /**
   * A DAG — the same object referenced twice — is not a cycle. `structuredClone`
   * preserves aliasing and module-level defaults are routinely aliased (see
   * `hasServerMigrationStateData`, which compares live state against
   * `MODEL_CONFIGS[key].defaultData`), so treating one as circular made
   * structurally identical values compare unequal and minted a full-state
   * SYNC_IMPORT that had no reason to exist.
   */
  it('compares a shared (non-circular) sub-object referenced twice as equal', () => {
    const logger = createLogger();
    const shared = { weekDays: { mon: true, sat: false } };
    const a = { first: { cfg: shared }, second: { cfg: shared } };
    const b = structuredClone(a);

    // structuredClone preserves the aliasing, so both sides are identical in
    // shape AND in sharing.
    expect(b.first.cfg).toBe(b.second.cfg);

    expect(deepEqual(a, b, { logger })).toBe(true);
    expect(logger.warn).not.toHaveBeenCalled();

    const unaliased = {
      first: { cfg: { weekDays: { mon: true, sat: false } } },
      second: { cfg: { weekDays: { mon: true, sat: false } } },
    };
    expect(deepEqual(unaliased, structuredClone(unaliased))).toBe(true);

    // Aliasing on ONE side only must not change the answer either: a
    // JSON-sourced state carries no aliasing and is compared against defaults
    // that do.
    expect(deepEqual(unaliased, a)).toBe(true);
    expect(deepEqual(a, unaliased)).toBe(true);
  });

  it('still detects a cycle reached through a shared sub-object', () => {
    const logger = createLogger();
    const makeCyclicViaDag = (): Record<string, unknown> => {
      const shared: Record<string, unknown> = { value: 1 };
      const root: Record<string, unknown> = { first: shared, second: shared };
      shared['root'] = root;
      return root;
    };

    expect(deepEqual(makeCyclicViaDag(), makeCyclicViaDag(), { logger })).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      'sync-core.deepEqual detected circular reference, returning false',
    );
  });

  it('returns false and logs when the default max depth is exceeded', () => {
    const logger = createLogger();
    let a: Record<string, unknown> = { value: 'deep' };
    let b: Record<string, unknown> = { value: 'deep' };
    for (let i = 0; i < 60; i++) {
      a = { nested: a };
      b = { nested: b };
    }

    expect(deepEqual(a, b, { logger })).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      'sync-core.deepEqual exceeded max depth, returning false',
      { maxDepth: 50 },
    );
  });

  it('returns false and logs when max depth is exceeded', () => {
    const logger = createLogger();
    expect(deepEqual({ a: { b: 1 } }, { a: { b: 1 } }, { logger, maxDepth: 1 })).toBe(
      false,
    );
    expect(logger.warn).toHaveBeenCalledWith(
      'sync-core.deepEqual exceeded max depth, returning false',
      { maxDepth: 1 },
    );
  });
});

describe('isIdenticalConflict', () => {
  it('detects all-delete conflicts as identical', () => {
    const conflict = createConflict(
      [createOp({ id: 'local', opType: OpType.Delete })],
      [createOp({ id: 'remote', opType: OpType.Delete })],
    );

    expect(isIdenticalConflict(conflict)).toBe(true);
  });

  it('detects single operations with equal payloads as identical', () => {
    const payload = { title: 'same', tagIds: ['a', 'b'] };
    const conflict = createConflict(
      [createOp({ id: 'local', payload })],
      [createOp({ id: 'remote', payload: { title: 'same', tagIds: ['a', 'b'] } })],
    );

    expect(isIdenticalConflict(conflict)).toBe(true);
  });

  it('rejects different op types or payloads', () => {
    expect(
      isIdenticalConflict(
        createConflict(
          [createOp({ opType: OpType.Update })],
          [createOp({ opType: OpType.Delete })],
        ),
      ),
    ).toBe(false);

    expect(
      isIdenticalConflict(
        createConflict(
          [createOp({ payload: { title: 'local' } })],
          [createOp({ payload: { title: 'remote' } })],
        ),
      ),
    ).toBe(false);

    expect(
      isIdenticalConflict(
        createConflict(
          [createOp({ payload: { localOnly: undefined } })],
          [createOp({ payload: { remoteOnly: undefined } })],
        ),
      ),
    ).toBe(false);
  });
});

describe('planLwwConflictResolutions', () => {
  const isDeleteWinsAction = (op: Operation): boolean =>
    op.actionType === '[Test] Delete Wins';

  it('lets a remote delete-wins action beat a newer local update', () => {
    const conflict = createConflict(
      [createOp({ id: 'local-update', timestamp: 2_000 })],
      [
        createOp({
          id: 'remote-delete',
          actionType: '[Test] Delete Wins',
          opType: OpType.Delete,
          timestamp: 1_000,
        }),
      ],
    );

    expect(
      planLwwConflictResolutions([conflict], {
        isArchiveAction,
        isDeleteWinsAction,
      }),
    ).toEqual([
      {
        conflict,
        winner: 'remote',
        reason: 'remote-delete-wins',
      },
    ]);
  });

  it('plans a replacement delete when a local delete-wins action is older', () => {
    const conflict = createConflict(
      [
        createOp({
          id: 'local-delete',
          actionType: '[Test] Delete Wins',
          opType: OpType.Delete,
          timestamp: 1_000,
        }),
      ],
      [createOp({ id: 'remote-update', timestamp: 2_000 })],
    );

    expect(
      planLwwConflictResolutions([conflict], {
        isArchiveAction,
        isDeleteWinsAction,
      }),
    ).toEqual([
      {
        conflict,
        winner: 'local',
        reason: 'local-delete-wins',
        localWinOperationKind: 'delete-win',
      },
    ]);
  });

  it('keeps timestamp semantics for an unmarked delete', () => {
    const conflict = createConflict(
      [
        createOp({
          id: 'local-delete',
          opType: OpType.Delete,
          timestamp: 1_000,
        }),
      ],
      [createOp({ id: 'remote-update', timestamp: 2_000 })],
    );

    expect(
      planLwwConflictResolutions([conflict], {
        isArchiveAction,
        isDeleteWinsAction,
      }),
    ).toEqual([
      {
        conflict,
        winner: 'remote',
        reason: 'remote-timestamp-or-tie',
        localMaxTimestamp: 1_000,
        remoteMaxTimestamp: 2_000,
      },
    ]);
  });

  describe('concurrent creates of one id (#11645)', () => {
    // Deterministic ids (a repeat instance is `rpt_<cfgId>_<day>`) let two
    // devices create the same entity without seeing each other.
    const create = (id: string, timestamp: number, clientId: string): Operation =>
      createOp({ id, opType: OpType.Create, timestamp, clientId });
    const update = (id: string, timestamp: number, clientId: string): Operation =>
      createOp({ id, opType: OpType.Update, timestamp, clientId });

    it('lets the edited remote side beat a newer local create-only side', () => {
      // One conflict per remote op, as detection emits them.
      const localOps = [create('b-create', 9_000, 'B')];
      const conflicts = [
        createConflict(localOps, [create('a-create', 1_000, 'A')]),
        createConflict(localOps, [update('a-time', 2_000, 'A')]),
      ];

      const plans = planLwwConflictResolutions(conflicts, { isArchiveAction });

      expect(plans.map((p) => [p.winner, p.reason, p.localWinOperationKind])).toEqual([
        ['remote', 'remote-duplicate-create', undefined],
        ['remote', 'remote-duplicate-create', undefined],
      ]);
    });

    it('keeps the edited local side against a newer remote create-only side', () => {
      const conflict = createConflict(
        [create('a-create', 1_000, 'A'), update('a-time', 2_000, 'A')],
        [create('b-create', 9_000, 'B')],
      );

      const [plan] = planLwwConflictResolutions([conflict], { isArchiveAction });

      expect([plan.winner, plan.reason, plan.localWinOperationKind]).toEqual([
        'local',
        'local-duplicate-create',
        'update',
      ]);
    });

    it('keeps the edited local side when its ops span several conflicts', () => {
      const remoteOps = [create('b-create', 9_000, 'B')];
      const conflicts = [
        createConflict([create('a-create', 1_000, 'A')], remoteOps),
        createConflict([update('a-time', 2_000, 'A')], remoteOps),
      ];

      const plans = planLwwConflictResolutions(conflicts, { isArchiveAction });

      expect(plans.map((p) => [p.winner, p.reason])).toEqual([
        ['local', 'local-duplicate-create'],
        ['local', 'local-duplicate-create'],
      ]);
    });

    it('lets a one-sided delete beat a newer create-only copy', () => {
      // A user-deleted instance must not come back as the other device's blank copy.
      const conflict = createConflict(
        [
          create('a-create', 1_000, 'A'),
          createOp({
            id: 'a-delete',
            opType: OpType.Delete,
            timestamp: 2_000,
            clientId: 'A',
          }),
        ],
        [create('b-create', 9_000, 'B')],
      );

      const [plan] = planLwwConflictResolutions([conflict], { isArchiveAction });

      expect([plan.winner, plan.reason]).toEqual(['local', 'local-duplicate-create']);
    });

    describe('with an edit that declares another entity (#12926)', () => {
      const plan = (timestamp: number, clientId: string): Operation =>
        createOp({
          id: `${clientId}-plan`,
          entityType: 'PLANNER',
          opType: OpType.Update,
          timestamp,
          clientId,
        });
      const winnerOf = (
        localOps: Operation[],
        remoteOps: Operation[],
        undeclared: { localOps?: Operation[]; remoteOps?: Operation[] },
      ): string => {
        const [{ reason }] = planLwwConflictResolutions(
          [createConflict(localOps, remoteOps)],
          {
            isArchiveAction,
            getUndeclaredEdits: () => ({ localOps: [], remoteOps: [], ...undeclared }),
          },
        );
        return reason;
      };
      const a = create('a-create', 1_000, 'A');
      const b = create('b-create', 9_000, 'B');

      it('lets the planned copy beat a newer untouched one, on both devices', () => {
        expect(winnerOf([b], [a], { remoteOps: [plan(2_000, 'A')] })).toBe(
          'remote-duplicate-create',
        );
        expect(winnerOf([a], [b], { localOps: [plan(2_000, 'A')] })).toBe(
          'local-duplicate-create',
        );
      });

      it('does not outweigh an edit in a conflict, whatever the timestamps', () => {
        // Only a win keeps the rename, done state or tracked time (#11645).
        const oldCreate = create('a-create', 1_000, 'A');
        const oldEdit = update('a-done', 1_500, 'A');
        const newCreate = create('b-create', 9_000, 'B');

        expect(
          winnerOf([oldCreate, oldEdit], [newCreate], { remoteOps: [plan(9_500, 'B')] }),
        ).toBe('local-duplicate-create');
        expect(
          winnerOf([newCreate], [oldCreate, oldEdit], { localOps: [plan(9_500, 'B')] }),
        ).toBe('remote-duplicate-create');
      });

      it('leaves it to the timestamps when both sides have one', () => {
        expect(
          winnerOf([b], [a], {
            localOps: [plan(9_500, 'B')],
            remoteOps: [plan(2_000, 'A')],
          }),
        ).toBe('local-timestamp');
      });

      it('is ignored when only one side created the entity', () => {
        const rename = update('b-rename', 9_000, 'B');

        expect(winnerOf([rename], [a], { remoteOps: [plan(2_000, 'A')] })).toBe(
          'local-timestamp',
        );
      });
    });

    describe('with the same automatic follow-up on both sides', () => {
      // A repeat with a start time is created as addTask + scheduleTaskWithTime;
      // both devices derive the same schedule from the series.
      const schedule = (
        id: string,
        timestamp: number,
        clientId: string,
        at = 5_000,
      ): Operation<OpType> =>
        createOp({
          id,
          actionType: '[Task Shared] scheduleTaskWithTime',
          // Capture shape (action minus type/meta, plus entityChanges); task trimmed to its id.
          payload: {
            actionPayload: { task: { id: 'task-1' }, dueWithTime: at, remindAt: at },
            entityChanges: [],
          },
          timestamp,
          clientId,
        });

      it('does not count the mirrored follow-up as an edit', () => {
        const conflict = createConflict(
          [create('b-create', 9_000, 'B'), schedule('b-schedule', 9_001, 'B')],
          [
            create('a-create', 1_000, 'A'),
            schedule('a-schedule', 1_001, 'A'),
            update('a-time', 2_000, 'A'),
          ],
        );

        const [plan] = planLwwConflictResolutions([conflict], { isArchiveAction });

        expect([plan.winner, plan.reason]).toEqual(['remote', 'remote-duplicate-create']);
      });

      it('mirrors when only an undefined key differs (lost in JSON transit)', () => {
        // "Do not remind" schedules with remindAt: undefined; the local op keeps
        // the key, the downloaded copy has it dropped by JSON.
        const local = schedule('a-schedule', 1_001, 'A');
        (
          local.payload as { actionPayload: Record<string, unknown> }
        ).actionPayload.remindAt = undefined;
        const remote = schedule('b-schedule', 9_001, 'B');
        delete (remote.payload as { actionPayload: Record<string, unknown> })
          .actionPayload.remindAt;
        const conflict = createConflict(
          [create('b-create', 9_000, 'B'), remote],
          [create('a-create', 1_000, 'A'), local, update('a-time', 2_000, 'A')],
        );

        const [plan] = planLwwConflictResolutions([conflict], { isArchiveAction });

        expect([plan.winner, plan.reason]).toEqual(['remote', 'remote-duplicate-create']);
      });

      it('counts a follow-up the other side did not make the same way', () => {
        const conflict = createConflict(
          [create('b-create', 9_000, 'B'), schedule('b-schedule', 9_001, 'B', 6_000)],
          [
            create('a-create', 1_000, 'A'),
            schedule('a-schedule', 1_001, 'A'),
            update('a-time', 2_000, 'A'),
          ],
        );

        const [plan] = planLwwConflictResolutions([conflict], { isArchiveAction });

        expect([plan.winner, plan.reason]).toEqual(['local', 'local-timestamp']);
      });
    });

    it('falls back to timestamps when both sides only created', () => {
      const conflict = createConflict(
        [create('b-create', 9_000, 'B')],
        [create('a-create', 1_000, 'A')],
      );

      const [plan] = planLwwConflictResolutions([conflict], { isArchiveAction });

      expect([plan.winner, plan.reason]).toEqual(['local', 'local-timestamp']);
    });

    it('keeps timestamps when only one side created', () => {
      const conflict = createConflict(
        [create('b-create', 9_000, 'B')],
        [update('a-edit', 1_000, 'A')],
      );

      const [plan] = planLwwConflictResolutions([conflict], { isArchiveAction });

      expect([plan.winner, plan.reason]).toEqual(['local', 'local-timestamp']);
    });
  });

  describe('delete-wins frontier guard (#11489)', () => {
    const options = { isArchiveAction, isDeleteWinsAction };
    const deleteWins = (overrides: Partial<Operation>): Operation =>
      createOp({ actionType: '[Test] Delete Wins', opType: OpType.Delete, ...overrides });

    it('falls back to timestamp LWW when the remote side re-created the entity after its delete', () => {
      // 3 devices: A deletes (t1); a released O edits later, wins by timestamp
      // and uploads a re-creating update U that saw the delete (t2); this
      // device has an offline edit (t3). Detection emits one conflict per
      // remote op. Both must resolve the same way, or this device drops the
      // entity while its own snapshot re-creates it elsewhere.
      const localEdit = createOp({
        id: 'local-edit',
        clientId: 'n2',
        vectorClock: { n2: 1 },
        timestamp: 3_000,
      });
      const remoteDelete = deleteWins({
        id: 'remote-delete',
        clientId: 'a',
        vectorClock: { a: 1 },
        timestamp: 1_000,
      });
      const remoteRecreate = createOp({
        id: 'remote-recreate',
        actionType: '[TASK] LWW Update',
        clientId: 'o',
        vectorClock: { a: 1, o: 1 },
        timestamp: 2_000,
      });
      const deleteConflict = createConflict([localEdit], [remoteDelete]);
      const recreateConflict = createConflict([localEdit], [remoteRecreate]);

      const plans = planLwwConflictResolutions(
        [deleteConflict, recreateConflict],
        options,
      );

      expect(plans.map((plan) => [plan.winner, plan.reason])).toEqual([
        ['local', 'local-timestamp'],
        ['local', 'local-timestamp'],
      ]);
    });

    it('falls back to timestamp LWW when the local side re-created the entity after its delete', () => {
      const localDelete = deleteWins({
        id: 'local-delete',
        vectorClock: { client1: 1 },
        timestamp: 1_000,
      });
      const localRecreate = createOp({
        id: 'local-recreate',
        opType: OpType.Create,
        vectorClock: { client1: 2 },
        timestamp: 3_000,
      });
      const remoteEdit = createOp({
        id: 'remote-edit',
        clientId: 'client2',
        vectorClock: { client2: 1 },
        timestamp: 2_000,
      });

      const [plan] = planLwwConflictResolutions(
        [createConflict([localDelete, localRecreate], [remoteEdit])],
        options,
      );

      expect(plan.winner).toBe('local');
      expect(plan.reason).toBe('local-timestamp');
      expect(plan.localWinOperationKind).toBe('update');
    });

    it('still lets the delete win over a concurrent edit on its own side', () => {
      // A concurrent same-side op (did not see the delete) does not block it.
      const remoteDelete = deleteWins({
        id: 'remote-delete',
        clientId: 'a',
        vectorClock: { a: 1 },
        timestamp: 1_000,
      });
      const remoteConcurrentEdit = createOp({
        id: 'remote-concurrent-edit',
        clientId: 'b',
        vectorClock: { b: 1 },
        timestamp: 2_000,
      });
      const localEdit = createOp({
        id: 'local-edit',
        clientId: 'n2',
        vectorClock: { n2: 1 },
        timestamp: 3_000,
      });

      const plans = planLwwConflictResolutions(
        [
          createConflict([localEdit], [remoteDelete]),
          createConflict([localEdit], [remoteConcurrentEdit]),
        ],
        options,
      );

      expect(plans[0].reason).toBe('remote-delete-wins');
      // The concurrent edit's own conflict holds no delete, so it stays on
      // timestamp LWW (pre-existing split, unchanged by the guard).
      expect([plans[1].winner, plans[1].reason]).toEqual(['local', 'local-timestamp']);
    });

    it('keeps delete-wins when the only later same-side op is a plain update', () => {
      // A plain update of a deleted id (e.g. a plugin update without an
      // existence check) is a no-op on replay and must not block the delete,
      // or the local delete would be rejected without a replacement.
      const localDelete = deleteWins({
        id: 'local-delete',
        vectorClock: { client1: 1 },
        timestamp: 1_000,
      });
      const localStrayUpdate = createOp({
        id: 'local-stray-update',
        vectorClock: { client1: 2 },
        timestamp: 3_000,
      });
      const remoteEdit = createOp({
        id: 'remote-edit',
        clientId: 'client2',
        vectorClock: { client2: 1 },
        timestamp: 2_000,
      });

      const [plan] = planLwwConflictResolutions(
        [createConflict([localDelete, localStrayUpdate], [remoteEdit])],
        options,
      );

      expect(plan.reason).toBe('local-delete-wins');
      expect(plan.localWinOperationKind).toBe('delete-win');
    });

    it('does not count a recreate-marked patch delta as a re-create', () => {
      const remoteDelete = deleteWins({
        id: 'remote-delete',
        clientId: 'a',
        vectorClock: { a: 1 },
        timestamp: 1_000,
      });
      const remotePatch = createOp({
        id: 'remote-patch',
        actionType: '[TASK] LWW Update',
        clientId: 'o',
        vectorClock: { a: 1, o: 1 },
        timestamp: 2_000,
        payload: {
          actionPayload: { id: 'task-1' },
          entityChanges: [],
          lwwUpdateMode: 'patch',
          recreatesEntityAfterDelete: true,
        },
      });
      const localEdit = createOp({
        id: 'local-edit',
        clientId: 'n2',
        vectorClock: { n2: 1 },
        timestamp: 3_000,
      });

      const plans = planLwwConflictResolutions(
        [
          createConflict([localEdit], [remoteDelete]),
          createConflict([localEdit], [remotePatch]),
        ],
        options,
      );

      expect(plans[0].reason).toBe('remote-delete-wins');
    });

    it('lets a later delete win again after a re-create', () => {
      const localDelete = deleteWins({
        id: 'local-delete-1',
        vectorClock: { client1: 1 },
        timestamp: 1_000,
      });
      const localRecreate = createOp({
        id: 'local-recreate',
        opType: OpType.Create,
        vectorClock: { client1: 2 },
        timestamp: 1_500,
      });
      const localDeleteAgain = deleteWins({
        id: 'local-delete-2',
        vectorClock: { client1: 3 },
        timestamp: 1_800,
      });
      const remoteEdit = createOp({
        id: 'remote-edit',
        clientId: 'client2',
        vectorClock: { client2: 1 },
        timestamp: 2_000,
      });

      const [plan] = planLwwConflictResolutions(
        [createConflict([localDelete, localRecreate, localDeleteAgain], [remoteEdit])],
        options,
      );

      expect(plan.reason).toBe('local-delete-wins');
    });
  });

  it('lets a remote archive win over local non-archive operations', () => {
    const conflict = createConflict(
      [createOp({ id: 'local', timestamp: 2_000 })],
      [
        createOp({
          id: 'remote-archive',
          actionType: ARCHIVE_ACTION,
          timestamp: 1_000,
        }),
      ],
    );

    expect(planLwwConflictResolutions([conflict], { isArchiveAction })).toEqual([
      {
        conflict,
        winner: 'remote',
        reason: 'remote-archive',
      },
    ]);
  });

  it('plans an archive-win op when the local archive is in the current conflict', () => {
    const conflict = createConflict(
      [
        createOp({
          id: 'local-archive',
          actionType: ARCHIVE_ACTION,
          timestamp: 1_000,
        }),
      ],
      [createOp({ id: 'remote', timestamp: 2_000 })],
    );

    expect(planLwwConflictResolutions([conflict], { isArchiveAction })).toEqual([
      {
        conflict,
        winner: 'local',
        reason: 'local-archive',
        localWinOperationKind: 'archive-win',
      },
    ]);
  });

  it('lets a sibling local archive win without creating another local op', () => {
    const archiveConflict = createConflict(
      [createOp({ id: 'local-archive', actionType: ARCHIVE_ACTION })],
      [createOp({ id: 'remote-1' })],
    );
    const siblingConflict = createConflict(
      [createOp({ id: 'local-update', timestamp: 1_000 })],
      [createOp({ id: 'remote-update', timestamp: 2_000 })],
    );

    expect(
      planLwwConflictResolutions([archiveConflict, siblingConflict], {
        isArchiveAction,
      }),
    ).toEqual([
      {
        conflict: archiveConflict,
        winner: 'local',
        reason: 'local-archive',
        localWinOperationKind: 'archive-win',
      },
      {
        conflict: siblingConflict,
        winner: 'local',
        reason: 'local-archive-sibling',
        localWinOperationKind: undefined,
      },
    ]);
  });

  it('lets a sibling remote archive win without creating a local op', () => {
    const archiveConflict = createConflict(
      [createOp({ id: 'local-1' })],
      [createOp({ id: 'remote-archive', actionType: ARCHIVE_ACTION })],
    );
    const siblingConflict = createConflict(
      [createOp({ id: 'local-update', timestamp: 2_000 })],
      [createOp({ id: 'remote-update', timestamp: 1_000 })],
    );

    const plan = planLwwConflictResolutions([archiveConflict, siblingConflict], {
      isArchiveAction,
    });

    expect(plan).toEqual([
      {
        conflict: archiveConflict,
        winner: 'remote',
        reason: 'remote-archive',
      },
      {
        conflict: siblingConflict,
        winner: 'remote',
        reason: 'remote-archive',
      },
    ]);
    expect(plan[1].localWinOperationKind).toBeUndefined();
  });

  it('lets remote archive precedence win when both sides have archive involvement', () => {
    const localArchiveConflict = createConflict(
      [createOp({ id: 'local-archive', actionType: ARCHIVE_ACTION })],
      [createOp({ id: 'remote-update' })],
    );
    const remoteArchiveConflict = createConflict(
      [createOp({ id: 'local-update' })],
      [createOp({ id: 'remote-archive', actionType: ARCHIVE_ACTION })],
    );

    const plan = planLwwConflictResolutions(
      [localArchiveConflict, remoteArchiveConflict],
      { isArchiveAction },
    );

    expect(plan).toEqual([
      {
        conflict: localArchiveConflict,
        winner: 'remote',
        reason: 'remote-archive',
      },
      {
        conflict: remoteArchiveConflict,
        winner: 'remote',
        reason: 'remote-archive',
      },
    ]);
    expect(plan[0].localWinOperationKind).toBeUndefined();
  });

  it('keeps archive pre-scan state isolated by entity key', () => {
    const archiveConflict = createConflict(
      [createOp({ id: 'local-archive', actionType: ARCHIVE_ACTION })],
      [createOp({ id: 'remote-1' })],
      { entityType: 'TASK', entityId: 'task-1' },
    );
    const differentIdConflict = createConflict(
      [createOp({ id: 'local-different-id', timestamp: 2_000 })],
      [createOp({ id: 'remote-different-id', timestamp: 1_000 })],
      { entityType: 'TASK', entityId: 'task-2' },
    );
    const differentTypeConflict = createConflict(
      [createOp({ id: 'local-different-type', timestamp: 2_000 })],
      [createOp({ id: 'remote-different-type', timestamp: 1_000 })],
      { entityType: 'PROJECT', entityId: 'task-1' },
    );

    expect(
      planLwwConflictResolutions(
        [archiveConflict, differentIdConflict, differentTypeConflict],
        { isArchiveAction },
      ),
    ).toEqual([
      {
        conflict: archiveConflict,
        winner: 'local',
        reason: 'local-archive',
        localWinOperationKind: 'archive-win',
      },
      {
        conflict: differentIdConflict,
        winner: 'local',
        reason: 'local-timestamp',
        localWinOperationKind: 'update',
        localMaxTimestamp: 2_000,
        remoteMaxTimestamp: 1_000,
      },
      {
        conflict: differentTypeConflict,
        winner: 'local',
        reason: 'local-timestamp',
        localWinOperationKind: 'update',
        localMaxTimestamp: 2_000,
        remoteMaxTimestamp: 1_000,
      },
    ]);
  });

  it('uses custom entity keys for archive pre-scan grouping', () => {
    const taskArchiveConflict = createConflict(
      [createOp({ id: 'local-task-archive', actionType: ARCHIVE_ACTION })],
      [createOp({ id: 'remote-task' })],
      { entityType: 'TASK', entityId: 'shared-id' },
    );
    const projectSiblingConflict = createConflict(
      [createOp({ id: 'local-project-update', timestamp: 2_000 })],
      [createOp({ id: 'remote-project-update', timestamp: 1_000 })],
      { entityType: 'PROJECT', entityId: 'shared-id' },
    );

    expect(
      planLwwConflictResolutions([taskArchiveConflict, projectSiblingConflict], {
        isArchiveAction,
        toEntityKey: (_entityType, entityId) => entityId,
      }),
    ).toEqual([
      {
        conflict: taskArchiveConflict,
        winner: 'local',
        reason: 'local-archive',
        localWinOperationKind: 'archive-win',
      },
      {
        conflict: projectSiblingConflict,
        winner: 'local',
        reason: 'local-archive-sibling',
        localWinOperationKind: undefined,
      },
    ]);
  });

  it('plans a local update op when local has the newer max timestamp', () => {
    const conflict = createConflict(
      [
        createOp({ id: 'local-old', timestamp: 1_000 }),
        createOp({ id: 'local-new', timestamp: 3_000 }),
      ],
      [createOp({ id: 'remote', timestamp: 2_000 })],
    );

    expect(planLwwConflictResolutions([conflict], { isArchiveAction })).toEqual([
      {
        conflict,
        winner: 'local',
        reason: 'local-timestamp',
        localWinOperationKind: 'update',
        localMaxTimestamp: 3_000,
        remoteMaxTimestamp: 2_000,
      },
    ]);
  });

  it('lets remote win when remote has the newer max timestamp', () => {
    const conflict = createConflict(
      [createOp({ id: 'local', timestamp: 1_000 })],
      [createOp({ id: 'remote', timestamp: 2_000 })],
    );

    expect(planLwwConflictResolutions([conflict], { isArchiveAction })).toEqual([
      {
        conflict,
        winner: 'remote',
        reason: 'remote-timestamp-or-tie',
        localMaxTimestamp: 1_000,
        remoteMaxTimestamp: 2_000,
      },
    ]);
  });

  it('defaults a timestamp tie to remote when both sides share a clientId', () => {
    // Degenerate case only: same-client ops on one entity are never
    // vector-clock-concurrent, so a real cross-device tie never has equal
    // clientIds. Keeping the default deterministic is enough here.
    const conflict = createConflict(
      [createOp({ id: 'local', timestamp: 1_000, clientId: 'client-1' })],
      [createOp({ id: 'remote', timestamp: 1_000, clientId: 'client-1' })],
    );

    expect(planLwwConflictResolutions([conflict], { isArchiveAction })).toEqual([
      {
        conflict,
        winner: 'remote',
        reason: 'remote-timestamp-or-tie',
        localMaxTimestamp: 1_000,
        remoteMaxTimestamp: 1_000,
      },
    ]);
  });

  it('breaks a timestamp tie for local when its winning clientId is larger', () => {
    const conflict = createConflict(
      [createOp({ id: 'local', timestamp: 1_000, clientId: 'client-z' })],
      [createOp({ id: 'remote', timestamp: 1_000, clientId: 'client-a' })],
    );

    expect(planLwwConflictResolutions([conflict], { isArchiveAction })).toEqual([
      {
        conflict,
        winner: 'local',
        reason: 'local-timestamp',
        localWinOperationKind: 'update',
        localMaxTimestamp: 1_000,
        remoteMaxTimestamp: 1_000,
      },
    ]);
  });

  it('breaks a timestamp tie for remote when its winning clientId is larger', () => {
    const conflict = createConflict(
      [createOp({ id: 'local', timestamp: 1_000, clientId: 'client-a' })],
      [createOp({ id: 'remote', timestamp: 1_000, clientId: 'client-z' })],
    );

    expect(planLwwConflictResolutions([conflict], { isArchiveAction })).toEqual([
      {
        conflict,
        winner: 'remote',
        reason: 'remote-timestamp-or-tie',
        localMaxTimestamp: 1_000,
        remoteMaxTimestamp: 1_000,
      },
    ]);
  });

  it('resolves a timestamp tie to the same physical client when sides are swapped', () => {
    // Commutativity: whichever side "client-b" is on, it wins — so both devices
    // converge instead of each keeping the other's value.
    const opA = createOp({ id: 'a', timestamp: 1_000, clientId: 'client-a' });
    const opB = createOp({ id: 'b', timestamp: 1_000, clientId: 'client-b' });

    const [deviceA] = planLwwConflictResolutions([createConflict([opA], [opB])], {
      isArchiveAction,
    });
    const [deviceB] = planLwwConflictResolutions([createConflict([opB], [opA])], {
      isArchiveAction,
    });

    // Device A sees opB as remote and adopts it; device B sees opB as local and
    // keeps it. Different winner label, same winning op — convergent.
    expect(deviceA.winner).toBe('remote');
    expect(deviceB.winner).toBe('local');
    expect(deviceB.localWinOperationKind).toBe('update');
  });
});

describe('partitionLwwResolutions', () => {
  it('partitions a remote winner', () => {
    const conflict = createConflict(
      [createOp({ id: 'local' })],
      [createOp({ id: 'remote' })],
    );

    const result = partitionLwwResolutions([{ conflict, winner: 'remote' }]);

    expect(result).toEqual({
      remoteWinsOps: conflict.remoteOps,
      localWinsRemoteOps: [],
      localOpsToReject: ['local'],
      remoteOpsToReject: [],
      newLocalWinOps: [],
      remoteWinnerAffectedEntityKeys: new Set(['TASK:task-1']),
    });
  });

  it('partitions a local winner with a localWinOp', () => {
    const localWinOp = createOp({ id: 'local-win-op' });
    const conflict = createConflict(
      [createOp({ id: 'local' })],
      [createOp({ id: 'remote' })],
    );

    const result = partitionLwwResolutions([{ conflict, winner: 'local', localWinOp }]);

    expect(result.localWinsRemoteOps).toEqual(conflict.remoteOps);
    expect(result.localOpsToReject).toEqual(['local']);
    expect(result.remoteOpsToReject).toEqual(['remote']);
    expect(result.newLocalWinOps).toEqual([localWinOp]);
    expect(result.remoteWinsOps).toEqual([]);
    expect(result.remoteWinnerAffectedEntityKeys).toEqual(new Set());
  });

  it('handles a local winner without a localWinOp and still rejects remote ops', () => {
    const conflict = createConflict(
      [createOp({ id: 'local' })],
      [createOp({ id: 'remote' })],
    );

    const result = partitionLwwResolutions([{ conflict, winner: 'local' }]);

    expect(result.localOpsToReject).toEqual(['local']);
    expect(result.localWinsRemoteOps).toEqual(conflict.remoteOps);
    expect(result.remoteOpsToReject).toEqual(['remote']);
    expect(result.newLocalWinOps).toEqual([]);
  });

  it('builds remote-winner affected keys for multi-entity ops', () => {
    const conflict = createConflict(
      [createOp({ id: 'local' })],
      [
        createOp({
          id: 'remote-multi',
          entityIds: ['task-1', 'task-2'],
          entityId: 'fallback-task',
        }),
        createOp({
          id: 'remote-empty-ids',
          entityIds: [],
          entityId: 'task-3',
        }),
      ],
    );

    const result = partitionLwwResolutions([{ conflict, winner: 'remote' }], {
      toEntityKey: (entityType, entityId) => `${entityType.toLowerCase()}#${entityId}`,
    });

    expect(result.remoteWinnerAffectedEntityKeys).toEqual(
      new Set(['task#fallback-task', 'task#task-1', 'task#task-2', 'task#task-3']),
    );
  });

  it('uses the remote-winner op processor callback', () => {
    const conflict = createConflict(
      [createOp({ id: 'local' })],
      [createOp({ id: 'remote', actionType: '[Test] Remote' })],
    );
    const processedRemoteOp: Operation = {
      ...conflict.remoteOps[0],
      id: 'processed-remote',
      entityId: 'processed-task',
      actionType: '[Test] Processed Remote',
    };
    const processRemoteWinnerOps = vi.fn((_conflict: EntityConflict): Operation[] => [
      processedRemoteOp,
    ]);

    const result = partitionLwwResolutions<Operation, EntityConflict>(
      [{ conflict, winner: 'remote' }],
      { processRemoteWinnerOps },
    );

    expect(processRemoteWinnerOps).toHaveBeenCalledWith(conflict);
    expect(result.remoteWinsOps).toEqual([processedRemoteOp]);
    expect(result.remoteWinnerAffectedEntityKeys).toEqual(new Set(['TASK:task-1']));
  });
});

describe('delete-loses-to-update payload helpers', () => {
  it('recognizes and unwraps backward-compatible LWW payload modes', () => {
    const payload = {
      actionPayload: { id: 'task-1', title: 'Winning state' },
      entityChanges: [],
      lwwUpdateMode: 'replace' as const,
    };

    expect(isLwwUpdatePayload(payload)).toBe(true);
    expect(extractActionPayload(payload)).toEqual(payload.actionPayload);
    expect(isLwwUpdatePayload({ ...payload, lwwUpdateMode: 'unknown' })).toBe(false);
  });

  it('extracts a base entity from direct and multi-entity payloads', () => {
    const entity = { id: 'task-1', title: 'Deleted' };

    expect(extractEntityFromPayload({ task: entity }, 'task')).toEqual(entity);
    expect(
      extractEntityFromPayload(
        { actionPayload: { task: entity }, entityChanges: [] },
        'task',
      ),
    ).toEqual(entity);
  });

  it('extracts a matching entity from a bulk payload array', () => {
    expect(
      extractEntityFromPayload(
        {
          tasks: [
            { id: 'task-1', title: 'One' },
            { id: 'task-2', title: 'Two' },
          ],
        },
        'task',
        'task-2',
      ),
    ).toEqual({ id: 'task-2', title: 'Two' });
  });

  it('falls back to a direct entity payload with an id field', () => {
    const entity = { id: 'task-1', title: 'Direct entity' };

    expect(extractEntityFromPayload(entity, 'task')).toEqual(entity);
  });

  it('returns undefined when no base entity can be extracted', () => {
    expect(extractEntityFromPayload({ taskIds: ['task-1'] }, 'task')).toBeUndefined();
    expect(extractEntityFromPayload({ task: null }, 'task')).toBeUndefined();
  });

  it('extracts update changes from adapter and flat payload formats', () => {
    expect(
      extractUpdateChanges(
        { task: { id: 'task-1', changes: { title: 'New', notes: 'Updated' } } },
        'task',
      ),
    ).toEqual({ title: 'New', notes: 'Updated' });

    expect(
      extractUpdateChanges({ task: { id: 'task-1', title: 'Flat' } }, 'task'),
    ).toEqual({ title: 'Flat' });
  });

  it('extracts update changes from multi-entity payloads', () => {
    expect(
      extractUpdateChanges(
        {
          actionPayload: { task: { id: 'task-1', title: 'New' } },
          entityChanges: [],
        },
        'task',
      ),
    ).toEqual({ title: 'New' });

    expect(
      extractUpdateChanges(
        {
          actionPayload: {
            task: { id: 'task-1', changes: { title: 'New' } },
          },
          entityChanges: [],
        },
        'task',
      ),
    ).toEqual({ title: 'New' });
  });

  it('extracts the matching entity from a real plural bulk-update payload', () => {
    expect(
      extractUpdateChanges(
        {
          actionPayload: {
            tasks: [
              { id: 'task-1', changes: { title: 'First' } },
              { id: 'task-2', changes: { title: 'Second' } },
            ],
          },
          entityChanges: [],
        },
        'task',
        'task-2',
      ),
    ).toEqual({ title: 'Second' });
  });

  it('extracts from an irregularly-keyed bulk-update payload (e.g. taskUpdates)', () => {
    // __updateMultipleTaskSimple carries updates under `taskUpdates`, not `tasks`,
    // and with empty entityChanges. The old `${payloadKey}s` guess missed it and
    // returned {}, silently dropping the remote winner's changes (#8956).
    expect(
      extractUpdateChanges(
        {
          actionPayload: {
            taskUpdates: [
              { id: 'task-1', changes: { title: 'First' } },
              { id: 'task-2', changes: { title: 'Second' } },
            ],
          },
          entityChanges: [],
        },
        'task',
        'task-2',
      ),
    ).toEqual({ title: 'Second' });
  });

  it('falls back to capture-time entity changes for bulk updates', () => {
    expect(
      extractUpdateChanges(
        {
          actionPayload: { taskIds: ['task-1'] },
          entityChanges: [
            {
              entityType: 'TASK',
              entityId: 'task-1',
              opType: OpType.Update,
              changes: { title: 'Captured' },
            },
          ],
        },
        'task',
        'task-1',
      ),
    ).toEqual({ title: 'Captured' });
  });

  it('returns empty changes when the update payload key is absent', () => {
    expect(extractUpdateChanges({ project: { id: 'project-1' } }, 'task')).toEqual({});
  });
});

describe('convertLocalDeleteRemoteUpdatesToLww', () => {
  const toLwwUpdateActionType = (entityType: string): string =>
    `[${entityType}] LWW Update`;

  it('passes remote ops through unchanged when no local delete exists', () => {
    const remoteOp = createOp({
      id: 'remote-update',
      payload: { task: { id: 'task-1', changes: { title: 'Remote' } } },
    });
    const conflict = createConflict(
      [createOp({ id: 'local-update', payload: { task: { id: 'task-1' } } })],
      [remoteOp],
    );

    const result = convertLocalDeleteRemoteUpdatesToLww(conflict, {
      payloadKey: 'task',
      toLwwUpdateActionType,
    });

    expect(result).toBe(conflict.remoteOps);
    expect(result).toEqual([remoteOp]);
  });

  it('converts remote updates to LWW updates with merged base entity data', () => {
    const conflict = createConflict(
      [
        createOp({
          id: 'local-delete',
          opType: OpType.Delete,
          payload: {
            task: {
              id: 'task-1',
              title: 'Original',
              notes: 'Keep me',
              projectId: 'project-1',
            },
          },
        }),
      ],
      [
        createOp({
          id: 'remote-update',
          payload: { task: { id: 'task-1', changes: { title: 'Remote' } } },
        }),
      ],
    );

    const result = convertLocalDeleteRemoteUpdatesToLww(conflict, {
      payloadKey: (entityType) => entityType.toLowerCase(),
      toLwwUpdateActionType,
    });

    expect(result[0]).toEqual({
      ...conflict.remoteOps[0],
      actionType: '[TASK] LWW Update',
      payload: {
        actionPayload: {
          id: 'task-1',
          title: 'Remote',
          notes: 'Keep me',
          projectId: 'project-1',
        },
        entityChanges: [],
        lwwUpdateMode: 'replace',
        recreatesEntityAfterDelete: true,
      },
    });
  });

  it('preserves an existing replacement LWW winner instead of rebuilding it from the delete', () => {
    const remoteLww = createOp({
      id: 'remote-lww',
      actionType: '[TASK] LWW Update',
      payload: {
        actionPayload: {
          id: 'task-1',
          title: 'Remote replacement',
          notes: 'Remote notes',
        },
        entityChanges: [],
        lwwUpdateMode: 'replace',
      },
    });
    const conflict = createConflict(
      [
        createOp({
          id: 'local-delete',
          opType: OpType.Delete,
          payload: {
            task: {
              id: 'task-1',
              title: 'Stale deleted title',
              notes: 'Stale deleted notes',
            },
          },
        }),
      ],
      [remoteLww],
    );

    const result = convertLocalDeleteRemoteUpdatesToLww(conflict, {
      payloadKey: 'task',
      toLwwUpdateActionType,
    });

    expect(result[0]).toEqual({
      ...remoteLww,
      payload: {
        actionPayload: {
          id: 'task-1',
          title: 'Remote replacement',
          notes: 'Remote notes',
        },
        entityChanges: [],
        lwwUpdateMode: 'replace',
        recreatesEntityAfterDelete: true,
      },
    });
  });

  it('rebuilds an existing patch LWW winner as a complete replacement', () => {
    const remotePatch = createOp({
      id: 'remote-patch',
      actionType: '[TASK] LWW Update',
      payload: {
        actionPayload: { id: 'task-1', title: 'Patched title' },
        entityChanges: [],
        lwwUpdateMode: 'patch',
      },
    });
    const conflict = createConflict(
      [
        createOp({
          id: 'local-delete',
          opType: OpType.Delete,
          payload: {
            task: {
              id: 'task-1',
              title: 'Deleted title',
              notes: 'Preserved notes',
            },
          },
        }),
      ],
      [remotePatch],
    );

    const [result] = convertLocalDeleteRemoteUpdatesToLww(conflict, {
      payloadKey: 'task',
      toLwwUpdateActionType,
    });

    expect(result.payload).toEqual({
      actionPayload: {
        id: 'task-1',
        title: 'Patched title',
        notes: 'Preserved notes',
      },
      entityChanges: [],
      lwwUpdateMode: 'replace',
      recreatesEntityAfterDelete: true,
    });
  });

  it('uses the matching snapshot from a bulk delete payload', () => {
    const conflict = createConflict(
      [
        createOp({
          id: 'local-bulk-delete',
          opType: OpType.Delete,
          payload: {
            taskIds: ['task-1', 'task-2'],
            tasks: [
              { id: 'task-1', title: 'One', notes: 'One notes' },
              { id: 'task-2', title: 'Two', notes: 'Two notes' },
            ],
          },
        }),
      ],
      [
        createOp({
          id: 'remote-update',
          payload: { task: { id: 'task-2', changes: { title: 'Updated two' } } },
        }),
      ],
      { entityId: 'task-2' },
    );

    const [result] = convertLocalDeleteRemoteUpdatesToLww(conflict, {
      payloadKey: 'task',
      toLwwUpdateActionType,
    });

    expect(extractActionPayload(result.payload)).toEqual({
      id: 'task-2',
      title: 'Updated two',
      notes: 'Two notes',
    });
  });

  it('forces the top-level id to the canonical conflict entity id', () => {
    const conflict = createConflict(
      [
        createOp({
          id: 'local-delete',
          opType: OpType.Delete,
          payload: { task: { id: 'stale-id', title: 'Original' } },
        }),
      ],
      [
        createOp({
          id: 'remote-update',
          payload: { task: { id: 'stale-id', changes: { title: 'Remote' } } },
        }),
      ],
    );

    const result = convertLocalDeleteRemoteUpdatesToLww(conflict, {
      payloadKey: 'task',
      toLwwUpdateActionType,
    });

    expect(result[0].payload).toEqual({
      actionPayload: { id: 'task-1', title: 'Remote' },
      entityChanges: [],
      lwwUpdateMode: 'replace',
      recreatesEntityAfterDelete: true,
    });
  });

  it('does not inject an id for singleton entity ids', () => {
    const conflict = createConflict(
      [
        createOp({
          id: 'local-delete',
          opType: OpType.Delete,
          entityType: 'GLOBAL_CONFIG',
          entityId: '*',
          payload: { globalConfig: { sync: { provider: null }, misc: true } },
        }),
      ],
      [
        createOp({
          id: 'remote-update',
          entityType: 'GLOBAL_CONFIG',
          entityId: '*',
          payload: { globalConfig: { changes: { misc: false } } },
        }),
      ],
      { entityType: 'GLOBAL_CONFIG', entityId: '*' },
    );

    const result = convertLocalDeleteRemoteUpdatesToLww(conflict, {
      payloadKey: 'globalConfig',
      toLwwUpdateActionType,
      isSingletonEntityId: (entityId) => entityId === '*',
    });

    expect(result[0].payload).toEqual({
      actionPayload: {
        sync: { provider: null },
        misc: false,
      },
      entityChanges: [],
      lwwUpdateMode: 'replace',
      recreatesEntityAfterDelete: true,
    });
  });

  it('leaves remote updates unchanged and reports missing base entity fallback', () => {
    const onMissingBaseEntity = vi.fn();
    const remoteOp = createOp({
      id: 'remote-update',
      payload: { task: { id: 'task-1', changes: { title: 'Remote' } } },
    });
    const conflict = createConflict(
      [
        createOp({
          id: 'local-delete',
          opType: OpType.Delete,
          payload: { taskIds: ['task-1'] },
        }),
      ],
      [remoteOp],
    );

    const result = convertLocalDeleteRemoteUpdatesToLww(conflict, {
      payloadKey: 'task',
      toLwwUpdateActionType,
      onMissingBaseEntity,
    });

    expect(result).toEqual([remoteOp]);
    expect(onMissingBaseEntity).toHaveBeenCalledWith({
      conflict,
      localDeleteOp: conflict.localOps[0],
      remoteOp,
      localDeletePayloadKeys: ['taskIds'],
    });
  });

  it('leaves non-update remote ops unchanged when local delete exists', () => {
    const remoteCreate = createOp({
      id: 'remote-create',
      opType: OpType.Create,
      payload: { task: { id: 'task-1', title: 'Created' } },
    });
    const conflict = createConflict(
      [
        createOp({
          id: 'local-delete',
          opType: OpType.Delete,
          payload: { task: { id: 'task-1', title: 'Deleted' } },
        }),
      ],
      [remoteCreate],
    );

    expect(
      convertLocalDeleteRemoteUpdatesToLww(conflict, {
        payloadKey: 'task',
        toLwwUpdateActionType,
      }),
    ).toEqual([remoteCreate]);
  });

  describe('several winners and additive ops (#10380)', () => {
    const DELTA = '[Test] Delta';
    const deleteOp = createOp({
      id: 'local-delete',
      opType: OpType.Delete,
      payload: {
        task: { id: 'task-1', title: 'Deleted', time: 5, subTasks: [{ id: 'sub' }] },
      },
    });
    const delta = (id: string, amount: number): Operation =>
      createOp({ id, actionType: DELTA, payload: { taskId: 'task-1', amount } });
    const rename = (id: string, title: string): Operation =>
      createOp({ id, payload: { task: { id: 'task-1', changes: { title } } } });
    const options = {
      payloadKey: 'task',
      toLwwUpdateActionType,
      toBaseEntity: (entity: Record<string, unknown>): Record<string, unknown> => {
        const rest = { ...entity };
        delete rest['subTasks'];
        return rest;
      },
      applyAdditiveUpdate: (
        entity: Record<string, unknown>,
        op: Operation,
      ): Record<string, unknown> | undefined =>
        op.actionType === DELTA
          ? {
              ...entity,
              time:
                (entity['time'] as number) +
                ((op.payload as { amount: number }).amount ?? 0),
            }
          : undefined,
    };
    const states = (ops: Operation[]): unknown[] =>
      ops.map((op) => (op.payload as { actionPayload: unknown }).actionPayload);

    it('applies an additive op instead of reading its arguments as fields', () => {
      const result = convertLocalDeleteRemoteUpdatesToLww(
        createConflict([deleteOp], [delta('d1', 2)]),
        options,
      );

      expect(states(result)).toEqual([{ id: 'task-1', title: 'Deleted', time: 7 }]);
      expect(result[0].payload).toEqual(
        expect.objectContaining({
          lwwUpdateMode: 'replace',
          recreatesEntityAfterDelete: true,
        }),
      );
    });

    it('gives every converted op the state after all winners, applied in order', () => {
      const result = convertLocalDeleteRemoteUpdatesToLww(
        createConflict(
          [deleteOp],
          [delta('d1', 2), rename('r1', 'Renamed'), delta('d2', 3)],
        ),
        options,
      );

      expect(result.map((op) => op.id)).toEqual(['d1', 'r1', 'd2']);
      const final = { id: 'task-1', title: 'Renamed', time: 10 };
      expect(states(result)).toEqual([final, final, final]);
    });

    it('folds nothing without a deleted entity: a replacement stays, the rest cannot recreate', () => {
      const replacement = createOp({
        id: 'remote-lww',
        actionType: '[TASK] LWW Update',
        payload: {
          actionPayload: { id: 'task-1', title: 'Snapshot', time: 1 },
          entityChanges: [],
          lwwUpdateMode: 'replace',
        },
      });
      const later = rename('r1', 'Renamed');
      const missing: string[] = [];
      const result = convertLocalDeleteRemoteUpdatesToLww(
        createConflict(
          [createOp({ id: 'local-delete', opType: OpType.Delete, payload: {} })],
          [replacement, later],
        ),
        { ...options, onMissingBaseEntity: ({ remoteOp }) => missing.push(remoteOp.id) },
      );

      expect(result).toEqual([
        {
          ...replacement,
          payload: {
            ...(replacement.payload as object),
            recreatesEntityAfterDelete: true,
          },
        },
        later,
      ]);
      expect(missing).toEqual(['r1']);
    });

    it('lets a replacement winner reset the state the later winners build on', () => {
      const replacement = createOp({
        id: 'remote-lww',
        actionType: '[TASK] LWW Update',
        payload: {
          actionPayload: { id: 'task-1', title: 'Snapshot', time: 1 },
          entityChanges: [],
          lwwUpdateMode: 'replace',
        },
      });
      const result = convertLocalDeleteRemoteUpdatesToLww(
        createConflict([deleteOp], [delta('d0', 4), replacement, delta('d1', 2)]),
        options,
      );

      const final = { id: 'task-1', title: 'Snapshot', time: 3 };
      expect(states(result)).toEqual([final, final, final]);
    });
  });
});

describe('buildEntityFrontier', () => {
  it('merges applied frontier with pending op clocks', () => {
    const result = buildEntityFrontier('TASK:task-1', {
      appliedFrontier: { clientA: 1 },
      localOpsForEntity: [
        createOp({ vectorClock: { clientA: 2, clientB: 1 } }),
        createOp({ vectorClock: { clientC: 3 } }),
      ],
      snapshotVectorClock: { snapshotClient: 1 },
      snapshotEntityKeys: new Set(['TASK:task-1']),
    });

    expect(result).toEqual({ clientA: 2, clientB: 1, clientC: 3 });
  });

  it('uses snapshot clock only for entities that existed in new-format snapshots', () => {
    expect(
      buildEntityFrontier('TASK:task-1', {
        appliedFrontier: undefined,
        localOpsForEntity: [],
        snapshotVectorClock: { snapshotClient: 4 },
        snapshotEntityKeys: new Set(['TASK:task-1']),
      }),
    ).toEqual({ snapshotClient: 4 });

    expect(
      buildEntityFrontier('TASK:new-task', {
        appliedFrontier: undefined,
        localOpsForEntity: [],
        snapshotVectorClock: { snapshotClient: 4 },
        snapshotEntityKeys: new Set(['TASK:task-1']),
      }),
    ).toEqual({});
  });

  it('uses old-format snapshot clock only when an applied frontier exists', () => {
    expect(
      buildEntityFrontier('TASK:task-1', {
        appliedFrontier: { clientA: 1 },
        localOpsForEntity: [],
        snapshotVectorClock: { snapshotClient: 4 },
        snapshotEntityKeys: undefined,
      }),
    ).toEqual({ clientA: 1 });

    expect(
      buildEntityFrontier('TASK:new-task', {
        appliedFrontier: undefined,
        localOpsForEntity: [],
        snapshotVectorClock: { snapshotClient: 4 },
        snapshotEntityKeys: undefined,
      }),
    ).toEqual({});
  });
});

describe('adjustForClockCorruption', () => {
  it('leaves comparisons unchanged when corruption is not suspected', () => {
    expect(
      adjustForClockCorruption({
        comparison: 'LESS_THAN',
        entityKey: 'TASK:task-1',
        pendingOpsCount: 0,
        hasNoSnapshotClock: true,
        localFrontierIsEmpty: true,
      }),
    ).toBe('LESS_THAN');

    expect(
      adjustForClockCorruption({
        comparison: 'GREATER_THAN',
        entityKey: 'TASK:task-1',
        pendingOpsCount: 1,
        hasNoSnapshotClock: false,
        localFrontierIsEmpty: true,
      }),
    ).toBe('GREATER_THAN');
  });

  it('converts unsafe comparisons to concurrent when corruption is suspected', () => {
    const logger = createLogger();
    const onPotentialCorruption = vi.fn();

    expect(
      adjustForClockCorruption({
        comparison: 'LESS_THAN',
        entityKey: 'TASK:task-1',
        pendingOpsCount: 2,
        hasNoSnapshotClock: true,
        localFrontierIsEmpty: true,
        logger,
        onPotentialCorruption,
      }),
    ).toBe('CONCURRENT');
    expect(onPotentialCorruption).toHaveBeenCalledWith(
      'Clock corruption detected for entity TASK:task-1: has 2 pending ops but no snapshot clock and empty local frontier',
    );
    expect(logger.warn).toHaveBeenCalledWith(
      'sync-core: converting LESS_THAN to CONCURRENT for clock corruption',
      { entityKey: 'TASK:task-1', pendingOpsCount: 2 },
    );

    expect(
      adjustForClockCorruption({
        comparison: 'GREATER_THAN',
        entityKey: 'TASK:task-1',
        pendingOpsCount: 1,
        hasNoSnapshotClock: true,
        localFrontierIsEmpty: true,
      }),
    ).toBe('CONCURRENT');
  });

  it('leaves already safe comparisons unchanged even when corruption is suspected', () => {
    expect(
      adjustForClockCorruption({
        comparison: 'CONCURRENT',
        entityKey: 'TASK:task-1',
        pendingOpsCount: 1,
        hasNoSnapshotClock: true,
        localFrontierIsEmpty: true,
      }),
    ).toBe('CONCURRENT');
    expect(
      adjustForClockCorruption({
        comparison: 'EQUAL',
        entityKey: 'TASK:task-1',
        pendingOpsCount: 1,
        hasNoSnapshotClock: true,
        localFrontierIsEmpty: true,
      }),
    ).toBe('EQUAL');
  });
});
