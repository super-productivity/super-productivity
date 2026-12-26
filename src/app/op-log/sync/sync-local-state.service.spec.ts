import { TestBed } from '@angular/core/testing';
import { TranslateService } from '@ngx-translate/core';
import { SyncLocalStateService } from './sync-local-state.service';
import { OperationLogStoreService } from '../persistence/operation-log-store.service';
import { StateSnapshotService } from '../backup/state-snapshot.service';
import { OperationLogDownloadService } from './operation-log-download.service';
import {
  ActionType,
  EntityType,
  OperationLogEntry,
  OpType,
} from '../core/operation.types';
import {
  LocalDataConflictError,
  OwnUploadsMissingConflictError,
} from '../core/errors/sync-errors';
import { VectorClockService } from './vector-clock.service';

type StateCache = NonNullable<
  Awaited<ReturnType<OperationLogStoreService['loadStateCache']>>
>;

describe('SyncLocalStateService', () => {
  let service: SyncLocalStateService;
  let opLogStoreSpy: jasmine.SpyObj<OperationLogStoreService>;
  let stateSnapshotSpy: jasmine.SpyObj<StateSnapshotService>;
  let downloadServiceSpy: jasmine.SpyObj<OperationLogDownloadService>;
  let translateSpy: jasmine.SpyObj<TranslateService>;
  let vectorClockSpy: jasmine.SpyObj<VectorClockService>;

  const entry = (
    entityType: EntityType,
    actionType: ActionType,
    opType: OpType,
    source: 'local' | 'remote' = 'local',
  ): OperationLogEntry => ({
    seq: 1,
    op: {
      id: `op-${entityType}`,
      clientId: 'client-A',
      actionType,
      opType,
      entityType,
      entityId: 'SINGLETON',
      payload: {},
      vectorClock: { clientA: 1 },
      timestamp: Date.now(),
      schemaVersion: 1,
    },
    appliedAt: Date.now(),
    source,
  });

  const migrationGenesis = entry(
    'MIGRATION',
    ActionType.MIGRATION_GENESIS_IMPORT,
    OpType.Batch,
  );
  const recoveryGenesis = entry(
    'RECOVERY',
    ActionType.RECOVERY_DATA_IMPORT,
    OpType.Batch,
  );
  const regularOp = entry('TASK', '[Task] Add Task' as ActionType, OpType.Create);
  const syncImport = entry('ALL', ActionType.LOAD_ALL_DATA, OpType.SyncImport);

  beforeEach(() => {
    stateSnapshotSpy = jasmine.createSpyObj('StateSnapshotService', [
      'getStateSnapshot',
      'getStateSnapshotAsync',
    ]);
    opLogStoreSpy = jasmine.createSpyObj('OperationLogStoreService', [
      'loadStateCache',
      'getLastSeq',
      'hasSyncedOps',
      'getLatestFullStateOpEntry',
      'getFirstOpEntry',
      'getUnsynced',
    ]);
    // Defaults describe a legacy-migrated client that has never synced: the
    // genesis wrote a state cache and one op, nothing else happened since.
    opLogStoreSpy.loadStateCache.and.resolveTo({ state: {} } as unknown as StateCache);
    opLogStoreSpy.getLastSeq.and.resolveTo(1);
    opLogStoreSpy.hasSyncedOps.and.resolveTo(false);
    opLogStoreSpy.getLatestFullStateOpEntry.and.resolveTo(undefined);
    opLogStoreSpy.getFirstOpEntry.and.resolveTo(migrationGenesis);
    opLogStoreSpy.getUnsynced.and.resolveTo([]);

    downloadServiceSpy = jasmine.createSpyObj('OperationLogDownloadService', [
      'getUndecryptableRemoteOps',
    ]);
    downloadServiceSpy.getUndecryptableRemoteOps.and.returnValue(null);
    translateSpy = jasmine.createSpyObj('TranslateService', ['instant']);
    vectorClockSpy = jasmine.createSpyObj('VectorClockService', [
      'getSnapshotVectorClock',
    ]);
    vectorClockSpy.getSnapshotVectorClock.and.resolveTo({ clientA: 3 });
    TestBed.configureTestingModule({
      providers: [
        SyncLocalStateService,
        { provide: OperationLogStoreService, useValue: opLogStoreSpy },
        { provide: StateSnapshotService, useValue: stateSnapshotSpy },
        { provide: TranslateService, useValue: translateSpy },
        { provide: OperationLogDownloadService, useValue: downloadServiceSpy },
        { provide: VectorClockService, useValue: vectorClockSpy },
      ],
    });
    service = TestBed.inject(SyncLocalStateService);
  });

  describe('isNeverSyncedGenesisClient (#9863)', () => {
    it('is true when the log starts with a MIGRATION genesis and nothing was ever synced', async () => {
      expect(await service.isNeverSyncedGenesisClient()).toBe(true);
    });

    it('is true for a RECOVERY genesis as well', async () => {
      opLogStoreSpy.getFirstOpEntry.and.resolveTo(recoveryGenesis);
      expect(await service.isNeverSyncedGenesisClient()).toBe(true);
    });

    it('is false once real sync history exists', async () => {
      opLogStoreSpy.hasSyncedOps.and.resolveTo(true);
      expect(await service.isNeverSyncedGenesisClient()).toBe(false);
      expect(opLogStoreSpy.getFirstOpEntry).not.toHaveBeenCalled();
    });

    it('is false once a local full-state op exists (state already ships as SYNC_IMPORT)', async () => {
      opLogStoreSpy.getLatestFullStateOpEntry.and.resolveTo(syncImport);
      expect(await service.isNeverSyncedGenesisClient()).toBe(false);
      expect(opLogStoreSpy.getFirstOpEntry).not.toHaveBeenCalled();
    });

    it("is false when the first op is another client's genesis (raw rebuild from server history)", async () => {
      opLogStoreSpy.getFirstOpEntry.and.resolveTo(
        entry('MIGRATION', ActionType.MIGRATION_GENESIS_IMPORT, OpType.Batch, 'remote'),
      );
      expect(await service.isNeverSyncedGenesisClient()).toBe(false);
    });

    it('is false when the first op is a regular op', async () => {
      opLogStoreSpy.getFirstOpEntry.and.resolveTo(regularOp);
      expect(await service.isNeverSyncedGenesisClient()).toBe(false);
    });

    it('is false for an empty log', async () => {
      opLogStoreSpy.getFirstOpEntry.and.resolveTo(undefined);
      expect(await service.isNeverSyncedGenesisClient()).toBe(false);
    });
  });

  describe('isFreshOrNeverSyncedGenesisClient', () => {
    it('is true for a wholly fresh client without reading the log', async () => {
      opLogStoreSpy.loadStateCache.and.resolveTo(null);
      opLogStoreSpy.getLastSeq.and.resolveTo(0);
      expect(await service.isFreshOrNeverSyncedGenesisClient([regularOp.op])).toBe(true);
      expect(opLogStoreSpy.getFirstOpEntry).not.toHaveBeenCalled();
    });

    it('stays true for a wholly fresh client even when a full-state op is incoming', async () => {
      opLogStoreSpy.loadStateCache.and.resolveTo(null);
      opLogStoreSpy.getLastSeq.and.resolveTo(0);
      expect(await service.isFreshOrNeverSyncedGenesisClient([syncImport.op])).toBe(true);
    });

    it('is true for a never-synced genesis client receiving ordinary ops', async () => {
      expect(await service.isFreshOrNeverSyncedGenesisClient([regularOp.op])).toBe(true);
    });

    it('defers a genesis client to the incoming-import gate when a full-state op is incoming', async () => {
      expect(
        await service.isFreshOrNeverSyncedGenesisClient([regularOp.op, syncImport.op]),
      ).toBe(false);
      expect(opLogStoreSpy.getFirstOpEntry).not.toHaveBeenCalled();
    });

    it('ignores a full-state op the processing loop will never reach (#8764)', async () => {
      // The gate this defers to only inspects `takeInterpretableOpPrefix`, so a
      // full-state op sitting BEHIND an uninterpretable op is invisible to it.
      // Seeing it here too would leave neither side prompting, and a
      // never-synced genesis client silently merges remote data over its own.
      const futureVocabularyOp = {
        ...regularOp.op,
        id: 'future-vocabulary',
        opType: 'FUTURE_OP' as unknown as OpType,
      };
      expect(
        await service.isFreshOrNeverSyncedGenesisClient([
          futureVocabularyOp,
          syncImport.op,
        ]),
      ).toBe(true);
    });

    it('is false for a client with ordinary history', async () => {
      opLogStoreSpy.getFirstOpEntry.and.resolveTo(regularOp);
      expect(await service.isFreshOrNeverSyncedGenesisClient([regularOp.op])).toBe(false);
    });
  });

  describe('hasNothingWorthUploading (#9256)', () => {
    const emptyStore = {
      task: { ids: [], entities: {} },
      project: { ids: [], entities: {} },
      tag: { ids: [], entities: {} },
      note: { ids: [], entities: {} },
    };

    const exampleTaskOp = (taskId: string): OperationLogEntry => ({
      seq: 2,
      op: {
        id: `op-${taskId}`,
        clientId: 'client-A',
        actionType: ActionType.TASK_SHARED_ADD,
        opType: OpType.Create,
        entityType: 'TASK',
        entityId: taskId,
        payload: {
          actionPayload: { task: { id: taskId }, isExampleTask: true },
          entityChanges: [],
        },
        vectorClock: { clientA: 2 },
        timestamp: Date.now(),
        schemaVersion: 1,
      },
      appliedAt: Date.now(),
      source: 'local',
    });

    it('is true for a never-synced client with an empty store', async () => {
      stateSnapshotSpy.getStateSnapshotAsync.and.resolveTo(emptyStore as never);

      expect(await service.hasNothingWorthUploading()).toBe(true);
    });

    it('is true when the only tasks are onboarding example tasks', async () => {
      // The #9256 shape: the initial sync failed, but afterInitialSyncDoneStrict$
      // fails open on a timer, so the example tasks exist anyway. They must not
      // make the device look like it holds the user's work.
      stateSnapshotSpy.getStateSnapshotAsync.and.resolveTo({
        ...emptyStore,
        // Only `ids` is read by hasMeaningfulStateData; an entity map here
        // would just be a second place for the ids to drift out of sync.
        task: { ids: ['ex-1', 'ex-2'], entities: {} },
      } as never);
      opLogStoreSpy.getUnsynced.and.resolveTo([
        exampleTaskOp('ex-1'),
        exampleTaskOp('ex-2'),
      ]);

      expect(await service.hasNothingWorthUploading()).toBe(true);
    });

    it('is false as soon as one real task exists alongside the example tasks', async () => {
      stateSnapshotSpy.getStateSnapshotAsync.and.resolveTo({
        ...emptyStore,
        task: { ids: ['ex-1', 'real-1'], entities: {} },
      } as never);
      opLogStoreSpy.getUnsynced.and.resolveTo([exampleTaskOp('ex-1')]);

      expect(await service.hasNothingWorthUploading()).toBe(false);
    });

    it('is false for a client that has synced before, even with an empty store', async () => {
      // Such a device may legitimately hold real data, and a deliberate reset
      // from the sync settings must keep working.
      opLogStoreSpy.hasSyncedOps.and.resolveTo(true);
      stateSnapshotSpy.getStateSnapshotAsync.and.resolveTo(emptyStore as never);

      expect(await service.hasNothingWorthUploading()).toBe(false);
      expect(stateSnapshotSpy.getStateSnapshotAsync).not.toHaveBeenCalled();
    });

    it('is false for a device whose work is entirely archived', async () => {
      // hasMeaningfulStateData does not look at archives, and its doc says it is
      // only safe where a false negative skips work. Here a false negative would
      // REFUSE a legitimate overwrite, so archived tasks have to count.
      stateSnapshotSpy.getStateSnapshotAsync.and.resolveTo({
        ...emptyStore,
        archiveYoung: { task: { ids: ['archived-1'], entities: {} } },
      } as never);

      expect(await service.hasNothingWorthUploading()).toBe(false);
    });

    it('is false for work that has aged out into the old archive', async () => {
      stateSnapshotSpy.getStateSnapshotAsync.and.resolveTo({
        ...emptyStore,
        archiveOld: { task: { ids: ['archived-2'], entities: {} } },
      } as never);

      expect(await service.hasNothingWorthUploading()).toBe(false);
    });

    it('refuses when the store is present but still at its initial values', async () => {
      // The reachable degraded shape: hydration failed or has not run, so the
      // slices exist but are empty. This is the case the guard has to catch,
      // and it is distinct from the unreachable undefined-snapshot one below.
      stateSnapshotSpy.getStateSnapshotAsync.and.resolveTo(emptyStore as never);
      opLogStoreSpy.getUnsynced.and.resolveTo([]);

      expect(await service.hasNothingWorthUploading()).toBe(true);
    });

    it('fails closed when the snapshot cannot be read at all', async () => {
      // DELIBERATE fail-closed direction: the guard reads the snapshot itself
      // and treats an absent one as "nothing to upload", so it REFUSES.
      // Refusing can never destroy data; guessing "has data" and letting the
      // clean slate through can. getStateSnapshotAsync() is typed non-nullable,
      // so this shape is defensive rather than reachable today.
      stateSnapshotSpy.getStateSnapshotAsync.and.resolveTo(undefined as never);

      expect(await service.hasNothingWorthUploading()).toBe(true);
    });
  });

  describe('hasMeaningfulStoreData (#9932)', () => {
    const emptyArchive = {
      task: { ids: [], entities: {} },
      timeTracking: { project: {}, tag: {} },
      lastTimeTrackingFlush: 0,
    };
    const emptyNgRx = {
      task: { ids: [], entities: {} },
      project: { ids: ['INBOX_PROJECT'], entities: {} },
      tag: { ids: ['TODAY'], entities: {} },
      note: { ids: [], entities: {} },
    };

    beforeEach(() => {
      // What getStateSnapshot() reports: NgRx plus placeholder archives.
      stateSnapshotSpy.getStateSnapshot.and.returnValue({
        ...emptyNgRx,
        archiveYoung: emptyArchive,
        archiveOld: emptyArchive,
      } as any);
      stateSnapshotSpy.getStateSnapshotAsync.and.resolveTo({
        ...emptyNgRx,
        archiveYoung: emptyArchive,
        archiveOld: emptyArchive,
      } as any);
    });

    it('answers from the store snapshot alone when it already holds user data', async () => {
      stateSnapshotSpy.getStateSnapshot.and.returnValue({
        ...emptyNgRx,
        task: { ids: ['t1'], entities: {} },
      } as any);

      expect(await service.hasMeaningfulStoreData()).toBe(true);
      expect(stateSnapshotSpy.getStateSnapshotAsync).not.toHaveBeenCalled();
    });

    it('reads the archives when the store holds nothing and counts an archived task', async () => {
      stateSnapshotSpy.getStateSnapshotAsync.and.resolveTo({
        ...emptyNgRx,
        archiveYoung: {
          ...emptyArchive,
          task: { ids: ['archived-1'], entities: {} },
        },
        archiveOld: emptyArchive,
      } as any);

      expect(await service.hasMeaningfulStoreData()).toBe(true);
      expect(stateSnapshotSpy.getStateSnapshotAsync).toHaveBeenCalledTimes(1);
    });

    it('is false when both the store and the archives are empty', async () => {
      expect(await service.hasMeaningfulStoreData()).toBe(false);
      expect(stateSnapshotSpy.getStateSnapshotAsync).toHaveBeenCalledTimes(1);
    });

    it('applies ignoreTaskIds to the store check but still reads the archives (#7985)', async () => {
      stateSnapshotSpy.getStateSnapshot.and.returnValue({
        ...emptyNgRx,
        task: { ids: ['example-1'], entities: {} },
      } as any);

      expect(await service.hasMeaningfulStoreData(new Set(['example-1']))).toBe(false);
      expect(stateSnapshotSpy.getStateSnapshotAsync).toHaveBeenCalledTimes(1);
    });
  });

  describe('confirmOverwriteOfUndecryptableRemoteOps (#9256)', () => {
    // The global spy outlives this spec; leave it as src/test.ts set it.
    afterEach(() => {
      (window.confirm as jasmine.Spy).and.returnValue(true);
    });

    it('passes without a prompt when no undecryptable remote ops are pending', () => {
      // src/test.ts installs window.confirm as a global spy.
      const confirmSpy = window.confirm as jasmine.Spy;
      confirmSpy.calls.reset();

      expect(service.confirmOverwriteOfUndecryptableRemoteOps()).toBe(true);
      expect(confirmSpy).not.toHaveBeenCalled();
    });

    it('asks, naming the op count, and returns the answer', () => {
      downloadServiceSpy.getUndecryptableRemoteOps.and.returnValue({ opCount: 458 });
      translateSpy.instant.and.callFake(
        (key: string | string[], params?: { count?: number }) =>
          params?.count !== undefined ? `${key}:${params.count}` : `${key}`,
      );
      const confirmSpy = (window.confirm as jasmine.Spy).and.returnValue(false);

      expect(service.confirmOverwriteOfUndecryptableRemoteOps()).toBe(false);
      expect(confirmSpy).toHaveBeenCalledWith(
        jasmine.stringContaining('F.SYNC.D_UNDECRYPTABLE_REMOTE.MESSAGE:458'),
      );

      confirmSpy.and.returnValue(true);
      expect(service.confirmOverwriteOfUndecryptableRemoteOps()).toBe(true);
    });
  });

  describe('assertNoReturnToKnownAccount (#12690)', () => {
    const check = (
      opts: {
        cursor?: number;
        latestServerSeq?: number;
        options?: { forceFromSeq0?: boolean; isReDeliveryRetry?: boolean };
      } = {},
    ): Promise<void> =>
      service.assertNoReturnToKnownAccount(
        { getLastServerSeq: () => Promise.resolve(opts.cursor ?? 5) },
        { latestServerSeq: opts.latestServerSeq ?? 7 },
        opts.options ?? { forceFromSeq0: true },
      );

    it('asks as a first sync, with the number of pending changes', async () => {
      opLogStoreSpy.getUnsynced.and.resolveTo([regularOp]);

      const error = await check().then(
        () => undefined,
        (e: unknown) => e,
      );

      expect(error).toBeInstanceOf(LocalDataConflictError);
      expect((error as LocalDataConflictError).unsyncedCount).toBe(1);
      expect((error as LocalDataConflictError).lastSyncedVectorClock).toBeNull();
    });

    it('asks when the account got nothing new, as this device may have', async () => {
      await expectAsync(check({ cursor: 7, latestServerSeq: 7 })).toBeRejectedWithError(
        LocalDataConflictError,
      );
    });

    it('does not ask when the account was never used on this device', async () => {
      await expectAsync(check({ cursor: 0 })).toBeResolved();
    });

    it('does not ask when the account is empty', async () => {
      await expectAsync(check({ latestServerSeq: 0 })).toBeResolved();
    });

    it('does not ask without a provider switch', async () => {
      await expectAsync(check({ options: {} })).toBeResolved();
      await expectAsync(
        check({ options: { forceFromSeq0: true, isReDeliveryRetry: true } }),
      ).toBeResolved();
    });
  });

  describe('confirmSnapshotWithoutPendingOps', () => {
    const download = {
      snapshotState: { task: {} },
      snapshotVectorClock: { remote: 2 },
      remoteLastModified: 1,
    };

    it('throws OwnUploadsMissingConflictError for a synced client whose uploads the remote lost (#10916)', async () => {
      await expectAsync(
        service.confirmSnapshotWithoutPendingOps(
          { ...download, ownUploadsMissing: true },
          { clientA: 3 },
        ),
      ).toBeRejectedWith(jasmine.any(OwnUploadsMissingConflictError));
    });

    it('lets a synced client hydrate when its uploads are not missing', async () => {
      expect(
        await service.confirmSnapshotWithoutPendingOps(download, { clientA: 3 }),
      ).toBe(true);
    });

    it('returns false when a fresh client without data declines the snapshot', async () => {
      opLogStoreSpy.loadStateCache.and.resolveTo(null);
      opLogStoreSpy.getLastSeq.and.resolveTo(0);
      spyOn(service, 'hasMeaningfulStoreData').and.resolveTo(false);
      spyOn(service, 'confirmFreshClientSync').and.returnValue(false);

      expect(
        await service.confirmSnapshotWithoutPendingOps(
          { ...download, ownUploadsMissing: true },
          null,
        ),
      ).toBe(false);
    });
  });

  describe('confirmSnapshotSkip (#10916)', () => {
    const download = {
      snapshotState: { task: {} },
      snapshotVectorClock: { remote: 2 },
      remoteLastModified: 1,
    };
    const skip = { shouldSkipHydration: true };

    it('skips a covered snapshot when no own uploads are missing', async () => {
      expect(await service.confirmSnapshotSkip(skip, download)).toBe(true);
    });

    it('does not skip when the plan hydrates, even with own uploads missing', async () => {
      expect(
        await service.confirmSnapshotSkip(
          { shouldSkipHydration: false },
          { ...download, ownUploadsMissing: true },
        ),
      ).toBe(false);
    });

    it('throws instead of skipping a remote that lost own uploads, counting pending ops', async () => {
      opLogStoreSpy.getUnsynced.and.resolveTo([
        entry('TASK', ActionType.TASK_SHARED_ADD, OpType.Create),
      ]);
      const error = await service
        .confirmSnapshotSkip(skip, { ...download, ownUploadsMissing: true })
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(error).toEqual(jasmine.any(OwnUploadsMissingConflictError));
      expect((error as OwnUploadsMissingConflictError).unsyncedCount).toBe(1);
      expect((error as OwnUploadsMissingConflictError).lastSyncedVectorClock).toEqual({
        clientA: 3,
      });
    });
  });
});
