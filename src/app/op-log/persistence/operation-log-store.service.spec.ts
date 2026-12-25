import { fakeAsync, TestBed, tick } from '@angular/core/testing';
import { CURRENT_SCHEMA_VERSION } from './schema-migration.service';
import { IDBPDatabase, unwrap } from 'idb';
import { forceCloseDatabase } from 'fake-indexeddb';
import { ImportBackupRef, OperationLogStoreService } from './operation-log-store.service';
import { IMPORT_BACKUP_RING_SIZE } from './import-backup-ring.util';
import { VectorClockService } from '../sync/vector-clock.service';
import {
  ActionType,
  Operation,
  OperationLogEntry,
  OpType,
  EntityType,
  VectorClock,
} from '../core/operation.types';
import { uuidv7 } from '../../util/uuid-v7';
import {
  compareVectorClocks,
  incrementVectorClock,
  limitVectorClockSize,
  VectorClockComparison,
} from '../../core/util/vector-clock';
import { CLIENT_ID_PROVIDER, ClientIdProvider } from '../util/client-id.provider';
import { OP_LOG_DB_ADAPTER_FACTORY } from './op-log-db-adapter.token';
import { OpLogDbAdapter } from './op-log-db-adapter';
import {
  IDB_OPEN_RETRIES,
  IDB_OPEN_RETRIES_NON_LOCK,
  IDB_OPEN_RETRY_BASE_DELAY_MS,
  LOCK_NAMES,
  MAX_VECTOR_CLOCK_SIZE,
} from '../core/operation-log.const';
import { IndexedDBOpenError } from '../core/errors/indexed-db-open.error';
import {
  FULL_STATE_OPS_META_KEY,
  OPS_INDEXES,
  SINGLETON_KEY,
  STORE_NAMES,
} from './db-keys.const';
import { ArchiveModel } from '../../features/time-tracking/time-tracking.model';
import { LockService } from '../sync/lock.service';

describe('OperationLogStoreService', () => {
  let service: OperationLogStoreService;
  let vectorClockService: VectorClockService;
  let lockService: LockService;
  const mockClientIdProvider: ClientIdProvider = {
    loadClientId: () => Promise.resolve('testClient'),
    getOrGenerateClientId: () => Promise.resolve('testClient'),
    clearCache: () => {},
  };

  // Helper to create test operations
  const createTestOperation = (overrides: Partial<Operation> = {}): Operation => ({
    id: uuidv7(),
    actionType: '[Task] Update' as ActionType,
    opType: OpType.Update,
    entityType: 'TASK' as EntityType,
    entityId: 'task1',
    payload: { title: 'Test Task' },
    clientId: 'testClient',
    vectorClock: { testClient: 1 },
    timestamp: Date.now(),
    schemaVersion: 1,
    ...overrides,
  });

  const createImportOp = (clientId: string, counter: number): Operation =>
    createTestOperation({
      opType: OpType.SyncImport,
      entityType: 'ALL' as EntityType,
      entityId: undefined,
      clientId,
      vectorClock: { [clientId]: counter },
    });

  const createBusyClientOps = (count: number): Operation[] =>
    Array.from({ length: count }, (_, i) =>
      createTestOperation({
        clientId: `busyClient_${i}`,
        vectorClock: { [`busyClient_${i}`]: 100 + i },
      }),
    );

  // A >MAX clock whose lowest counters belong to the ids under test — the
  // shape where uploader/author protection is load-bearing (#9096).
  const createBloatedClock = (lowCounterEntries: VectorClock): VectorClock => {
    const clock: VectorClock = { ...lowCounterEntries };
    for (let i = 0; i < MAX_VECTOR_CLOCK_SIZE + 5; i++) {
      clock[`bloatClient_${i}`] = 100 + i;
    }
    return clock;
  };

  beforeEach(async () => {
    TestBed.configureTestingModule({
      providers: [
        OperationLogStoreService,
        VectorClockService,
        { provide: CLIENT_ID_PROVIDER, useValue: mockClientIdProvider },
      ],
    });
    service = TestBed.inject(OperationLogStoreService);
    vectorClockService = TestBed.inject(VectorClockService);
    lockService = TestBed.inject(LockService);
    await service.init();
    // Clear all data from previous tests to ensure test isolation
    await service._clearAllDataForTesting();
  });

  describe('initialization', () => {
    it('should initialize successfully', () => {
      expect(service).toBeTruthy();
    });

    it('should handle concurrent initialization calls safely', async () => {
      // Reset module to get a truly fresh (un-initialized) service instance
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          OperationLogStoreService,
          VectorClockService,
          { provide: CLIENT_ID_PROVIDER, useValue: mockClientIdProvider },
        ],
      });
      const freshService = TestBed.inject(OperationLogStoreService);

      // Call init multiple times concurrently on a fresh instance
      const initPromises = [
        freshService.init(),
        freshService.init(),
        freshService.init(),
      ];

      // All should resolve without error
      await expectAsync(Promise.all(initPromises)).toBeResolved();
    });
  });

  describe('init connection adoption', () => {
    // Build a fresh service whose adapter comes from the given factory.
    const freshServiceWith = (adapter: OpLogDbAdapter): OperationLogStoreService => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          OperationLogStoreService,
          { provide: CLIENT_ID_PROVIDER, useValue: mockClientIdProvider },
          { provide: OP_LOG_DB_ADAPTER_FACTORY, useValue: () => adapter },
        ],
      });
      return TestBed.inject(OperationLogStoreService);
    };

    it('opens + adopts a connection for the adapter', async () => {
      const adoptSpy = jasmine.createSpy('adoptConnection');
      const adapter = {
        adoptConnection: adoptSpy,
      } as unknown as OpLogDbAdapter;
      const svc = freshServiceWith(adapter);
      const fakeDb = { addEventListener: (): void => {} };
      spyOn(
        svc as unknown as { _openDbOnce: () => Promise<unknown> },
        '_openDbOnce',
      ).and.resolveTo(fakeDb);

      await svc.init();

      // The adapter's schema comes from the IDB upgrade on the adopted connection.
      expect(adoptSpy).toHaveBeenCalledWith(fakeDb);
      expect((svc as unknown as { _db: unknown })._db).toBe(fakeDb);
    });

    // #9187: an older build opening a database a newer build upgraded gets a
    // VersionError. The version numbers can't change while we run, so the
    // retry budget only delays the explanation behind a white screen.
    it('fails fast without retrying when the downgrade barrier rejects the open', async () => {
      const adapter = {
        adoptConnection: jasmine.createSpy('adoptConnection'),
      } as unknown as OpLogDbAdapter;
      const svc = freshServiceWith(adapter);
      const openSpy = spyOn(
        svc as unknown as { _openDbOnce: () => Promise<unknown> },
        '_openDbOnce',
      ).and.rejectWith(
        new DOMException(
          'The requested version (7) is less than the existing version (10).',
          'VersionError',
        ),
      );

      await expectAsync(svc.init()).toBeRejectedWithError(/Failed to open IndexedDB/);

      // Exactly one attempt — no exponential-backoff budget burned.
      expect(openSpy).toHaveBeenCalledTimes(1);
      // NOTE: without the fail-fast break this spec dies on the 2s jasmine
      // timeout (src/test.ts) rather than on the assertion above, because the
      // non-lock budget sleeps 1s+2s+4s. Do NOT "repair" a slow run here by
      // raising DEFAULT_TIMEOUT_INTERVAL — that would turn this into a
      // 7-second passing test that no longer guards anything.
    });
  });

  describe('connection lifecycle handlers', () => {
    // Open the connection through the lazy `_ensureInit()` path so `_initPromise`
    // is genuinely populated (the `beforeEach` above uses a direct `init()`,
    // which leaves it unset — making an `_initPromise` assertion vacuous).
    const openViaLazyInit = async (): Promise<void> => {
      (service as any)._db = undefined;
      (service as any)._initPromise = undefined;
      await service.getLastSeq();
    };

    it('closes the connection and clears cached state on versionchange, then reopens', async () => {
      await openViaLazyInit();
      expect((service as any)._db).toBeDefined();
      expect((service as any)._initPromise).toBeDefined();

      const raw = unwrap((service as any)._db as IDBPDatabase);
      // fake-indexeddb's FakeEventTarget rejects native DOM `Event` (no
      // `initialized` flag), so dispatch its own `IDBVersionChangeEvent`
      // (installed globally by `fake-indexeddb/auto`) which derives from
      // the polyfill's `FakeEvent`.
      raw.dispatchEvent(
        new IDBVersionChangeEvent('versionchange', { oldVersion: 1, newVersion: 2 }),
      );

      // The handler runs synchronously: cached state cleared and the
      // connection actually closed (so it cannot block a schema upgrade).
      expect((service as any)._db).toBeUndefined();
      expect((service as any)._initPromise).toBeUndefined();
      let txError: unknown;
      try {
        raw.transaction(STORE_NAMES.OPS, 'readonly');
      } catch (e) {
        txError = e;
      }
      expect((txError as DOMException | undefined)?.name).toBe('InvalidStateError');

      // The next access transparently reopens the connection.
      await expectAsync(service.getLastSeq()).toBeResolved();
    });

    it('clears cached state on the browser close event, then reopens', async () => {
      await openViaLazyInit();

      const raw = unwrap((service as any)._db as IDBPDatabase);
      // Drive the spec-compliant forced-close path; fake-indexeddb fires a real
      // `close` event through its internal pipeline (unlike dispatchEvent of a
      // synthetic DOM Event, which its FakeEventTarget shim rejects). The cast
      // works around an incorrect `(db: typeof FDBDatabase)` type declaration
      // in fake-indexeddb's types.d.ts — the runtime expects an instance.
      forceCloseDatabase(raw as unknown as Parameters<typeof forceCloseDatabase>[0]);
      // Let queued tasks (connection bookkeeping) settle before reopening.
      await new Promise((r) => setTimeout(r, 0));

      expect((service as any)._db).toBeUndefined();
      expect((service as any)._initPromise).toBeUndefined();
      await expectAsync(service.getLastSeq()).toBeResolved();
    });
  });

  describe('unsynced/synced/rejected transitions', () => {
    it('should expose unsynced, synced, and rejected transitions through service methods', async () => {
      const port: Pick<
        OperationLogStoreService,
        'getUnsynced' | 'markSynced' | 'markRejected'
      > = service;
      const syncedOp = createTestOperation({ entityId: 'synced-task' });
      const rejectedOp = createTestOperation({ entityId: 'rejected-task' });

      await service.append(syncedOp);
      await service.append(rejectedOp);

      const initialUnsynced = await port.getUnsynced();
      expect(initialUnsynced.map((entry) => entry.op.id)).toEqual([
        syncedOp.id,
        rejectedOp.id,
      ]);

      const syncedEntry = initialUnsynced.find((entry) => entry.op.id === syncedOp.id);
      expect(syncedEntry).toBeDefined();
      if (!syncedEntry) {
        fail('Expected synced operation entry to exist');
        return;
      }

      await port.markSynced([syncedEntry.seq]);
      await port.markRejected([rejectedOp.id]);

      expect(await port.getUnsynced()).toEqual([]);
    });
  });

  describe('append', () => {
    it('should append operation to log', async () => {
      const op = createTestOperation();
      await service.append(op);

      const ops = await service.getOpsAfterSeq(0);
      expect(ops.length).toBe(1);
      expect(ops[0].op.id).toBe(op.id);
    });

    it('should auto-increment sequence number', async () => {
      const op1 = createTestOperation({ entityId: 'task1' });
      const op2 = createTestOperation({ entityId: 'task2' });
      const op3 = createTestOperation({ entityId: 'task3' });

      await service.append(op1);
      await service.append(op2);
      await service.append(op3);

      const ops = await service.getOpsAfterSeq(0);
      expect(ops.length).toBe(3);
      expect(ops[0].seq).toBeLessThan(ops[1].seq);
      expect(ops[1].seq).toBeLessThan(ops[2].seq);
    });

    it('should set appliedAt timestamp', async () => {
      const beforeTime = Date.now();
      const op = createTestOperation();
      await service.append(op);
      const afterTime = Date.now();

      const ops = await service.getOpsAfterSeq(0);
      expect(ops[0].appliedAt).toBeGreaterThanOrEqual(beforeTime);
      expect(ops[0].appliedAt).toBeLessThanOrEqual(afterTime);
    });

    it('should set source to local by default', async () => {
      const op = createTestOperation();
      await service.append(op);

      const ops = await service.getOpsAfterSeq(0);
      expect(ops[0].source).toBe('local');
      expect(ops[0].syncedAt).toBeUndefined();
    });

    it('should set syncedAt when source is remote', async () => {
      const op = createTestOperation();
      await service.append(op, 'remote');

      const ops = await service.getOpsAfterSeq(0);
      expect(ops[0].source).toBe('remote');
      expect(ops[0].syncedAt).toBeDefined();
    });

    it('should atomically append a legacy recovery with its snapshot and clock', async () => {
      const op = createTestOperation({
        id: 'legacy-recovery-op',
        vectorClock: { testClient: 7 },
      });
      const state = { task: { ids: ['task-1'] } };

      const seq = await service.appendRecoveryOperationAndSnapshot(op, state);

      expect((await service.getOpById(op.id))?.seq).toBe(seq);
      expect(await service.loadStateCache()).toEqual(
        jasmine.objectContaining({
          state,
          lastAppliedOpSeq: seq,
          vectorClock: op.vectorClock,
          schemaVersion: op.schemaVersion,
        }),
      );
      expect(await service.getVectorClock()).toEqual(op.vectorClock);
    });

    it('should preserve the full recovery clock in the atomic replay anchor', async () => {
      const vectorClock = createBloatedClock({ testClient: 1 });
      const op = createTestOperation({
        id: 'legacy-recovery-full-clock-op',
        vectorClock,
      });

      await service.appendRecoveryOperationAndSnapshot(op, { task: {} });

      expect((await service.loadStateCache())?.vectorClock).toEqual(vectorClock);
      expect(await service.getVectorClock()).toEqual(vectorClock);
    });

    it('should rebase a stale replay anchor onto the durable clock', async () => {
      await service.setVectorClock({ testClient: 2, concurrentClient: 4 });
      const op = createTestOperation({ vectorClock: { testClient: 1 } });

      await service.appendOperationAndSnapshot(op, 'local', {
        state: { task: {} },
        vectorClock: op.vectorClock,
        compactedAt: Date.now(),
      });

      const expectedClock = { testClient: 3, concurrentClient: 4 };
      expect((await service.getOpById(op.id))?.op.vectorClock).toEqual(expectedClock);
      expect((await service.loadStateCache())?.vectorClock).toEqual(expectedClock);
      expect(await service.getVectorClock()).toEqual(expectedClock);
    });

    it('should roll back the recovery operation when its snapshot write fails', async () => {
      const op = createTestOperation({ id: 'failed-legacy-recovery-op' });
      const adapter = (
        service as unknown as {
          _adapter: OpLogDbAdapter;
        }
      )._adapter;
      const originalTransaction = adapter.transaction.bind(adapter);
      spyOn(adapter, 'transaction').and.callFake(async (stores, mode, callback) =>
        originalTransaction(stores, mode, async (tx) => {
          const failingTx = new Proxy(tx, {
            get: (target, property): unknown => {
              if (property === 'put') {
                return async (store: string, value: unknown, key?: string | number) => {
                  if (store === STORE_NAMES.STATE_CACHE) {
                    throw new Error('injected recovery snapshot failure');
                  }
                  return target.put(store, value, key);
                };
              }
              const value = Reflect.get(target, property);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
          return callback(failingTx);
        }),
      );

      await expectAsync(
        service.appendRecoveryOperationAndSnapshot(op, { task: {} }),
      ).toBeRejectedWithError('injected recovery snapshot failure');

      expect(await service.getOpsAfterSeq(0)).toEqual([]);
      expect(await service.loadStateCache()).toBeNull();
    });

    it('should roll back the recovery operation and snapshot when its clock write fails', async () => {
      const op = createTestOperation({ id: 'failed-recovery-clock-op' });
      const adapter = (
        service as unknown as {
          _adapter: OpLogDbAdapter;
        }
      )._adapter;
      const originalTransaction = adapter.transaction.bind(adapter);
      spyOn(adapter, 'transaction').and.callFake(async (stores, mode, callback) =>
        originalTransaction(stores, mode, async (tx) => {
          const failingTx = new Proxy(tx, {
            get: (target, property): unknown => {
              if (property === 'put') {
                return async (store: string, value: unknown, key?: string | number) => {
                  if (store === STORE_NAMES.VECTOR_CLOCK) {
                    throw new Error('injected recovery clock failure');
                  }
                  return target.put(store, value, key);
                };
              }
              const value = Reflect.get(target, property);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
          return callback(failingTx);
        }),
      );

      await expectAsync(
        service.appendRecoveryOperationAndSnapshot(op, { task: {} }),
      ).toBeRejectedWithError('injected recovery clock failure');

      expect(await service.getOpsAfterSeq(0)).toEqual([]);
      expect(await service.loadStateCache()).toBeNull();
      expect(await service.getVectorClock()).toBeNull();
    });
  });

  describe('hasOp', () => {
    it('should return true for existing operations', async () => {
      const op = createTestOperation();
      await service.append(op);

      expect(await service.hasOp(op.id)).toBe(true);
    });

    it('should return false for non-existing operations', async () => {
      expect(await service.hasOp('nonExistentId')).toBe(false);
    });
  });

  describe('getOpsAfterSeq', () => {
    it('should return all operations after given sequence', async () => {
      const op1 = createTestOperation({ entityId: 'task1' });
      const op2 = createTestOperation({ entityId: 'task2' });
      const op3 = createTestOperation({ entityId: 'task3' });

      await service.append(op1);
      await service.append(op2);
      await service.append(op3);

      const allOps = await service.getOpsAfterSeq(0);
      expect(allOps.length).toBe(3);

      // Get ops after the first one
      const opsAfterFirst = await service.getOpsAfterSeq(allOps[0].seq);
      expect(opsAfterFirst.length).toBe(2);
    });

    it('should return empty array if no ops after sequence', async () => {
      const op = createTestOperation();
      await service.append(op);

      const ops = await service.getOpsAfterSeq(0);
      const opsAfterLast = await service.getOpsAfterSeq(ops[0].seq);
      expect(opsAfterLast.length).toBe(0);
    });
  });

  describe('countOps', () => {
    it('should return 0 when the op-log is empty', async () => {
      expect(await service.countOps()).toBe(0);
    });

    it('should return the total number of stored operations', async () => {
      await service.append(createTestOperation({ entityId: 'task1' }));
      await service.append(createTestOperation({ entityId: 'task2' }));
      await service.append(createTestOperation({ entityId: 'task3' }));

      expect(await service.countOps()).toBe(3);
    });
  });

  describe('getUnsynced', () => {
    it('should return only unsynced local operations', async () => {
      const localOp = createTestOperation({ entityId: 'localTask' });
      const remoteOp = createTestOperation({ entityId: 'remoteTask' });

      await service.append(localOp, 'local');
      await service.append(remoteOp, 'remote');

      const unsynced = await service.getUnsynced();
      expect(unsynced.length).toBe(1);
      expect(unsynced[0].op.entityId).toBe('localTask');
    });

    it('should exclude rejected operations', async () => {
      const op1 = createTestOperation({ entityId: 'task1' });
      const op2 = createTestOperation({ entityId: 'task2' });

      await service.append(op1);
      await service.append(op2);
      await service.markRejected([op1.id]);

      const unsynced = await service.getUnsynced();
      expect(unsynced.length).toBe(1);
      expect(unsynced[0].op.entityId).toBe('task2');
    });
  });

  describe('getUnsyncedByEntity', () => {
    it('should group unsynced ops by entity', async () => {
      const taskOp1 = createTestOperation({
        entityType: 'TASK' as EntityType,
        entityId: 'task1',
      });
      const taskOp2 = createTestOperation({
        entityType: 'TASK' as EntityType,
        entityId: 'task1',
      });
      const projectOp = createTestOperation({
        entityType: 'PROJECT' as EntityType,
        entityId: 'proj1',
      });

      await service.append(taskOp1);
      await service.append(taskOp2);
      await service.append(projectOp);

      const unsyncedByEntity = await service.getUnsyncedByEntity();
      expect(unsyncedByEntity.get('TASK:task1')?.length).toBe(2);
      expect(unsyncedByEntity.get('PROJECT:proj1')?.length).toBe(1);
    });
  });

  describe('getAppliedOpIds', () => {
    it('should return set of all operation IDs', async () => {
      const op1 = createTestOperation({ entityId: 'task1' });
      const op2 = createTestOperation({ entityId: 'task2' });

      await service.append(op1);
      await service.append(op2);

      const appliedIds = await service.getAppliedOpIds();
      expect(appliedIds.has(op1.id)).toBe(true);
      expect(appliedIds.has(op2.id)).toBe(true);
      expect(appliedIds.size).toBe(2);
    });
  });

  describe('saveCatchUpStateCache', () => {
    const snapshot = {
      state: { task: { ids: ['t1'] } },
      lastAppliedOpSeq: 0,
      vectorClock: { remoteClient: 5 },
      compactedAt: 1,
      schemaVersion: 1,
    };
    const catchUpOp = (id: string, counter: number): Operation =>
      createTestOperation({
        id,
        clientId: 'remoteClient',
        vectorClock: { remoteClient: counter },
      });
    const opA = catchUpOp('op-a', 3);
    const opB = catchUpOp('op-b', 7);

    it('records the catch-up ops as applied and synced with the state cache', async () => {
      await service.saveCatchUpStateCache(snapshot, [opA, opB]);

      expect((await service.loadStateCache())?.state).toEqual(snapshot.state);
      const appliedIds = await service.getAppliedOpIds();
      expect(appliedIds.has('op-a')).toBe(true);
      expect(appliedIds.has('op-b')).toBe(true);
      expect(await service.hasSyncedOps()).toBe(true);
    });

    // One transaction: a crash before it leaves neither the state nor the clock ahead.
    it('merges the clocks of the catch-up ops with the state cache', async () => {
      await service.setVectorClock({ testClient: 2 });

      await service.saveCatchUpStateCache(snapshot, [opA, opB]);

      service.clearVectorClockCache();
      const expected = { testClient: 2, remoteClient: 7 };
      expect(await service.getVectorClock()).toEqual(expected);
      expect((await service.loadStateCache())?.vectorClock).toEqual(expected);
    });

    it('adds the ops to applied ids that were already loaded', async () => {
      await service.getAppliedOpIds();

      await service.saveCatchUpStateCache(snapshot, [opA]);

      expect((await service.getAppliedOpIds()).has('op-a')).toBe(true);
    });

    // A failed cursor save re-downloads the earlier batch too, so its ids must survive.
    it('keeps the ops of an earlier catch-up', async () => {
      await service.saveCatchUpStateCache(snapshot, [opA]);
      await service.saveCatchUpStateCache(snapshot, [opB]);

      const appliedIds = await service.getAppliedOpIds();
      expect(appliedIds.has('op-a')).toBe(true);
      expect(appliedIds.has('op-b')).toBe(true);
    });

    it('is dropped with the ops when the log is cleared', async () => {
      await service.saveCatchUpStateCache(snapshot, [opA]);

      await service.clearAllOperations();

      expect((await service.getAppliedOpIds()).has('op-a')).toBe(false);
      expect(await service.hasSyncedOps()).toBe(false);
    });

    it('is dropped when remote state replaces the log', async () => {
      const emptyArchive = {
        task: { ids: [], entities: {} },
        timeTracking: { project: {}, tag: {} },
        lastTimeTrackingFlush: 0,
      } as unknown as ArchiveModel;
      await service.saveCatchUpStateCache(snapshot, [opA]);

      await service.runRemoteStateReplacement({
        baselineState: { task: { ids: [], entities: {} } },
        vectorClock: { remote: 1 },
        schemaVersion: 1,
        snapshotEntityKeys: [],
        archiveYoung: emptyArchive,
        archiveOld: emptyArchive,
      });

      expect((await service.getAppliedOpIds()).has('op-a')).toBe(false);
    });

    it('is dropped when a backup restore replaces the log', async () => {
      await service.saveCatchUpStateCache(snapshot, [opA]);

      await service.runDestructiveStateReplacement({
        syncImportOp: createTestOperation({
          opType: OpType.BackupImport,
          entityType: 'ALL' as EntityType,
          entityId: 'restored-backup',
          payload: { task: { ids: [], entities: {} } },
        }),
        snapshotEntityKeys: [],
      });

      expect((await service.getAppliedOpIds()).has('op-a')).toBe(false);
    });
  });

  describe('markSynced', () => {
    it('should update syncedAt timestamp for given sequences', async () => {
      const op1 = createTestOperation({ entityId: 'task1' });
      const op2 = createTestOperation({ entityId: 'task2' });

      await service.append(op1);
      await service.append(op2);

      const ops = await service.getOpsAfterSeq(0);
      expect(ops[0].syncedAt).toBeUndefined();

      await service.markSynced([ops[0].seq]);

      const opsAfterMark = await service.getOpsAfterSeq(0);
      expect(opsAfterMark[0].syncedAt).toBeDefined();
      expect(opsAfterMark[1].syncedAt).toBeUndefined();
    });
  });

  describe('markRejected', () => {
    it('should update rejectedAt timestamp for given operation IDs', async () => {
      const op = createTestOperation();
      await service.append(op);

      const opsBefore = await service.getOpsAfterSeq(0);
      expect(opsBefore[0].rejectedAt).toBeUndefined();

      await service.markRejected([op.id]);

      const opsAfter = await service.getOpsAfterSeq(0);
      expect(opsAfter[0].rejectedAt).toBeDefined();
    });
  });

  describe('deleteOpsWhere', () => {
    it('should delete operations matching predicate', async () => {
      const op1 = createTestOperation({ actionType: '[Task] Create' as ActionType });
      const op2 = createTestOperation({ actionType: '[Task] Update' as ActionType });
      const op3 = createTestOperation({ actionType: '[Task] Create' as ActionType });

      await service.append(op1);
      await service.append(op2);
      await service.append(op3);

      await service.deleteOpsWhere(
        (entry) => entry.op.actionType === ('[Task] Create' as ActionType),
      );

      const remaining = await service.getOpsAfterSeq(0);
      expect(remaining.length).toBe(1);
      expect(remaining[0].op.actionType).toBe('[Task] Update' as ActionType);
    });

    it('should clear full-state metadata when deleting a full-state op', async () => {
      const syncImportOp = createTestOperation({
        opType: OpType.SyncImport,
        entityType: 'ALL' as EntityType,
        entityId: undefined,
      });
      await service.append(syncImportOp);
      expect((await service.getLatestFullStateOpEntry())?.op.id).toBe(syncImportOp.id);

      const adapter = (
        service as unknown as {
          _adapter: OpLogDbAdapter;
        }
      )._adapter;
      const transactionSpy = spyOn(adapter, 'transaction').and.callThrough();

      await service.deleteOpsWhere((entry) => entry.op.id === syncImportOp.id);

      spyOn(adapter, 'iterate').and.callThrough();

      expect(await service.getLatestFullStateOpEntry()).toBeUndefined();
      expect(transactionSpy).toHaveBeenCalledWith(
        [STORE_NAMES.OPS, STORE_NAMES.META],
        'readwrite',
        jasmine.any(Function),
      );
      expect(adapter.iterate).not.toHaveBeenCalled();
    });
  });

  describe('getLastSeq', () => {
    it('should return 0 when no operations exist', async () => {
      const lastSeq = await service.getLastSeq();
      expect(lastSeq).toBe(0);
    });

    it('should return last sequence number', async () => {
      const op1 = createTestOperation({ entityId: 'task1' });
      const op2 = createTestOperation({ entityId: 'task2' });

      await service.append(op1);
      await service.append(op2);

      const allOps = await service.getOpsAfterSeq(0);
      const lastSeq = await service.getLastSeq();
      expect(lastSeq).toBe(allOps[allOps.length - 1].seq);
    });
  });

  describe('getFirstOpEntry', () => {
    it('should return undefined when no operations exist', async () => {
      expect(await service.getFirstOpEntry()).toBeUndefined();
    });

    it('should return the lowest-seq entry, decoded', async () => {
      const first = createTestOperation({ entityId: 'task1' });
      const second = createTestOperation({ entityId: 'task2' });
      const firstSeq = await service.append(first, 'local');
      await service.append(second, 'local');

      const entry = await service.getFirstOpEntry();

      expect(entry?.seq).toBe(firstSeq);
      expect(entry?.op.id).toBe(first.id);
      expect(entry?.op.entityId).toBe('task1');
      expect(entry?.source).toBe('local');
    });

    it('pushes a limit of 1 into the adapter scan so SQLite reads a single row (#9932)', async () => {
      await service.append(createTestOperation({ entityId: 'task1' }), 'local');
      const adapter = (service as unknown as { _adapter: OpLogDbAdapter })._adapter;
      const iterateSpy = spyOn(adapter, 'iterate').and.callThrough();

      await service.getFirstOpEntry();

      expect(iterateSpy).toHaveBeenCalledOnceWith(
        STORE_NAMES.OPS,
        jasmine.objectContaining({ mode: 'readonly', limit: 1 }),
        jasmine.any(Function),
      );
    });
  });

  describe('getLatestFullStateOpEntry', () => {
    it('should read latest full-state op via metadata without scanning ops', async () => {
      const oldImport = createTestOperation({
        id: '01900000-0000-7000-8000-000000000001',
        opType: OpType.SyncImport,
        entityType: 'ALL' as EntityType,
        entityId: undefined,
      });
      const regularOp = createTestOperation({
        id: '01900000-0000-7000-8000-000000000002',
      });
      const latestImport = createTestOperation({
        id: '01900000-0000-7000-8000-000000000003',
        opType: OpType.BackupImport,
        entityType: 'ALL' as EntityType,
        entityId: undefined,
      });

      await service.append(oldImport);
      await service.append(regularOp);
      await service.append(latestImport, 'remote');

      const adapter = (
        service as unknown as {
          _adapter: OpLogDbAdapter;
        }
      )._adapter;
      spyOn(adapter, 'iterate').and.callThrough();

      const latestEntry = await service.getLatestFullStateOpEntry();

      expect(latestEntry?.op.id).toBe(latestImport.id);
      expect(latestEntry?.source).toBe('remote');
      expect(latestEntry?.syncedAt).toBeDefined();
      expect(adapter.iterate).not.toHaveBeenCalled();
    });

    it('should rebuild missing metadata once and use it for subsequent reads', async () => {
      const latestImport = createTestOperation({
        id: '01900000-0000-7000-8000-000000000011',
        opType: OpType.SyncImport,
        entityType: 'ALL' as EntityType,
        entityId: undefined,
      });
      await service.append(
        createTestOperation({ id: '01900000-0000-7000-8000-000000000010' }),
      );
      await service.append(latestImport);

      const db = (
        service as unknown as {
          db: IDBPDatabase<unknown>;
        }
      ).db;
      await db.delete('meta', 'full_state_ops');

      const adapter = (
        service as unknown as {
          _adapter: OpLogDbAdapter;
        }
      )._adapter;
      spyOn(adapter, 'iterate').and.callThrough();

      expect((await service.getLatestFullStateOpEntry())?.op.id).toBe(latestImport.id);
      expect(adapter.iterate).toHaveBeenCalledTimes(1);

      expect((await service.getLatestFullStateOpEntry())?.op.id).toBe(latestImport.id);
      expect(adapter.iterate).toHaveBeenCalledTimes(1);
    });

    it('should rebuild missing metadata inside a full-state append before recording the new ref', async () => {
      const latestExistingImport = createTestOperation({
        id: '01900000-0000-7000-8000-000000000032',
        opType: OpType.SyncImport,
        entityType: 'ALL' as EntityType,
        entityId: undefined,
      });
      const lowerNewImport = createTestOperation({
        id: '01900000-0000-7000-8000-000000000031',
        opType: OpType.BackupImport,
        entityType: 'ALL' as EntityType,
        entityId: undefined,
      });

      await service.append(latestExistingImport);
      const db = (
        service as unknown as {
          db: IDBPDatabase<unknown>;
        }
      ).db;
      await db.delete(STORE_NAMES.META, FULL_STATE_OPS_META_KEY);

      await service.append(lowerNewImport, 'remote');

      const adapter = (
        service as unknown as {
          _adapter: OpLogDbAdapter;
        }
      )._adapter;
      spyOn(adapter, 'iterate').and.callThrough();

      expect((await service.getLatestFullStateOpEntry())?.op.id).toBe(lowerNewImport.id);
      expect(adapter.iterate).not.toHaveBeenCalled();
    });

    it('should ignore a rejected full-state op when choosing the active baseline', async () => {
      const priorImport = createTestOperation({
        id: '01900000-0000-7000-8000-000000000051',
        opType: OpType.SyncImport,
        entityType: 'ALL' as EntityType,
        entityId: undefined,
      });
      const rejectedRepair = createTestOperation({
        id: '01900000-0000-7000-8000-000000000052',
        opType: OpType.Repair,
        entityType: 'ALL' as EntityType,
        entityId: undefined,
      });

      await service.append(priorImport, 'remote');
      await service.append(rejectedRepair);
      await service.markRejected([rejectedRepair.id]);

      expect((await service.getLatestFullStateOpEntry())?.op.id).toBe(priorImport.id);
    });

    it('should expose the latest rejected local full-state operation as an upload barrier', async () => {
      const rejectedImport = createTestOperation({
        id: '01900000-0000-7000-8000-000000000053',
        opType: OpType.SyncImport,
        entityType: 'ALL' as EntityType,
        entityId: undefined,
      });
      const rejectedRepair = createTestOperation({
        id: '01900000-0000-7000-8000-000000000054',
        opType: OpType.Repair,
        entityType: 'ALL' as EntityType,
        entityId: undefined,
      });
      const rejectedRemoteImport = createTestOperation({
        id: '01900000-0000-7000-8000-000000000055',
        opType: OpType.BackupImport,
        entityType: 'ALL' as EntityType,
        entityId: undefined,
      });

      await service.append(rejectedImport);
      await service.append(rejectedRepair);
      await service.append(rejectedRemoteImport, 'remote');
      await service.markRejected([
        rejectedImport.id,
        rejectedRepair.id,
        rejectedRemoteImport.id,
      ]);

      expect((await service.getLatestRejectedFullStateOpEntry())?.op.id).toBe(
        rejectedRepair.id,
      );
    });

    it('should rebuild malformed metadata instead of throwing', async () => {
      const latestImport = createTestOperation({
        id: '01900000-0000-7000-8000-000000000041',
        opType: OpType.SyncImport,
        entityType: 'ALL' as EntityType,
        entityId: undefined,
      });
      await service.append(latestImport);

      const db = (
        service as unknown as {
          db: IDBPDatabase<unknown>;
        }
      ).db;
      await db.put(STORE_NAMES.META, { refs: 'not-an-array' }, FULL_STATE_OPS_META_KEY);

      const adapter = (
        service as unknown as {
          _adapter: OpLogDbAdapter;
        }
      )._adapter;
      spyOn(adapter, 'iterate').and.callThrough();

      await expectAsync(service.getLatestFullStateOpEntry()).toBeResolved();
      expect((await service.getLatestFullStateOpEntry())?.op.id).toBe(latestImport.id);
      expect(adapter.iterate).toHaveBeenCalledTimes(1);
    });

    it('should delete stale full-state ops via metadata and keep the excluded op', async () => {
      const staleImportA = createTestOperation({
        id: '01900000-0000-7000-8000-000000000021',
        opType: OpType.SyncImport,
        entityType: 'ALL' as EntityType,
        entityId: undefined,
      });
      const staleImportB = createTestOperation({
        id: '01900000-0000-7000-8000-000000000022',
        opType: OpType.Repair,
        entityType: 'ALL' as EntityType,
        entityId: undefined,
      });
      const keepImport = createTestOperation({
        id: '01900000-0000-7000-8000-000000000023',
        opType: OpType.BackupImport,
        entityType: 'ALL' as EntityType,
        entityId: undefined,
      });

      await service.append(staleImportA);
      await service.append(
        createTestOperation({ id: '01900000-0000-7000-8000-000000000024' }),
      );
      await service.append(staleImportB);
      await service.append(keepImport);

      const adapter = (
        service as unknown as {
          _adapter: OpLogDbAdapter;
        }
      )._adapter;
      spyOn(adapter, 'iterate').and.callThrough();

      const deletedCount = await service.clearFullStateOpsExcept([keepImport.id]);

      expect(deletedCount).toBe(2);
      expect((await service.getLatestFullStateOpEntry())?.op.id).toBe(keepImport.id);
      expect((await service.getOpsAfterSeq(0)).map((entry) => entry.op.id)).toEqual([
        '01900000-0000-7000-8000-000000000024',
        keepImport.id,
      ]);
      expect(adapter.iterate).not.toHaveBeenCalled();
    });

    // What #11352 leaves behind: a full-state op whose upload error an older version
    // took for a rejection, and the op that later replaced it.
    const appendRejectedAndReplacement = async (): Promise<void> => {
      const rejected = createImportOp('testClient', 1);
      await service.append(rejected);
      await service.markRejected([rejected.id]);
      const seq = await service.append(createImportOp('testClient', 2));
      await service.markSynced([seq]);
    };

    const adoptFileSnapshot = async (snapshotIncludedOps: Operation[]): Promise<void> => {
      await service.commitFileSnapshotBaseline({
        state: { task: { ids: [], entities: {} } },
        lastAppliedOpSeq: await service.getLastSeq(),
        vectorClock: { testClient: 9 },
        compactedAt: Date.now(),
        snapshotIncludedOps,
      });
    };

    const getOpIds = async (): Promise<string[]> =>
      (await service.getOpsAfterSeq(0)).map((entry) => entry.op.id);

    it('should also delete a rejected full-state op, which would block uploads again', async () => {
      await appendRejectedAndReplacement();
      const keepImport = createImportOp('otherClient', 1);
      await service.append(keepImport, 'remote');

      expect(await service.clearFullStateOpsExcept([keepImport.id])).toBe(2);

      expect(await getOpIds()).toEqual([keepImport.id]);
      expect(await service.getLatestRejectedFullStateOpEntry()).toBeUndefined();
    });

    it('should delete all earlier full-state ops when adopting a file snapshot', async () => {
      await appendRejectedAndReplacement();
      const edit = createTestOperation();
      await service.append(edit, 'remote');
      const importInSnapshot = createImportOp('otherClient', 1);

      await adoptFileSnapshot([importInSnapshot]);

      expect(await getOpIds()).toEqual([edit.id, importInSnapshot.id]);
      expect((await service.getLatestFullStateOpEntry())?.op.id).toBe(
        importInSnapshot.id,
      );
      expect(await service.getLatestRejectedFullStateOpEntry()).toBeUndefined();
    });

    it('should still count as synced when that deletes the only synced op', async () => {
      const seq = await service.append(createImportOp('testClient', 1));
      await service.markSynced([seq]);

      await adoptFileSnapshot([]);

      expect(await getOpIds()).toEqual([]);
      expect(await service.hasSyncedOps()).toBe(true);
    });

    it('should count as synced after adopting a file snapshot without any ops', async () => {
      await adoptFileSnapshot([]);

      expect(await service.hasSyncedOps()).toBe(true);
    });

    it('should keep the ops of an earlier catch-up when adopting a file snapshot', async () => {
      const caughtUp = createTestOperation({ clientId: 'otherClient' });
      await service.saveCatchUpStateCache(
        {
          state: {},
          lastAppliedOpSeq: 0,
          vectorClock: {},
          compactedAt: 1,
          schemaVersion: 1,
        },
        [caughtUp],
      );

      await adoptFileSnapshot([]);

      expect(await service.getAppliedOpIds()).toEqual(new Set([caughtUp.id]));
    });

    it('should find them without metadata when adopting a file snapshot', async () => {
      await service.append(createImportOp('testClient', 1));
      const adapter = (service as unknown as { _adapter: OpLogDbAdapter })._adapter;
      await adapter.delete(STORE_NAMES.META, FULL_STATE_OPS_META_KEY);

      await adoptFileSnapshot([]);

      expect(await getOpIds()).toEqual([]);
    });
  });

  describe('state cache', () => {
    it('should save and load state cache', async () => {
      const testState = { task: { ids: ['1'], entities: { id1: { id: '1' } } } };
      const vectorClock: VectorClock = { client1: 5 };

      await service.saveStateCache({
        state: testState,
        lastAppliedOpSeq: 100,
        vectorClock,
        compactedAt: Date.now(),
        schemaVersion: 1,
      });

      const loaded = await service.loadStateCache();
      expect(loaded).not.toBeNull();
      expect(loaded!.state).toEqual(testState);
      expect(loaded!.lastAppliedOpSeq).toBe(100);
      expect(loaded!.vectorClock).toEqual(vectorClock);
    });

    it('should return null when no state cache exists', async () => {
      const loaded = await service.loadStateCache();
      expect(loaded).toBeNull();
    });
  });

  describe('migration safety backup', () => {
    it('should save and restore backup', async () => {
      const testState = { task: { ids: ['1'], entities: {} } };

      await service.saveStateCache({
        state: testState,
        lastAppliedOpSeq: 50,
        vectorClock: { client1: 3 },
        compactedAt: Date.now(),
        schemaVersion: 1,
      });

      await service.saveStateCacheBackup();
      expect(await service.hasStateCacheBackup()).toBe(true);

      // Modify current state
      await service.saveStateCache({
        state: { modified: true },
        lastAppliedOpSeq: 100,
        vectorClock: { client1: 10 },
        compactedAt: Date.now(),
        schemaVersion: 2,
      });

      // Restore backup
      await service.restoreStateCacheFromBackup();

      const restored = await service.loadStateCache();
      expect(restored!.lastAppliedOpSeq).toBe(50);
      expect(restored!.state).toEqual(testState);
    });

    it('should clear backup after successful operation', async () => {
      const testState = { task: { ids: [], entities: {} } };

      await service.saveStateCache({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        state: testState,
        lastAppliedOpSeq: 10,
        vectorClock: {},
        compactedAt: Date.now(),
      });

      await service.saveStateCacheBackup();
      expect(await service.hasStateCacheBackup()).toBe(true);

      await service.clearStateCacheBackup();
      expect(await service.hasStateCacheBackup()).toBe(false);
    });
  });

  describe('compaction counter', () => {
    // The counter has no production writer any more, so seed the persisted field
    // directly to exercise the readers/reset that are still live. With no state
    // cache yet this creates a counter-only entry (state: null).
    const seedCompactionCounter = async (count: number): Promise<void> => {
      const adapter = (service as unknown as { _adapter: OpLogDbAdapter })._adapter;
      const existing = await adapter.get<object>(STORE_NAMES.STATE_CACHE, SINGLETON_KEY);
      await adapter.put(STORE_NAMES.STATE_CACHE, {
        ...(existing ?? {
          id: SINGLETON_KEY,
          state: null,
          lastAppliedOpSeq: 0,
          vectorClock: {},
          compactedAt: 0,
        }),
        compactionCounter: count,
      });
    };

    it('should start at 0 when no state cache exists', async () => {
      const count = await service.getCompactionCounter();
      expect(count).toBe(0);
    });

    it('should reset counter', async () => {
      await service.saveStateCache({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        state: {},
        lastAppliedOpSeq: 0,
        vectorClock: {},
        compactedAt: Date.now(),
      });

      await seedCompactionCounter(2);
      expect(await service.getCompactionCounter()).toBe(2);
      await service.resetCompactionCounter();

      const count = await service.getCompactionCounter();
      expect(count).toBe(0);
    });

    // =========================================================================
    // Regression test: counter-only cache handling
    // =========================================================================
    // When a cache entry exists just to track the counter (state: null),
    // loadStateCache should return null since there's no valid snapshot.
    // This prevents unnecessary recovery paths on startup.

    it('should not expose invalid snapshot when a counter-only cache entry exists', async () => {
      // No state cache exists yet
      const beforeCache = await service.loadStateCache();
      expect(beforeCache).toBeNull();

      // Persist a counter-only cache entry (counter progress before first compaction)
      await seedCompactionCounter(1);

      // Now check what loadStateCache returns
      const afterCache = await service.loadStateCache();

      // loadStateCache should return null since the cache has state: null
      // (counter-only entry, not a real snapshot)
      expect(afterCache).toBeNull();
    });

    it('should still track compaction counter even when loadStateCache returns null', async () => {
      // Persist a counter without a real snapshot existing
      await seedCompactionCounter(3);

      // loadStateCache returns null (no valid snapshot)
      const cache = await service.loadStateCache();
      expect(cache).toBeNull();

      // But the counter should still be tracked correctly
      const counter = await service.getCompactionCounter();
      expect(counter).toBe(3);
    });
  });

  describe('VectorClockService.getCurrentVectorClock', () => {
    it('should merge clocks from snapshot and ops', async () => {
      // Save snapshot with initial clock
      await service.saveStateCache({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        state: {},
        lastAppliedOpSeq: 0,
        vectorClock: { clientA: 5, clientB: 3 },
        compactedAt: Date.now(),
      });

      // Add ops with newer clocks
      const op1 = createTestOperation({
        clientId: 'clientA',
        vectorClock: { clientA: 6, clientB: 3 },
      });
      const op2 = createTestOperation({
        clientId: 'clientB',
        vectorClock: { clientA: 6, clientB: 4 },
      });

      await service.append(op1);
      await service.append(op2);

      const clock = await vectorClockService.getCurrentVectorClock();
      expect(clock.clientA).toBe(6);
      expect(clock.clientB).toBe(4);
    });
  });

  describe('VectorClockService.getEntityFrontier', () => {
    it('should return empty map when no ops exist', async () => {
      const frontier = await vectorClockService.getEntityFrontier();
      expect(frontier.size).toBe(0);
    });

    it('should return frontier per entity', async () => {
      const op1 = createTestOperation({
        entityType: 'TASK' as EntityType,
        entityId: 'task1',
        vectorClock: { clientA: 1 },
      });
      const op2 = createTestOperation({
        entityType: 'TASK' as EntityType,
        entityId: 'task1',
        vectorClock: { clientA: 2 },
      });
      const op3 = createTestOperation({
        entityType: 'PROJECT' as EntityType,
        entityId: 'proj1',
        vectorClock: { clientA: 3 },
      });

      await service.append(op1);
      await service.append(op2);
      await service.append(op3);

      const frontier = await vectorClockService.getEntityFrontier();
      expect(frontier.get('TASK:task1')).toEqual({ clientA: 2 }); // Latest for task1
      expect(frontier.get('PROJECT:proj1')).toEqual({ clientA: 3 });
    });

    it('should filter by entity type and id when provided', async () => {
      const op1 = createTestOperation({
        entityType: 'TASK' as EntityType,
        entityId: 'task1',
        vectorClock: { clientA: 1 },
      });
      const op2 = createTestOperation({
        entityType: 'PROJECT' as EntityType,
        entityId: 'proj1',
        vectorClock: { clientA: 2 },
      });

      await service.append(op1);
      await service.append(op2);

      const taskFrontier = await vectorClockService.getEntityFrontier(
        'TASK' as EntityType,
      );
      expect(taskFrontier.size).toBe(1);
      expect(taskFrontier.has('TASK:task1')).toBe(true);
      expect(taskFrontier.has('PROJECT:proj1')).toBe(false);
    });
  });

  describe('transaction atomicity', () => {
    it('should maintain consistency after failed saveStateCache', async () => {
      const op = createTestOperation();
      await service.append(op);

      // Save initial state cache
      await service.saveStateCache({
        state: { initial: true },
        lastAppliedOpSeq: 1,
        vectorClock: { client: 1 },
        compactedAt: Date.now(),
        schemaVersion: 1,
      });

      // Operations should still be accessible
      const ops = await service.getOpsAfterSeq(0);
      expect(ops.length).toBe(1);
      expect(ops[0].op.id).toBe(op.id);
    });

    it('should handle concurrent append operations safely', async () => {
      const ops = Array.from({ length: 10 }, (_, i) =>
        createTestOperation({ entityId: `task-${i}` }),
      );

      // Append all concurrently
      await Promise.all(ops.map((op) => service.append(op)));

      const storedOps = await service.getOpsAfterSeq(0);
      expect(storedOps.length).toBe(10);

      // All should have unique sequence numbers
      const seqNumbers = storedOps.map((op) => op.seq);
      const uniqueSeqs = new Set(seqNumbers);
      expect(uniqueSeqs.size).toBe(10);
    });

    it('should handle concurrent markSynced operations safely', async () => {
      const ops = Array.from({ length: 5 }, (_, i) =>
        createTestOperation({ entityId: `task-${i}` }),
      );

      for (const op of ops) {
        await service.append(op);
      }

      const storedOps = await service.getOpsAfterSeq(0);
      const seqNumbers = storedOps.map((op) => op.seq);

      // Mark synced concurrently
      await Promise.all(seqNumbers.map((seq) => service.markSynced([seq])));

      // All should be synced
      const afterSync = await service.getOpsAfterSeq(0);
      for (const entry of afterSync) {
        expect(entry.syncedAt).toBeDefined();
      }
    });
  });

  describe('append duplicate handling', () => {
    it('should throw on a duplicate operation ID and keep the original', async () => {
      const op = createTestOperation();
      await service.append(op, 'remote');
      // Prime the applied-op-ids cache before the failing append.
      expect(await service.getAppliedOpIds()).toEqual(new Set([op.id]));

      await expectAsync(service.append(op, 'remote')).toBeRejectedWithError(
        /Duplicate operation detected/,
      );

      const allOps = await service.getOpsAfterSeq(0);
      expect(allOps.length).toBe(1);
      // The failed append aborts its transaction, so the cache (keyed on the
      // last seq) stays valid without an explicit invalidation (#11469).
      expect(await service.getAppliedOpIds()).toEqual(new Set([op.id]));
    });

    it('should keep the applied-op-ids cache exact across a failed append and a later write', async () => {
      const existing = createTestOperation();
      await service.append(existing, 'remote');
      await service.getAppliedOpIds();

      // A rejected duplicate must not leak ids into the cache, and a later
      // successful write must still be picked up incrementally.
      await expectAsync(service.append(existing, 'remote')).toBeRejectedWithError(
        /Duplicate operation detected/,
      );
      const neverWritten = createTestOperation();
      const later = createTestOperation();
      await service.append(later, 'remote');

      const applied = await service.getAppliedOpIds();
      expect(applied).toEqual(new Set([existing.id, later.id]));
      expect(applied.has(neverWritten.id)).toBeFalse();
    });
  });

  describe('appendBatchSkipDuplicates', () => {
    it('should write new ops and return their seqs', async () => {
      const ops = [
        createTestOperation({ entityId: 'task1' }),
        createTestOperation({ entityId: 'task2' }),
      ];

      const result = await service.appendBatchSkipDuplicates(ops, 'remote');

      expect(result.seqs.length).toBe(2);
      expect(result.writtenOps.length).toBe(2);
      expect(result.skippedCount).toBe(0);

      const storedOps = await service.getOpsAfterSeq(0);
      expect(storedOps.length).toBe(2);
    });

    it('should skip existing ops silently instead of throwing', async () => {
      const ops = [createTestOperation(), createTestOperation()];

      // Insert first time
      await service.appendBatchSkipDuplicates(ops, 'remote');

      // Insert same ops again with appendBatchSkipDuplicates - should NOT throw
      const result = await service.appendBatchSkipDuplicates(ops, 'remote');

      expect(result.seqs.length).toBe(0);
      expect(result.writtenOps.length).toBe(0);
      expect(result.skippedCount).toBe(2);

      // Original ops should still be in store (no duplicates)
      const allOps = await service.getOpsAfterSeq(0);
      expect(allOps.length).toBe(2);
    });

    it('should write new ops and skip duplicates in the same batch', async () => {
      const existingOps = [createTestOperation(), createTestOperation()];
      await service.appendBatchSkipDuplicates(existingOps, 'remote');

      const newOp = createTestOperation();
      const mixedOps = [existingOps[0], newOp, existingOps[1]];

      const result = await service.appendBatchSkipDuplicates(mixedOps, 'remote');

      expect(result.seqs.length).toBe(1);
      expect(result.writtenOps.length).toBe(1);
      expect(result.writtenOps[0].id).toBe(newOp.id);
      expect(result.skippedCount).toBe(2);

      const allOps = await service.getOpsAfterSeq(0);
      expect(allOps.length).toBe(3); // 2 original + 1 new
    });

    it('should handle empty array', async () => {
      const result = await service.appendBatchSkipDuplicates([]);

      expect(result.seqs).toEqual([]);
      expect(result.writtenOps).toEqual([]);
      expect(result.skippedCount).toBe(0);
    });

    it('should set source and syncedAt for remote ops', async () => {
      const ops = [createTestOperation()];

      await service.appendBatchSkipDuplicates(ops, 'remote');

      const storedOps = await service.getOpsAfterSeq(0);
      expect(storedOps[0].source).toBe('remote');
      expect(storedOps[0].syncedAt).toBeDefined();
    });

    it('should set applicationStatus to pending when pendingApply is true', async () => {
      const ops = [createTestOperation()];

      await service.appendBatchSkipDuplicates(ops, 'remote', { pendingApply: true });

      const storedOps = await service.getOpsAfterSeq(0);
      expect(storedOps[0].applicationStatus).toBe('pending');
    });

    it('should handle intra-batch duplicates (same op ID twice in one call)', async () => {
      const op = createTestOperation();
      const ops = [op, op]; // Same op twice

      const result = await service.appendBatchSkipDuplicates(ops, 'remote');

      expect(result.seqs.length).toBe(1);
      expect(result.writtenOps.length).toBe(1);
      expect(result.skippedCount).toBe(1);

      const storedOps = await service.getOpsAfterSeq(0);
      expect(storedOps.length).toBe(1);
    });

    it('should append snapshot-included ops and atomically advance the state-cache frontier', async () => {
      const existingOp = createTestOperation({ id: 'snapshot-op-existing' });
      const newOp = createTestOperation({ id: 'snapshot-op-new' });
      await service.append(existingOp, 'remote');
      await service.saveStateCache({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        state: { task: { ids: ['task1'] } },
        lastAppliedOpSeq: 1,
        vectorClock: { testClient: 1 },
        compactedAt: 1,
      });

      const result = await service.appendSnapshotIncludedOps([existingOp, newOp]);

      expect(result.writtenOps).toEqual([newOp]);
      expect(result.skippedCount).toBe(1);
      expect((await service.loadStateCache())?.lastAppliedOpSeq).toBe(2);
    });

    it('should not append snapshot-included ops without an existing state cache', async () => {
      const snapshotOp = createTestOperation({ id: 'snapshot-op-without-cache' });

      await expectAsync(
        service.appendSnapshotIncludedOps([snapshotOp]),
      ).toBeRejectedWithError(
        'Cannot append snapshot-included operations without an existing state cache',
      );

      expect(await service.getOpsAfterSeq(0)).toEqual([]);
      expect(await service.loadStateCache()).toBeNull();
    });

    it('should reject a snapshot append when the state-cache frontier is behind the log tail', async () => {
      const existingOp = createTestOperation({ id: 'existing-unmaterialized-op' });
      const snapshotOp = createTestOperation({ id: 'snapshot-op-after-gap' });
      await service.append(existingOp, 'remote');
      await service.saveStateCache({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        state: { task: { ids: [] } },
        lastAppliedOpSeq: 0,
        vectorClock: {},
        compactedAt: 1,
      });

      await expectAsync(
        service.appendSnapshotIncludedOps([snapshotOp]),
      ).toBeRejectedWithError(
        'Cannot append snapshot-included operations when the state-cache frontier does not match the operation-log tail',
      );

      expect((await service.getOpsAfterSeq(0)).map((entry) => entry.op.id)).toEqual([
        existingOp.id,
      ]);
      expect((await service.loadStateCache())?.lastAppliedOpSeq).toBe(0);
    });

    it('should atomically commit file snapshot ops, cache, clock, and archives', async () => {
      const existingOp = createTestOperation({ id: 'file-snapshot-existing' });
      const includedOp = createTestOperation({ id: 'file-snapshot-new' });
      const archiveYoung = {
        task: { ids: [], entities: {} },
        timeTracking: { project: {}, tag: {} },
      } as unknown as ArchiveModel;
      const archiveOld = {
        task: { ids: [], entities: {} },
        timeTracking: { project: {}, tag: {} },
      } as unknown as ArchiveModel;
      await service.append(existingOp, 'remote');

      const result = await service.commitFileSnapshotBaseline({
        state: { task: { ids: ['remote-task'] } },
        lastAppliedOpSeq: 1,
        vectorClock: { remote: 7 },
        compactedAt: 123,
        snapshotIncludedOps: [existingOp, includedOp],
        archiveYoung,
        archiveOld,
      });

      expect(result).toEqual({
        seqs: [2],
        writtenOps: [includedOp],
        skippedCount: 1,
      });
      expect((await service.loadStateCache())?.lastAppliedOpSeq).toBe(2);
      expect(await service.getVectorClock()).toEqual({ remote: 7 });
      const db = (
        service as unknown as {
          db: IDBPDatabase<unknown>;
        }
      ).db;
      expect((await db.get(STORE_NAMES.ARCHIVE_YOUNG, SINGLETON_KEY)).data).toEqual(
        archiveYoung,
      );
      expect((await db.get(STORE_NAMES.ARCHIVE_OLD, SINGLETON_KEY)).data).toEqual(
        archiveOld,
      );
    });

    it('should roll back the whole file baseline when its vector-clock write fails', async () => {
      const priorOp = createTestOperation({ id: 'file-snapshot-prior-op' });
      const priorState = { sentinel: 'prior-state' };
      await service.append(priorOp, 'remote');
      await service.saveStateCache({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        state: priorState,
        lastAppliedOpSeq: 1,
        vectorClock: { testClient: 1 },
        compactedAt: 1,
      });
      await service.setVectorClock({ testClient: 1 });

      const adapter = (
        service as unknown as {
          _adapter: OpLogDbAdapter;
        }
      )._adapter;
      const originalTransaction = adapter.transaction.bind(adapter);
      spyOn(adapter, 'transaction').and.callFake(async (stores, mode, callback) =>
        originalTransaction(stores, mode, async (tx) => {
          const failingTx = new Proxy(tx, {
            get: (target, property): unknown => {
              if (property === 'put') {
                return async (
                  storeName: Parameters<typeof tx.put>[0],
                  ...args: unknown[]
                ): Promise<unknown> => {
                  if (storeName === STORE_NAMES.VECTOR_CLOCK) {
                    throw new Error('injected vector-clock write failure');
                  }
                  return (target.put as (...putArgs: unknown[]) => Promise<unknown>).call(
                    target,
                    storeName,
                    ...args,
                  );
                };
              }
              const value = Reflect.get(target, property);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
          return callback(failingTx);
        }),
      );

      await expectAsync(
        service.commitFileSnapshotBaseline({
          state: { sentinel: 'new-state' },
          lastAppliedOpSeq: 1,
          vectorClock: { remote: 2 },
          compactedAt: 2,
          snapshotIncludedOps: [
            createTestOperation({ id: 'file-snapshot-rolled-back-op' }),
          ],
        }),
      ).toBeRejectedWithError('injected vector-clock write failure');

      expect((await service.getOpsAfterSeq(0)).map(({ op }) => op.id)).toEqual([
        priorOp.id,
      ]);
      expect((await service.loadStateCache())?.state).toEqual(priorState);
      expect(await service.getVectorClock()).toEqual({ testClient: 1 });
    });

    it('marks rejectOpIds rejected atomically within the baseline commit', async () => {
      const supersededLocalOp = createTestOperation({ id: 'superseded-local' });
      await service.append(supersededLocalOp, 'local');
      expect((await service.getUnsynced()).map(({ op }) => op.id)).toEqual([
        'superseded-local',
      ]);

      await service.commitFileSnapshotBaseline({
        state: { sentinel: 'hydrated' },
        lastAppliedOpSeq: 1,
        vectorClock: { remote: 3 },
        compactedAt: 5,
        snapshotIncludedOps: [],
        rejectOpIds: [supersededLocalOp.id],
      });

      // Rejected in the same commit as the state replacement → no longer uploadable.
      expect(await service.getUnsynced()).toEqual([]);
      expect((await service.loadStateCache())?.state).toEqual({ sentinel: 'hydrated' });
    });

    it('moves keepOpIds past the snapshot ops, still pending, ids unchanged (#10972)', async () => {
      const keptLocalOp = createTestOperation({ id: 'kept-local' });
      const includedOp = createTestOperation({ id: 'snapshot-included' });
      await service.append(keptLocalOp, 'local');

      await service.commitFileSnapshotBaseline({
        state: { sentinel: 'hydrated' },
        lastAppliedOpSeq: 1,
        vectorClock: { remote: 3 },
        compactedAt: 5,
        snapshotIncludedOps: [includedOp],
        keepOpIds: [keptLocalOp.id],
      });

      const log = await service.getOpsAfterSeq(0);
      expect(log.map(({ seq, op }) => [seq, op.id])).toEqual([
        [2, 'snapshot-included'],
        [3, 'kept-local'],
      ]);
      expect(log[1].originalSeq).toBe(1);
      expect((await service.getUnsynced()).map(({ op }) => op)).toEqual([keptLocalOp]);
      // The cache stops before the kept op, so a restart replays it on top.
      expect((await service.loadStateCache())?.lastAppliedOpSeq).toBe(2);

      // A second catch-up snapshot preserves the earliest originalSeq.
      const includedOp2 = createTestOperation({ id: 'snapshot-included-2' });
      await service.commitFileSnapshotBaseline({
        state: { sentinel: 'hydrated-2' },
        lastAppliedOpSeq: 3,
        vectorClock: { remote: 4 },
        compactedAt: 6,
        snapshotIncludedOps: [includedOp2],
        keepOpIds: [keptLocalOp.id],
      });
      const movedAgain = (await service.getUnsynced())[0];
      expect(movedAgain.seq).toBe(5);
      expect(movedAgain.originalSeq).toBe(1);
    });

    it('persists explicit originalSeq: 0 via appendBatchSkipDuplicates and preserves it across subsequent snapshots', async () => {
      const restoredOp = createTestOperation({ id: 'restored-local' });
      const { seqs } = await service.appendBatchSkipDuplicates([restoredOp], 'local', {
        originalSeq: 0,
      });
      expect(seqs).toEqual([1]);
      expect((await service.getUnsynced())[0].originalSeq).toBe(0);

      const includedOp = createTestOperation({ id: 'snapshot-included' });
      await service.commitFileSnapshotBaseline({
        state: { sentinel: 'hydrated' },
        lastAppliedOpSeq: 1,
        vectorClock: { remote: 2 },
        compactedAt: 5,
        snapshotIncludedOps: [includedOp],
        keepOpIds: [restoredOp.id],
      });
      const moved = (await service.getUnsynced())[0];
      expect(moved.seq).toBe(3);
      expect(moved.originalSeq).toBe(0);
    });

    it('stampLegacyPendingOriginalSeq stamps pre-existing reissuable pending local ops once and leaves non-reissuable/later ops untouched', async () => {
      const makeCrossSectionMove = (id: string): Operation =>
        createTestOperation({
          id,
          actionType: ActionType.SECTION_ADD_TASK,
          opType: OpType.Move,
          entityType: 'SECTION',
          entityId: 'sec-a',
          entityIds: ['sec-a', 'sec-b'],
          payload: {
            actionPayload: {
              sectionId: 'sec-b',
              taskId: 't1',
              afterTaskId: null,
              sourceSectionId: 'sec-a',
            },
            entityChanges: [],
          },
        });
      const legacyReissuable = makeCrossSectionMove('legacy-reissuable');
      const legacyRegularPending = createTestOperation({ id: 'legacy-regular-pending' });
      const syncedReissuable = makeCrossSectionMove('synced-reissuable');
      const remoteOp = createTestOperation({ id: 'remote-op' });
      const legacySeq = await service.append(legacyReissuable, 'local');
      await service.append(legacyRegularPending, 'local');
      const syncedSeq = await service.append(syncedReissuable, 'local');
      await service.markSynced([syncedSeq]);
      await service.append(remoteOp, 'remote');

      expect(await service.stampLegacyPendingOriginalSeq()).toBe(1);
      const unsynced = await service.getUnsynced();
      const stamped = unsynced.find((e) => e.op.id === legacyReissuable.id);
      const untouched = unsynced.find((e) => e.op.id === legacyRegularPending.id);
      expect(stamped?.seq).toBe(legacySeq);
      expect(stamped?.originalSeq).toBe(0);
      expect(untouched?.originalSeq).toBeUndefined();
      expect((await service.getOpById(syncedReissuable.id))?.originalSeq).toBeUndefined();
      expect((await service.getOpById(remoteOp.id))?.originalSeq).toBeUndefined();

      const freshReissuable = makeCrossSectionMove('fresh-reissuable');
      await service.append(freshReissuable, 'local');
      expect(await service.stampLegacyPendingOriginalSeq()).toBe(0);
      expect((await service.getOpById(freshReissuable.id))?.originalSeq).toBeUndefined();
    });

    it('does not reject rejectOpIds when the baseline commit rolls back (tail changed)', async () => {
      // The exact Finding #5 scenario: a standalone markRejected() would have
      // committed before this failing baseline, stranding the op as permanently
      // non-uploadable while the old state survived. Folding it into the commit
      // ties its fate to the rollback.
      const supersededLocalOp = createTestOperation({ id: 'superseded-local-2' });
      await service.append(supersededLocalOp, 'local');

      // Stale lastAppliedOpSeq (0 ≠ current tail 1) trips the tail-changed guard.
      await expectAsync(
        service.commitFileSnapshotBaseline({
          state: { sentinel: 'should-not-apply' },
          lastAppliedOpSeq: 0,
          vectorClock: { remote: 9 },
          compactedAt: 7,
          snapshotIncludedOps: [],
          rejectOpIds: [supersededLocalOp.id],
        }),
      ).toBeRejectedWithError(/operation-log tail changed/);

      // The op remains unsynced/uploadable — rejection never outlived the commit.
      expect((await service.getUnsynced()).map(({ op }) => op.id)).toEqual([
        'superseded-local-2',
      ]);
      expect((await service.loadStateCache())?.state).not.toEqual({
        sentinel: 'should-not-apply',
      });
    });
  });

  describe('rebasePendingLocalOps', () => {
    it('should move pending local ops past a clock in place and in seq order', async () => {
      const first = createTestOperation({
        id: 'rebase-1',
        vectorClock: { testClient: 5 },
      });
      const second = createTestOperation({
        id: 'rebase-2',
        vectorClock: { testClient: 6 },
      });
      await service.appendWithVectorClockOverwrite(first, 'local');
      await service.appendWithVectorClockOverwrite(second, 'local');
      const before = await service.getOpsAfterSeq(0);
      // Warm the unsynced cache: it must not keep serving the stale clocks.
      expect((await service.getUnsynced()).length).toBe(2);

      const rebased = await service.rebasePendingLocalOps([second.id, first.id], {
        remote: 3,
        testClient: 2,
      });

      const after = await service.getOpsAfterSeq(0);
      expect(after.map(({ seq, op }) => [seq, op.id])).toEqual(
        before.map(({ seq, op }) => [seq, op.id]),
      );
      expect(after.map(({ op }) => op.payload)).toEqual([first.payload, second.payload]);
      expect(after.map(({ op }) => op.vectorClock)).toEqual([
        { testClient: 7, remote: 3 },
        { testClient: 8, remote: 3 },
      ]);
      expect(rebased.map(({ id }) => id)).toEqual([first.id, second.id]);
      expect((await service.getUnsynced()).map(({ op }) => op.vectorClock)).toEqual(
        after.map(({ op }) => op.vectorClock),
      );
      expect(await service.getVectorClock()).toEqual({ testClient: 8, remote: 3 });
    });

    it('should rebase nothing when an op is no longer pending', async () => {
      const pending = createTestOperation({
        id: 'rebase-pending',
        vectorClock: { testClient: 1 },
      });
      const op = createTestOperation({
        id: 'rebase-synced',
        vectorClock: { testClient: 2 },
      });
      await service.appendWithVectorClockOverwrite(pending, 'local');
      await service.appendWithVectorClockOverwrite(op, 'local');
      await service.markSynced([(await service.getOpsAfterSeq(0))[1].seq]);

      // All or nothing: the op that is still pending keeps its clock as well.
      expect(
        await service.rebasePendingLocalOps([pending.id, op.id], { remote: 1 }),
      ).toEqual([]);
      expect(
        (await service.getOpsAfterSeq(0)).map((entry) => entry.op.vectorClock),
      ).toEqual([pending.vectorClock, op.vectorClock]);
      expect(await service.getVectorClock()).toEqual({ testClient: 2 });
    });

    it('should keep the counter of a rebased op the state cache covers', async () => {
      const covered = createTestOperation({
        id: 'covered',
        vectorClock: { testClient: 5 },
      });
      const tail = createTestOperation({ id: 'tail', vectorClock: { testClient: 6 } });
      await service.appendWithVectorClockOverwrite(covered, 'local');
      await service.saveStateCache({
        state: {},
        lastAppliedOpSeq: await service.getLastSeq(),
        vectorClock: { testClient: 5 },
        compactedAt: 1,
        schemaVersion: 1,
      });
      await service.appendWithVectorClockOverwrite(tail, 'local');

      await service.rebasePendingLocalOps([covered.id, tail.id], { remote: 3 });

      // Boot restores this clock and merges the tail (the tail op carries 8),
      // so no later op can reuse the covered op's new counter.
      expect((await service.loadStateCache())?.vectorClock).toEqual({ testClient: 7 });
    });
  });

  describe('appendMixedSourceBatchSkipDuplicates', () => {
    it('should atomically append a replacement and reject its predecessors with one timestamp', async () => {
      const firstPredecessor = createTestOperation({ id: 'first-predecessor' });
      const secondPredecessor = createTestOperation({ id: 'second-predecessor' });
      const replacement = createTestOperation({ id: 'replacement' });
      await service.appendBatchSkipDuplicates(
        [firstPredecessor, secondPredecessor],
        'local',
      );

      // Populate the unsynced cache before the atomic transition.
      expect((await service.getUnsynced()).map(({ op }) => op.id)).toEqual([
        'first-predecessor',
        'second-predecessor',
      ]);

      const result = await service.appendMixedSourceBatchSkipDuplicates(
        [{ ops: [replacement], source: 'local' }],
        { rejectOpIds: [firstPredecessor.id, secondPredecessor.id] },
      );

      expect(result.written.map(({ op }) => op.id)).toEqual(['replacement']);
      const stored = await service.getOpsAfterSeq(0);
      const rejectedAt = stored
        .filter(({ op }) => op.id !== replacement.id)
        .map((entry) => entry.rejectedAt);
      expect(rejectedAt[0]).toBeDefined();
      expect(rejectedAt[1]).toBe(rejectedAt[0]);
      expect(
        stored.find(({ op }) => op.id === replacement.id)?.rejectedAt,
      ).toBeUndefined();
      expect((await service.getUnsynced()).map(({ op }) => op.id)).toEqual([
        'replacement',
      ]);
    });

    // #11651: the force-upload import relies on this to move the stored clock
    // past its own, so the device's next op does not reuse the import's clock.
    it('should advance the stored vector clock to a local full-state op', async () => {
      await service.setVectorClock({ testClient: 2, otherClient: 3 });
      const syncImport = createTestOperation({
        id: 'force-upload-import',
        opType: OpType.SyncImport,
        vectorClock: { testClient: 3, otherClient: 3 },
      });

      await service.appendMixedSourceBatchSkipDuplicates([
        { ops: [syncImport], source: 'local' },
      ]);

      expect(await service.getVectorClock()).toEqual({ testClient: 3, otherClient: 3 });
    });

    it('should roll back replacement and predecessor rejection when the clock write fails', async () => {
      await service.setVectorClock({ testClient: 4 });
      const predecessor = createTestOperation({ id: 'rollback-predecessor' });
      await service.append(predecessor, 'local');
      expect((await service.getUnsynced()).map(({ op }) => op.id)).toEqual([
        predecessor.id,
      ]);

      const adapter = (
        service as unknown as {
          _adapter: OpLogDbAdapter;
        }
      )._adapter;
      const originalTransaction = adapter.transaction.bind(adapter);
      spyOn(adapter, 'transaction').and.callFake(async (stores, mode, callback) =>
        originalTransaction(stores, mode, async (tx) => {
          const failingTx = new Proxy(tx, {
            get: (target, property): unknown => {
              if (property === 'put') {
                return async (store: string, value: unknown, key?: string | number) => {
                  if (store === STORE_NAMES.VECTOR_CLOCK) {
                    throw new Error('injected atomic replacement clock failure');
                  }
                  return target.put(store, value, key);
                };
              }
              const value = Reflect.get(target, property);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
          return callback(failingTx);
        }),
      );

      await expectAsync(
        service.appendMixedSourceBatchSkipDuplicates(
          [
            {
              ops: [createTestOperation({ id: 'rolled-back-replacement' })],
              source: 'local',
            },
          ],
          { rejectOpIds: [predecessor.id] },
        ),
      ).toBeRejectedWithError('injected atomic replacement clock failure');

      const stored = await service.getOpsAfterSeq(0);
      expect(stored.map(({ op }) => op.id)).toEqual([predecessor.id]);
      expect(stored[0].rejectedAt).toBeUndefined();
      expect((await service.getUnsynced()).map(({ op }) => op.id)).toEqual([
        predecessor.id,
      ]);
      service.clearVectorClockCache();
      expect(await service.getVectorClock()).toEqual({ testClient: 4 });
    });

    describe('rebaseKept', () => {
      const appendResolution = async (): Promise<{
        delta: Operation;
        successor: Operation;
        localWin: Operation;
        remote: Operation;
        result: Awaited<ReturnType<typeof service.appendMixedSourceBatchSkipDuplicates>>;
      }> => {
        const delta = createTestOperation({
          id: 'kept-delta',
          vectorClock: { testClient: 5 },
        });
        const remote = createTestOperation({
          id: 'remote-row',
          clientId: 'remote',
          vectorClock: { remote: 3 },
        });
        const successor = createTestOperation({
          id: 'merged-successor',
          vectorClock: { testClient: 5, remote: 3 },
        });
        const localWin = createTestOperation({
          id: 'local-win',
          vectorClock: { testClient: 5, remote: 3 },
        });
        await service.appendWithVectorClockOverwrite(delta, 'local');
        const result = await service.appendMixedSourceBatchSkipDuplicates(
          [
            { ops: [remote], source: 'remote', options: { pendingApply: true } },
            { ops: [successor, localWin], source: 'local' },
          ],
          {
            rebaseKept: {
              opIds: [delta.id],
              successorOpIds: new Set([successor.id]),
              clockToDominate: { remote: 3 },
            },
          },
        );
        return { delta, successor, localWin, remote, result };
      };
      const storedClocks = async (): Promise<Map<string, unknown>> =>
        new Map(
          (await service.getOpsAfterSeq(0)).map(({ op }) => [op.id, op.vectorClock]),
        );

      it('should re-clock a pending kept delta and its successor in the append commit', async () => {
        const { delta, successor, localWin, result } = await appendResolution();

        const clocks = await storedClocks();
        expect(clocks.get(delta.id)).toEqual({ testClient: 8, remote: 3 });
        expect(clocks.get(successor.id)).toEqual({ testClient: 9, remote: 3 });
        // Local-win snapshots keep their append clock; only deltas recover.
        expect(clocks.get(localWin.id)).toEqual({ testClient: 7, remote: 3 });
        expect(
          result.written.find(({ op }) => op.id === successor.id)?.op.vectorClock,
        ).toEqual({ testClient: 9, remote: 3 });
        expect(
          (await service.getUnsynced()).find(({ op }) => op.id === delta.id)?.op
            .vectorClock,
        ).toEqual({ testClient: 8, remote: 3 });
        service.clearVectorClockCache();
        expect(await service.getVectorClock()).toEqual({ testClient: 9, remote: 3 });
      });

      it('should leave the delta stale and append nothing when the re-clock write fails', async () => {
        const adapter = (service as unknown as { _adapter: OpLogDbAdapter })._adapter;
        const originalTransaction = adapter.transaction.bind(adapter);
        let armed = false;
        spyOn(adapter, 'transaction').and.callFake(async (stores, mode, callback) =>
          originalTransaction(stores, mode, async (tx) =>
            callback(
              new Proxy(tx, {
                get: (target, property): unknown => {
                  if (armed && property === 'put') {
                    return async (
                      store: string,
                      value: unknown,
                      key?: string | number,
                    ) => {
                      if (store === STORE_NAMES.OPS) {
                        throw new Error('injected kept delta rebase failure');
                      }
                      return target.put(store, value, key);
                    };
                  }
                  const value = Reflect.get(target, property);
                  return typeof value === 'function' ? value.bind(target) : value;
                },
              }),
            ),
          ),
        );
        const original = service.appendWithVectorClockOverwrite.bind(service);
        spyOn(service, 'appendWithVectorClockOverwrite').and.callFake(async (...args) => {
          const seq = await original(...args);
          armed = true;
          return seq;
        });

        await expectAsync(appendResolution()).toBeRejectedWithError(
          'injected kept delta rebase failure',
        );

        const clocks = await storedClocks();
        expect([...clocks.keys()]).toEqual(['kept-delta']);
        expect(clocks.get('kept-delta')).toEqual({ testClient: 5 });
      });

      it('should still re-clock the kept delta when the batches are empty', async () => {
        const delta = createTestOperation({
          id: 'lonely-delta',
          vectorClock: { testClient: 5 },
        });
        await service.appendWithVectorClockOverwrite(delta, 'local');

        await service.appendMixedSourceBatchSkipDuplicates([], {
          rebaseKept: {
            opIds: [delta.id],
            successorOpIds: new Set(),
            clockToDominate: { remote: 3 },
          },
        });

        expect((await storedClocks()).get(delta.id)).toEqual({
          testClient: 6,
          remote: 3,
        });
      });

      it('should not re-clock anything once the kept delta was synced', async () => {
        const delta = createTestOperation({
          id: 'synced-delta',
          vectorClock: { testClient: 5 },
        });
        const successor = createTestOperation({
          id: 'unmoved-successor',
          vectorClock: { testClient: 5, remote: 3 },
        });
        await service.appendWithVectorClockOverwrite(delta, 'local');
        await service.markSynced([(await service.getOpsAfterSeq(0))[0].seq]);

        const result = await service.appendMixedSourceBatchSkipDuplicates(
          [{ ops: [successor], source: 'local' }],
          {
            rebaseKept: {
              opIds: [delta.id],
              successorOpIds: new Set([successor.id]),
              clockToDominate: { remote: 3 },
            },
          },
        );

        const clocks = await storedClocks();
        expect(clocks.get(delta.id)).toEqual({ testClient: 5 });
        expect(clocks.get(successor.id)).toEqual({ testClient: 6, remote: 3 });
        expect(result.written[0].op.vectorClock).toEqual({ testClient: 6, remote: 3 });
      });
    });

    it('should support atomically rejecting predecessors without appending a replacement', async () => {
      const predecessor = createTestOperation({ id: 'rejection-only-predecessor' });
      await service.append(predecessor, 'local');
      expect((await service.getUnsynced()).map(({ op }) => op.id)).toEqual([
        predecessor.id,
      ]);

      const result = await service.appendMixedSourceBatchSkipDuplicates([], {
        rejectOpIds: [predecessor.id],
      });

      expect(result).toEqual({ written: [], skippedCount: 0 });
      expect((await service.getOpById(predecessor.id))?.rejectedAt).toBeDefined();
      expect(await service.getUnsynced()).toEqual([]);
    });

    it('should abort atomically when a predecessor to reject is missing', async () => {
      const replacement = createTestOperation({ id: 'orphaned-replacement' });

      await expectAsync(
        service.appendMixedSourceBatchSkipDuplicates(
          [{ ops: [replacement], source: 'local' }],
          { rejectOpIds: ['missing-predecessor'] },
        ),
      ).toBeRejectedWithError(
        'Cannot atomically reject missing operation missing-predecessor',
      );

      expect(await service.getOpsAfterSeq(0)).toEqual([]);
    });

    it('should abort atomically when a predecessor is already inactive', async () => {
      const predecessor = createTestOperation({ id: 'inactive-predecessor' });
      const replacement = createTestOperation({
        id: 'replacement-for-inactive-predecessor',
      });
      await service.append(predecessor, 'local');
      await service.markRejected([predecessor.id]);

      await expectAsync(
        service.appendMixedSourceBatchSkipDuplicates(
          [{ ops: [replacement], source: 'local' }],
          { rejectOpIds: [predecessor.id] },
        ),
      ).toBeRejectedWithError(
        'Cannot atomically reject operation inactive-predecessor because it is not an active pending local operation',
      );

      expect((await service.getOpsAfterSeq(0)).map(({ op }) => op.id)).toEqual([
        predecessor.id,
      ]);
    });

    it('should atomically order remote losers before monotonically clocked local compensations', async () => {
      await service.setVectorClock({ testClient: 5, existingClient: 2 });
      const remoteLoser = createTestOperation({
        id: 'remote-loser',
        clientId: 'remoteClient',
        vectorClock: { remoteClient: 7 },
      });
      const firstCompensation = createTestOperation({
        id: 'first-compensation',
        vectorClock: { testClient: 3, remoteClient: 7 },
      });
      const secondCompensation = createTestOperation({
        id: 'second-compensation',
        vectorClock: { testClient: 6, otherRemote: 4 },
      });

      const result = await service.appendMixedSourceBatchSkipDuplicates([
        { ops: [remoteLoser], source: 'remote' },
        { ops: [firstCompensation, secondCompensation], source: 'local' },
      ]);

      expect(result.written.map(({ op }) => op.id)).toEqual([
        'remote-loser',
        'first-compensation',
        'second-compensation',
      ]);
      expect(result.written.map(({ source }) => source)).toEqual([
        'remote',
        'local',
        'local',
      ]);
      expect(result.written[1].op.vectorClock).toEqual({
        testClient: 6,
        existingClient: 2,
        remoteClient: 7,
      });
      expect(result.written[2].op.vectorClock).toEqual({
        testClient: 7,
        existingClient: 2,
        remoteClient: 7,
        otherRemote: 4,
      });

      const stored = await service.getOpsAfterSeq(0);
      expect(stored.map(({ op }) => op.id)).toEqual([
        'remote-loser',
        'first-compensation',
        'second-compensation',
      ]);
      expect(stored[1].op.vectorClock).toEqual(result.written[1].op.vectorClock);
      expect(stored[2].op.vectorClock).toEqual(result.written[2].op.vectorClock);
      expect(await service.getVectorClock()).toEqual(result.written[2].op.vectorClock);
    });

    it('should skip existing and intra-batch duplicate IDs without allocating clocks for them', async () => {
      await service.setVectorClock({ testClient: 2 });
      const existingRemote = createTestOperation({
        id: 'existing-remote',
        clientId: 'remoteClient',
      });
      const newRemote = createTestOperation({
        id: 'new-remote',
        clientId: 'remoteClient',
      });
      const compensation = createTestOperation({
        id: 'compensation',
        vectorClock: { testClient: 1 },
      });
      await service.append(existingRemote, 'remote');

      const result = await service.appendMixedSourceBatchSkipDuplicates([
        { ops: [existingRemote, newRemote], source: 'remote' },
        { ops: [compensation, compensation], source: 'local' },
      ]);

      expect(result.skippedCount).toBe(2);
      expect(result.written.map(({ op }) => op.id)).toEqual([
        'new-remote',
        'compensation',
      ]);
      expect(result.written[1].op.vectorClock.testClient).toBe(3);
      expect((await service.getVectorClock())?.testClient).toBe(3);
    });

    it('should roll back both source groups and the clock when the clock write fails', async () => {
      await service.setVectorClock({ testClient: 4 });
      const adapter = (
        service as unknown as {
          _adapter: OpLogDbAdapter;
        }
      )._adapter;
      const originalTransaction = adapter.transaction.bind(adapter);
      spyOn(adapter, 'transaction').and.callFake(async (stores, mode, callback) =>
        originalTransaction(stores, mode, async (tx) => {
          const failingTx = new Proxy(tx, {
            get: (target, property): unknown => {
              if (property === 'put') {
                return async (store: string, value: unknown, key?: string | number) => {
                  if (store === STORE_NAMES.VECTOR_CLOCK) {
                    throw new Error('injected mixed-batch clock failure');
                  }
                  return target.put(store, value, key);
                };
              }
              const value = Reflect.get(target, property);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
          return callback(failingTx);
        }),
      );

      await expectAsync(
        service.appendMixedSourceBatchSkipDuplicates([
          {
            ops: [
              createTestOperation({
                id: 'remote-loser',
                clientId: 'remoteClient',
              }),
            ],
            source: 'remote',
          },
          {
            ops: [createTestOperation({ id: 'compensation' })],
            source: 'local',
          },
        ]),
      ).toBeRejectedWithError('injected mixed-batch clock failure');

      expect(await service.getOpsAfterSeq(0)).toEqual([]);
      service.clearVectorClockCache();
      expect(await service.getVectorClock()).toEqual({ testClient: 4 });
    });
  });

  describe('getOpById', () => {
    it('should return operation entry by ID', async () => {
      const op = createTestOperation();
      await service.append(op);

      const entry = await service.getOpById(op.id);

      expect(entry).toBeDefined();
      expect(entry!.op.id).toBe(op.id);
    });

    it('should return undefined for non-existent ID', async () => {
      const entry = await service.getOpById('non-existent-id');

      expect(entry).toBeUndefined();
    });
  });

  describe('markApplied', () => {
    it('should checkpoint reducer-committed operations as archive_pending', async () => {
      const op = createTestOperation();
      const seq = await service.append(op, 'remote', { pendingApply: true });

      await service.markReducersCommittedAndMergeClocks([seq], [op]);

      const [stored] = await service.getOpsAfterSeq(0);
      expect(stored.applicationStatus).toBe('archive_pending');
      // No attempt was made, so no retry budget is charged.
      expect(stored.retryCount).toBeUndefined();
      expect((await service.getPendingRemoteOps()).length).toBe(0);
      expect((await service.getFailedRemoteOps()).map((entry) => entry.op.id)).toEqual([
        op.id,
      ]);
    });

    it('should atomically checkpoint reducer commit and merge its vector clock', async () => {
      const op = createTestOperation();
      const seq = await service.append(op, 'remote', { pendingApply: true });
      await service.setVectorClock({ testClient: 2 });

      await service.markReducersCommittedAndMergeClocks(
        [seq],
        [{ ...op, vectorClock: { remoteClient: 4 } }],
      );

      const [stored] = await service.getOpsAfterSeq(0);
      expect(stored.applicationStatus).toBe('archive_pending');
      expect(await service.getVectorClock()).toEqual({
        testClient: 2,
        remoteClient: 4,
      });
    });

    it('should atomically reject reducer failures while checkpointing successful ops', async () => {
      const successfulOp = createTestOperation({ id: 'successful-op' });
      const failedOp = createTestOperation({
        id: 'reducer-failed-op',
        opType: OpType.SyncImport,
        entityType: 'ALL' as EntityType,
        entityId: undefined,
      });
      const successfulSeq = await service.append(successfulOp, 'remote', {
        pendingApply: true,
      });
      await service.append(failedOp, 'remote', { pendingApply: true });
      expect((await service.getLatestFullStateOpEntry())?.op.id).toBe(failedOp.id);

      await service.markReducersCommittedAndMergeClocks(
        [successfulSeq],
        [successfulOp],
        [failedOp.id],
      );

      const successfulEntry = await service.getOpById(successfulOp.id);
      const failedEntry = await service.getOpById(failedOp.id);
      expect(successfulEntry?.applicationStatus).toBe('archive_pending');
      expect(failedEntry?.applicationStatus).toBe('pending');
      expect(failedEntry?.rejectedAt).toBeDefined();
      expect(failedEntry?.reducerRejectedAt).toBeDefined();
      expect(await service.getPendingRemoteOps()).toEqual([]);
      expect(await service.getLatestFullStateOpEntry()).toBeUndefined();
    });

    it('should durably reject a local synthetic operation whose reducer fails', async () => {
      const syntheticOp = createTestOperation({ id: 'synthetic-local-op' });
      await service.append(syntheticOp, 'local');

      await service.markReducersCommittedAndMergeClocks([], [], [syntheticOp.id]);

      const storedEntry = await service.getOpById(syntheticOp.id);
      expect(storedEntry?.rejectedAt).toBeDefined();
      expect(storedEntry?.reducerRejectedAt).toBeDefined();
      expect(await service.getUnsynced()).toEqual([]);
    });

    it('should not resurrect a reducer-rejected full-state op when metadata rebuilds', async () => {
      const failedOp = createTestOperation({
        id: 'reducer-failed-full-state-op',
        opType: OpType.SyncImport,
        entityType: 'ALL' as EntityType,
        entityId: undefined,
      });
      await service.append(failedOp, 'remote', { pendingApply: true });
      await service.markReducersCommittedAndMergeClocks([], [], [failedOp.id]);
      const db = (
        service as unknown as {
          db: IDBPDatabase<unknown>;
        }
      ).db;
      await db.delete(STORE_NAMES.META, FULL_STATE_OPS_META_KEY);

      expect(await service.getLatestFullStateOpEntry()).toBeUndefined();
    });

    it('should roll back reducer checkpoint and clock when the atomic clock write fails', async () => {
      const op = createTestOperation();
      const reducerFailedOp = createTestOperation({ id: 'reducer-failed-op' });
      const seq = await service.append(op, 'remote', { pendingApply: true });
      await service.append(reducerFailedOp, 'remote', { pendingApply: true });
      await service.setVectorClock({ testClient: 2 });

      const adapter = (
        service as unknown as {
          _adapter: OpLogDbAdapter;
        }
      )._adapter;
      const originalTransaction = adapter.transaction.bind(adapter);
      spyOn(adapter, 'transaction').and.callFake(async (stores, mode, callback) =>
        originalTransaction(stores, mode, async (tx) => {
          const failingTx = new Proxy(tx, {
            get: (target, property): unknown => {
              if (property === 'put') {
                return async (store: string, value: unknown, key?: string | number) => {
                  if (store === STORE_NAMES.VECTOR_CLOCK) {
                    throw new Error('injected vector-clock write failure');
                  }
                  return target.put(store, value, key);
                };
              }
              const value = Reflect.get(target, property);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
          return callback(failingTx);
        }),
      );

      await expectAsync(
        service.markReducersCommittedAndMergeClocks(
          [seq],
          [{ ...op, vectorClock: { remoteClient: 4 } }],
          [reducerFailedOp.id],
        ),
      ).toBeRejectedWithError('injected vector-clock write failure');

      const [stored] = await service.getOpsAfterSeq(0);
      expect(stored.applicationStatus).toBe('pending');
      const failedEntry = await service.getOpById(reducerFailedOp.id);
      expect(failedEntry?.applicationStatus).toBe('pending');
      expect(failedEntry?.rejectedAt).toBeUndefined();
      service.clearVectorClockCache();
      expect(await service.getVectorClock()).toEqual({ testClient: 2 });
    });

    it('should abort the atomic checkpoint when a row is missing or no longer pending', async () => {
      const op = createTestOperation();
      const seq = await service.append(op, 'remote');
      await service.setVectorClock({ testClient: 2 });

      await expectAsync(
        service.markReducersCommittedAndMergeClocks(
          [seq],
          [{ ...op, vectorClock: { remoteClient: 4 } }],
        ),
      ).toBeRejectedWithError(/requires pending remote operation/);

      const [stored] = await service.getOpsAfterSeq(0);
      expect(stored.applicationStatus).toBe('applied');
      service.clearVectorClockCache();
      expect(await service.getVectorClock()).toEqual({ testClient: 2 });
    });

    it('should update applicationStatus from pending to applied', async () => {
      const op = createTestOperation();
      const seq = await service.append(op, 'remote', { pendingApply: true });

      const before = await service.getOpsAfterSeq(0);
      expect(before[0].applicationStatus).toBe('pending');

      await service.markApplied([seq]);

      const after = await service.getOpsAfterSeq(0);
      expect(after[0].applicationStatus).toBe('applied');
    });

    it('should not change status if not pending', async () => {
      const op = createTestOperation();
      const seq = await service.append(op, 'remote'); // Not pending

      await service.markApplied([seq]);

      const after = await service.getOpsAfterSeq(0);
      expect(after[0].applicationStatus).toBe('applied'); // Was already applied
    });

    it('should handle empty array', async () => {
      await service.markApplied([]);
      // Should not throw
    });

    // =========================================================================
    // Regression test: markApplied should handle both 'pending' and 'failed' status
    // =========================================================================
    // When retryFailedRemoteOps() successfully applies a failed op, it calls
    // markApplied() to clear it. markApplied() must handle both 'pending' and
    // 'failed' status transitions to 'applied'.

    it('should update applicationStatus from failed to applied', async () => {
      // Create an op and mark it as pending
      const op = createTestOperation();
      const seq = await service.append(op, 'remote', { pendingApply: true });

      // Mark it as failed (simulating a failed application attempt)
      await service.markFailed([op.id]);

      // Verify it's now in 'failed' status
      const afterFail = await service.getOpsAfterSeq(0);
      expect(afterFail[0].applicationStatus).toBe('failed');

      // Now try to mark it as applied (simulating a successful retry)
      await service.markApplied([seq]);

      // The status should transition from 'failed' to 'applied'
      const afterMarkApplied = await service.getOpsAfterSeq(0);
      expect(afterMarkApplied[0].applicationStatus).toBe('applied');
    });

    it('should update applicationStatus from reducer-commit checkpoint to applied', async () => {
      const op = createTestOperation();
      const seq = await service.append(op, 'remote', { pendingApply: true });
      await service.markReducersCommittedAndMergeClocks([seq], [op]);

      await service.markApplied([seq]);

      const [stored] = await service.getOpsAfterSeq(0);
      expect(stored.applicationStatus).toBe('applied');
    });

    it('should remove failed ops from getFailedRemoteOps after markApplied is called', async () => {
      // Create an op and mark it as pending
      const op = createTestOperation();
      await service.append(op, 'remote', { pendingApply: true });

      // Mark it as failed
      await service.markFailed([op.id]);

      // Verify it appears in failed ops
      const failedBefore = await service.getFailedRemoteOps();
      expect(failedBefore.length).toBe(1);

      // Get the seq from failed ops
      const seq = failedBefore[0].seq;

      // Call markApplied (simulating successful retry)
      await service.markApplied([seq]);

      // The op should no longer appear in failed ops
      const failedAfter = await service.getFailedRemoteOps();
      expect(failedAfter.length).toBe(0);
    });
  });

  describe('getPendingRemoteOps', () => {
    it('should return only pending remote operations', async () => {
      const localOp = createTestOperation({ entityId: 'local' });
      const remoteApplied = createTestOperation({ entityId: 'applied' });
      const remotePending = createTestOperation({ entityId: 'pending' });

      await service.append(localOp, 'local');
      await service.append(remoteApplied, 'remote'); // applied by default
      await service.append(remotePending, 'remote', { pendingApply: true });

      const pending = await service.getPendingRemoteOps();

      expect(pending.length).toBe(1);
      expect(pending[0].op.entityId).toBe('pending');
    });

    it('should return empty array when no pending ops', async () => {
      const op = createTestOperation();
      await service.append(op, 'remote');

      const pending = await service.getPendingRemoteOps();

      expect(pending.length).toBe(0);
    });

    it('should exclude rejected ops (parity with getFailedRemoteOps)', async () => {
      // A rejected-but-still-pending row must not trip the incomplete-remote
      // sync gate: nothing will ever apply it, so counting it would wedge sync
      // for the whole session.
      const op = createTestOperation({ entityId: 'rejected-pending' });
      await service.append(op, 'remote', { pendingApply: true });
      await service.markRejected([op.id]);

      const pending = await service.getPendingRemoteOps();

      expect(pending.length).toBe(0);
    });
  });

  describe('markFailed', () => {
    const seedLegacyTerminalRemoteFailure = async (op: Operation): Promise<void> => {
      await service.append(op, 'remote', { pendingApply: true });
      for (let retry = 0; retry < 4; retry++) {
        await service.markFailed([op.id]);
      }
      await service.markRejected([op.id]);

      const adapter = (
        service as unknown as {
          _adapter: OpLogDbAdapter;
        }
      )._adapter;
      await adapter.transaction([STORE_NAMES.OPS], 'readwrite', async (tx) => {
        const entry = await tx.getFromIndex<OperationLogEntry>(
          STORE_NAMES.OPS,
          OPS_INDEXES.BY_ID,
          op.id,
        );
        if (!entry) {
          throw new Error('Expected seeded legacy operation');
        }
        entry.applicationStatus = undefined;
        await tx.put(STORE_NAMES.OPS, entry);
      });
    };

    it('should increment retry count', async () => {
      const op = createTestOperation();
      await service.append(op, 'remote', { pendingApply: true });

      await service.markFailed([op.id]);

      const ops = await service.getOpsAfterSeq(0);
      expect(ops[0].retryCount).toBe(1);
      expect(ops[0].applicationStatus).toBe('failed');
    });

    it('should increment retry count on subsequent failures', async () => {
      const op = createTestOperation();
      await service.append(op, 'remote', { pendingApply: true });

      await service.markFailed([op.id]);
      await service.markFailed([op.id]);
      await service.markFailed([op.id]);

      const ops = await service.getOpsAfterSeq(0);
      expect(ops[0].retryCount).toBe(3);
    });

    it('should keep failed operations quarantined after repeated failures', async () => {
      const op = createTestOperation();
      await service.append(op, 'remote', { pendingApply: true });

      await service.markFailed([op.id]);
      await service.markFailed([op.id]);
      await service.markFailed([op.id]);

      const ops = await service.getOpsAfterSeq(0);
      expect(ops[0].rejectedAt).toBeUndefined();
      expect(ops[0].applicationStatus).toBe('failed');
      expect(ops[0].retryCount).toBe(3);
    });

    it('should re-quarantine legacy terminal remote failures', async () => {
      const op = createTestOperation();
      await seedLegacyTerminalRemoteFailure(op);

      expect(await service.recoverLegacyTerminalRemoteFailures()).toBe(1);

      const [recovered] = await service.getFailedRemoteOps();
      expect(recovered.op.id).toBe(op.id);
      expect(recovered.rejectedAt).toBeUndefined();
      expect(recovered.applicationStatus).toBe('failed');
    });

    it('should run the legacy terminal remote failure repair only once', async () => {
      const firstLegacyOp = createTestOperation({ entityId: 'first-legacy' });
      await seedLegacyTerminalRemoteFailure(firstLegacyOp);

      expect(await service.recoverLegacyTerminalRemoteFailures()).toBe(1);

      const laterLegacyOp = createTestOperation({ entityId: 'later-legacy' });
      await seedLegacyTerminalRemoteFailure(laterLegacyOp);

      expect(await service.recoverLegacyTerminalRemoteFailures()).toBe(0);
      expect((await service.getOpById(laterLegacyOp.id))?.rejectedAt).toBeDefined();
    });

    it('should leave legitimately rejected failed remote work untouched', async () => {
      const op = createTestOperation({ entityId: 'legitimately-rejected' });
      await service.append(op, 'remote', { pendingApply: true });
      for (let retry = 0; retry < 4; retry++) {
        await service.markFailed([op.id]);
      }
      await service.markRejected([op.id]);

      expect(await service.recoverLegacyTerminalRemoteFailures()).toBe(0);

      const stored = await service.getOpById(op.id);
      expect(stored?.rejectedAt).toBeDefined();
      expect(stored?.applicationStatus).toBe('failed');
    });

    it('should handle empty array', async () => {
      await service.markFailed([]);
      // Should not throw
    });
  });

  describe('getFailedRemoteOps', () => {
    it('should return only failed remote operations', async () => {
      const pending = createTestOperation({ entityId: 'pending' });
      const failed = createTestOperation({ entityId: 'failed' });
      const rejected = createTestOperation({ entityId: 'rejected' });

      await service.append(pending, 'remote', { pendingApply: true });
      await service.append(failed, 'remote', { pendingApply: true });
      await service.append(rejected, 'remote', { pendingApply: true });

      await service.markFailed([failed.id]);
      await service.markRejected([rejected.id]);

      const failedOps = await service.getFailedRemoteOps();

      expect(failedOps.length).toBe(1);
      expect(failedOps[0].op.entityId).toBe('failed');
    });

    it('should return empty array when no failed ops', async () => {
      const op = createTestOperation();
      await service.append(op, 'remote');

      const failed = await service.getFailedRemoteOps();

      expect(failed.length).toBe(0);
    });
  });

  describe('crash recovery scenarios', () => {
    it('should allow recovering pending ops after simulated crash', async () => {
      // Simulate: ops stored as pending but never marked applied (crash before dispatch)
      const op1 = createTestOperation({ entityId: 'task1' });
      const op2 = createTestOperation({ entityId: 'task2' });

      await service.appendBatchSkipDuplicates([op1, op2], 'remote', {
        pendingApply: true,
      });

      // Simulating "restart" - get pending ops for recovery
      const pending = await service.getPendingRemoteOps();

      expect(pending.length).toBe(2);
      expect(pending.map((p) => p.op.entityId).sort()).toEqual(['task1', 'task2']);
    });

    it('should track partial application progress', async () => {
      const ops = [
        createTestOperation({ entityId: 'task1' }),
        createTestOperation({ entityId: 'task2' }),
        createTestOperation({ entityId: 'task3' }),
      ];

      const { seqs } = await service.appendBatchSkipDuplicates(ops, 'remote', {
        pendingApply: true,
      });

      // Simulate: first op applied, then crash
      await service.markApplied([seqs[0]]);

      const pending = await service.getPendingRemoteOps();

      expect(pending.length).toBe(2);
      expect(pending.map((p) => p.op.entityId).sort()).toEqual(['task2', 'task3']);
    });
  });

  describe('appliedOpIds cache', () => {
    it('should return cached result when no new ops added', async () => {
      const op = createTestOperation();
      await service.append(op);

      // First call builds cache
      const ids1 = await service.getAppliedOpIds();
      // Second call should use cache
      const ids2 = await service.getAppliedOpIds();

      expect(ids1.size).toBe(1);
      expect(ids2.size).toBe(1);
      expect(ids1.has(op.id)).toBe(true);
    });

    it('should invalidate cache when new ops added', async () => {
      const op1 = createTestOperation({ entityId: 'task1' });
      await service.append(op1);

      const ids1 = await service.getAppliedOpIds();
      expect(ids1.size).toBe(1);

      // Add new op
      const op2 = createTestOperation({ entityId: 'task2' });
      await service.append(op2);

      const ids2 = await service.getAppliedOpIds();
      expect(ids2.size).toBe(2);
      expect(ids2.has(op2.id)).toBe(true);
    });

    it('should incrementally update cache when new ops added', async () => {
      // Build initial cache with 5 ops
      const initialOps = Array.from({ length: 5 }, (_, i) =>
        createTestOperation({ entityId: `task-${i}` }),
      );
      for (const op of initialOps) {
        await service.append(op);
      }

      // First call - builds cache
      const ids1 = await service.getAppliedOpIds();
      expect(ids1.size).toBe(5);

      // Add 2 more ops
      const newOp1 = createTestOperation({ entityId: 'new-task-1' });
      const newOp2 = createTestOperation({ entityId: 'new-task-2' });
      await service.append(newOp1);
      await service.append(newOp2);

      // Second call - should incrementally add only new IDs
      const ids2 = await service.getAppliedOpIds();
      expect(ids2.size).toBe(7);
      expect(ids2.has(newOp1.id)).toBe(true);
      expect(ids2.has(newOp2.id)).toBe(true);

      // All original IDs should still be present
      for (const op of initialOps) {
        expect(ids2.has(op.id)).toBe(true);
      }
    });
  });

  describe('unsynced cache', () => {
    it('should return cached result when no changes', async () => {
      const op = createTestOperation();
      await service.append(op);

      // First call builds cache
      const unsynced1 = await service.getUnsynced();
      // Second call should use cache
      const unsynced2 = await service.getUnsynced();

      expect(unsynced1.length).toBe(1);
      expect(unsynced2.length).toBe(1);
      expect(unsynced1[0].op.id).toBe(op.id);
    });

    it('should incrementally add new unsynced ops to cache', async () => {
      // Build initial cache with 3 ops
      const initialOps = Array.from({ length: 3 }, (_, i) =>
        createTestOperation({ entityId: `task-${i}` }),
      );
      for (const op of initialOps) {
        await service.append(op);
      }

      // First call - builds cache
      const unsynced1 = await service.getUnsynced();
      expect(unsynced1.length).toBe(3);

      // Add 2 more ops
      const newOp1 = createTestOperation({ entityId: 'new-task-1' });
      const newOp2 = createTestOperation({ entityId: 'new-task-2' });
      await service.append(newOp1);
      await service.append(newOp2);

      // Second call - should incrementally add new unsynced ops
      const unsynced2 = await service.getUnsynced();
      expect(unsynced2.length).toBe(5);
    });

    it('should invalidate cache when markSynced is called', async () => {
      const op1 = createTestOperation({ entityId: 'task1' });
      const op2 = createTestOperation({ entityId: 'task2' });
      await service.append(op1);
      await service.append(op2);

      // Build cache
      const unsynced1 = await service.getUnsynced();
      expect(unsynced1.length).toBe(2);

      // Mark one as synced
      const ops = await service.getOpsAfterSeq(0);
      await service.markSynced([ops[0].seq]);

      // Cache should be invalidated, returning only the unsynced op
      const unsynced2 = await service.getUnsynced();
      expect(unsynced2.length).toBe(1);
      expect(unsynced2[0].op.id).toBe(op2.id);
    });

    it('should invalidate cache when markRejected is called', async () => {
      const op1 = createTestOperation({ entityId: 'task1' });
      const op2 = createTestOperation({ entityId: 'task2' });
      await service.append(op1);
      await service.append(op2);

      // Build cache
      const unsynced1 = await service.getUnsynced();
      expect(unsynced1.length).toBe(2);

      // Mark one as rejected
      await service.markRejected([op1.id]);

      // Cache should be invalidated, returning only the non-rejected op
      const unsynced2 = await service.getUnsynced();
      expect(unsynced2.length).toBe(1);
      expect(unsynced2[0].op.id).toBe(op2.id);
    });

    it('should keep local failed ops unsynced after repeated failures', async () => {
      const op1 = createTestOperation({ entityId: 'task1' });
      const op2 = createTestOperation({ entityId: 'task2' });
      await service.append(op1);
      await service.append(op2);

      const unsynced1 = await service.getUnsynced();
      expect(unsynced1.length).toBe(2);

      await service.markFailed([op1.id]);

      const unsynced2 = await service.getUnsynced();
      expect(unsynced2.map((entry) => entry.op.id)).toEqual([op1.id, op2.id]);
    });

    it('should not include already synced ops when incrementally updating', async () => {
      // Add initial ops
      const op1 = createTestOperation({ entityId: 'task1' });
      await service.append(op1);

      // Build initial cache
      const unsynced1 = await service.getUnsynced();
      expect(unsynced1.length).toBe(1);

      // Mark as synced - this invalidates the cache
      const ops = await service.getOpsAfterSeq(0);
      await service.markSynced([ops[0].seq]);

      // Add a new unsynced op
      const op2 = createTestOperation({ entityId: 'task2' });
      await service.append(op2);

      // Should only return the new unsynced op
      const unsynced2 = await service.getUnsynced();
      expect(unsynced2.length).toBe(1);
      expect(unsynced2[0].op.id).toBe(op2.id);
    });
  });

  describe('edge cases', () => {
    it('should handle empty arrays for markSynced', async () => {
      await service.markSynced([]);
      // Should not throw
    });

    it('should handle empty arrays for markRejected', async () => {
      await service.markRejected([]);
      // Should not throw
    });

    it('should handle deleteOpsWhere with no matches', async () => {
      const op = createTestOperation();
      await service.append(op);

      await service.deleteOpsWhere(() => false);

      const ops = await service.getOpsAfterSeq(0);
      expect(ops.length).toBe(1);
    });

    it('should handle very large operations', async () => {
      // Create operation with large payload
      const largePayload: Record<string, unknown> = {};
      for (let i = 0; i < 1000; i++) {
        largePayload[`field${i}`] = 'x'.repeat(100);
      }

      const op = createTestOperation({ payload: largePayload });
      await service.append(op);

      const ops = await service.getOpsAfterSeq(0);
      expect(ops.length).toBe(1);
      expect(ops[0].op.payload).toEqual(largePayload);
    });

    it('should handle operations with special characters in payload', async () => {
      const payload = {
        title: 'Task with "quotes" and \n newlines',
        description: 'Unicode: 日本語 🎉 emoji',
        tags: ['special/chars', 'back\\slash'],
      };

      const op = createTestOperation({ payload });
      await service.append(op);

      const ops = await service.getOpsAfterSeq(0);
      expect(ops[0].op.payload).toEqual(payload);
    });

    it('should preserve operation order in getOpsAfterSeq', async () => {
      const ids: string[] = [];
      for (let i = 0; i < 20; i++) {
        const op = createTestOperation({ entityId: `task-${i}` });
        ids.push(op.id);
        await service.append(op);
      }

      const ops = await service.getOpsAfterSeq(0);
      expect(ops.length).toBe(20);

      // Verify order is preserved
      for (let i = 0; i < ops.length - 1; i++) {
        expect(ops[i].seq).toBeLessThan(ops[i + 1].seq);
      }
    });
  });

  describe('import backup', () => {
    it('should save and load import backup', async () => {
      const state = { tasks: ['task1', 'task2'], projects: [] };

      const backupRef = await service.saveImportBackup(state);

      const backup = await service.loadImportBackup();
      expect(backup).not.toBeNull();
      expect(backup!.state).toEqual(state);
      expect(backup!.savedAt).toBeDefined();
      expect(typeof backup!.savedAt).toBe('number');
      expect(backup!.backupId).toBeDefined();
      expect(backupRef).toEqual({
        backupId: backup!.backupId,
        savedAt: backup!.savedAt,
      });
    });

    it('should assign distinct opaque IDs to same-millisecond replacements', async () => {
      spyOn(Date, 'now').and.returnValue(1234);

      const first = await service.saveImportBackup({ version: 1 });
      const second = await service.saveImportBackup({ version: 2 });

      expect(first.savedAt).toBe(second.savedAt);
      expect(first.backupId).not.toBe(second.backupId);
      expect((await service.loadImportBackup())?.backupId).toBe(second.backupId);
    });

    it('should return null when no backup exists', async () => {
      const backup = await service.loadImportBackup();
      expect(backup).toBeNull();
    });

    it('should overwrite existing backup on save', async () => {
      const state1 = { version: 1 };
      const state2 = { version: 2 };

      await service.saveImportBackup(state1);
      await service.saveImportBackup(state2);

      const backup = await service.loadImportBackup();
      expect(backup!.state).toEqual(state2);
    });

    it('should clear import backup', async () => {
      const state = { data: 'test' };
      await service.saveImportBackup(state);

      await service.clearImportBackup();

      const backup = await service.loadImportBackup();
      expect(backup).toBeNull();
    });

    it('should not let a stale identity clear a replacement backup', async () => {
      const first = await service.saveImportBackup({ version: 1 });
      const second = await service.saveImportBackup({ version: 2 });

      await service.clearImportBackup(first.backupId);

      expect((await service.loadImportBackup())?.backupId).toBe(second.backupId);
      await service.clearImportBackup(second.backupId);
      expect(await service.loadImportBackup()).toBeNull();
    });

    describe('recovery ring (local-recovery-points.md)', () => {
      it('should prune to the newest entries and keep the undo pointer when it survives', async () => {
        await service.saveImportBackup(
          { v: 1 },
          { reason: 'LOCAL_IMPORT', taskCount: 1 },
        );
        await service.saveImportBackup(
          { v: 2 },
          { reason: 'LOCAL_IMPORT', taskCount: 2 },
        );
        const newest = await service.saveImportBackup(
          { v: 3 },
          { reason: 'REMOTE_IMPORT', taskCount: 3 },
        );

        expect(await service.pruneImportBackups(1)).toBe(2);

        expect((await service.listImportBackups()).map((e) => e.backupId)).toEqual([
          newest.backupId,
        ]);
        expect((await service.loadImportBackup())?.backupId).toBe(newest.backupId);
        expect(await service.pruneImportBackups(1)).toBe(0);
      });

      for (const reason of ['LOCAL_IMPORT', 'REMOTE_IMPORT', 'FORCE_DOWNLOAD'] as const) {
        it(`should clear the ${reason} snapshot and undo pointer when pruning to zero`, async () => {
          const backup = await service.saveImportBackup(
            { v: 1 },
            { reason, taskCount: 1 },
          );

          expect(await service.pruneImportBackups(0)).toBe(1);

          expect(await service.listImportBackups()).toEqual([]);
          expect(await service.loadImportBackup()).toBeNull();
          expect(await service.loadImportBackupById(backup.backupId)).toBeNull();
        });
      }

      it('should list captures newest first with reason and task count', async () => {
        await service.saveImportBackup(
          { v: 1 },
          { reason: 'LOCAL_IMPORT', taskCount: 5 },
        );
        const second = await service.saveImportBackup(
          { v: 2 },
          { reason: 'REMOTE_IMPORT', taskCount: 0 },
        );

        const list = await service.listImportBackups();
        expect(list.length).toBe(2);
        expect(list[0]).toEqual({
          backupId: second.backupId,
          savedAt: second.savedAt,
          reason: 'REMOTE_IMPORT',
          taskCount: 0,
        });
        expect(list[1].reason).toBe('LOCAL_IMPORT');
        expect(list[1].taskCount).toBe(5);
      });

      it('should keep only the newest IMPORT_BACKUP_RING_SIZE snapshots', async () => {
        const refs: ImportBackupRef[] = [];
        for (let i = 0; i < IMPORT_BACKUP_RING_SIZE + 2; i++) {
          refs.push(await service.saveImportBackup({ v: i }));
        }

        const list = await service.listImportBackups();
        expect(list.length).toBe(IMPORT_BACKUP_RING_SIZE);
        expect(list.map((e) => e.backupId)).toEqual(
          refs
            .slice(-IMPORT_BACKUP_RING_SIZE)
            .reverse()
            .map((r) => r.backupId),
        );
        // evicted snapshots are physically gone, kept ones still load
        expect(await service.loadImportBackupById(refs[0].backupId)).toBeNull();
        expect(await service.loadImportBackupById(refs[1].backupId)).toBeNull();
        expect((await service.loadImportBackupById(refs[2].backupId))?.state).toEqual({
          v: 2,
        });
      });

      it('should never rotate the pre-loss capture out (#10003)', async () => {
        const preLoss = await service.saveImportBackup(
          { v: 'pre-loss' },
          { reason: 'REMOTE_IMPORT', taskCount: 40 },
        );
        const restores: ImportBackupRef[] = [];
        for (let i = 0; i < IMPORT_BACKUP_RING_SIZE; i++) {
          restores.push(await service.saveImportBackup({ v: i }));
        }

        expect((await service.listImportBackups()).map((e) => e.backupId)).toEqual([
          ...restores
            .slice(1)
            .reverse()
            .map((r) => r.backupId),
          preLoss.backupId,
        ]);
        expect((await service.loadImportBackupById(preLoss.backupId))?.state).toEqual({
          v: 'pre-loss',
        });
        expect(await service.loadImportBackupById(restores[0].backupId)).toBeNull();
      });

      it('should keep the pre-loss capture over newer restores when pruning', async () => {
        const preLoss = await service.saveImportBackup(
          { v: 'pre-loss' },
          { reason: 'REMOTE_IMPORT', taskCount: 40 },
        );
        await service.saveImportBackup({ v: 1 });
        await service.saveImportBackup({ v: 2 });

        expect(await service.pruneImportBackups(1)).toBe(2);

        expect((await service.listImportBackups()).map((e) => e.backupId)).toEqual([
          preLoss.backupId,
        ]);
        expect(await service.loadImportBackup()).toBeNull();
      });

      it('should keep an older snapshot browsable after the undo slot is cleared', async () => {
        const first = await service.saveImportBackup({ v: 1 });
        const second = await service.saveImportBackup({ v: 2 });

        await service.clearImportBackup(second.backupId);

        expect(await service.loadImportBackup()).toBeNull();
        expect((await service.listImportBackups()).length).toBe(2);
        expect((await service.loadImportBackupById(first.backupId))?.state).toEqual({
          v: 1,
        });
      });

      it('should still serve a legacy single-slot row for undo', async () => {
        await service.init();
        const raw = unwrap((service as any)._db as IDBPDatabase);
        await new Promise<void>((resolve, reject) => {
          const tx = raw.transaction(STORE_NAMES.IMPORT_BACKUP, 'readwrite');
          tx.objectStore(STORE_NAMES.IMPORT_BACKUP).put({
            id: SINGLETON_KEY,
            state: { legacy: true },
            savedAt: 42,
          });
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(tx.error);
        });

        const backup = await service.loadImportBackup();
        expect(backup?.state).toEqual({ legacy: true });
        expect(backup?.savedAt).toBe(42);
        expect(backup?.backupId).toBeDefined();
        expect(await service.listImportBackups()).toEqual([]);
      });
    });

    it('should preserve complex nested data structures', async () => {
      const complexState = {
        tasks: {
          ids: ['task1', 'task2'],
          entities: {
            task1: { id: 'task1', title: 'Test', nested: { deep: { value: 123 } } },
            task2: { id: 'task2', title: 'Test 2', tags: ['a', 'b', 'c'] },
          },
        },
        projects: [{ id: 'p1', name: 'Project' }],
        nullValue: null,
        undefinedValue: undefined,
        emptyArray: [],
        emptyObject: {},
      };

      await service.saveImportBackup(complexState);

      const backup = await service.loadImportBackup();
      expect(backup!.state).toEqual(complexState);
    });

    it('should survive clearAllOperations', async () => {
      // Save backup and add some operations
      const backupState = { important: 'data' };
      await service.saveImportBackup(backupState);
      await service.append(createTestOperation());
      await service.append(createTestOperation());

      // Clear all operations
      await service.clearAllOperations();

      // Backup should still exist
      const backup = await service.loadImportBackup();
      expect(backup).not.toBeNull();
      expect(backup!.state).toEqual(backupState);
    });

    it('should be independent from state_cache', async () => {
      // Save both import backup and state cache
      const importBackupState = { type: 'import_backup' };
      const stateCacheState = { type: 'state_cache' };

      await service.saveImportBackup(importBackupState);
      await service.saveStateCache({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        state: stateCacheState,
        lastAppliedOpSeq: 1,
        vectorClock: { client1: 1 } as VectorClock,
        compactedAt: Date.now(),
      });

      // Both should be independent
      const importBackup = await service.loadImportBackup();
      const stateCache = await service.loadStateCache();

      expect(importBackup!.state).toEqual(importBackupState);
      expect(stateCache!.state).toEqual(stateCacheState);

      // Clearing one should not affect the other
      await service.clearImportBackup();

      expect(await service.loadImportBackup()).toBeNull();
      expect((await service.loadStateCache())!.state).toEqual(stateCacheState);
    });
  });

  // ===========================================================================
  // Vector Clock Store Tests (Performance Optimization)
  // ===========================================================================
  // These tests verify the vector_clock object store introduced in DB version 2
  // to consolidate vector clock writes into a single atomic transaction with ops.

  describe('getVectorClock', () => {
    it('should return null when no vector clock exists', async () => {
      const clock = await service.getVectorClock();
      expect(clock).toBeNull();
    });

    it('should return the stored vector clock', async () => {
      await service.setVectorClock({ clientA: 5, clientB: 3 });

      const clock = await service.getVectorClock();
      expect(clock).toEqual({ clientA: 5, clientB: 3 });
    });
  });

  describe('setVectorClock', () => {
    it('should store a new vector clock', async () => {
      await service.setVectorClock({ clientA: 10 });

      const clock = await service.getVectorClock();
      expect(clock).toEqual({ clientA: 10 });
    });

    it('should overwrite existing vector clock', async () => {
      await service.setVectorClock({ clientA: 5 });
      await service.setVectorClock({ clientA: 10, clientB: 3 });

      const clock = await service.getVectorClock();
      expect(clock).toEqual({ clientA: 10, clientB: 3 });
    });

    it('should handle empty vector clock', async () => {
      await service.setVectorClock({});

      const clock = await service.getVectorClock();
      expect(clock).toEqual({});
    });
  });

  describe('getVectorClockEntry', () => {
    it('should return null when no vector clock exists', async () => {
      const entry = await service.getVectorClockEntry();
      expect(entry).toBeNull();
    });

    it('should return full entry with clock and lastUpdate', async () => {
      const beforeTime = Date.now();
      await service.setVectorClock({ clientA: 5 });
      const afterTime = Date.now();

      const entry = await service.getVectorClockEntry();
      expect(entry).not.toBeNull();
      expect(entry!.clock).toEqual({ clientA: 5 });
      expect(entry!.lastUpdate).toBeGreaterThanOrEqual(beforeTime);
      expect(entry!.lastUpdate).toBeLessThanOrEqual(afterTime);
    });
  });

  describe('runDestructiveStateReplacement', () => {
    const createArchive = (taskId: string): any => ({
      task: {
        ids: [taskId],
        entities: { [taskId]: { id: taskId, title: taskId } },
      },
      timeTracking: { project: {}, tag: {} },
      lastTimeTrackingFlush: 0,
    });

    it('should atomically clear an interrupted raw-rebuild marker', async () => {
      await service.runRemoteStateReplacement({
        baselineState: { task: { ids: [], entities: {} } },
        vectorClock: { remote: 1 },
        schemaVersion: 4,
        snapshotEntityKeys: [],
        archiveYoung: createArchive('remote-young'),
        archiveOld: createArchive('remote-old'),
      });
      expect(await service.isRawRebuildIncomplete()).toBe(true);

      await service.runDestructiveStateReplacement({
        syncImportOp: createTestOperation({
          opType: OpType.BackupImport,
          entityType: 'ALL' as EntityType,
          entityId: 'restored-backup',
          payload: { task: { ids: [], entities: {} } },
        }),
        snapshotEntityKeys: [],
      });

      expect(await service.isRawRebuildIncomplete()).toBe(false);
    });

    it('should write archives in the same destructive replacement', async () => {
      const archiveYoung = createArchive('young-task');
      const archiveOld = createArchive('old-task');
      const lockRequestSpy = spyOn(lockService, 'request').and.callThrough();

      await service.runDestructiveStateReplacement({
        syncImportOp: createTestOperation({
          opType: OpType.BackupImport,
          entityType: 'ALL' as EntityType,
          entityId: 'backup-import',
          payload: { task: { ids: [], entities: {} } },
        }),
        snapshotEntityKeys: [],
        archiveYoung,
        archiveOld,
      });

      const db = (service as any).db;
      const youngEntry = await db.get(STORE_NAMES.ARCHIVE_YOUNG, SINGLETON_KEY);
      const oldEntry = await db.get(STORE_NAMES.ARCHIVE_OLD, SINGLETON_KEY);
      expect(youngEntry.data).toEqual(archiveYoung);
      expect(oldEntry.data).toEqual(archiveOld);
      expect(lockRequestSpy).toHaveBeenCalledOnceWith(
        LOCK_NAMES.TASK_ARCHIVE,
        jasmine.any(Function),
      );
    });

    it('should roll back ops, state_cache, vector_clock, and archives when an archive write fails', async () => {
      const priorOp = createTestOperation({ entityId: 'prior-task' });
      const priorArchiveYoung = createArchive('prior-young');
      const priorArchiveOld = createArchive('prior-old');
      await service.append(priorOp);
      await service.saveStateCache({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        state: { sentinel: 'prior-state' },
        lastAppliedOpSeq: 1,
        vectorClock: { testClient: 1 },
        compactedAt: Date.now(),
      });
      await service.setVectorClock({ testClient: 1 });

      const db = (service as any).db;
      await db.put(STORE_NAMES.ARCHIVE_YOUNG, {
        id: SINGLETON_KEY,
        data: priorArchiveYoung,
        lastModified: 1,
      });
      await db.put(STORE_NAMES.ARCHIVE_OLD, {
        id: SINGLETON_KEY,
        data: priorArchiveOld,
        lastModified: 1,
      });

      const realTransaction = db.transaction.bind(db);
      spyOn(db, 'transaction').and.callFake((stores: any, mode: any) => {
        const tx = realTransaction(stores, mode);
        if (Array.isArray(stores) && stores.includes(STORE_NAMES.ARCHIVE_YOUNG)) {
          const realObjectStore = tx.objectStore.bind(tx);
          tx.objectStore = ((storeName: string) => {
            const store = realObjectStore(storeName);
            if (storeName === STORE_NAMES.ARCHIVE_YOUNG) {
              store.put = async () => {
                throw new Error('Simulated archive write failure');
              };
            }
            return store;
          }) as typeof tx.objectStore;
        }
        return tx;
      });

      await expectAsync(
        service.runDestructiveStateReplacement({
          syncImportOp: createTestOperation({
            opType: OpType.BackupImport,
            entityType: 'ALL' as EntityType,
            entityId: 'backup-import',
            payload: { sentinel: 'new-state' },
            vectorClock: { newClient: 1 },
          }),
          snapshotEntityKeys: [],
          archiveYoung: createArchive('new-young'),
          archiveOld: createArchive('new-old'),
        }),
      ).toBeRejected();

      const opsAfter = await service.getOpsAfterSeq(0);
      expect(opsAfter.map((entry) => entry.op.id)).toEqual([priorOp.id]);
      expect((await service.loadStateCache())!.state).toEqual({
        sentinel: 'prior-state',
      });
      expect(await service.getVectorClock()).toEqual({ testClient: 1 });
      expect((await db.get(STORE_NAMES.ARCHIVE_YOUNG, SINGLETON_KEY)).data).toEqual(
        priorArchiveYoung,
      );
      expect((await db.get(STORE_NAMES.ARCHIVE_OLD, SINGLETON_KEY)).data).toEqual(
        priorArchiveOld,
      );
    });

    it('writes the rotated clientId into the client_id store and clears the cache', async () => {
      const clearCacheSpy = spyOn(mockClientIdProvider, 'clearCache');

      await service.runDestructiveStateReplacement({
        syncImportOp: createTestOperation({
          opType: OpType.SyncImport,
          entityType: 'ALL' as EntityType,
          entityId: undefined,
          clientId: 'rotatedClient',
          vectorClock: { rotatedClient: 1 },
          payload: { task: { ids: [], entities: {} } },
        }),
        snapshotEntityKeys: [],
      });

      const db = (service as any).db;
      expect(await db.get(STORE_NAMES.CLIENT_ID, SINGLETON_KEY)).toBe('rotatedClient');
      // Cache-clear runs after a committed tx.done so the next clientId read
      // sees the rotated value.
      expect(clearCacheSpy).toHaveBeenCalledTimes(1);
    });

    it('leaves the client_id store and cache untouched when the destructive tx aborts', async () => {
      const db = (service as any).db;
      // Seed a prior clientId — the aborted put must roll back to this.
      await db.put(STORE_NAMES.CLIENT_ID, 'priorClient', SINGLETON_KEY);
      const clearCacheSpy = spyOn(mockClientIdProvider, 'clearCache');

      const realTransaction = db.transaction.bind(db);
      spyOn(db, 'transaction').and.callFake((stores: any, mode: any) => {
        const tx = realTransaction(stores, mode);
        if (Array.isArray(stores) && stores.includes(STORE_NAMES.OPS)) {
          const opsStore = tx.objectStore(STORE_NAMES.OPS);
          opsStore.add = async () => {
            throw new Error('Simulated interrupt inside destructive tx');
          };
        }
        return tx;
      });

      await expectAsync(
        service.runDestructiveStateReplacement({
          syncImportOp: createTestOperation({
            opType: OpType.SyncImport,
            entityType: 'ALL' as EntityType,
            clientId: 'abortClient',
            vectorClock: { abortClient: 1 },
          }),
          snapshotEntityKeys: [],
        }),
      ).toBeRejected();

      expect(await db.get(STORE_NAMES.CLIENT_ID, SINGLETON_KEY)).toBe('priorClient');
      expect(clearCacheSpy).not.toHaveBeenCalled();
    });

    it('should update full-state metadata for the replacement op', async () => {
      const syncImportOp = createTestOperation({
        opType: OpType.SyncImport,
        entityType: 'ALL' as EntityType,
        entityId: undefined,
        clientId: 'replacementClient',
        vectorClock: { replacementClient: 1 },
        payload: { task: { ids: [], entities: {} } },
      });

      await service.runDestructiveStateReplacement({
        syncImportOp,
        snapshotEntityKeys: [],
      });

      const adapter = (
        service as unknown as {
          _adapter: OpLogDbAdapter;
        }
      )._adapter;
      spyOn(adapter, 'iterate').and.callThrough();

      expect((await service.getLatestFullStateOpEntry())?.op.id).toBe(syncImportOp.id);
      expect(adapter.iterate).not.toHaveBeenCalled();
    });

    it('should preserve full-state metadata when the destructive tx aborts', async () => {
      const priorImport = createTestOperation({
        id: '01900000-0000-7000-8000-000000000031',
        opType: OpType.SyncImport,
        entityType: 'ALL' as EntityType,
        entityId: undefined,
      });
      await service.append(priorImport);
      expect((await service.getLatestFullStateOpEntry())?.op.id).toBe(priorImport.id);

      const db = (service as any).db;
      const realTransaction = db.transaction.bind(db);
      spyOn(db, 'transaction').and.callFake((stores: any, mode: any) => {
        const tx = realTransaction(stores, mode);
        if (Array.isArray(stores) && stores.includes(STORE_NAMES.OPS)) {
          const opsStore = tx.objectStore(STORE_NAMES.OPS);
          opsStore.add = async () => {
            throw new Error('Simulated interrupt inside destructive tx');
          };
        }
        return tx;
      });

      await expectAsync(
        service.runDestructiveStateReplacement({
          syncImportOp: createTestOperation({
            id: '01900000-0000-7000-8000-000000000032',
            opType: OpType.SyncImport,
            entityType: 'ALL' as EntityType,
            clientId: 'abortClient',
            vectorClock: { abortClient: 1 },
          }),
          snapshotEntityKeys: [],
        }),
      ).toBeRejected();

      const adapter = (
        service as unknown as {
          _adapter: OpLogDbAdapter;
        }
      )._adapter;
      spyOn(adapter, 'iterate').and.callThrough();

      expect((await service.getLatestFullStateOpEntry())?.op.id).toBe(priorImport.id);
      expect(adapter.iterate).not.toHaveBeenCalled();
    });
  });

  describe('runRemoteStateReplacement', () => {
    const createArchive = (taskId: string): ArchiveModel =>
      ({
        task: {
          ids: [taskId],
          entities: { [taskId]: { id: taskId, title: taskId } },
        },
        timeTracking: { project: {}, tag: {} },
        lastTimeTrackingFlush: 0,
      }) as unknown as ArchiveModel;

    it('atomically replaces ops, cache, clock, metadata, and both archives', async () => {
      await service.append(
        createTestOperation({
          opType: OpType.SyncImport,
          entityType: 'ALL' as EntityType,
        }),
      );
      const baselineState = { task: { ids: [], entities: {} } };
      const archiveYoung = createArchive('remote-young');
      const archiveOld = createArchive('remote-old');

      await service.runRemoteStateReplacement({
        baselineState,
        vectorClock: { remote: 4 },
        schemaVersion: 4,
        snapshotEntityKeys: ['TASK:remote-task'],
        archiveYoung,
        archiveOld,
      });

      expect(await service.getOpsAfterSeq(0)).toEqual([]);
      expect(await service.getLatestFullStateOpEntry()).toBeUndefined();
      expect(await service.loadStateCache()).toEqual(
        jasmine.objectContaining({
          state: baselineState,
          lastAppliedOpSeq: 0,
          vectorClock: { remote: 4 },
          schemaVersion: 4,
          snapshotEntityKeys: ['TASK:remote-task'],
        }),
      );
      expect(await service.getVectorClock()).toEqual({ remote: 4 });

      const db = (
        service as unknown as {
          db: IDBPDatabase<unknown>;
        }
      ).db;
      expect((await db.get(STORE_NAMES.ARCHIVE_YOUNG, SINGLETON_KEY)).data).toEqual(
        archiveYoung,
      );
      expect((await db.get(STORE_NAMES.ARCHIVE_OLD, SINGLETON_KEY)).data).toEqual(
        archiveOld,
      );
    });

    it('sets the raw-rebuild-incomplete marker atomically with the replacement and clears it on demand', async () => {
      expect(await service.isRawRebuildIncomplete()).toBe(false);

      await service.runRemoteStateReplacement({
        baselineState: { task: { ids: [], entities: {} } },
        vectorClock: { remote: 1 },
        schemaVersion: 4,
        snapshotEntityKeys: [],
        archiveYoung: createArchive('young'),
        archiveOld: createArchive('old'),
      });

      // A crash after the replacement but before the replay commits must leave
      // the marker set so the next sync redoes the raw rebuild.
      expect(await service.isRawRebuildIncomplete()).toBe(true);

      await service.completeRawRebuild();
      expect(await service.isRawRebuildIncomplete()).toBe(false);
    });

    it('should abort replacement if the captured backup slot was superseded', async () => {
      const priorOp = createTestOperation({ id: 'prior-local-op' });
      await service.append(priorOp, 'local');
      const capturedBackup = await service.saveImportBackup({ version: 1 });
      const replacementBackup = await service.saveImportBackup({ version: 2 });

      await expectAsync(
        service.runRemoteStateReplacement({
          baselineState: { task: { ids: [], entities: {} } },
          vectorClock: { remote: 1 },
          schemaVersion: 4,
          snapshotEntityKeys: [],
          archiveYoung: createArchive('young'),
          archiveOld: createArchive('old'),
          backupRef: capturedBackup,
        }),
      ).toBeRejectedWithError(/backup was superseded/);

      expect((await service.getOpsAfterSeq(0)).map(({ op }) => op.id)).toEqual([
        priorOp.id,
      ]);
      expect((await service.loadImportBackup())?.backupId).toBe(
        replacementBackup.backupId,
      );
      expect(await service.isRawRebuildIncomplete()).toBeFalse();
    });

    it('atomically transitions a completed rebuild to a durable recovery token', async () => {
      await service.runRemoteStateReplacement({
        baselineState: { task: { ids: [], entities: {} } },
        vectorClock: { remote: 1 },
        schemaVersion: 4,
        snapshotEntityKeys: [],
        archiveYoung: createArchive('young'),
        archiveOld: createArchive('old'),
      });

      const backupRef = {
        backupId: 'backup-4242',
        savedAt: 4242,
      };
      await service.saveImportBackup({ original: true });
      const adapter = (
        service as unknown as {
          _adapter: OpLogDbAdapter;
        }
      )._adapter;
      await adapter.put(STORE_NAMES.IMPORT_BACKUP, {
        id: SINGLETON_KEY,
        state: { original: true },
        ...backupRef,
      });

      expect(await service.completeRawRebuild(backupRef)).toBeTrue();

      expect(await service.isRawRebuildIncomplete()).toBe(false);
      expect(await service.loadRawRebuildRecovery()).toEqual(
        jasmine.objectContaining({
          backupId: 'backup-4242',
          backupSavedAt: 4242,
        }),
      );

      await service.clearRawRebuildRecovery('stale-backup');
      expect(await service.loadRawRebuildRecovery()).not.toBeNull();
      await service.clearRawRebuildRecovery('backup-4242');
      expect(await service.loadRawRebuildRecovery()).toBeNull();
    });

    it('should identity-guard dismissal retirement of marker and backup', async () => {
      const backupRef = await service.saveImportBackup({ original: true });
      await service.runRemoteStateReplacement({
        baselineState: { task: { ids: [], entities: {} } },
        vectorClock: { remote: 1 },
        schemaVersion: 4,
        snapshotEntityKeys: [],
        archiveYoung: createArchive('young'),
        archiveOld: createArchive('old'),
        backupRef,
      });
      expect(await service.completeRawRebuild(backupRef)).toBeTrue();

      expect(await service.retireCompletedRawRebuildRecovery('stale-backup')).toBeFalse();
      expect(await service.loadRawRebuildRecovery()).not.toBeNull();
      expect(await service.loadImportBackup()).not.toBeNull();

      expect(
        await service.retireCompletedRawRebuildRecovery(backupRef.backupId),
      ).toBeTrue();
      expect(await service.loadRawRebuildRecovery()).toBeNull();
      expect(await service.loadImportBackup()).toBeNull();
    });

    it('rolls back the incomplete-to-recovery transition when the token write fails', async () => {
      await service.runRemoteStateReplacement({
        baselineState: { task: { ids: [], entities: {} } },
        vectorClock: { remote: 1 },
        schemaVersion: 4,
        snapshotEntityKeys: [],
        archiveYoung: createArchive('young'),
        archiveOld: createArchive('old'),
      });
      const backupRef = await service.saveImportBackup({ original: true });
      const adapter = (
        service as unknown as {
          _adapter: OpLogDbAdapter;
        }
      )._adapter;
      const originalTransaction = adapter.transaction.bind(adapter);
      spyOn(adapter, 'transaction').and.callFake(async (stores, mode, callback) =>
        originalTransaction(stores, mode, async (tx) => {
          const failingTx = new Proxy(tx, {
            get: (target, property): unknown => {
              if (property === 'put') {
                return async (): Promise<void> => {
                  throw new Error('injected recovery-token write failure');
                };
              }
              const value = Reflect.get(target, property);
              return typeof value === 'function' ? value.bind(target) : value;
            },
          });
          return callback(failingTx);
        }),
      );

      await expectAsync(service.completeRawRebuild(backupRef)).toBeRejectedWithError(
        'injected recovery-token write failure',
      );

      expect(await service.isRawRebuildIncomplete()).toBe(true);
      expect(await service.loadRawRebuildRecovery()).toBeNull();
    });

    it('durably carries post-crash local ops in the rebuild marker', async () => {
      const preservedLocalOp = createTestOperation({
        id: '01900000-0000-7000-8000-000000000091',
        entityId: 'edited-after-crash',
        clientId: 'localClient',
        vectorClock: { localClient: 2, remote: 1 },
      });

      const backupRef = await service.saveImportBackup({ original: true });
      await service.runRemoteStateReplacement({
        baselineState: { task: { ids: [], entities: {} } },
        vectorClock: { remote: 1 },
        schemaVersion: 4,
        snapshotEntityKeys: [],
        archiveYoung: createArchive('young'),
        archiveOld: createArchive('old'),
        preservedLocalOps: [preservedLocalOp],
        backupRef,
      });

      expect(await service.getOpsAfterSeq(0)).toEqual([]);
      expect(await service.loadRawRebuildIncomplete()).toEqual(
        jasmine.objectContaining({
          incomplete: true,
          preservedLocalOps: [preservedLocalOp],
          backupRef,
        }),
      );
    });

    it('rolls back every store if one archive write fails', async () => {
      const priorOp = createTestOperation({ entityId: 'prior-task' });
      const priorState = { sentinel: 'prior-state' };
      const priorYoung = createArchive('prior-young');
      const priorOld = createArchive('prior-old');
      await service.append(priorOp);
      await service.saveStateCache({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        state: priorState,
        lastAppliedOpSeq: 1,
        vectorClock: { testClient: 1 },
        compactedAt: Date.now(),
      });
      await service.setVectorClock({ testClient: 1 });

      const db = (
        service as unknown as {
          db: IDBPDatabase<unknown>;
        }
      ).db;
      await db.put(STORE_NAMES.ARCHIVE_YOUNG, {
        id: SINGLETON_KEY,
        data: priorYoung,
        lastModified: 1,
      });
      await db.put(STORE_NAMES.ARCHIVE_OLD, {
        id: SINGLETON_KEY,
        data: priorOld,
        lastModified: 1,
      });

      const realTransaction = db.transaction.bind(db);
      spyOn(db, 'transaction').and.callFake(((
        stores: Parameters<typeof db.transaction>[0],
        mode: Parameters<typeof db.transaction>[1],
      ) => {
        const tx = realTransaction(stores, mode);
        if (Array.isArray(stores) && stores.includes(STORE_NAMES.ARCHIVE_OLD)) {
          const realObjectStore = tx.objectStore.bind(tx);
          tx.objectStore = ((storeName: string) => {
            const store = realObjectStore(storeName);
            if (storeName === STORE_NAMES.ARCHIVE_OLD) {
              store.put = async () => {
                throw new Error('Simulated archive write failure');
              };
            }
            return store;
          }) as typeof tx.objectStore;
        }
        return tx;
      }) as typeof db.transaction);

      await expectAsync(
        service.runRemoteStateReplacement({
          baselineState: { sentinel: 'new-state' },
          vectorClock: { remote: 2 },
          schemaVersion: 4,
          snapshotEntityKeys: [],
          archiveYoung: createArchive('new-young'),
          archiveOld: createArchive('new-old'),
        }),
      ).toBeRejected();

      expect((await service.getOpsAfterSeq(0)).map((entry) => entry.op.id)).toEqual([
        priorOp.id,
      ]);
      expect((await service.loadStateCache())!.state).toEqual(priorState);
      expect(await service.getVectorClock()).toEqual({ testClient: 1 });
      expect((await db.get(STORE_NAMES.ARCHIVE_YOUNG, SINGLETON_KEY)).data).toEqual(
        priorYoung,
      );
      expect((await db.get(STORE_NAMES.ARCHIVE_OLD, SINGLETON_KEY)).data).toEqual(
        priorOld,
      );
    });
  });

  describe('appendWithVectorClockOverwrite', () => {
    it('should append operation and update vector clock atomically for local ops', async () => {
      const op = createTestOperation({
        vectorClock: { testClient: 1 },
      });

      const seq = await service.appendWithVectorClockOverwrite(op, 'local');

      // Operation should be stored
      const ops = await service.getOpsAfterSeq(0);
      expect(ops.length).toBe(1);
      expect(ops[0].seq).toBe(seq);
      expect(ops[0].source).toBe('local');

      // Vector clock should be updated
      const clock = await service.getVectorClock();
      expect(clock).toEqual({ testClient: 1 });
    });

    it('should NOT update vector clock for remote ops', async () => {
      // First set a local clock
      await service.setVectorClock({ localClient: 5 });

      const remoteOp = createTestOperation({
        clientId: 'remoteClient',
        vectorClock: { remoteClient: 10 },
      });

      await service.appendWithVectorClockOverwrite(remoteOp, 'remote');

      // Vector clock should NOT be updated (remote ops don't change local clock)
      const clock = await service.getVectorClock();
      expect(clock).toEqual({ localClient: 5 });
    });

    it('should update vector clock with each local operation', async () => {
      const op1 = createTestOperation({
        entityId: 'task1',
        vectorClock: { testClient: 1 },
      });
      const op2 = createTestOperation({
        entityId: 'task2',
        vectorClock: { testClient: 2 },
      });
      const op3 = createTestOperation({
        entityId: 'task3',
        vectorClock: { testClient: 3, otherClient: 1 },
      });

      await service.appendWithVectorClockOverwrite(op1, 'local');
      let clock = await service.getVectorClock();
      expect(clock).toEqual({ testClient: 1 });

      await service.appendWithVectorClockOverwrite(op2, 'local');
      clock = await service.getVectorClock();
      expect(clock).toEqual({ testClient: 2 });

      await service.appendWithVectorClockOverwrite(op3, 'local');
      clock = await service.getVectorClock();
      expect(clock).toEqual({ testClient: 3, otherClient: 1 });
    });

    it('should set applicationStatus to pending for remote ops with pendingApply', async () => {
      const op = createTestOperation();

      await service.appendWithVectorClockOverwrite(op, 'remote', { pendingApply: true });

      const ops = await service.getOpsAfterSeq(0);
      expect(ops[0].applicationStatus).toBe('pending');
    });

    it('should set applicationStatus to applied for remote ops without pendingApply', async () => {
      const op = createTestOperation();

      await service.appendWithVectorClockOverwrite(op, 'remote');

      const ops = await service.getOpsAfterSeq(0);
      expect(ops[0].applicationStatus).toBe('applied');
    });

    it('should set syncedAt for remote ops', async () => {
      const beforeTime = Date.now();
      const op = createTestOperation();

      await service.appendWithVectorClockOverwrite(op, 'remote');
      const afterTime = Date.now();

      const ops = await service.getOpsAfterSeq(0);
      expect(ops[0].syncedAt).toBeDefined();
      expect(ops[0].syncedAt).toBeGreaterThanOrEqual(beforeTime);
      expect(ops[0].syncedAt).toBeLessThanOrEqual(afterTime);
    });

    it('should NOT set syncedAt for local ops', async () => {
      const op = createTestOperation();

      await service.appendWithVectorClockOverwrite(op, 'local');

      const ops = await service.getOpsAfterSeq(0);
      expect(ops[0].syncedAt).toBeUndefined();
    });

    it('should handle concurrent appends with vector clock updates', async () => {
      const ops = Array.from({ length: 5 }, (_, i) =>
        createTestOperation({
          entityId: `task-${i}`,
          vectorClock: { testClient: i + 1 },
        }),
      );

      // Append concurrently
      await Promise.all(
        ops.map((op) => service.appendWithVectorClockOverwrite(op, 'local')),
      );

      const storedOps = await service.getOpsAfterSeq(0);
      expect(storedOps.length).toBe(5);

      // Vector clock should reflect the last write (order may vary due to concurrency)
      const clock = await service.getVectorClock();
      expect(clock!.testClient).toBeGreaterThanOrEqual(1);
      expect(clock!.testClient).toBeLessThanOrEqual(5);
    });
  });

  describe('replaceRejectedRepair', () => {
    it('should reject the stale repair and append its replacement atomically', async () => {
      const staleRepair = createTestOperation({
        id: 'stale-repair',
        opType: OpType.Repair,
        entityType: 'ALL',
        entityId: undefined,
      });
      await service.append(staleRepair);
      const repairedState = { task: { ids: [], entities: {} } };
      const replacement = createTestOperation({
        id: 'replacement-repair',
        opType: OpType.Repair,
        entityType: 'ALL',
        entityId: undefined,
        payload: { appDataComplete: repairedState },
        vectorClock: { testClient: 2 },
      });

      const seq = await service.replaceRejectedRepair({
        staleRepairOpId: staleRepair.id,
        replacementOp: replacement,
        repairedState,
      });

      expect((await service.getOpById(staleRepair.id))?.rejectedAt).toBeDefined();
      expect((await service.getOpById(replacement.id))?.seq).toBe(seq);
      expect((await service.loadStateCache())?.state).toEqual(repairedState);
      expect(await service.getVectorClock()).toEqual(replacement.vectorClock);
      expect((await service.getLatestFullStateOpEntry())?.op.id).toBe(replacement.id);
    });

    // #8939: the caller-built clock may be stale (derived from a lagging
    // in-memory cache); the replacement must be rebased onto the durable
    // clock inside the transaction so the clock can never regress.
    it('should rebase the replacement clock past a durable clock that advanced since it was built', async () => {
      const staleRepair = createTestOperation({
        id: 'stale-repair',
        opType: OpType.Repair,
        entityType: 'ALL',
        entityId: undefined,
      });
      await service.append(staleRepair);
      await service.setVectorClock({ testClient: 9, otherClient: 4 });
      const repairedState = { task: { ids: [], entities: {} } };
      const replacement = createTestOperation({
        id: 'replacement-repair',
        opType: OpType.Repair,
        entityType: 'ALL',
        entityId: undefined,
        payload: { appDataComplete: repairedState },
        vectorClock: { testClient: 2 },
      });

      await service.replaceRejectedRepair({
        staleRepairOpId: staleRepair.id,
        replacementOp: replacement,
        repairedState,
      });

      const expectedClock = { testClient: 10, otherClient: 4 };
      expect(await service.getVectorClock()).toEqual(expectedClock);
      expect((await service.getOpById(replacement.id))?.op.vectorClock).toEqual(
        expectedClock,
      );
      expect((await service.loadStateCache())?.vectorClock).toEqual(expectedClock);
    });

    it('should abort without appending when the stale repair is missing', async () => {
      const replacement = createTestOperation({
        id: 'replacement-repair',
        opType: OpType.Repair,
        entityType: 'ALL',
        entityId: undefined,
      });

      await expectAsync(
        service.replaceRejectedRepair({
          staleRepairOpId: 'missing-repair',
          replacementOp: replacement,
          repairedState: {},
        }),
      ).toBeRejectedWithError(/missing-repair/);

      expect(await service.getOpById(replacement.id)).toBeUndefined();
    });
  });

  describe('VectorClockService integration with vector_clock store', () => {
    it('should read from vector_clock store as fast path', async () => {
      // Set vector clock directly in the store
      await service.setVectorClock({ directClient: 100 });

      // VectorClockService should read from the store first
      const clock = await vectorClockService.getCurrentVectorClock();
      expect(clock).toEqual({ directClient: 100 });
    });

    it('should fall back to snapshot+ops when vector_clock store is empty', async () => {
      // Save snapshot with vector clock (simulating pre-upgrade state)
      await service.saveStateCache({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        state: {},
        lastAppliedOpSeq: 0,
        vectorClock: { snapshotClient: 50 },
        compactedAt: Date.now(),
      });

      // Add an op with newer clock
      const op = createTestOperation({
        vectorClock: { snapshotClient: 51 },
      });
      await service.append(op); // Using append, not appendWithVectorClockOverwrite

      // VectorClockService should fall back to computing from snapshot+ops
      const clock = await vectorClockService.getCurrentVectorClock();
      expect(clock.snapshotClient).toBe(51);
    });

    it('should prefer vector_clock store over snapshot computation', async () => {
      // Set up both: vector_clock store and snapshot with ops
      await service.setVectorClock({ storeClient: 200 });

      await service.saveStateCache({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        state: {},
        lastAppliedOpSeq: 0,
        vectorClock: { snapshotClient: 50 },
        compactedAt: Date.now(),
      });

      const op = createTestOperation({
        vectorClock: { snapshotClient: 51, opClient: 1 },
      });
      await service.append(op);

      // Should read from vector_clock store, not compute from snapshot+ops
      const clock = await vectorClockService.getCurrentVectorClock();
      expect(clock).toEqual({ storeClient: 200 });
    });
  });

  describe('clearAllOperations', () => {
    it('should remove all operations from the log', async () => {
      // Add several operations
      await service.append(createTestOperation({ entityId: 'task1' }));
      await service.append(createTestOperation({ entityId: 'task2' }));
      await service.append(createTestOperation({ entityId: 'task3' }));

      // Verify they exist
      let ops = await service.getOpsAfterSeq(0);
      expect(ops.length).toBe(3);

      // Clear all operations
      await service.clearAllOperations();

      // Verify they are gone
      ops = await service.getOpsAfterSeq(0);
      expect(ops.length).toBe(0);
    });

    it('should reset lastSeq to 0 after clearing', async () => {
      await service.append(createTestOperation());
      await service.append(createTestOperation());

      const seqBefore = await service.getLastSeq();
      expect(seqBefore).toBeGreaterThan(0);

      await service.clearAllOperations();

      const seqAfter = await service.getLastSeq();
      expect(seqAfter).toBe(0);
    });

    it('should invalidate caches after clearing', async () => {
      // Add operations and build caches
      await service.append(createTestOperation({ entityId: 'task1' }));
      await service.getAppliedOpIds(); // Build appliedOpIds cache
      await service.getUnsynced(); // Build unsynced cache

      // Clear all operations
      await service.clearAllOperations();

      // Subsequent calls should return empty results (not stale cached data)
      const appliedOpIds = await service.getAppliedOpIds();
      expect(appliedOpIds.size).toBe(0);

      const unsynced = await service.getUnsynced();
      expect(unsynced.length).toBe(0);
    });

    it('should clear full-state metadata after clearing operations', async () => {
      await service.append(
        createTestOperation({
          opType: OpType.SyncImport,
          entityType: 'ALL' as EntityType,
          entityId: undefined,
        }),
      );
      expect(await service.getLatestFullStateOpEntry()).toBeDefined();

      await service.clearAllOperations();

      const adapter = (
        service as unknown as {
          _adapter: OpLogDbAdapter;
        }
      )._adapter;
      spyOn(adapter, 'iterate').and.callThrough();

      expect(await service.getLatestFullStateOpEntry()).toBeUndefined();
      expect(adapter.iterate).not.toHaveBeenCalled();
    });

    it('should not affect state_cache', async () => {
      // Save a state cache
      const stateCache = {
        state: { test: 'data' },
        lastAppliedOpSeq: 5,
        vectorClock: { client1: 5 } as VectorClock,
        compactedAt: Date.now(),
        schemaVersion: CURRENT_SCHEMA_VERSION,
      };
      await service.saveStateCache(stateCache);

      // Add operations
      await service.append(createTestOperation());

      // Clear operations
      await service.clearAllOperations();

      // State cache should still exist
      const loadedCache = await service.loadStateCache();
      expect(loadedCache).not.toBeNull();
      expect(loadedCache?.state).toEqual({ test: 'data' });
    });

    it('should not affect import_backup', async () => {
      // Save an import backup
      const backupState = { preserved: 'backup_data' };
      await service.saveImportBackup(backupState);

      // Add operations
      await service.append(createTestOperation());

      // Clear operations
      await service.clearAllOperations();

      // Import backup should still exist
      const backup = await service.loadImportBackup();
      expect(backup).not.toBeNull();
      expect(backup?.state).toEqual(backupState);
    });
  });

  describe('vector clock cache coherence', () => {
    // Tests for the in-memory _vectorClockCache behavior

    it('should cache vector clock after first read', async () => {
      // Set vector clock in DB
      await service.setVectorClock({ client1: 10 });

      // First read - populates cache
      const clock1 = await service.getVectorClock();
      expect(clock1).toEqual({ client1: 10 });

      // Second read - should return same value (from cache)
      const clock2 = await service.getVectorClock();
      expect(clock2).toEqual({ client1: 10 });

      // Values should be equal but not same reference (defensive copy)
      expect(clock1).not.toBe(clock2);
    });

    it('should update cache when local op is appended', async () => {
      const localOp = createTestOperation({
        vectorClock: { localClient: 5 },
      });

      await service.appendWithVectorClockOverwrite(localOp, 'local');

      // Cache should be updated with the new clock
      const clock = await service.getVectorClock();
      expect(clock).toEqual({ localClient: 5 });
    });

    it('should NOT update cache when remote op is appended', async () => {
      // First set a local clock
      await service.setVectorClock({ localClient: 10 });

      // Append a remote op with different clock
      const remoteOp = createTestOperation({
        clientId: 'remoteClient',
        vectorClock: { remoteClient: 99, localClient: 15 },
      });
      await service.appendWithVectorClockOverwrite(remoteOp, 'remote');

      // Cache should NOT be updated - still returns local clock
      const clock = await service.getVectorClock();
      expect(clock).toEqual({ localClient: 10 });
    });

    it('should return correct clock after mixed local and remote ops', async () => {
      // Local op 1
      const localOp1 = createTestOperation({
        entityId: 'task1',
        vectorClock: { localClient: 1 },
      });
      await service.appendWithVectorClockOverwrite(localOp1, 'local');

      // Remote op (should not affect cache)
      const remoteOp = createTestOperation({
        entityId: 'task2',
        clientId: 'remoteClient',
        vectorClock: { remoteClient: 50, localClient: 5 },
      });
      await service.appendWithVectorClockOverwrite(remoteOp, 'remote');

      // Local op 2
      const localOp2 = createTestOperation({
        entityId: 'task3',
        vectorClock: { localClient: 2 },
      });
      await service.appendWithVectorClockOverwrite(localOp2, 'local');

      // Cache should reflect the last LOCAL op's clock
      const clock = await service.getVectorClock();
      expect(clock).toEqual({ localClient: 2 });
    });

    it('should clear cache when _clearAllDataForTesting is called', async () => {
      // Set up vector clock
      await service.setVectorClock({ testClient: 100 });

      // Verify it's set
      let clock = await service.getVectorClock();
      expect(clock).toEqual({ testClient: 100 });

      // Clear all data (includes cache)
      await service._clearAllDataForTesting();

      // Cache should be cleared - getVectorClock should return null
      clock = await service.getVectorClock();
      expect(clock).toBeNull();
    });

    it('should re-read from DB after cache is cleared', async () => {
      // Set vector clock and read it (populates cache)
      await service.setVectorClock({ original: 1 });
      await service.getVectorClock();

      // Clear all data
      await service._clearAllDataForTesting();

      // Set a new vector clock directly
      await service.setVectorClock({ newValue: 42 });

      // Should read from DB (cache was cleared)
      const clock = await service.getVectorClock();
      expect(clock).toEqual({ newValue: 42 });
    });

    it('should return defensive copies from cache', async () => {
      await service.setVectorClock({ client: 5 });

      const clock1 = await service.getVectorClock();
      const clock2 = await service.getVectorClock();

      // Modify one copy
      clock1!.client = 999;

      // Other copy and subsequent reads should be unaffected
      expect(clock2).toEqual({ client: 5 });

      const clock3 = await service.getVectorClock();
      expect(clock3).toEqual({ client: 5 });
    });

    it('should clear cache when clearVectorClockCache is called', async () => {
      // Set vector clock and read it (populates cache)
      await service.setVectorClock({ tabA: 10, tabB: 5 });
      const cachedClock = await service.getVectorClock();
      expect(cachedClock).toEqual({ tabA: 10, tabB: 5 });

      // Clear the cache
      service.clearVectorClockCache();

      // Next read should fetch from IndexedDB (which still has the value)
      const freshClock = await service.getVectorClock();
      expect(freshClock).toEqual({ tabA: 10, tabB: 5 });
    });

    it('should force fresh read from IndexedDB after clearVectorClockCache', async () => {
      // This test simulates the multi-tab scenario where another tab updates IndexedDB
      // while this tab has a stale cache.

      // Set initial clock and populate cache
      await service.setVectorClock({ originalClient: 1 });
      await service.getVectorClock();

      // Simulate another tab writing directly to IndexedDB (bypassing our cache)
      // We do this by using setVectorClock which updates both DB and cache
      await service.setVectorClock({ originalClient: 1, anotherTabClient: 99 });

      // Now clear cache to simulate what happens after acquiring a lock
      service.clearVectorClockCache();

      // Should get the updated value from IndexedDB
      const clock = await service.getVectorClock();
      expect(clock).toEqual({ originalClient: 1, anotherTabClient: 99 });
    });
  });

  describe('import author protection during clock pruning (#9096)', () => {
    it('should keep the stored import author when a remote batch overflows the clock', async () => {
      // Durable baseline after receiving an import from another client: the
      // author's counter is LOW, so uploader-only pruning would evict it first.
      await service.append(createImportOp('importAuthor', 1), 'remote');
      await service.setVectorClock({ importAuthor: 1, testClient: 50 });

      await service.mergeRemoteOpClocks(createBusyClientOps(MAX_VECTOR_CLOCK_SIZE));

      const clock = await service.getVectorClock();
      expect(Object.keys(clock!).length).toBe(MAX_VECTOR_CLOCK_SIZE);
      expect(clock!['importAuthor']).toBe(1);
      expect(clock!['testClient']).toBe(50);
    });

    it('should keep an in-batch import author when later ops in the same batch overflow the clock', async () => {
      await service.setVectorClock({ testClient: 50 });

      await service.mergeRemoteOpClocks([
        createImportOp('importAuthor', 1),
        ...createBusyClientOps(MAX_VECTOR_CLOCK_SIZE + 1),
      ]);

      const clock = await service.getVectorClock();
      expect(Object.keys(clock!).length).toBe(MAX_VECTOR_CLOCK_SIZE);
      expect(clock!['importAuthor']).toBe(1);
    });

    it('should keep the stored import author when the reducer checkpoint prunes the merged clock', async () => {
      await service.append(createImportOp('importAuthor', 1), 'remote');
      await service.setVectorClock({ importAuthor: 1, testClient: 50 });

      const busyOps = createBusyClientOps(MAX_VECTOR_CLOCK_SIZE);
      const seqs: number[] = [];
      for (const op of busyOps) {
        seqs.push(await service.append(op, 'remote', { pendingApply: true }));
      }

      await service.markReducersCommittedAndMergeClocks(seqs, busyOps);

      const clock = await service.getVectorClock();
      expect(Object.keys(clock!).length).toBe(MAX_VECTOR_CLOCK_SIZE);
      expect(clock!['importAuthor']).toBe(1);
    });

    it('should protect the previous active import author when the latest import is rejected in the same checkpoint', async () => {
      // The author must be resolved INSIDE the checkpoint transaction, after
      // rejections are written — a pre-transaction read would still name the
      // about-to-be-rejected import's author and let the real baseline's
      // author be evicted.
      await service.append(createImportOp('olderAuthor', 1), 'remote');
      const rejectedImport = createImportOp('rejectedAuthor', 2);
      await service.append(rejectedImport, 'remote', { pendingApply: true });
      await service.setVectorClock({ olderAuthor: 1, rejectedAuthor: 2, testClient: 50 });

      const busyOps = createBusyClientOps(MAX_VECTOR_CLOCK_SIZE);
      const seqs: number[] = [];
      for (const op of busyOps) {
        seqs.push(await service.append(op, 'remote', { pendingApply: true }));
      }

      await service.markReducersCommittedAndMergeClocks(seqs, busyOps, [
        rejectedImport.id,
      ]);

      const clock = await service.getVectorClock();
      expect(clock!['olderAuthor']).toBe(1);
      expect((await service.getLatestFullStateOpEntry())?.op.clientId).toBe(
        'olderAuthor',
      );
    });
  });

  describe('store-owned durable-clock pruning (pruneClockForStorage)', () => {
    it('should prune an over-MAX clock in setVectorClock, keeping the latest import author', async () => {
      await service.append(createImportOp('importAuthor', 1), 'remote');

      await service.setVectorClock(
        createBloatedClock({ importAuthor: 1, testClient: 999 }),
      );

      const clock = await service.getVectorClock();
      expect(Object.keys(clock!).length).toBe(MAX_VECTOR_CLOCK_SIZE);
      expect(clock!['importAuthor']).toBe(1);
      expect(clock!['testClient']).toBe(999);
    });

    it('should preserve only the current client in setVectorClock when no full-state baseline exists', async () => {
      // Shape of the USE_REMOTE raw-rebuild resume (_restorePreservedLocalOps):
      // ops store cleared, no import — self must survive on its own.
      await service.setVectorClock(createBloatedClock({ testClient: 1 }));

      const clock = await service.getVectorClock();
      expect(Object.keys(clock!).length).toBe(MAX_VECTOR_CLOCK_SIZE);
      expect(clock!['testClient']).toBe(1);
    });

    it('should prune the snapshot clock in saveStateCache, keeping the latest import author', async () => {
      await service.append(createImportOp('importAuthor', 1), 'remote');

      await service.saveStateCache({
        schemaVersion: CURRENT_SCHEMA_VERSION,
        state: { some: 'state' },
        lastAppliedOpSeq: 1,
        vectorClock: createBloatedClock({ importAuthor: 1, testClient: 999 }),
        compactedAt: Date.now(),
      });

      const cache = await service.loadStateCache();
      expect(Object.keys(cache!.vectorClock).length).toBe(MAX_VECTOR_CLOCK_SIZE);
      expect(cache!.vectorClock['importAuthor']).toBe(1);
      expect(cache!.vectorClock['testClient']).toBe(999);
    });

    it('should prune the baseline clock in commitFileSnapshotBaseline for cache AND durable clock', async () => {
      await service.append(createImportOp('importAuthor', 1), 'remote');
      const lastSeq = await service.getLastSeq();

      await service.commitFileSnapshotBaseline({
        state: { some: 'state' },
        lastAppliedOpSeq: lastSeq,
        vectorClock: createBloatedClock({ importAuthor: 1, testClient: 999 }),
        compactedAt: Date.now(),
        snapshotIncludedOps: [],
      });

      const cacheClock = (await service.loadStateCache())!.vectorClock;
      const durableClock = (await service.getVectorClock())!;
      for (const clock of [cacheClock, durableClock]) {
        expect(Object.keys(clock).length).toBe(MAX_VECTOR_CLOCK_SIZE);
        expect(clock['importAuthor']).toBe(1);
        expect(clock['testClient']).toBe(999);
      }
    });

    it('should merge onto the durable clock, not the per-tab cache (multi-tab lost update)', async () => {
      await service.setVectorClock({ a: 1 });
      await service.getVectorClock(); // populate this tab's in-memory cache

      // Another tab advances the durable clock behind this tab's cache.
      await (
        service as unknown as {
          _adapter: {
            put: (store: string, value: unknown, key: string) => Promise<unknown>;
          };
        }
      )._adapter.put(
        STORE_NAMES.VECTOR_CLOCK,
        { clock: { a: 5 }, lastUpdate: Date.now() },
        SINGLETON_KEY,
      );

      await service.mergeRemoteOpClocks([
        createTestOperation({ clientId: 'b', vectorClock: { b: 1 } }),
      ]);

      const clock = await service.getVectorClock();
      expect(clock).toEqual({ a: 5, b: 1 });
    });
  });

  describe('mergeRemoteOpClocks', () => {
    it('should merge remote ops clocks into local clock', async () => {
      // Set initial local clock
      await service.setVectorClock({ localClient: 5 });

      // Create remote ops with different clocks
      const remoteOps = [
        createTestOperation({
          clientId: 'remoteClientA',
          vectorClock: { remoteClientA: 10 },
        }),
        createTestOperation({
          clientId: 'remoteClientB',
          vectorClock: { remoteClientB: 3, remoteClientA: 5 },
        }),
      ];

      await service.mergeRemoteOpClocks(remoteOps);

      // Local clock should now include all remote clock entries
      const clock = await service.getVectorClock();
      expect(clock).toEqual({
        localClient: 5,
        remoteClientA: 10, // Max of 10 and 5
        remoteClientB: 3,
      });
    });

    it('should take maximum value when merging overlapping clock entries', async () => {
      await service.setVectorClock({ clientA: 5, clientB: 3 });

      const remoteOps = [
        createTestOperation({
          vectorClock: { clientA: 3, clientB: 7, clientC: 1 },
        }),
      ];

      await service.mergeRemoteOpClocks(remoteOps);

      const clock = await service.getVectorClock();
      expect(clock).toEqual({
        clientA: 5, // Local was higher (5 > 3)
        clientB: 7, // Remote was higher (7 > 3)
        clientC: 1, // New from remote
      });
    });

    it('should handle empty ops array', async () => {
      await service.setVectorClock({ localClient: 5 });

      await service.mergeRemoteOpClocks([]);

      const clock = await service.getVectorClock();
      expect(clock).toEqual({ localClient: 5 });
    });

    it('should handle null local clock', async () => {
      // Don't set any local clock

      const remoteOps = [
        createTestOperation({
          vectorClock: { remoteClient: 10 },
        }),
      ];

      await service.mergeRemoteOpClocks(remoteOps);

      const clock = await service.getVectorClock();
      expect(clock).toEqual({ remoteClient: 10 });
    });

    it('should not throw and store merged clock when loadClientId returns null (invalid stored ID)', async () => {
      // Simulate issue #6197: stored clientId has an invalid format, loadClientId() returns null.
      // mergeRemoteOpClocks must not throw — it falls back to storing the full merged clock
      // without pruning (suboptimal but safe).
      spyOn(mockClientIdProvider, 'loadClientId').and.resolveTo(null);
      await service.setVectorClock({ localClient: 3 });

      const remoteOps = [
        createTestOperation({
          clientId: 'remoteClient',
          vectorClock: { remoteClient: 7, localClient: 2 },
        }),
      ];

      await expectAsync(service.mergeRemoteOpClocks(remoteOps)).toBeResolved();

      // The merged clock must contain all entries (no pruning without a clientId, but no data loss)
      const clock = await service.getVectorClock();
      expect(clock).toEqual(
        jasmine.objectContaining({
          remoteClient: 7,
          localClient: 3, // local was higher (3 > 2)
        }),
      );
    });

    it('should REPLACE clock for SYNC_IMPORT (not merge into old clock)', async () => {
      // SYNC_IMPORT is a clean slate — old clock entries are irrelevant.
      // Merging would cause clock bloat → server pruning → CONCURRENT comparisons.
      await service.setVectorClock({ clientB: 5 });

      const syncImportOp = createTestOperation({
        clientId: 'clientA',
        opType: OpType.SyncImport,
        vectorClock: { clientA: 1 },
      });

      await service.mergeRemoteOpClocks([syncImportOp]);

      const clock = await service.getVectorClock();
      // Old clientB entry should be gone — replaced, not merged
      expect(clock).toEqual({
        clientA: 1,
      });
    });

    it('should REPLACE (not merge) vector clock when receiving a full-state BACKUP_IMPORT', async () => {
      // BUG REPRODUCTION: When a client with a well-established clock receives a
      // remote BACKUP_IMPORT with a fresh clock, the local clock should be REPLACED
      // (not merged into the old clock).
      //
      // Without replacement:
      // 1. Old 10-entry clock gets B_sUq7:1 merged in → 11 entries
      // 2. Client creates new ops with 11-entry clock
      // 3. Server prunes to 10 entries, dropping B_sUq7:1 (lowest counter)
      // 4. Other clients compare: op missing B_sUq7 → CONCURRENT with import → discarded
      //
      // With replacement:
      // 1. Clock becomes {B_sUq7:1}
      // 2. Client creates new ops: {B_sUq7:1, localClient:1} (2 entries, no pruning)
      // 3. Comparison: GREATER_THAN import → kept correctly

      // Step 1: Simulate a well-established client at MAX_VECTOR_CLOCK_SIZE
      const existingClock: VectorClock = {};
      for (let i = 0; i < MAX_VECTOR_CLOCK_SIZE; i++) {
        existingClock[`oldClient_${i}`] = (i + 1) * 100;
      }
      await service.setVectorClock(existingClock);

      // Step 2: Receive a BACKUP_IMPORT with a fresh clock (user exported/imported from file)
      const backupImportOp = createTestOperation({
        opType: OpType.BackupImport,
        clientId: 'importClient',
        vectorClock: { importClient: 1 },
      });
      await service.mergeRemoteOpClocks([backupImportOp]);

      // Step 3: The clock should be REPLACED, not merged
      const clockAfterImport = await service.getVectorClock();

      // Old entries should be gone - the import is a clean slate
      expect(clockAfterImport).toEqual({ importClient: 1 });
    });

    it('should ensure ops created after receiving BACKUP_IMPORT survive server-side pruning and remain GREATER_THAN import', async () => {
      // End-to-end verification: After receiving a BACKUP_IMPORT, new ops from
      // this client should be GREATER_THAN the import even after server-side pruning.
      // This is the user-visible consequence of the clock replacement fix.

      // Simulate established client with MAX entries
      const existingClock: VectorClock = {};
      for (let i = 0; i < MAX_VECTOR_CLOCK_SIZE; i++) {
        existingClock[`oldClient_${i}`] = (i + 1) * 100;
      }
      await service.setVectorClock(existingClock);

      // Receive BACKUP_IMPORT with fresh clock
      const importClock: VectorClock = { importClient: 1 };
      await service.mergeRemoteOpClocks([
        createTestOperation({
          opType: OpType.BackupImport,
          clientId: 'importClient',
          vectorClock: importClock,
        }),
      ]);

      // Simulate creating a new local op (increment the stored clock)
      const storedClock = await service.getVectorClock();
      const newOpClock = incrementVectorClock(storedClock, 'localClient');

      // Simulate server-side pruning (server prunes to MAX_VECTOR_CLOCK_SIZE)
      const prunedClock = limitVectorClockSize(newOpClock, ['localClient']);

      // importClient must survive pruning
      expect(prunedClock['importClient']).toBe(1);

      // The pruned clock must be GREATER_THAN the import (not CONCURRENT)
      const comparison = compareVectorClocks(prunedClock, importClock);
      expect(comparison).toBe(VectorClockComparison.GREATER_THAN);
    });

    it('should merge multiple ops in sequence correctly', async () => {
      await service.setVectorClock({ localClient: 1 });

      // First batch of remote ops
      await service.mergeRemoteOpClocks([
        createTestOperation({ vectorClock: { clientA: 5 } }),
        createTestOperation({ vectorClock: { clientB: 3 } }),
      ]);

      let clock = await service.getVectorClock();
      expect(clock).toEqual({ localClient: 1, clientA: 5, clientB: 3 });

      // Second batch of remote ops
      await service.mergeRemoteOpClocks([
        createTestOperation({ vectorClock: { clientA: 7, clientC: 2 } }),
      ]);

      clock = await service.getVectorClock();
      expect(clock).toEqual({
        localClient: 1,
        clientA: 7, // Updated from 5 to 7
        clientB: 3,
        clientC: 2, // New entry
      });
    });

    it('should update cache after merge', async () => {
      await service.setVectorClock({ localClient: 5 });

      // Read to populate cache
      await service.getVectorClock();

      // Merge remote clocks
      await service.mergeRemoteOpClocks([
        createTestOperation({ vectorClock: { remoteClient: 10 } }),
      ]);

      // Cache should be updated - next read should include remote clock
      const clock = await service.getVectorClock();
      expect(clock).toEqual({ localClient: 5, remoteClient: 10 });
    });

    it('should persist merged clock to IndexedDB', async () => {
      await service.setVectorClock({ localClient: 5 });

      await service.mergeRemoteOpClocks([
        createTestOperation({ vectorClock: { remoteClient: 10 } }),
      ]);

      // Re-initialize service to force reading from IndexedDB
      await service._clearAllDataForTesting();
      await service.init();
      await service.setVectorClock({ localClient: 5, remoteClient: 10 });

      const clock = await service.getVectorClock();
      expect(clock).toEqual({ localClient: 5, remoteClient: 10 });
    });

    it('should handle ops with overlapping but different clock entries', async () => {
      // Simulate multiple clients with complex clock histories
      await service.setVectorClock({ clientA: 10, clientB: 5, clientC: 3 });

      const remoteOps = [
        createTestOperation({
          vectorClock: { clientA: 8, clientD: 7 }, // clientA lower, clientD new
        }),
        createTestOperation({
          vectorClock: { clientB: 12, clientE: 2 }, // clientB higher, clientE new
        }),
        createTestOperation({
          vectorClock: { clientC: 3, clientF: 1 }, // clientC equal, clientF new
        }),
      ];

      await service.mergeRemoteOpClocks(remoteOps);

      const clock = await service.getVectorClock();
      expect(clock).toEqual({
        clientA: 10, // local was higher (10 > 8)
        clientB: 12, // remote was higher (12 > 5)
        clientC: 3, // equal
        clientD: 7, // new from remote
        clientE: 2, // new from remote
        clientF: 1, // new from remote
      });
    });

    it('should handle op with zero vector clock values', async () => {
      await service.setVectorClock({ clientA: 5 });

      // Some ops might have 0 values (edge case)
      await service.mergeRemoteOpClocks([
        createTestOperation({ vectorClock: { clientA: 0, clientB: 0 } }),
      ]);

      const clock = await service.getVectorClock();
      expect(clock).toEqual({
        clientA: 5, // local higher than 0
        clientB: 0, // 0 merged in
      });
    });

    it('should handle large number of remote ops efficiently and prune to MAX_VECTOR_CLOCK_SIZE', async () => {
      await service.setVectorClock({ localClient: 1 });

      // Create 100 remote ops
      const remoteOps = Array.from({ length: 100 }, (_, i) =>
        createTestOperation({
          id: `op-${i}`,
          vectorClock: { [`client${i}`]: i + 1 },
        }),
      );

      const startTime = Date.now();
      await service.mergeRemoteOpClocks(remoteOps);
      const endTime = Date.now();

      // Should complete quickly (less than 100ms even for 100 ops)
      expect(endTime - startTime).toBeLessThan(100);

      const clock = await service.getVectorClock();
      expect(clock).not.toBeNull();
      // Merged clock is pruned to MAX_VECTOR_CLOCK_SIZE to break the inflate/prune cycle
      expect(Object.keys(clock!).length).toBeLessThanOrEqual(MAX_VECTOR_CLOCK_SIZE);
      // Highest-counter clients are preserved by the pruning algorithm
      expect(clock!['client99']).toBe(100);
    });

    it('should REPLACE clock from SYNC_IMPORT, discarding old entries', async () => {
      // SYNC_IMPORT is a clean slate — old local entries are irrelevant.
      await service.setVectorClock({
        clientA: 100,
        clientB: 50,
        clientC: 25,
        localClient: 200,
      });

      // Another client did a SYNC_IMPORT that only knew about some clients
      const syncImportOp = createTestOperation({
        opType: OpType.SyncImport,
        clientId: 'clientX',
        vectorClock: {
          clientX: 1,
          clientA: 80,
          clientD: 30,
        },
      });

      await service.mergeRemoteOpClocks([syncImportOp]);

      const clock = await service.getVectorClock();
      // After SYNC_IMPORT, the working clock is reset to minimal:
      // only the import client's entry + the receiving client's entry.
      // The full import clock is preserved in the stored operation for filtering.
      // Old entries (clientA, clientB, clientC, clientD, localClient) are dropped.
      expect(clock).toEqual({
        clientX: 1,
      });
    });
  });

  describe('index fallback behavior', () => {
    // These tests verify that getPendingRemoteOps and getFailedRemoteOps
    // gracefully handle missing bySourceAndStatus index (for legacy DBs)

    it('getPendingRemoteOps should fall back to full scan when index throws', async () => {
      // Create some test data first
      const pendingOp = createTestOperation({ entityId: 'pending-task' });
      const appliedOp = createTestOperation({ entityId: 'applied-task' });

      await service.append(appliedOp, 'remote'); // applied by default
      await service.append(pendingOp, 'remote', { pendingApply: true });

      // Access the internal db and spy on getAllFromIndex
      const db = (service as any)._db;
      const originalGetAllFromIndex = db.getAllFromIndex.bind(db);

      spyOn(db, 'getAllFromIndex').and.callFake(
        (storeName: string, indexName: string, query: any) => {
          if (indexName === 'bySourceAndStatus') {
            // Simulate missing index error
            throw new DOMException(
              "Failed to execute 'index' on 'IDBObjectStore': The specified index was not found.",
              'NotFoundError',
            );
          }
          return originalGetAllFromIndex(storeName, indexName, query);
        },
      );

      // Should still work via fallback
      const pending = await service.getPendingRemoteOps();

      expect(pending.length).toBe(1);
      expect(pending[0].op.entityId).toBe('pending-task');
      expect(pending[0].source).toBe('remote');
      expect(pending[0].applicationStatus).toBe('pending');
    });

    it('getFailedRemoteOps should fall back to full scan when index throws', async () => {
      // Create test data
      const failedOp = createTestOperation({ entityId: 'failed-task' });
      const pendingOp = createTestOperation({ entityId: 'pending-task' });

      await service.append(failedOp, 'remote', { pendingApply: true });
      await service.append(pendingOp, 'remote', { pendingApply: true });
      await service.markFailed([failedOp.id]);

      // Access the internal db and spy on getAllFromIndex
      const db = (service as any)._db;
      const originalGetAllFromIndex = db.getAllFromIndex.bind(db);

      spyOn(db, 'getAllFromIndex').and.callFake(
        (storeName: string, indexName: string, query: any) => {
          if (indexName === 'bySourceAndStatus') {
            throw new DOMException(
              "Failed to execute 'index' on 'IDBObjectStore': The specified index was not found.",
              'NotFoundError',
            );
          }
          return originalGetAllFromIndex(storeName, indexName, query);
        },
      );

      // Should still work via fallback
      const failed = await service.getFailedRemoteOps();

      expect(failed.length).toBe(1);
      expect(failed[0].op.entityId).toBe('failed-task');
      expect(failed[0].source).toBe('remote');
      expect(failed[0].applicationStatus).toBe('failed');
    });

    it('getPendingRemoteOps fallback should filter correctly with mixed data', async () => {
      // Create a variety of ops to ensure filtering works correctly
      const localOp = createTestOperation({ entityId: 'local-task' });
      const remoteApplied = createTestOperation({ entityId: 'remote-applied' });
      const remotePending1 = createTestOperation({ entityId: 'remote-pending-1' });
      const remotePending2 = createTestOperation({ entityId: 'remote-pending-2' });

      await service.append(localOp, 'local');
      await service.append(remoteApplied, 'remote');
      await service.append(remotePending1, 'remote', { pendingApply: true });
      await service.append(remotePending2, 'remote', { pendingApply: true });

      // Force fallback path
      const db = (service as any)._db;
      spyOn(db, 'getAllFromIndex').and.throwError(
        new DOMException('Index not found', 'NotFoundError'),
      );

      const pending = await service.getPendingRemoteOps();

      expect(pending.length).toBe(2);
      const entityIds = pending.map((p) => p.op.entityId).sort();
      expect(entityIds).toEqual(['remote-pending-1', 'remote-pending-2']);
    });

    it('getFailedRemoteOps fallback should exclude rejected ops', async () => {
      const failedOp = createTestOperation({ entityId: 'failed' });
      const rejectedOp = createTestOperation({ entityId: 'rejected' });

      await service.append(failedOp, 'remote', { pendingApply: true });
      await service.append(rejectedOp, 'remote', { pendingApply: true });
      await service.markFailed([failedOp.id]);
      await service.markFailed([rejectedOp.id]);
      await service.markRejected([rejectedOp.id]);

      // Force fallback path
      const db = (service as any)._db;
      spyOn(db, 'getAllFromIndex').and.throwError(
        new DOMException('Index not found', 'NotFoundError'),
      );

      const failed = await service.getFailedRemoteOps();

      // Only the failed (not rejected) op should be returned
      expect(failed.length).toBe(1);
      expect(failed[0].op.entityId).toBe('failed');
    });
  });

  describe('hasSyncedOps', () => {
    it('should return false when no ops exist', async () => {
      const result = await service.hasSyncedOps();
      expect(result).toBe(false);
    });

    it('should return false when only unsynced ops exist', async () => {
      const op = createTestOperation();
      await service.append(op, 'local');

      const result = await service.hasSyncedOps();
      expect(result).toBe(false);
    });

    it('should return true when synced ops exist', async () => {
      const op = createTestOperation();
      const seq = await service.append(op, 'local');
      await service.markSynced([seq]);

      const result = await service.hasSyncedOps();
      expect(result).toBe(true);
    });

    it('should return false when only MIGRATION ops have syncedAt', async () => {
      const migrationOp = createTestOperation({
        entityType: 'MIGRATION' as EntityType,
        entityId: '*',
        opType: OpType.Batch,
      });
      const seq = await service.append(migrationOp, 'local');
      await service.markSynced([seq]);

      const result = await service.hasSyncedOps();
      expect(result).toBe(false);
    });

    it('should return false when only RECOVERY ops have syncedAt', async () => {
      const recoveryOp = createTestOperation({
        entityType: 'RECOVERY' as EntityType,
        entityId: '*',
        opType: OpType.Batch,
      });
      const seq = await service.append(recoveryOp, 'local');
      await service.markSynced([seq]);

      const result = await service.hasSyncedOps();
      expect(result).toBe(false);
    });

    it('should return true when mixed MIGRATION and regular synced ops exist', async () => {
      // Add MIGRATION op
      const migrationOp = createTestOperation({
        entityType: 'MIGRATION' as EntityType,
        entityId: '*',
        opType: OpType.Batch,
      });
      const seq1 = await service.append(migrationOp, 'local');
      await service.markSynced([seq1]);

      // Add regular op
      const regularOp = createTestOperation({
        entityType: 'TASK' as EntityType,
        entityId: 'task-1',
        opType: OpType.Create,
      });
      const seq2 = await service.append(regularOp, 'local');
      await service.markSynced([seq2]);

      const result = await service.hasSyncedOps();
      expect(result).toBe(true);
    });

    it('should handle multiple MIGRATION/RECOVERY ops correctly', async () => {
      // Add multiple MIGRATION ops
      for (let i = 0; i < 3; i++) {
        const migrationOp = createTestOperation({
          entityType: 'MIGRATION' as EntityType,
          entityId: '*',
          opType: OpType.Batch,
        });
        const seq = await service.append(migrationOp, 'local');
        await service.markSynced([seq]);
      }

      // All are MIGRATION, so should return false
      const result = await service.hasSyncedOps();
      expect(result).toBe(false);
    });

    describe('when compaction removed all synced ops', () => {
      const appendSynced = async (op = createTestOperation()): Promise<void> => {
        await service.markSynced([await service.append(op, 'local')]);
      };
      const compact = (): Promise<void> =>
        service.deleteOpsWhere((entry) => entry.syncedAt !== undefined);

      it('returns true with unsynced ops left', async () => {
        await appendSynced();
        await service.append(createTestOperation(), 'local');
        await compact();

        expect(await service.hasSyncedRows()).toBe(false);
        expect(await service.hasSyncedOps()).toBe(true);
      });

      it('returns true with no op left', async () => {
        await appendSynced();
        await service.saveStateCache({
          state: { task: { ids: ['t'] } },
          lastAppliedOpSeq: await service.getLastSeq(),
          vectorClock: { client: 1 },
          compactedAt: Date.now(),
          schemaVersion: 1,
        });
        await compact();

        expect(await service.countOps()).toBe(0);
        expect(await service.hasSyncedOps()).toBe(true);
      });

      it('returns true when the log starts with a rejected full-state op', async () => {
        await appendSynced();
        const repair = createTestOperation({ opType: OpType.Repair });
        await service.append(repair, 'local');
        await service.markRejected([repair.id]);
        await compact();

        expect(await service.hasSyncedOps()).toBe(true);
      });
    });

    it('returns false for a never-synced log that was cleared and restarted', async () => {
      for (const first of [
        createTestOperation({ opType: OpType.BackupImport }),
        createTestOperation({ entityType: 'MIGRATION' as EntityType }),
      ]) {
        await service.append(createTestOperation(), 'local');
        await service.clearAllOperations();
        await service.append(first, 'local');
        await service.append(createTestOperation(), 'local');

        expect((await service.getFirstOpEntry())?.seq).toBeGreaterThan(1);
        expect(await service.hasSyncedOps()).toBe(false);
      }
    });
  });

  describe('_openDbWithRetry classification and budget', () => {
    // Uses a fresh, un-initialized service and spies on `_openDbOnce` (the
    // testing seam around the real `openDB` call) to observe classification
    // and retry-budget behavior without mocking the `idb` module.
    let retryService: OperationLogStoreService;
    let openSpy: jasmine.Spy;

    const makeFakeDb = (): any => ({
      addEventListener: () => {},
    });

    beforeEach(() => {
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          OperationLogStoreService,
          { provide: CLIENT_ID_PROVIDER, useValue: mockClientIdProvider },
        ],
      });
      retryService = TestBed.inject(OperationLogStoreService);
      openSpy = spyOn<any>(retryService, '_openDbOnce');
    });

    it('makes 1 + IDB_OPEN_RETRIES_NON_LOCK attempts and throws on a generic error', fakeAsync(() => {
      openSpy.and.returnValue(Promise.reject(new Error('generic')));

      let caught: unknown;
      retryService.init().catch((e) => {
        caught = e;
      });

      // Advance past each backoff window. With base=1000ms and 3 non-lock
      // retries, delays are 1s, 2s, 4s before attempts 2, 3, 4.
      for (let i = 1; i <= IDB_OPEN_RETRIES_NON_LOCK; i++) {
        tick(IDB_OPEN_RETRY_BASE_DELAY_MS * Math.pow(2, i - 1));
      }
      // Final tick to resolve the rejection
      tick();

      expect(openSpy).toHaveBeenCalledTimes(1 + IDB_OPEN_RETRIES_NON_LOCK);
      expect(caught).toBeInstanceOf(IndexedDBOpenError);
    }));

    it('makes up to 1 + IDB_OPEN_RETRIES attempts on a lock-related InvalidStateError', fakeAsync(() => {
      const lockErr = new Error('Internal error.');
      lockErr.name = 'InvalidStateError';
      openSpy.and.returnValue(Promise.reject(lockErr));

      let caught: unknown;
      retryService.init().catch((e) => {
        caught = e;
      });

      // Drain all backoff windows for the full lock budget.
      for (let i = 1; i <= IDB_OPEN_RETRIES; i++) {
        tick(IDB_OPEN_RETRY_BASE_DELAY_MS * Math.pow(2, i - 1));
      }
      tick();

      expect(openSpy).toHaveBeenCalledTimes(1 + IDB_OPEN_RETRIES);
      // Sanity: lock budget strictly exceeds the non-lock budget.
      expect(openSpy.calls.count()).toBeGreaterThan(1 + IDB_OPEN_RETRIES_NON_LOCK);
      expect(caught).toBeInstanceOf(IndexedDBOpenError);
    }));

    it('returns the database when a single lock-related failure is followed by a success', fakeAsync(() => {
      const lockErr = new Error('Internal error opening backing store');
      const fakeDb = makeFakeDb();
      openSpy.and.returnValues(Promise.reject(lockErr), Promise.resolve(fakeDb));

      let resolved = false;
      retryService.init().then(() => {
        resolved = true;
      });

      // First attempt rejects immediately; backoff before attempt 2 is 1s.
      tick(IDB_OPEN_RETRY_BASE_DELAY_MS);
      tick();

      expect(openSpy).toHaveBeenCalledTimes(2);
      expect(resolved).toBe(true);
      expect((retryService as any)._db).toBe(fakeDb);
    }));
  });
});
