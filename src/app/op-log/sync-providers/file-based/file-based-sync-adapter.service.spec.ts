import { TestBed } from '@angular/core/testing';
import { FileBasedSyncAdapterService } from './file-based-sync-adapter.service';
import { SyncProviderId } from '../provider.const';
import {
  FileSyncProvider,
  OperationSyncCapable,
  SyncOperation,
} from '../provider.interface';
import {
  FILE_BASED_SYNC_CONSTANTS,
  FileBasedSyncData,
  FileBasedOpsFile,
  FileBasedStateFile,
} from './file-based-sync.types';
import {
  AuthFailSPError,
  DecryptNoPasswordError,
  LegacySyncFormatDetectedError,
  EncryptNoPasswordError,
  FileSyncTargetChangedError,
  InvalidDataSPError,
  JsonParseError,
  PlaintextWhenEncryptionExpectedError,
  RemoteFileNotFoundAPIError,
  WebPageResponseSPError,
  SplitSyncFormatDetectedError,
  SyncDataCorruptedError,
  UploadRevToMatchMismatchAPIError,
} from '../../core/errors/sync-errors';
import { GlobalConfigService } from '../../../features/config/global-config.service';
import { T } from '../../../t.const';
import { EncryptAndCompressCfg } from '../../core/types/sync.types';
import { getSyncFilePrefix } from '../../util/sync-file-prefix';
import { ArchiveDbAdapter } from '../../../core/persistence/archive-db-adapter.service';
import { ArchiveModel } from '../../../features/time-tracking/time-tracking.model';
import { StateSnapshotService } from '../../backup/state-snapshot.service';
import { DEFAULT_GLOBAL_CONFIG } from '../../../features/config/default-global-config.const';
import { SnackService } from '../../../core/snack/snack.service';
import { EncryptAndCompressHandlerService } from '../../encryption/encrypt-and-compress-handler.service';
import { captureFileState } from './captured-file-state';

describe('FileBasedSyncAdapterService', () => {
  let service: FileBasedSyncAdapterService;
  let mockProvider: jasmine.SpyObj<FileSyncProvider<SyncProviderId>>;
  let mockArchiveDbAdapter: jasmine.SpyObj<ArchiveDbAdapter>;
  let mockStateSnapshotService: jasmine.SpyObj<StateSnapshotService>;
  let mockSnackService: jasmine.SpyObj<SnackService>;
  let adapter: OperationSyncCapable;
  // SPAP-11: toggles the opt-in split-file ("Surgical sync") setting for the
  // adapter under test. Default OFF so every existing test runs the single-file
  // path unchanged; split tests flip it ON.
  let splitSyncEnabled: boolean | undefined = false;

  const mockCfg: EncryptAndCompressCfg = {
    isEncrypt: false,
    isCompress: false,
  };

  const mockEncryptKey: string | undefined = undefined;

  const mockArchiveYoung: ArchiveModel = {
    task: {
      ids: ['archivedTask1'],
      entities: {
        archivedTask1: { id: 'archivedTask1', title: 'Archived 1' } as any,
      },
    },
    timeTracking: { project: {}, tag: {} },
    lastTimeTrackingFlush: 0,
  };

  const mockArchiveOld: ArchiveModel = {
    task: {
      ids: ['oldTask1'],
      entities: { oldTask1: { id: 'oldTask1', title: 'Old Archived' } as any },
    },
    timeTracking: { project: {}, tag: {} },
    lastTimeTrackingFlush: 0,
  };

  // Helper to add PFAPI prefix for mock file downloads
  const addPrefix = (data: unknown, version = 2): string => {
    const prefix = getSyncFilePrefix({
      isCompress: mockCfg.isCompress,
      isEncrypt: mockCfg.isEncrypt,
      modelVersion: version,
    });
    return prefix + JSON.stringify(data);
  };

  // Helper to parse prefixed data from uploads
  const parseWithPrefix = (dataStr: string): FileBasedSyncData => {
    const prefixEnd = dataStr.indexOf('__') + 2;
    const jsonStr = dataStr.slice(prefixEnd);
    return JSON.parse(jsonStr) as FileBasedSyncData;
  };

  const createMockSyncData = (
    overrides: Partial<FileBasedSyncData> = {},
  ): FileBasedSyncData => ({
    version: 2,
    syncVersion: 1,
    schemaVersion: 1,
    vectorClock: { client1: 1 },
    lastModified: Date.now(),
    clientId: 'client1',
    state: { tasks: [] },
    recentOps: [],
    ...overrides,
  });

  const createMockSyncOp = (
    overrides: Partial<{
      id: string;
      clientId: string;
      actionType: string;
      opType: string;
      entityType: string;
      entityId: string;
      vectorClock: Record<string, number>;
      timestamp: number;
      schemaVersion: number;
      payload: unknown;
    }> = {},
  ): SyncOperation => ({
    id: 'op-123',
    clientId: 'client1',
    actionType: '[Task] Add Task',
    opType: 'ADD' as const,
    entityType: 'TASK' as const,
    entityId: 'task-1',
    vectorClock: { client1: 2 },
    timestamp: Date.now(),
    schemaVersion: 1,
    payload: { title: 'Test Task' },
    ...overrides,
  });

  afterEach(() => {
    // Reset TestBed to ensure fresh service instance for each test
    // This is critical because FileBasedSyncAdapterService caches state in memory
    TestBed.resetTestingModule();
  });

  beforeEach(() => {
    mockArchiveDbAdapter = jasmine.createSpyObj('ArchiveDbAdapter', [
      'loadArchiveYoung',
      'loadArchiveOld',
      'saveArchiveYoung',
      'saveArchiveOld',
    ]);
    mockArchiveDbAdapter.loadArchiveYoung.and.returnValue(
      Promise.resolve(mockArchiveYoung),
    );
    mockArchiveDbAdapter.loadArchiveOld.and.returnValue(Promise.resolve(mockArchiveOld));
    mockArchiveDbAdapter.saveArchiveYoung.and.returnValue(Promise.resolve());
    mockArchiveDbAdapter.saveArchiveOld.and.returnValue(Promise.resolve());

    mockStateSnapshotService = jasmine.createSpyObj('StateSnapshotService', [
      'getStateSnapshot',
      'getStateSnapshotForOperationLog',
    ]);
    mockStateSnapshotService.getStateSnapshot.and.returnValue({
      tasks: [],
      projects: [],
      globalConfig: {
        ...DEFAULT_GLOBAL_CONFIG,
        sync: {
          ...DEFAULT_GLOBAL_CONFIG.sync,
          syncProvider: SyncProviderId.WebDAV,
          syncInterval: 300000,
          isManualSyncOnly: true,
          isCompressionEnabled: true,
        },
      },
    } as any);
    mockStateSnapshotService.getStateSnapshotForOperationLog.and.callFake(() =>
      mockStateSnapshotService.getStateSnapshot(),
    );

    mockSnackService = jasmine.createSpyObj('SnackService', ['open']);

    // SPAP-11: default OFF each test. The adapter reads this lazily via the
    // injector (GlobalConfigService.sync().isUseSplitSyncFiles).
    splitSyncEnabled = false;
    const fakeGlobalConfigService = {
      sync: () => ({ isUseSplitSyncFiles: splitSyncEnabled }),
    } as unknown as GlobalConfigService;

    TestBed.configureTestingModule({
      providers: [
        FileBasedSyncAdapterService,
        { provide: ArchiveDbAdapter, useValue: mockArchiveDbAdapter },
        { provide: StateSnapshotService, useValue: mockStateSnapshotService },
        { provide: SnackService, useValue: mockSnackService },
        { provide: GlobalConfigService, useValue: fakeGlobalConfigService },
      ],
    });

    service = TestBed.inject(FileBasedSyncAdapterService);

    mockProvider = jasmine.createSpyObj('SyncProvider', [
      'downloadFile',
      'uploadFile',
      'removeFile',
      'getFileRev',
    ]);
    mockProvider.id = SyncProviderId.WebDAV;
    // Default: no legacy __meta_ file present → treat missing sync-data.json as fresh start
    mockProvider.getFileRev.and.callFake(async (_path: string) => {
      throw new RemoteFileNotFoundAPIError('not found');
    });

    // Clear localStorage to prevent state leaking between tests
    // Note: Must clear both old keys (for migration code path) and new atomic key
    localStorage.removeItem(
      FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'versions',
    );
    localStorage.removeItem(
      FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'seqCounters',
    );
    localStorage.removeItem(
      FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'state',
    );

    adapter = service.createAdapter(mockProvider, mockCfg, mockEncryptKey);
  });

  describe('automatic remote format selection', () => {
    const C = FILE_BASED_SYNC_CONSTANTS;
    let files: Map<string, string>;
    beforeEach(() => {
      splitSyncEnabled = undefined;
      files = new Map();
      mockProvider.downloadFile.and.callFake(async (path: string) => {
        const dataStr = files.get(path);
        if (dataStr === undefined) throw new RemoteFileNotFoundAPIError(path);
        return { dataStr, rev: path + '-rev' };
      });
      mockProvider.getFileRev.and.callFake(async (path: string) => {
        if (!files.has(path)) throw new RemoteFileNotFoundAPIError(path);
        return { rev: path + '-rev' };
      });
      mockProvider.uploadFile.and.callFake(async (path: string, data: string) => {
        files.set(path, data);
        return { rev: path + '-rev' };
      });
    });

    it('uses a conservative synchronous archive hint until the remote format is known', async () => {
      const hint = (): boolean | undefined => adapter.requiresTaskArchiveSnapshot?.();
      expect(hint()).toBeTrue();
      expect(mockProvider.getFileRev).not.toHaveBeenCalled();
      expect(mockProvider.downloadFile).not.toHaveBeenCalled();
      splitSyncEnabled = true;
      expect(hint()).toBeFalse();
      await adapter.uploadOps([createMockSyncOp()], 'client1');
      splitSyncEnabled = undefined;
      await adapter.downloadOps(0);
      expect(hint()).toBeFalse();
      splitSyncEnabled = false;
      expect(hint()).toBeTrue();
      splitSyncEnabled = undefined;
      service.invalidateAllTargets();
      expect(hint()).toBeTrue();
    });

    it('does not grant proof if a split hint is followed by a raw v2 upload', async () => {
      splitSyncEnabled = true;
      const hint = adapter.requiresTaskArchiveSnapshot;
      expect(hint?.()).toBeFalse();
      const raw = mockStateSnapshotService.getStateSnapshotForOperationLog();
      splitSyncEnabled = false;

      await adapter.uploadOps([createMockSyncOp()], 'client1', 0, raw);

      const published = parseWithPrefix(files.get(C.SYNC_FILE)!);
      expect(published.archiveYoung).toEqual(mockArchiveYoung);
      expect(Object.hasOwn(published, 'taskArchiveSnapshotVersion')).toBeFalse();
    });

    it('keeps legacy archive reads for raw split compaction and skips them for the next append', async () => {
      splitSyncEnabled = true;
      const raw = mockStateSnapshotService.getStateSnapshotForOperationLog();
      await adapter.uploadOps([createMockSyncOp()], 'client1', 0, raw);
      const state = parseWithPrefix(files.get(C.STATE_FILE)!);
      expect(state.archiveYoung).toEqual(mockArchiveYoung);
      expect(state.archiveOld).toEqual(mockArchiveOld);
      expect(Object.hasOwn(state, 'taskArchiveSnapshotVersion')).toBeFalse();
      expect(mockArchiveDbAdapter.loadArchiveYoung).toHaveBeenCalledTimes(1);
      expect(mockArchiveDbAdapter.loadArchiveOld).toHaveBeenCalledTimes(1);
      const downloaded = await adapter.downloadOps(0);
      await adapter.setLastServerSeq(downloaded.latestSeq);
      mockArchiveDbAdapter.loadArchiveYoung.calls.reset();
      mockArchiveDbAdapter.loadArchiveOld.calls.reset();

      await adapter.uploadOps(
        [createMockSyncOp({ id: 'next-op' })],
        'client1',
        downloaded.latestSeq,
        raw,
      );

      expect(mockArchiveDbAdapter.loadArchiveYoung).not.toHaveBeenCalled();
      expect(mockArchiveDbAdapter.loadArchiveOld).not.toHaveBeenCalled();
    });

    it('creates v2 from an absent setting and reuses discovery for later polls', async () => {
      expect(DEFAULT_GLOBAL_CONFIG.sync.isUseSplitSyncFiles).toBeUndefined();
      await adapter.downloadOps(0);
      await adapter.uploadOps([createMockSyncOp()], 'client1');
      expect(parseWithPrefix(files.get(C.SYNC_FILE)!).version).toBe(2);
      expect(files.has(C.OPS_FILE)).toBeFalse();
      const created = mockProvider.uploadFile.calls
        .allArgs()
        .find(([path]) => path === C.SYNC_FILE)!;
      // Conditional create: a concurrent creator wins instead of being overwritten.
      expect(created.slice(2)).toEqual([null, false]);
      await adapter.downloadOps(0);
      mockProvider.getFileRev.calls.reset();
      await adapter.downloadOps(0);
      // Only the v2 reader's split-marker probe remains once discovery is cached.
      expect(mockProvider.getFileRev.calls.allArgs().map(([path]) => path)).toEqual([
        C.OPS_FILE,
      ]);
    });

    it('honors explicit v2 after auto-detecting a split folder', async () => {
      splitSyncEnabled = true;
      await adapter.uploadOps([createMockSyncOp()], 'client1');
      splitSyncEnabled = undefined;
      await adapter.downloadOps(0);
      // A pending migration can contain both a legacy primary and an ops file.
      files.set(C.SYNC_FILE, addPrefix(createMockSyncData()));
      splitSyncEnabled = false;
      mockProvider.uploadFile.calls.reset();

      await expectAsync(adapter.downloadOps(0)).toBeRejectedWithError(
        SplitSyncFormatDetectedError,
      );
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();
    });

    it('retains v2 and its snapshot when the setting is absent', async () => {
      files.set(C.SYNC_FILE, addPrefix(createMockSyncData()));
      const result = await adapter.downloadOps(0);
      expect(result.snapshotState).toEqual(jasmine.objectContaining({ tasks: [] }));
      await adapter.setLastServerSeq!(result.latestSeq);
      await adapter.uploadOps([createMockSyncOp()], 'client1');
      expect(parseWithPrefix(files.get(C.SYNC_FILE)!).version).toBe(2);
      expect(files.has(C.OPS_FILE)).toBeFalse();
    });

    it('rediscovers after a target switch', async () => {
      splitSyncEnabled = true;
      await adapter.uploadOps([createMockSyncOp()], 'client1');
      splitSyncEnabled = undefined;
      await adapter.downloadOps(0);
      service.invalidateAllTargets();
      files.clear();
      await adapter.uploadOps([createMockSyncOp()], 'client1');
      expect(parseWithPrefix(files.get(C.SYNC_FILE)!).version).toBe(2);
      expect(files.has(C.OPS_FILE)).toBeFalse();
    });

    it('does not cache discovery from a target switched during the probe', async () => {
      mockProvider.getFileRev.and.callFake(async () => {
        service.invalidateAllTargets();
        return { rev: 'old-target' };
      });
      await expectAsync(adapter.downloadOps(0)).toBeRejectedWithError(
        FileSyncTargetChangedError,
      );
      files.set(C.SYNC_FILE, addPrefix(createMockSyncData()));
      mockProvider.getFileRev.and.callFake(async (path: string) => {
        if (!files.has(path)) throw new RemoteFileNotFoundAPIError(path);
        return { rev: path + '-rev' };
      });
      expect((await adapter.downloadOps(0)).snapshotState).toBeDefined();
      expect(files.has(C.OPS_FILE)).toBeFalse();
    });

    it('rediscovers the new target after a late legacy read from the old target', async () => {
      const legacy = addPrefix(createMockSyncData());
      mockProvider.downloadFile.and.callFake(async (path: string) => {
        if (path === C.SYNC_FILE) {
          service.invalidateAllTargets();
          return { dataStr: legacy, rev: 'old-target-rev' };
        }
        throw new RemoteFileNotFoundAPIError(path);
      });
      // The late read is not an applied revision, so the upload stops before the
      // write-time target guard. The sync cycle retries both silently; force
      // upload and "Keep local" special-case only FileSyncTargetChangedError.
      await expectAsync(
        adapter.uploadOps([createMockSyncOp()], 'client1'),
      ).toBeRejectedWithError(UploadRevToMatchMismatchAPIError);
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();

      mockProvider.downloadFile.and.callFake(async (path: string) => {
        const dataStr = files.get(path);
        if (dataStr === undefined) throw new RemoteFileNotFoundAPIError(path);
        return { dataStr, rev: path + '-rev' };
      });
      await adapter.uploadOps([createMockSyncOp()], 'client1');
      expect(parseWithPrefix(files.get(C.SYNC_FILE)!).version).toBe(2);
      expect(files.has(C.OPS_FILE)).toBeFalse();
    });

    it('does not overwrite v2 that appears after empty-folder discovery', async () => {
      const remoteOp = { id: 'remote-op', c: 'remote', a: 'HA', o: 'ADD', e: 'TASK' };
      const legacy = addPrefix(
        createMockSyncData({
          recentOps: [{ ...remoteOp, d: 't1', v: { remote: 1 }, t: 1, s: 1 } as never],
        }),
      );
      mockProvider.downloadFile.and.callFake(async (path: string) => {
        // A legacy writer commits after the metadata probes saw an empty folder.
        files.set(C.SYNC_FILE, legacy);
        if (path === C.SYNC_FILE) return { dataStr: legacy, rev: 'legacy-rev' };
        throw new RemoteFileNotFoundAPIError(path);
      });
      await expectAsync(
        adapter.uploadOps([createMockSyncOp()], 'client1'),
      ).toBeRejectedWithError(UploadRevToMatchMismatchAPIError);
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();
      expect(files.get(C.SYNC_FILE)).toBe(legacy);
      expect(files.has(C.OPS_FILE)).toBeFalse();
    });

    it('does not migrate v2 that replaces a discovered v3 folder', async () => {
      const legacy = addPrefix(createMockSyncData());
      mockProvider.getFileRev.and.callFake(async (path: string) => {
        if (path !== C.OPS_FILE) throw new RemoteFileNotFoundAPIError(path);
        // The v3 commit point vanishes and a v2 writer commits after discovery.
        files.set(C.SYNC_FILE, legacy);
        return { rev: 'discovered-v3' };
      });
      await expectAsync(
        adapter.uploadOps([createMockSyncOp()], 'client1'),
      ).toBeRejectedWithError(UploadRevToMatchMismatchAPIError);
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();
      expect(files.get(C.SYNC_FILE)).toBe(legacy);
      expect(files.has(C.OPS_FILE)).toBeFalse();
    });

    for (const path of [C.SYNC_FILE, C.OPS_FILE]) {
      it(`does not treat corrupt ${path} as an empty folder`, async () => {
        files.set(path, 'pf_2__{broken');
        await expectAsync(adapter.downloadOps(0)).toBeRejected();
        expect(mockProvider.uploadFile).not.toHaveBeenCalled();
        expect(files.size).toBe(1);
      });
    }

    it('blocks unreadable legacy metadata on a normal sync', async () => {
      mockProvider.getFileRev.and.callFake(async (path: string) => {
        if (path === C.LEGACY_META_FILE) throw new InvalidDataSPError('invalid prefix');
        throw new RemoteFileNotFoundAPIError(path);
      });
      await expectAsync(adapter.downloadOps(0)).toBeRejectedWithError(
        LegacySyncFormatDetectedError,
      );
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();
    });

    it('reports a legacy folder on normal syncs but lets force overwrite write v2', async () => {
      files.set(C.LEGACY_META_FILE, '{"lastUpdate":1}');
      await expectAsync(adapter.downloadOps(0)).toBeRejectedWithError(
        LegacySyncFormatDetectedError,
      );
      await expectAsync(
        adapter.uploadOps([createMockSyncOp()], 'client1'),
      ).toBeRejectedWithError(LegacySyncFormatDetectedError);
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();

      const result = await adapter.uploadSnapshot!(
        { tasks: [] },
        'client1',
        'recovery',
        { client1: 1 },
        1,
        false,
        'import-op',
      );
      expect(result.accepted).toBeTrue();
      expect(parseWithPrefix(files.get(C.SYNC_FILE)!).version).toBe(2);
      expect(files.has(C.OPS_FILE)).toBeFalse();
      expect((await adapter.downloadOps(0)).snapshotState).toBeDefined();
    });

    it('seeds an empty folder as v2 through the snapshot path', async () => {
      // A synced device moving to an empty folder uploads a SERVER_MIGRATION
      // SYNC_IMPORT here, not through uploadOps.
      const result = await adapter.uploadSnapshot!(
        { tasks: [] },
        'client1',
        'initial',
        { client1: 1 },
        1,
        false,
        'import-op',
        false,
        'SYNC_IMPORT',
        'SERVER_MIGRATION',
      );
      expect(result.accepted).toBeTrue();
      expect(parseWithPrefix(files.get(C.SYNC_FILE)!).version).toBe(2);
      expect([...files.keys()].sort()).toEqual([C.BACKUP_FILE, C.SYNC_FILE].sort());
    });

    // Surgical sync claims sync-data.json with a create-only tombstone before it
    // publishes the split files of a new folder.
    describe('when Surgical sync creates a folder', () => {
      beforeEach(() => {
        splitSyncEnabled = true;
      });

      it('neutralizes the backup before the create-only claim', async () => {
        await adapter.uploadOps([createMockSyncOp()], 'client1');

        const writes = mockProvider.uploadFile.calls
          .allArgs()
          .map(([path, , revToMatch, isForce]) => [path, revToMatch, isForce]);
        expect(writes.slice(0, 2)).toEqual([
          [C.BACKUP_FILE, null, true],
          [C.SYNC_FILE, null, false],
        ]);
        expect(parseWithPrefix(files.get(C.SYNC_FILE)!)).toEqual(
          jasmine.objectContaining({ version: 3, format: 'split' }),
        );
        const ops = parseWithPrefix(
          files.get(C.OPS_FILE)!,
        ) as unknown as FileBasedOpsFile;
        expect(ops.version).toBe(3);
      });

      it('neutralizes a v2 backup that outlived its primary before claiming the folder', async () => {
        // An interrupted Android write (delete, create, write) or a deleted primary
        // can leave only the backup of a v2 folder.
        files.set(C.BACKUP_FILE, addPrefix(createMockSyncData({ clientId: 'v2Client' })));
        await adapter.uploadOps([createMockSyncOp()], 'client1');

        // A reader with Surgical sync saved off recovers an unreadable primary from
        // the backup and heals it: a live v2 backup would resurrect v2 over the
        // tombstone, a neutralized one is refused.
        splitSyncEnabled = false;
        files.set(
          C.SYNC_FILE,
          getSyncFilePrefix({ isCompress: false, isEncrypt: false, modelVersion: 3 }) +
            '{"version":3',
        );
        await expectAsync(adapter.downloadOps(0)).toBeRejectedWithError(JsonParseError);
      });

      it('publishes no split files when a v2 client creates sync-data.json first', async () => {
        const v2 = addPrefix(createMockSyncData({ clientId: 'v2Client' }));
        mockProvider.uploadFile.and.callFake(async (path: string, data: string) => {
          if (path === C.SYNC_FILE) {
            // The v2 client commits after this client found no sync-data.json.
            files.set(path, v2);
            throw new UploadRevToMatchMismatchAPIError(path);
          }
          files.set(path, data);
          return { rev: path + '-rev' };
        });

        await expectAsync(
          adapter.uploadOps([createMockSyncOp()], 'client1'),
        ).toBeRejectedWithError(UploadRevToMatchMismatchAPIError);

        expect(files.get(C.SYNC_FILE)).toBe(v2);
        expect(files.has(C.OPS_FILE) || files.has(C.STATE_FILE)).toBeFalse();
        // Only the backup was neutralized, and v2 recovery refuses a version-3 backup.
        expect(parseWithPrefix(files.get(C.BACKUP_FILE)!)).toEqual(
          jasmine.objectContaining({ version: 3, format: 'split' }),
        );
      });
    });

    describe('with a web page in place of sync-ops.json (#12691)', () => {
      const pageFor = (...paths: string[]): void => {
        const answer = async (
          path: string,
        ): Promise<{ dataStr: string; rev: string }> => {
          if (paths.includes(path)) throw new WebPageResponseSPError();
          const dataStr = files.get(path);
          if (dataStr === undefined) throw new RemoteFileNotFoundAPIError(path);
          return { dataStr, rev: path + '-rev' };
        };
        mockProvider.getFileRev.and.callFake(answer);
        mockProvider.downloadFile.and.callFake(answer);
      };

      it('keeps syncing an existing v2 folder', async () => {
        files.set(C.SYNC_FILE, addPrefix(createMockSyncData()));
        pageFor(C.OPS_FILE);
        const result = await adapter.downloadOps(0);
        expect(result.snapshotState).toBeDefined();
        await adapter.setLastServerSeq!(result.latestSeq);
        await adapter.uploadOps([createMockSyncOp()], 'client1');
        expect(parseWithPrefix(files.get(C.SYNC_FILE)!).version).toBe(2);
        expect(files.has(C.OPS_FILE)).toBeFalse();
      });

      it('still recognises a v3 folder by its tombstone', async () => {
        splitSyncEnabled = true;
        await adapter.uploadOps([createMockSyncOp()], 'client1');
        splitSyncEnabled = undefined;
        const tombstone = files.get(C.SYNC_FILE);
        mockProvider.getFileRev.and.rejectWith(new WebPageResponseSPError());
        mockProvider.getFileRev
          .withArgs(C.SYNC_FILE, null)
          .and.resolveTo({ rev: 'tombstone-rev' });
        expect((await adapter.downloadOps(0)).latestSeq).toBeGreaterThan(0);
        expect(files.get(C.SYNC_FILE)).toBe(tombstone!);
      });

      for (const [name, paths] of [
        ['sync-data.json is missing', [C.OPS_FILE]],
        ['a page answers for sync-data.json too', [C.OPS_FILE, C.SYNC_FILE]],
      ] as const) {
        it(`stops without writing when ${name}`, async () => {
          pageFor(...paths);
          const runs: (() => Promise<unknown>)[] = [
            () => adapter.downloadOps(0),
            () => adapter.uploadOps([createMockSyncOp()], 'client1'),
          ];
          for (const run of runs) {
            await expectAsync(run()).toBeRejectedWithError(WebPageResponseSPError);
          }
          expect(mockProvider.uploadFile).not.toHaveBeenCalled();
        });
      }
    });

    for (const path of [C.OPS_FILE, C.SYNC_FILE]) {
      it(`propagates a discovery error at ${path} without writing`, async () => {
        const failure = new AuthFailSPError('Authentication failed (HTTP 401)');
        mockProvider.getFileRev.and.callFake(async (file: string) => {
          if (file === path) throw failure;
          throw new RemoteFileNotFoundAPIError(file);
        });
        await expectAsync(adapter.downloadOps(0)).toBeRejectedWith(failure);
        await expectAsync(
          adapter.uploadOps([createMockSyncOp()], 'client1'),
        ).toBeRejectedWith(failure);
        await expectAsync(
          adapter.uploadSnapshot!({}, 'client1', 'initial', {}, 1, false, 'id'),
        ).toBeRejectedWith(failure);
        expect(mockProvider.uploadFile).not.toHaveBeenCalled();
      });
    }
  });

  describe('createAdapter', () => {
    it('should create an adapter that supports operation sync', () => {
      expect(adapter.supportsOperationSync).toBe(true);
    });

    it('should create an adapter with all required methods', () => {
      expect(adapter.uploadOps).toBeDefined();
      expect(adapter.downloadOps).toBeDefined();
      expect(adapter.getLastServerSeq).toBeDefined();
      expect(adapter.setLastServerSeq).toBeDefined();
      expect(adapter.uploadSnapshot).toBeDefined();
      expect(adapter.deleteAllData).toBeDefined();
    });

    it('should pass on that the storage does not answer (#12876)', async () => {
      // Most providers cannot tell and do not implement it.
      await expectAsync(adapter.assertStorageAnswers!()).toBeResolved();

      const error = new Error('storage is down');
      mockProvider.assertStorageAnswers = () => Promise.reject(error);
      await expectAsync(adapter.assertStorageAnswers!()).toBeRejectedWith(error);
    });
  });

  describe('in-flight target guard (Task 2)', () => {
    it('aborts the upload without writing when the target changes mid-operation', async () => {
      // The first download happens inside the upload (to read current state).
      // Simulate a concurrent provider/account/folder switch during it, then
      // report the file as absent so the upload would otherwise create it.
      mockProvider.downloadFile.and.callFake(async () => {
        service.invalidateAllTargets(); // bumps the target generation mid-op
        throw new RemoteFileNotFoundAPIError('sync-data.json');
      });
      mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-1' }));

      await expectAsync(
        adapter.uploadOps([createMockSyncOp()], 'client1'),
      ).toBeRejectedWithError(FileSyncTargetChangedError);

      // The critical assertion: no write reached the (now different) target.
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();
    });

    it('lets a normal upload write when the generation is stable', async () => {
      mockProvider.downloadFile.and.throwError(
        new RemoteFileNotFoundAPIError('sync-data.json'),
      );
      mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-1' }));

      await adapter.uploadOps([createMockSyncOp()], 'client1');

      expect(mockProvider.uploadFile).toHaveBeenCalled();
    });

    it('aborts a download before committing its baseline when the target changes mid-download', async () => {
      // The download reads target A; a switch during that read must not let the
      // stale baseline (sync-version/clock/rev) or its seq cursor be committed
      // under the shared provider id — otherwise the next sync skips the new
      // target's ops from a stale cursor (data loss).
      const syncData = createMockSyncData({ syncVersion: 5, vectorClock: { c1: 5 } });
      mockProvider.downloadFile.and.callFake(async () => {
        service.invalidateAllTargets(); // target switch mid-download
        return { dataStr: addPrefix(syncData), rev: 'rev-A' };
      });

      await expectAsync(adapter.downloadOps(0)).toBeRejectedWithError(
        FileSyncTargetChangedError,
      );

      // Baseline was not committed: the seq cursor stayed at zero.
      expect(await adapter.getLastServerSeq()).toBe(0);
    });

    it('guards removeFile as well as uploadFile, and passes reads through', async () => {
      const guarded = service['_withTargetGuard'](
        mockProvider,
        service['_targetGeneration'],
      );

      // Reads always pass through.
      await guarded.downloadFile('any');
      expect(mockProvider.downloadFile).toHaveBeenCalled();

      // A target change after capture makes both writes throw.
      service.invalidateAllTargets();
      await expectAsync(guarded.uploadFile('p', 'd', null, true)).toBeRejectedWithError(
        FileSyncTargetChangedError,
      );
      await expectAsync(guarded.removeFile('p')).toBeRejectedWithError(
        FileSyncTargetChangedError,
      );
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();
      expect(mockProvider.removeFile).not.toHaveBeenCalled();
    });

    it('aborts a snapshot upload without writing when the target changes mid-operation', async () => {
      // uploadSnapshot is the second write entry point (initial/recovery/
      // migration + REPAIR). Loading archive data happens after the operation
      // captures its generation but before the snapshot write, so bump the
      // generation there to simulate a concurrent target switch.
      mockArchiveDbAdapter.loadArchiveYoung.and.callFake(async () => {
        service.invalidateAllTargets();
        return mockArchiveYoung;
      });
      mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-1' }));

      await expectAsync(
        adapter.uploadSnapshot(
          { tasks: [] },
          'client1',
          'initial',
          { client1: 1 },
          2,
          undefined, // isPayloadEncrypted
          'op-1', // opId
        ),
      ).toBeRejectedWithError(FileSyncTargetChangedError);

      expect(mockProvider.uploadFile).not.toHaveBeenCalled();
    });
  });

  describe('uploadOps', () => {
    it('should return empty results when no ops to upload and file exists', async () => {
      // Mock that a sync file already exists
      const syncData = createMockSyncData({ syncVersion: 1 });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );

      const result = await adapter.uploadOps([], 'client1');

      expect(result.results).toEqual([]);
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();
    });

    it('should create sync file with state even when no ops to upload and file does not exist', async () => {
      // Mock that no sync file exists yet
      mockProvider.downloadFile.and.throwError(
        new RemoteFileNotFoundAPIError('sync-data.json'),
      );
      mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-1' }));

      const result = await adapter.uploadOps([], 'client1');

      // Should still create the sync file with current state
      // Uses conditional upload (isForceOverwrite: false) with null rev for new file
      expect(mockProvider.uploadFile).toHaveBeenCalledWith(
        FILE_BASED_SYNC_CONSTANTS.SYNC_FILE,
        jasmine.any(String),
        null,
        false, // Conditional upload - provider handles null rev for new file creation
      );
      expect(result.results).toEqual([]);
    });

    it('should create new sync file when none exists', async () => {
      mockProvider.downloadFile.and.throwError(
        new RemoteFileNotFoundAPIError('sync-data.json'),
      );
      mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-1' }));

      const op = createMockSyncOp();
      const result = await adapter.uploadOps([op], 'client1');

      expect(result.results.length).toBe(1);
      expect(result.results[0].accepted).toBe(true);
      // Uses conditional upload with null rev for new file
      expect(mockProvider.uploadFile).toHaveBeenCalledWith(
        FILE_BASED_SYNC_CONSTANTS.SYNC_FILE,
        jasmine.any(String),
        null,
        false, // Conditional upload - provider handles null rev for new file creation
      );
    });

    it('should download an unseen revision before retrying without piggybacking', async () => {
      mockProvider.id = SyncProviderId.Dropbox;
      adapter = service.createAdapter(mockProvider, mockCfg, mockEncryptKey);
      // First, download to set expected version
      const syncData = createMockSyncData({ syncVersion: 1 });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );
      await adapter.downloadOps(0);
      await adapter.setLastServerSeq(1);

      // Now configure for upload - upload will download again and expect version 1
      mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-2' }));

      const op1 = createMockSyncOp();
      await adapter.uploadOps([op1], 'client1'); // Expected=1, file=1, uploads OK -> expected becomes 2

      // Another client syncs, adding an op and incrementing version to 3 (we expect 2)
      const syncDataV3 = createMockSyncData({
        syncVersion: 3,
        recentOps: [
          {
            id: 'other-op',
            c: 'other-client',
            a: '[Task] Add',
            o: 'CREATE',
            e: 'Task',
            d: 'entity1',
            p: { title: 'Test Task' },
            v: { otherClient: 1 },
            t: Date.now(),
            s: 1,
          },
        ],
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncDataV3), rev: 'rev-3' }),
      );

      // Refuse the stale monolith before even writing its backup.
      mockProvider.uploadFile.calls.reset();
      const op2 = createMockSyncOp({ id: 'op-456' });
      await expectAsync(adapter.uploadOps([op2], 'client1')).toBeRejectedWithError(
        UploadRevToMatchMismatchAPIError,
      );
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();

      // The refused read must not make the rev pre-check skip the next download.
      mockProvider.getFileRev.and.callFake(async (path) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.SYNC_FILE) return { rev: 'rev-3' };
        throw new RemoteFileNotFoundAPIError(path);
      });
      const download = await adapter.downloadOps(2);
      expect(download.ops.map(({ op }) => op.id)).toEqual(['other-op']);
      await adapter.setLastServerSeq(download.latestSeq);
      mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-4' }));
      const result = await adapter.uploadOps([op2], 'client1');

      expect(result.results.length).toBe(1);
      expect(result.results[0].accepted).toBe(true);

      expect(result.newOps).toBeUndefined();
    });

    for (const rev of ['remote-rev', '']) {
      it(`should require applied data or a reliable revision before retrying (${JSON.stringify(rev)})`, async () => {
        mockProvider.id = SyncProviderId.OneDrive;
        adapter = service.createAdapter(mockProvider, mockCfg, mockEncryptKey);
        mockProvider.downloadFile.and.resolveTo({
          dataStr: addPrefix(
            createMockSyncData({
              vectorClock: { remote: 1 },
              recentOps: [
                {
                  id: 'remote-op',
                  c: 'remote',
                  a: '[Task] Add',
                  o: 'CRT',
                  e: 'TASK',
                  d: 'remote-task',
                  p: { task: { id: 'remote-task' } },
                  v: { remote: 1 },
                  t: Date.now(),
                  s: 1,
                },
              ],
            }),
          ),
          rev,
        });
        // OneDrive can omit a read eTag, but a successful upload requires one.
        mockProvider.uploadFile.and.resolveTo({ rev: 'uploaded-rev' });
        const op = createMockSyncOp();

        await expectAsync(adapter.uploadOps([op], 'client1')).toBeRejectedWithError(
          UploadRevToMatchMismatchAPIError,
        );
        expect(mockProvider.uploadFile).not.toHaveBeenCalled();
        const downloaded = await adapter.downloadOps(0);
        // A migration probe downloads too, but its cache has not been applied.
        await expectAsync(adapter.uploadOps([op], 'client1')).toBeRejectedWithError(
          UploadRevToMatchMismatchAPIError,
        );
        expect(mockProvider.uploadFile).not.toHaveBeenCalled();
        await adapter.setLastServerSeq(downloaded.latestSeq);
        service['_syncCycleCache'].clear();

        // OneDrive's missing eTag becomes ''. It cannot prove unchanged content
        // after cache expiry, even when it equals the recorded revision.
        // A normal download supplies the cache for the retry.
        if (!rev) {
          await expectAsync(adapter.uploadOps([op], 'client1')).toBeRejectedWithError(
            UploadRevToMatchMismatchAPIError,
          );
          expect(mockProvider.uploadFile).not.toHaveBeenCalled();
          const next = await adapter.downloadOps(downloaded.latestSeq);
          await adapter.setLastServerSeq(next.latestSeq);
        } else {
          // An unchanged non-empty revision can still use the cheap pre-check.
          mockProvider.getFileRev.and.callFake(async (path) => {
            if (path === FILE_BASED_SYNC_CONSTANTS.SYNC_FILE) return { rev };
            throw new RemoteFileNotFoundAPIError(path);
          });
          mockProvider.downloadFile.calls.reset();
          expect((await adapter.downloadOps(downloaded.latestSeq)).ops).toEqual([]);
          expect(mockProvider.downloadFile).not.toHaveBeenCalled();
        }
        expect((await adapter.uploadOps([op], 'client1')).results[0].accepted).toBe(true);
      });
    }

    it('should merge vector clocks from all ops', async () => {
      mockProvider.downloadFile.and.throwError(
        new RemoteFileNotFoundAPIError('sync-data.json'),
      );

      let uploadedDataStr: string = '';
      mockProvider.uploadFile.and.callFake((_path: string, dataStr: string) => {
        uploadedDataStr = dataStr;
        return Promise.resolve({ rev: 'rev-1' });
      });

      const op1 = createMockSyncOp({
        id: 'op-1',
        vectorClock: { client1: 1, client2: 2 },
      });
      const op2 = createMockSyncOp({
        id: 'op-2',
        vectorClock: { client1: 3, client3: 1 },
      });

      await adapter.uploadOps([op1, op2], 'client1');

      const uploadedData = parseWithPrefix(uploadedDataStr);
      expect(uploadedData.vectorClock).toEqual({ client1: 3, client2: 2, client3: 1 });
    });

    it('should use cached data from downloadOps when uploading (avoids redundant download)', async () => {
      const syncData = createMockSyncData({ syncVersion: 1 });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );
      mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-2' }));

      // First, download to populate cache
      const downloaded = await adapter.downloadOps(0);
      await adapter.setLastServerSeq(downloaded.latestSeq);

      // Reset download spy call count
      mockProvider.downloadFile.calls.reset();

      // Upload should use cached data, not download again
      const op = createMockSyncOp();
      await adapter.uploadOps([op], 'client1');

      // Download should NOT be called again during upload (cache hit)
      expect(mockProvider.downloadFile).not.toHaveBeenCalled();
    });

    it('should use conditional upload with revToMatch from cache', async () => {
      const syncData = createMockSyncData({ syncVersion: 1 });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-123' }),
      );
      mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-124' }));

      // Download to populate cache
      const downloaded = await adapter.downloadOps(0);
      await adapter.setLastServerSeq(downloaded.latestSeq);
      mockProvider.downloadFile.calls.reset();

      // Upload should pass revToMatch parameter
      const op = createMockSyncOp();
      await adapter.uploadOps([op], 'client1');

      // Verify upload was called with revToMatch (cached rev)
      expect(mockProvider.uploadFile).toHaveBeenCalledWith(
        FILE_BASED_SYNC_CONSTANTS.SYNC_FILE,
        jasmine.any(String),
        'rev-123', // revToMatch from cached download
        false,
      );
    });

    it('should throw UploadRevToMatchMismatchAPIError on genuine concurrent upload (rev changed)', async () => {
      const syncData = createMockSyncData({ syncVersion: 1 });
      // Initial download: rev-1
      mockProvider.downloadFile.and.returnValues(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
        // Re-download after mismatch returns rev-2 (another client uploaded for real)
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-2' }),
      );
      // All upload attempts fail with rev mismatch
      mockProvider.uploadFile.and.returnValue(
        Promise.reject(new UploadRevToMatchMismatchAPIError('Rev mismatch')),
      );

      const downloaded = await adapter.downloadOps(0);
      await adapter.setLastServerSeq(downloaded.latestSeq);

      const op = createMockSyncOp();
      // Genuine mismatch: adapter throws so next sync cycle can fix the snapshot
      await expectAsync(adapter.uploadOps([op], 'client1')).toBeRejectedWithError(
        UploadRevToMatchMismatchAPIError,
      );

      // Only one CONDITIONAL attempt on the MAIN sync file (no retry loop), and it
      // must never force-overwrite. A separate .bak backup write is allowed.
      const mainUploads = mockProvider.uploadFile.calls
        .allArgs()
        .filter((args) => args[0] === FILE_BASED_SYNC_CONSTANTS.SYNC_FILE);
      expect(mainUploads.length).toBe(1);
      expect(mainUploads.every((args) => args[3] === false)).toBe(true);
      // Download called twice: initial cache + re-download to check rev
      expect(mockProvider.downloadFile).toHaveBeenCalledTimes(2);
    });

    it('retries CONDITIONALLY (never force) when freshRev equals original revToMatch (SPAP-8)', async () => {
      const syncData = createMockSyncData({ syncVersion: 1 });
      // Every download returns the same rev-1 → server rev inconsistency, NOT a real
      // concurrent upload. The old code force-overwrote here; the new code must retry
      // the conditional upload and NEVER pass isForceOverwrite=true.
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );

      const mainUploadForceFlags: (boolean | undefined)[] = [];
      let mainUploadAttempts = 0;
      mockProvider.uploadFile.and.callFake(
        (path: string, _dataStr: string, _rev: string | null, force?: boolean) => {
          if (path === FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE) {
            // Non-fatal backup write — irrelevant to the force assertion.
            return Promise.resolve({ rev: 'bak-1' });
          }
          mainUploadAttempts++;
          mainUploadForceFlags.push(force);
          if (mainUploadAttempts === 1) {
            // First conditional attempt hits a spurious rev mismatch.
            return Promise.reject(new UploadRevToMatchMismatchAPIError('Rev mismatch'));
          }
          return Promise.resolve({ rev: 'rev-2' });
        },
      );

      // Download to populate cache with rev-1
      const downloaded = await adapter.downloadOps(0);
      await adapter.setLastServerSeq(downloaded.latestSeq);

      const op = createMockSyncOp();
      const result = await adapter.uploadOps([op], 'client1');

      expect(result.results[0].accepted).toBe(true);
      // Two attempts on the main file: initial + one conditional retry.
      expect(mainUploadAttempts).toBe(2);
      // CRUCIAL (SPAP-8): no attempt on the main sync file used force-overwrite.
      expect(mainUploadForceFlags.every((f) => f === false)).toBe(true);
    });

    it('should clear cache after successful upload', async () => {
      const syncData = createMockSyncData({ syncVersion: 1 });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );
      mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-2' }));

      // Download to populate cache
      const downloaded = await adapter.downloadOps(0);
      await adapter.setLastServerSeq(downloaded.latestSeq);

      // Upload (should clear cache)
      const op = createMockSyncOp();
      await adapter.uploadOps([op], 'client1');

      const primaryWrite = mockProvider.uploadFile.calls
        .allArgs()
        .find(([path]) => path === FILE_BASED_SYNC_CONSTANTS.SYNC_FILE)!;
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: primaryWrite[1], rev: 'rev-2' }),
      );
      mockProvider.downloadFile.calls.reset();

      // Another upload should re-download since cache was cleared
      const op2 = createMockSyncOp({ id: 'op-2' });
      await adapter.uploadOps([op2], 'client1');

      // Download should be called because cache was cleared after first upload
      expect(mockProvider.downloadFile).toHaveBeenCalledTimes(1);
    });
  });

  // GHSA-9544-hjjr-fg8h: encryption enabled but key missing (silently dropped
  // credentials). Every upload path must refuse to transmit plaintext — the
  // leak scenario is an absent remote file, where no decrypt error trips first.
  describe('encryption enabled but key missing', () => {
    let encryptedAdapter: OperationSyncCapable;

    beforeEach(() => {
      encryptedAdapter = service.createAdapter(
        mockProvider,
        { isEncrypt: true, isCompress: false },
        undefined,
      );
      // Fresh remote — the advisory's exposure scenario
      mockProvider.downloadFile.and.throwError(
        new RemoteFileNotFoundAPIError('sync-data.json'),
      );
    });

    it('should reject uploadOps and never upload plaintext', async () => {
      const op = createMockSyncOp();

      await expectAsync(
        encryptedAdapter.uploadOps([op], 'client1'),
      ).toBeRejectedWithError(EncryptNoPasswordError);
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();
    });

    it('should reject the no-ops initial file creation and never upload plaintext', async () => {
      await expectAsync(encryptedAdapter.uploadOps([], 'client1')).toBeRejectedWithError(
        EncryptNoPasswordError,
      );
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();
    });

    it('should reject uploadSnapshot and never upload plaintext', async () => {
      await expectAsync(
        encryptedAdapter.uploadSnapshot(
          { tasks: [] },
          'client1',
          'recovery',
          { client1: 1 },
          1,
          true,
          'op-id-1',
        ),
      ).toBeRejectedWithError(EncryptNoPasswordError);
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();
    });

    it('should report enabled + key-missing via the upload-guard hooks', async () => {
      expect(await encryptedAdapter.isEncryptionEnabled!()).toBe(true);
      expect(await encryptedAdapter.isEncryptionKeyMissing!()).toBe(true);
    });
  });

  describe('encryption enabled with a key present', () => {
    it('should report enabled and key NOT missing (no false block)', async () => {
      const keyedAdapter = service.createAdapter(
        mockProvider,
        { isEncrypt: true, isCompress: false },
        'a-key',
      );
      expect(await keyedAdapter.isEncryptionEnabled!()).toBe(true);
      expect(await keyedAdapter.isEncryptionKeyMissing!()).toBe(false);
    });
  });

  describe('encryption disabled (plaintext)', () => {
    it('should report disabled and key not missing', async () => {
      // The default `adapter` (outer beforeEach) is created with isEncrypt=false.
      expect(await adapter.isEncryptionEnabled!()).toBe(false);
      expect(await adapter.isEncryptionKeyMissing!()).toBe(false);
    });

    // A device that has just disabled encryption, with no key left, must stop
    // at an encrypted primary (password prompt) instead of recovering from a
    // plaintext .bak and healing the primary with plaintext.
    it('should refuse an encrypted primary without a key, with no .bak recovery or upload', async () => {
      const encryptedMain =
        getSyncFilePrefix({ isCompress: false, isEncrypt: true, modelVersion: 2 }) +
        'bm90LXZhbGlkLWNpcGhlcnRleHQ=';
      mockProvider.downloadFile.and.callFake((path: string) =>
        Promise.resolve(
          path === FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE
            ? { dataStr: addPrefix(createMockSyncData({ syncVersion: 5 })), rev: 'bak' }
            : { dataStr: encryptedMain, rev: 'enc-rev' },
        ),
      );

      await expectAsync(adapter.downloadOps(0)).toBeRejectedWithError(
        DecryptNoPasswordError,
      );
      const downloaded = mockProvider.downloadFile.calls.allArgs().map((args) => args[0]);
      expect(downloaded).not.toContain(FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE);
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();
    });
  });

  describe('downloadOps', () => {
    it('should return empty when no sync file exists', async () => {
      mockProvider.downloadFile.and.throwError(
        new RemoteFileNotFoundAPIError('sync-data.json'),
      );

      const result = await adapter.downloadOps(0);

      expect(result.ops).toEqual([]);
      expect(result.hasMore).toBe(false);
      expect(result.latestSeq).toBe(0);
    });

    it('should return ops from sync file', async () => {
      const syncData = createMockSyncData({
        syncVersion: 2, // syncVersion matches number of ops added
        recentOps: [
          {
            id: 'op-1',
            c: 'client1',
            a: 'HA', // short code for [Task Shared] addTask
            o: 'ADD',
            e: 'TASK',
            d: 'task-1',
            v: { client1: 1 },
            t: Date.now(),
            s: 1,
            p: { title: 'Task 1' },
          },
          {
            id: 'op-2',
            c: 'client2',
            a: 'HA',
            o: 'ADD',
            e: 'TASK',
            d: 'task-2',
            v: { client2: 1 },
            t: Date.now(),
            s: 1,
            p: { title: 'Task 2' },
          },
        ],
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );

      const result = await adapter.downloadOps(0);

      expect(result.ops.length).toBe(2);
      // latestSeq is now syncVersion, not recentOps.length
      expect(result.latestSeq).toBe(2);
    });

    it('should filter ops by excludeClient', async () => {
      const syncData = createMockSyncData({
        recentOps: [
          {
            id: 'op-1',
            c: 'client1',
            a: 'HA',
            o: 'ADD',
            e: 'TASK',
            d: 'task-1',
            v: { client1: 1 },
            t: Date.now(),
            s: 1,
            p: {},
          },
          {
            id: 'op-2',
            c: 'client2',
            a: 'HA',
            o: 'ADD',
            e: 'TASK',
            d: 'task-2',
            v: { client2: 1 },
            t: Date.now(),
            s: 1,
            p: {},
          },
        ],
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );

      const result = await adapter.downloadOps(0, 'client1');

      expect(result.ops.length).toBe(1);
      expect(result.ops[0].op.clientId).toBe('client2');
    });

    it('should return ALL ops (filtering by appliedOpIds happens in download service)', async () => {
      // NOTE: The file-based adapter no longer filters by processedOpIds.
      // It returns ALL ops from the file, and the download service filters
      // using appliedOpIds (from IndexedDB) as the source of truth.
      // This prevents sync failures when ops are downloaded but not applied.
      const syncData = createMockSyncData({
        recentOps: [
          {
            id: 'op-1',
            c: 'client1',
            a: 'HA',
            o: 'ADD',
            e: 'TASK',
            d: 'task-1',
            v: { client1: 1 },
            t: Date.now(),
            s: 1,
            p: {},
          },
          {
            id: 'op-2',
            c: 'client1',
            a: 'HA',
            o: 'ADD',
            e: 'TASK',
            d: 'task-2',
            v: { client1: 2 },
            t: Date.now(),
            s: 1,
            p: {},
          },
          {
            id: 'op-3',
            c: 'client1',
            a: 'HA',
            o: 'ADD',
            e: 'TASK',
            d: 'task-3',
            v: { client1: 3 },
            t: Date.now(),
            s: 1,
            p: {},
          },
        ],
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );

      // First download returns all 3 ops
      const result1 = await adapter.downloadOps(1);
      expect(result1.ops.length).toBe(3);

      // Subsequent download ALSO returns all 3 ops (no longer filtered by adapter)
      // The download service's appliedOpIds filter determines what's actually new
      const result2 = await adapter.downloadOps(1);
      expect(result2.ops.length).toBe(3);
    });

    // File-based providers have no server-side cursor (they re-download the whole
    // file each call and ignore sinceSeq), so a caller-supplied `limit` below the
    // buffer size must NOT truncate — otherwise the caller loops on hasMore and can
    // never advance past the oldest slice, stranding a behind client short of its
    // newest ops. The buffer is bounded by MAX_RECENT_OPS, so the whole buffer is
    // returned in a single page (hasMore=false).
    it('returns the whole buffer in one page even when limit is below buffer size', async () => {
      const manyOps = Array.from({ length: 10 }, (_, i) => ({
        id: `op-${i}`,
        c: 'client1',
        a: 'HA',
        o: 'ADD',
        e: 'TASK',
        d: `task-${i}`,
        v: { client1: i + 1 },
        t: Date.now(),
        s: 1,
        p: {},
      }));

      const syncData = createMockSyncData({ recentOps: manyOps });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );

      const result = await adapter.downloadOps(0, undefined, 5);

      // All 10 ops returned in one page despite limit=5; no second page needed.
      expect(result.ops.length).toBe(10);
      expect(result.hasMore).toBe(false);
    });

    // Regression: a buffer larger than the real DOWNLOAD_PAGE_SIZE must still
    // deliver the NEWEST ops. Previously the download returned only the oldest
    // `limit` ops and set hasMore=true, so the caller (which advances sinceSeq by
    // the returned index-based serverSeq while this method ignores sinceSeq) kept
    // re-fetching the same oldest slice and never received op-600.
    it('delivers the newest ops when the buffer exceeds the page size (single-file)', async () => {
      const PAGE = 500;
      const total = 600;
      const manyOps = Array.from({ length: total }, (_, i) => ({
        id: `op-${i + 1}`,
        c: 'client1',
        a: 'HA',
        o: 'ADD',
        e: 'TASK',
        d: `task-${i + 1}`,
        v: { client1: i + 1 },
        t: Date.now(),
        s: 1,
        p: {},
      }));
      const syncData = createMockSyncData({ syncVersion: total, recentOps: manyOps });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );

      const result = await adapter.downloadOps(1, 'client2', PAGE);

      expect(result.ops.length).toBe(total);
      expect(result.hasMore).toBe(false);
      expect(result.ops.some((o) => o.op.id === 'op-600')).toBe(true);
    });

    // #10119: the download service compares serverSeq with the persisted cursor
    // (the syncVersion of the last processed file), so it must be the version
    // the op was written at, not its array position. A legacy op without `sv`
    // gets the file's syncVersion, an upper bound that never over-filters.
    it('exposes each op sv as serverSeq, legacy ops get the file syncVersion (#10119)', async () => {
      const compactOp = (id: string, sv?: number): Record<string, unknown> => ({
        id,
        c: 'client1',
        a: 'HA',
        o: 'ADD',
        e: 'TASK',
        d: `task-${id}`,
        v: { client1: 1 },
        t: Date.now(),
        s: 1,
        p: {},
        ...(sv === undefined ? {} : { sv }),
      });
      const syncData = createMockSyncData({
        syncVersion: 12,
        recentOps: [
          compactOp('legacy'),
          compactOp('op-a', 10),
          compactOp('op-b', 10),
          compactOp('op-c', 12),
        ] as never,
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );

      const result = await adapter.downloadOps(11, 'client2');

      expect(result.ops.map((o) => [o.op.id, o.serverSeq])).toEqual([
        ['legacy', 12],
        ['op-a', 10],
        ['op-b', 10],
        ['op-c', 12],
      ]);
    });

    it('should throw SyncDataCorruptedError for wrong file version', async () => {
      const badSyncData = createMockSyncData();
      (badSyncData as any).version = 1; // Wrong version
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(badSyncData), rev: 'rev-1' }),
      );

      await expectAsync(adapter.downloadOps(0)).toBeRejectedWith(
        jasmine.any(SyncDataCorruptedError),
      );
    });
  });

  describe('getLastServerSeq / setLastServerSeq', () => {
    it('should return 0 initially', async () => {
      const seq = await adapter.getLastServerSeq();
      expect(seq).toBe(0);
    });

    it('should persist and retrieve seq', async () => {
      await adapter.setLastServerSeq(42);
      const seq = await adapter.getLastServerSeq();
      expect(seq).toBe(42);
    });
  });

  describe('uploadSnapshot', () => {
    it('should create new sync file from the state captured by the upload boundary', async () => {
      mockProvider.downloadFile.and.throwError(
        new RemoteFileNotFoundAPIError('sync-data.json'),
      );

      let uploadedDataStr: string = '';
      mockProvider.uploadFile.and.callFake((_path: string, dataStr: string) => {
        uploadedDataStr = dataStr;
        return Promise.resolve({ rev: 'rev-1' });
      });

      const passedState = {
        tasks: [{ id: 't1', title: 'Test' }],
        globalConfig: {
          sync: {
            syncProvider: SyncProviderId.WebDAV,
            syncInterval: 300000,
            isManualSyncOnly: true,
            isCompressionEnabled: true,
          },
        },
      };
      const vectorClock = { client1: 5 };

      const result = await adapter.uploadSnapshot(
        passedState,
        'client1',
        'initial',
        vectorClock,
        2,
        undefined, // isPayloadEncrypted
        'test-op-id-1', // opId
      );

      expect(result.accepted).toBe(true);
      expect(
        mockStateSnapshotService.getStateSnapshotForOperationLog,
      ).not.toHaveBeenCalled();
      const uploadedData = parseWithPrefix(uploadedDataStr);
      expect(uploadedData.state).toEqual(
        jasmine.objectContaining({ tasks: passedState.tasks }) as any,
      );
      const uploadedState = uploadedData.state as Record<string, unknown>;
      const globalConfig = uploadedState['globalConfig'] as Record<string, unknown>;
      const sync = globalConfig['sync'] as Record<string, unknown>;
      expect(sync['syncProvider']).toBeNull();
      expect(sync['syncInterval']).toBeUndefined();
      expect(sync['isManualSyncOnly']).toBeUndefined();
      expect(sync['isCompressionEnabled']).toBe(true);
      expect(uploadedData.vectorClock).toEqual(vectorClock);
      expect(uploadedData.schemaVersion).toBe(2);
      expect(uploadedData.syncVersion).toBe(1);
      expect(uploadedData.recentOps).toEqual([]); // Fresh start
    });

    it('writes the SAME snapshot payload to .bak BEFORE the primary (rotation-safe replace)', async () => {
      // A snapshot replaces the remote wholesale, so the pre-snapshot .bak must
      // not survive it: after an E2EE password rotation a stale old-key .bak
      // would be silently "recovered" by a still-old-key client (suppressing its
      // wrong-password prompt) and heal-uploaded back over the new-key primary.
      mockProvider.downloadFile.and.throwError(
        new RemoteFileNotFoundAPIError('sync-data.json'),
      );
      const uploads: { path: string; data: string }[] = [];
      mockProvider.uploadFile.and.callFake(
        async (path: string, data: string, _rev: string | null, force?: boolean) => {
          uploads.push({ path, data });
          expect(force).toBe(true);
          return { rev: `${path}-rev` };
        },
      );

      await adapter.uploadSnapshot(
        {},
        'client1',
        'recovery',
        { client1: 1 },
        1,
        undefined, // isPayloadEncrypted
        'test-op-id-2', // opId
      );

      const paths = uploads.map((u) => u.path);
      const bakIdx = paths.indexOf(FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE);
      const mainIdx = paths.indexOf(FILE_BASED_SYNC_CONSTANTS.SYNC_FILE);
      expect(bakIdx).toBeGreaterThanOrEqual(0);
      expect(mainIdx).toBeGreaterThanOrEqual(0);
      // .bak first, then the primary — a crash in between leaves a valid old
      // primary + already-refreshed .bak (nothing recoverable, nothing stale).
      expect(bakIdx).toBeLessThan(mainIdx);
      // Identical payload: the .bak is the snapshot itself, not the pre-snapshot
      // remote it deliberately replaces.
      expect(uploads[bakIdx].data).toBe(uploads[mainIdx].data);
    });

    it('does not build a same-round ops upload on the pre-snapshot download cache', async () => {
      // One upload round sends full-state ops as a snapshot, then regular ops.
      // The ops upload must start from the snapshot just written, not the
      // download cached before it (stale base + stale If-Match rev).
      const remote = new Map<string, { dataStr: string; rev: string }>();
      remote.set(FILE_BASED_SYNC_CONSTANTS.SYNC_FILE, {
        dataStr: addPrefix(createMockSyncData({ syncVersion: 1 })),
        rev: 'rev-1',
      });
      let revCounter = 1;
      mockProvider.downloadFile.and.callFake(async (path: string) => {
        const file = remote.get(path);
        if (!file) throw new RemoteFileNotFoundAPIError(path);
        return file;
      });
      const conditionalRevs: (string | null)[] = [];
      mockProvider.uploadFile.and.callFake(
        async (path: string, dataStr: string, rev: string | null, force?: boolean) => {
          if (!force && path === FILE_BASED_SYNC_CONSTANTS.SYNC_FILE) {
            conditionalRevs.push(rev);
          }
          const current = remote.get(path);
          if (!force && current && rev !== current.rev) {
            throw new UploadRevToMatchMismatchAPIError(path);
          }
          const next = { dataStr, rev: `rev-${++revCounter}` };
          remote.set(path, next);
          return { rev: next.rev };
        },
      );

      await adapter.downloadOps(0);
      await adapter.setLastServerSeq(1);
      await adapter.uploadSnapshot(
        {},
        'client1',
        'recovery',
        { client1: 2 },
        1,
        undefined, // isPayloadEncrypted
        'snapshot-op',
      );
      const snapshotRev = remote.get(FILE_BASED_SYNC_CONSTANTS.SYNC_FILE)!.rev;

      const result = await adapter.uploadOps(
        [createMockSyncOp({ id: 'after-snapshot', vectorClock: { client1: 3 } })],
        'client1',
      );

      expect(result.results[0].accepted).toBe(true);
      expect(conditionalRevs).toEqual([snapshotRev]);
    });

    describe('uploadSnapshot gap detection', () => {
      it('should not trigger false gap detection after snapshot upload when own client uploaded', async () => {
        // Step 1: Download to set expected sync version
        const initialData = createMockSyncData({
          syncVersion: 1,
          recentOps: [],
          clientId: 'client-a',
        });
        mockProvider.downloadFile.and.returnValue(
          Promise.resolve({ dataStr: addPrefix(initialData), rev: 'rev-1' }),
        );
        await adapter.downloadOps(0);

        // Step 2: Upload snapshot as client-a
        mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-2' }));
        await adapter.uploadSnapshot(
          {},
          'client-a',
          'initial',
          { client_a: 1 },
          1,
          undefined,
          'test-op-snap',
        );

        // Step 3: Download with excludeClient matching own client
        const snapshotData = createMockSyncData({
          syncVersion: 1,
          recentOps: [],
          clientId: 'client-a',
        });
        mockProvider.downloadFile.and.returnValue(
          Promise.resolve({ dataStr: addPrefix(snapshotData), rev: 'rev-2' }),
        );

        const result = await adapter.downloadOps(1, 'client-a');

        // Should NOT detect gap because excludeClient === syncData.clientId
        expect(result.gapDetected).toBe(false);
      });

      it('flags a gap when a dominating-clock reset compacted ops the client had not yet seen', async () => {
        // Review follow-up (SPAP-9): a syncVersion regression whose remote clock is
        // only GREATER_THAN last-seen must NOT be treated as cosmetic. GREATER_THAN
        // proves the writer did more work, not that this client received it.

        // First download: client syncs up to syncVersion 5, last-seen {client1:5}.
        const compactOp = (
          id: string,
          v: number,
        ): FileBasedSyncData['recentOps'][number] => ({
          id,
          c: 'client1',
          a: 'HA',
          o: 'ADD',
          e: 'TASK',
          d: id,
          v: { client1: v },
          t: Date.now(),
          s: 1,
          p: {},
        });
        const first = createMockSyncData({
          syncVersion: 5,
          vectorClock: { client1: 5 },
          recentOps: [compactOp('op-5', 5)],
        });
        mockProvider.downloadFile.and.returnValue(
          Promise.resolve({ dataStr: addPrefix(first), rev: 'rev-1' }),
        );
        await adapter.downloadOps(1);
        await adapter.setLastServerSeq(5);

        // Writer made ops 6..10 (client never saw them), took a snapshot compacting
        // 1..10 into `state` and reset recentOps, then made op 11. The file's clock
        // {client1:11} is GREATER_THAN last-seen {client1:5}, but ops 6..10 survive
        // only inside `state` — they are NOT in recentOps.
        const second = createMockSyncData({
          syncVersion: 2, // reset to 1 by snapshot, +1 for op 11
          vectorClock: { client1: 11 }, // GREATER_THAN {client1:5}
          recentOps: [compactOp('op-11', 11)],
          oldestOpSyncVersion: 2,
          state: { tasks: [] },
        });
        mockProvider.downloadFile.and.returnValue(
          Promise.resolve({ dataStr: addPrefix(second), rev: 'rev-2' }),
        );

        const result = await adapter.downloadOps(5); // client's real cursor is 5
        // The compacted ops 6..10 would be lost without a full seq-0 resync, so the
        // regression must be reported as a gap (was false under the EQUAL||GREATER_THAN
        // suppression).
        expect(result.gapDetected).toBe(true);
      });

      it('does not commit reset metadata when snapshot application is cancelled', async () => {
        const compactOp = (
          id: string,
          clock: Record<string, number>,
          syncVersion: number,
        ): FileBasedSyncData['recentOps'][number] => ({
          id,
          c: 'remote-client',
          a: 'HA',
          o: 'ADD',
          e: 'TASK',
          d: id,
          v: clock,
          t: Date.now(),
          s: 1,
          p: {},
          sv: syncVersion,
        });

        const committed = createMockSyncData({
          syncVersion: 5,
          vectorClock: { original: 5 },
          recentOps: [compactOp('op-5', { original: 5 }, 5)],
        });
        mockProvider.downloadFile.and.returnValue(
          Promise.resolve({ dataStr: addPrefix(committed), rev: 'rev-5' }),
        );
        await adapter.downloadOps(0);
        await adapter.setLastServerSeq(5);

        const cancelledReset = createMockSyncData({
          syncVersion: 1,
          vectorClock: { reset: 1 },
          recentOps: [],
          state: { tasks: [{ id: 'remote-reset' }] },
        });
        mockProvider.downloadFile.and.returnValue(
          Promise.resolve({ dataStr: addPrefix(cancelledReset), rev: 'rev-reset' }),
        );
        expect((await adapter.downloadOps(5, 'local-client')).gapDetected).toBe(true);
        await adapter.downloadOps(0, 'local-client');
        // No setLastServerSeq: the user cancelled applying the remote snapshot.

        const remoteAfterCancel = createMockSyncData({
          syncVersion: 2,
          vectorClock: { reset: 2 },
          recentOps: [compactOp('op-after-reset', { reset: 2 }, 2)],
          state: { tasks: [{ id: 'remote-reset' }] },
        });
        mockProvider.downloadFile.and.returnValue(
          Promise.resolve({ dataStr: addPrefix(remoteAfterCancel), rev: 'rev-reset-2' }),
        );

        const result = await adapter.downloadOps(5, 'local-client');

        expect(result.gapDetected).toBe(true);
      });

      it('flags a gap when a tail op masks a USE_LOCAL replacement (#9170)', async () => {
        // Reproduces #9170: client A syncs up to syncVersion 3. Client B then
        // chooses "Keep local" (USE_LOCAL), which replaces the remote snapshot
        // and resets syncVersion to 1 with an unrelated vector clock. Before A's
        // next download, B uploads two more tail ops, which walk syncVersion
        // back up to exactly the value A already expects (3) and leave
        // recentOps non-empty again. All three syncVersion/recentOps-based
        // heuristics miss this, so A must never apply the tail alone without
        // first rehydrating B's replacement snapshot.
        const compactOp = (
          id: string,
          clock: Record<string, number>,
          syncVersion: number,
        ): FileBasedSyncData['recentOps'][number] => ({
          id,
          c: 'client-b',
          a: 'HA',
          o: 'ADD',
          e: 'TASK',
          d: id,
          v: clock,
          t: Date.now(),
          s: 1,
          p: {},
          sv: syncVersion,
        });

        // Both clients once synced at {clientA: 1, clientB: 1}. A then
        // uploaded two more ops and established its baseline at syncVersion 3.
        const established = createMockSyncData({
          syncVersion: 3,
          vectorClock: { clientA: 3, clientB: 1 },
          clientId: 'client-a',
          recentOps: [],
        });
        mockProvider.downloadFile.and.returnValue(
          Promise.resolve({ dataStr: addPrefix(established), rev: 'rev-1' }),
        );
        await adapter.downloadOps(0, 'client-a');
        await adapter.setLastServerSeq(3);

        // B, still on the shared ancestor plus its own offline edits, replaces
        // the remote with its own state (USE_LOCAL) and then uploads two tail
        // ops, landing syncVersion back at 3. Its clock descends from the
        // shared ancestor but not from A's last two ops, so it is CONCURRENT
        // with A's baseline — a genuine lineage break.
        const replacedWithTail = createMockSyncData({
          syncVersion: 3,
          vectorClock: { clientA: 1, clientB: 4 },
          clientId: 'client-b',
          recentOps: [compactOp('op-b3', { clientA: 1, clientB: 4 }, 3)],
          oldestOpSyncVersion: 3,
          state: { tasks: [{ id: 'task-b' }] },
        });
        mockProvider.downloadFile.and.returnValue(
          Promise.resolve({ dataStr: addPrefix(replacedWithTail), rev: 'rev-2' }),
        );

        const result = await adapter.downloadOps(3, 'client-a');

        // Must be flagged as a gap so the caller re-hydrates the replacement
        // snapshot instead of applying the tail op on top of stale local state.
        expect(result.gapDetected).toBe(true);
      });

      describe('own uploads missing from the remote (#10916)', () => {
        const BASE = { clientA: 1, clientB: 1 };

        // clientA last saw its own upload (counter 3) in a file based on BASE.
        const establish = async (): Promise<void> => {
          const established = createMockSyncData({
            syncVersion: 3,
            vectorClock: { clientA: 3, clientB: 1 },
            snapshotBaseClock: BASE,
            clientId: 'clientA',
            recentOps: [],
            state: { tasks: [{ id: 'task-a' }] },
          });
          mockProvider.downloadFile.and.returnValue(
            Promise.resolve({ dataStr: addPrefix(established), rev: 'rev-1' }),
          );
          await adapter.downloadOps(0, 'clientA');
          await adapter.setLastServerSeq(3);
        };

        const downloadFromZero = async (
          remote: FileBasedSyncData,
        ): Promise<{ gapDetected?: boolean; ownUploadsMissing?: boolean }> => {
          mockProvider.downloadFile.and.returnValue(
            Promise.resolve({ dataStr: addPrefix(remote), rev: 'rev-2' }),
          );
          expect((await adapter.downloadOps(3, 'clientA')).gapDetected).toBe(true);
          return adapter.downloadOps(0, 'clientA');
        };

        it('flags a stale-base write that dropped them', async () => {
          await establish();
          const result = await downloadFromZero(
            createMockSyncData({
              syncVersion: 3,
              vectorClock: { clientA: 1, clientB: 2 },
              snapshotBaseClock: BASE,
              clientId: 'clientB',
              recentOps: [],
              state: { tasks: [{ id: 'task-b' }] },
            }),
          );
          expect(result.ownUploadsMissing).toBe(true);
        });

        it('does not flag a full-state replacement with a new base', async () => {
          await establish();
          const result = await downloadFromZero(
            createMockSyncData({
              syncVersion: 1,
              vectorClock: { clientB: 9 },
              snapshotBaseClock: { clientB: 9 },
              clientId: 'clientB',
              recentOps: [],
              state: { tasks: [{ id: 'task-b' }] },
            }),
          );
          expect(result.ownUploadsMissing).toBe(false);
        });
      });

      it('records a clock on the first commit after upgrading from state without lastSeenClocks (#9170)', async () => {
        // State persisted by a pre-#9170 client: cursor and expected version, but
        // no last-seen clock (it was kept in memory only).
        localStorage.setItem(
          FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'state',
          JSON.stringify({
            syncVersions: { [SyncProviderId.WebDAV]: 3 },
            seqCounters: { [SyncProviderId.WebDAV]: 3 },
          }),
        );
        TestBed.resetTestingModule();
        TestBed.configureTestingModule({
          providers: [
            FileBasedSyncAdapterService,
            { provide: ArchiveDbAdapter, useValue: mockArchiveDbAdapter },
            { provide: StateSnapshotService, useValue: mockStateSnapshotService },
            { provide: SnackService, useValue: mockSnackService },
            {
              provide: GlobalConfigService,
              useValue: { sync: () => ({ isUseSplitSyncFiles: false }) },
            },
          ],
        });
        const upgraded = TestBed.inject(FileBasedSyncAdapterService).createAdapter(
          mockProvider,
          mockCfg,
          mockEncryptKey,
        );

        // A new-version client wrote the snapshot at {clientA:3, clientB:1}, which
        // this client already holds, then appended one ordinary tail op. Without a
        // recorded clock the snapshot base cannot be judged, so it is not a gap
        // (#10258); the first commit records the clock the later checks rely on.
        const tailOp = (sv: number): FileBasedSyncData['recentOps'][number] => ({
          id: `op-b${sv}`,
          c: 'client-b',
          a: 'HA',
          o: 'ADD',
          e: 'TASK',
          d: `task-b${sv}`,
          v: { clientA: 3, clientB: sv - 2 },
          t: Date.now(),
          s: 1,
          p: {},
          sv,
        });
        const remote = createMockSyncData({
          syncVersion: 4,
          vectorClock: { clientA: 3, clientB: 2 },
          snapshotBaseClock: { clientA: 3, clientB: 1 },
          clientId: 'client-b',
          recentOps: [tailOp(4)],
          oldestOpSyncVersion: 4,
        });
        mockProvider.downloadFile.and.returnValue(
          Promise.resolve({ dataStr: addPrefix(remote), rev: 'rev-4' }),
        );

        const first = await upgraded.downloadOps(3, 'client-a');
        expect(first.gapDetected).toBe(false);
        expect(first.ops.map((o) => o.op.id)).toEqual(['op-b4']);
        await upgraded.setLastServerSeq(4);

        expect((await upgraded.downloadOps(4, 'client-a')).gapDetected).toBe(false);

        // Later appends keep the base clock, which the committed clock now covers.
        const appended = createMockSyncData({
          ...remote,
          syncVersion: 5,
          vectorClock: { clientA: 3, clientB: 3 },
          recentOps: [tailOp(4), tailOp(5)],
        });
        mockProvider.downloadFile.and.returnValue(
          Promise.resolve({ dataStr: addPrefix(appended), rev: 'rev-5' }),
        );
        expect((await upgraded.downloadOps(4, 'client-a')).gapDetected).toBe(false);
        await upgraded.setLastServerSeq(5);
        expect(
          JSON.parse(
            localStorage.getItem(
              FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'state',
            ) as string,
          ).lastSeenClocks[SyncProviderId.WebDAV],
        ).toEqual({ clientA: 3, clientB: 3 });
      });
    });

    it('should set seq counter to syncVersion after snapshot upload', async () => {
      mockProvider.downloadFile.and.throwError(
        new RemoteFileNotFoundAPIError('sync-data.json'),
      );
      mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-1' }));

      // First set a seq value
      await adapter.setLastServerSeq(100);

      // Upload snapshot (syncVersion becomes 1)
      await adapter.uploadSnapshot(
        {},
        'client1',
        'initial',
        { client1: 1 },
        1,
        undefined, // isPayloadEncrypted
        'test-op-id-3', // opId
      );

      // Seq should match syncVersion (1), not reset to 0
      // This prevents repeated conflict dialogs after USE_LOCAL resolution
      const seq = await adapter.getLastServerSeq();
      expect(seq).toBe(1);
    });
  });

  describe('uploadSnapshot REPAIR concurrency guard (#9023)', () => {
    // An automatic REPAIR recovery snapshot must never blindly overwrite a remote
    // that advanced since this client last synced: if another device uploaded ops
    // this client never merged, the snapshot yields (REPAIR_STALE) so the shared
    // rebase path pulls those ops in first. Mirrors the SuperSync
    // repairBaseServerSeq guard, but keyed on the remote REV — a vector clock can
    // compare CONCURRENT under pruning and wedge the repair forever.

    // Seeds `_lastSeenRevs` = `rev` exactly as a real sync cycle does: download
    // the file (stages the rev) then setLastServerSeq (promotes it after apply).
    const seedBaseRev = async (rev: string): Promise<void> => {
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({
          dataStr: addPrefix(createMockSyncData({ syncVersion: 2, recentOps: [] })),
          rev,
        }),
      );
      await adapter.downloadOps(0);
      await adapter.setLastServerSeq(2);
      mockProvider.downloadFile.calls.reset();
    };

    // `base` is the server seq the REPAIR was built at (null: none); seedBaseRev
    // commits 2.
    const uploadRepair = (
      base: number | null = 2,
    ): Promise<{
      accepted: boolean;
      errorCode?: string;
      serverSeq?: number;
    }> =>
      adapter.uploadSnapshot(
        { tasks: [] },
        'client1',
        'recovery',
        { client1: 2 },
        1,
        undefined, // isPayloadEncrypted
        'repair-op-id',
        false, // isCleanSlate
        'REPAIR', // snapshotOpType — triggers the guard
        undefined, // syncImportReason
        base ?? undefined,
      );

    // Records every write (path, rev-to-match, force) in call order.
    const captureWrites = (): { path: string; rev: string | null; force?: boolean }[] => {
      const writes: { path: string; rev: string | null; force?: boolean }[] = [];
      mockProvider.uploadFile.and.callFake(
        async (path: string, _data: string, rev: string | null, force?: boolean) => {
          writes.push({ path, rev, force });
          return { rev: 'new-rev' };
        },
      );
      return writes;
    };
    const primaryOf = (
      writes: { path: string; rev: string | null; force?: boolean }[],
    ): { path: string; rev: string | null; force?: boolean }[] =>
      writes.filter((w) => w.path === FILE_BASED_SYNC_CONSTANTS.SYNC_FILE);

    it('writes CONDITIONALLY on the base rev — primary before .bak — when the remote is unchanged', async () => {
      await seedBaseRev('rev-1');
      const writes = captureWrites();
      const result = await uploadRepair();

      expect(result.accepted).toBe(true);
      const primary = primaryOf(writes);
      expect(primary.length).toBe(1);
      // Conditional on the rev we last synced, NOT a force overwrite.
      expect(primary[0].rev).toBe('rev-1');
      expect(primary[0].force).toBe(false);
      // .bak is refreshed only AFTER the primary conditional write wins.
      const order = writes.map((w) => w.path);
      expect(order.indexOf(FILE_BASED_SYNC_CONSTANTS.SYNC_FILE)).toBeLessThan(
        order.indexOf(FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE),
      );
    });

    it('stays conditional on the base rev after refusing to append to an unseen replacement (#9170)', async () => {
      await seedBaseRev('rev-1');
      // Another client replaced the remote after this client's last sync.
      (
        service as unknown as { _syncCycleCache: Map<string, unknown> }
      )._syncCycleCache.clear();
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({
          dataStr: addPrefix(
            createMockSyncData({
              syncVersion: 1,
              vectorClock: { client2: 5 },
              snapshotBaseClock: { client2: 5 },
              clientId: 'client2',
            }),
          ),
          rev: 'rev-2',
        }),
      );
      await expectAsync(
        adapter.uploadOps([createMockSyncOp()], 'client1'),
      ).toBeRejectedWithError(UploadRevToMatchMismatchAPIError);
      // Refused before anything is written: no .bak, no primary.
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();

      const writes = captureWrites();
      await uploadRepair();

      // A null base would let providers that resolve it to the current rev
      // (Dropbox) overwrite the replacement unconditionally.
      expect(primaryOf(writes)[0].rev).toBe('rev-1');
    });

    it('rejects as REPAIR_STALE — leaving .bak untouched — when the conditional write loses to a concurrent upload', async () => {
      await seedBaseRev('rev-1');
      const writes: { path: string }[] = [];
      mockProvider.uploadFile.and.callFake(
        async (path: string, _data: string, _rev: string | null, force?: boolean) => {
          // The remote advanced past 'rev-1' → provider rejects the conditional
          // primary write.
          if (path === FILE_BASED_SYNC_CONSTANTS.SYNC_FILE && force === false) {
            throw new UploadRevToMatchMismatchAPIError('rev changed');
          }
          writes.push({ path });
          return { rev: 'x' };
        },
      );

      const result = await uploadRepair();
      expect(result.accepted).toBe(false);
      expect(result.errorCode).toBe('REPAIR_STALE');
      // The concurrent writer's data survives, AND the stale repair never reaches
      // .bak (where a later corrupt-primary recovery could resurrect it).
      expect(writes.some((w) => w.path === FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE)).toBe(
        false,
      );
    });

    it('writes with a null rev-to-match ("expect absent") when this client has no last-seen rev', async () => {
      // No seedBaseRev → _lastSeenRevs is empty, and no syncVersion is committed.
      const writes = captureWrites();
      const result = await uploadRepair(0);
      expect(result.accepted).toBe(true);
      expect(primaryOf(writes)[0].rev).toBeNull();
      expect(primaryOf(writes)[0].force).toBe(false);
    });

    it('does NOT guard BACKUP_IMPORT — an explicit restore still force-overwrites', async () => {
      await seedBaseRev('rev-1');
      const writes = captureWrites();
      const result = await adapter.uploadSnapshot(
        { tasks: [] },
        'client1',
        'recovery',
        { client1: 2 },
        1,
        undefined,
        'backup-op-id',
        false,
        'BACKUP_IMPORT',
      );
      expect(result.accepted).toBe(true);
      // Forced overwrite (not conditional) — the guard is REPAIR-only.
      expect(primaryOf(writes)[0].force).toBe(true);
    });

    it('split format: rejects as REPAIR_STALE when the remote ops-file rev advanced past our base', async () => {
      await seedBaseRev('rev-1'); // seed via the single-file path, then switch
      splitSyncEnabled = true;
      mockProvider.getFileRev.and.callFake(async (path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.OPS_FILE) return { rev: 'rev-2' };
        throw new RemoteFileNotFoundAPIError('not found');
      });
      const result = await uploadRepair();
      expect(result.accepted).toBe(false);
      expect(result.errorCode).toBe('REPAIR_STALE');
      // Gated before any write — the concurrent ops survive.
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();
    });

    describe('a REPAIR built before the last applied download (#11483)', () => {
      // A REPAIR stays pending when its upload fails. A later download then
      // applies a peer's op and promotes `_lastSeenRevs`, so the rev guard above
      // would let the old payload (built without that op) replace the remote.
      const seedLaterDownload = async (): Promise<void> => {
        await seedBaseRev('rev-1'); // the REPAIR is built here, at syncVersion 2
        (
          service as unknown as { _syncCycleCache: Map<string, unknown> }
        )._syncCycleCache.clear();
        mockProvider.downloadFile.and.returnValue(
          Promise.resolve({
            dataStr: addPrefix(createMockSyncData({ syncVersion: 3, recentOps: [] })),
            rev: 'rev-2',
          }),
        );
        await adapter.downloadOps(2);
        await adapter.setLastServerSeq(3);
        mockProvider.downloadFile.calls.reset();
      };

      it('answers REPAIR_STALE without any write, though the rev matches', async () => {
        await seedLaterDownload();
        const writes = captureWrites();

        const result = await uploadRepair(2);

        expect(result.accepted).toBe(false);
        expect(result.errorCode).toBe('REPAIR_STALE');
        expect(writes).toEqual([]);
      });

      it('split format: answers REPAIR_STALE before reading or writing', async () => {
        await seedLaterDownload();
        splitSyncEnabled = true;
        mockProvider.getFileRev.and.returnValue(Promise.resolve({ rev: 'rev-2' }));

        const result = await uploadRepair(2);

        expect(result.errorCode).toBe('REPAIR_STALE');
        expect(mockProvider.uploadFile).not.toHaveBeenCalled();
      });

      it('writes the REPAIR rebuilt at the committed syncVersion', async () => {
        await seedLaterDownload();
        const writes = captureWrites();

        const result = await uploadRepair(3);

        expect(result.accepted).toBe(true);
        expect(primaryOf(writes)[0].rev).toBe('rev-2');
      });

      it('writes a REPAIR built at the committed cursor even when it differs from the syncVersion', async () => {
        // The rebase path and the rejected-full-state reseed stamp the REPAIR
        // with getLastServerSeq(). A cursor committed without a staged download
        // (e.g. a legacy read-only or missing-file download) leaves the expected
        // syncVersion behind; comparing against that would re-stale every rebase.
        await seedBaseRev('rev-1');
        await adapter.setLastServerSeq(7);
        const writes = captureWrites();

        const result = await uploadRepair(await adapter.getLastServerSeq());

        expect(result.accepted).toBe(true);
        expect(primaryOf(writes)[0].rev).toBe('rev-1');
      });

      it('answers REPAIR_STALE for a REPAIR without a base, which cannot prove it is current', async () => {
        await seedBaseRev('rev-1');
        const writes = captureWrites();

        const result = await uploadRepair(null);

        expect(result.errorCode).toBe('REPAIR_STALE');
        expect(writes).toEqual([]);
      });
    });
  });

  describe('deleteAllData', () => {
    it('should delete sync file and backup', async () => {
      mockProvider.removeFile.and.returnValue(Promise.resolve());

      const result = await adapter.deleteAllData();

      expect(result.success).toBe(true);
      expect(mockProvider.removeFile).toHaveBeenCalledWith(
        FILE_BASED_SYNC_CONSTANTS.SYNC_FILE,
      );
      expect(mockProvider.removeFile).toHaveBeenCalledWith(
        FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE,
      );
      expect(mockProvider.removeFile).toHaveBeenCalledWith(
        FILE_BASED_SYNC_CONSTANTS.MIGRATION_LOCK_FILE,
      );
    });

    it('should succeed even if files do not exist', async () => {
      mockProvider.removeFile.and.rejectWith(
        new RemoteFileNotFoundAPIError('File not found'),
      );

      const result = await adapter.deleteAllData();

      expect(result.success).toBe(true);
    });

    it('should return failure when main sync file deletion fails with real error', async () => {
      mockProvider.removeFile.and.rejectWith(new Error('Permission denied'));

      const result = await adapter.deleteAllData();

      expect(result.success).toBe(false);
    });

    it('should reset local state after delete', async () => {
      mockProvider.removeFile.and.returnValue(Promise.resolve());

      // Set some state first
      await adapter.setLastServerSeq(50);

      await adapter.deleteAllData();

      const seq = await adapter.getLastServerSeq();
      expect(seq).toBe(0);
    });

    it('should allow fresh sync after deleteAllData', async () => {
      // Step 1: Do an initial sync cycle
      const syncData = createMockSyncData({ syncVersion: 1, recentOps: [] });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );
      await adapter.downloadOps(0);
      await adapter.setLastServerSeq(1);

      // Step 2: Delete all data
      mockProvider.removeFile.and.returnValue(Promise.resolve());
      await adapter.deleteAllData();

      // Step 3: Upload new ops from scratch
      mockProvider.downloadFile.and.throwError(
        new RemoteFileNotFoundAPIError('sync-data.json'),
      );
      mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-new' }));

      const op = createMockSyncOp({ id: 'fresh-op-1' });
      const uploadResult = await adapter.uploadOps([op], 'client1');
      expect(uploadResult.results[0].accepted).toBe(true);

      // Step 4: Download the freshly uploaded data
      const freshData = createMockSyncData({
        syncVersion: 1,
        recentOps: [
          {
            id: 'fresh-op-1',
            c: 'client1',
            a: 'HA',
            o: 'ADD',
            e: 'TASK',
            d: 'task-1',
            v: { client1: 1 },
            t: Date.now(),
            s: 1,
            p: { title: 'Test Task' },
          },
        ],
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(freshData), rev: 'rev-new' }),
      );

      const downloadResult = await adapter.downloadOps(0);
      expect(downloadResult.ops.length).toBe(1);
      expect(downloadResult.latestSeq).toBe(1);
    });
  });

  describe('invalidateAllTargets', () => {
    it('clears target-scoped state so the next sync full-reads the current target', async () => {
      // Establish per-target state the way a normal sync cycle would.
      await adapter.setLastServerSeq(50);
      expect(await adapter.getLastServerSeq()).toBe(50);

      // A real target move (provider switch, account switch behind the same
      // provider id, or a folder/URL change) must invalidate the
      // provider-id-keyed state, or it is reused against the new target and can
      // read/write one target's data against another.
      service.invalidateAllTargets();

      // NOTE: resetting the cursor to 0 is correct ONLY for a real target move.
      // On a save that left the target put, a 0 cursor makes the next download
      // return a snapshotState (isForceFromZero), which for a client holding
      // unsynced ops dead-ends in a binary conflict dialog — see the
      // latestSeq/snapshotState suite below. Hence invalidateAllTargets() rides
      // providerTargetChanged$, never providerConfigChanged$; that wiring is
      // covered in wrapped-provider.service.spec.ts.
      expect(await adapter.getLastServerSeq()).toBe(0);
    });

    it('advances the target generation on each invalidation', () => {
      const before = service['_targetGeneration'];
      service.invalidateAllTargets();
      service.invalidateAllTargets();
      expect(service['_targetGeneration']).toBe(before + 2);
    });
  });

  describe('latestSeq and snapshotState behavior', () => {
    it('should return latestSeq based on syncVersion (not recentOps.length) to prevent repeated fresh downloads', async () => {
      // This test ensures that after a snapshot upload (where recentOps is empty),
      // subsequent syncs don't treat the client as "fresh" by returning latestSeq=0.
      // If latestSeq=0, then setLastServerSeq(0) is called, and the next sync
      // has sinceSeq=0, which triggers snapshotState on every sync - causing
      // conflict dialogs on every change.

      // Simulate state after snapshot upload: recentOps is empty, but syncVersion is 1
      const syncData = createMockSyncData({
        syncVersion: 1,
        recentOps: [], // Empty after snapshot
        state: { tasks: [] },
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );

      const result = await adapter.downloadOps(0);

      // latestSeq should be syncVersion (1), NOT recentOps.length (0)
      // This ensures setLastServerSeq(1) is called, preventing repeated fresh downloads
      expect(result.latestSeq).toBe(1);
    });

    it('should only return snapshotState on first download (sinceSeq=0)', async () => {
      const syncData = createMockSyncData({
        syncVersion: 1,
        recentOps: [],
        state: { tasks: [{ id: 't1' }] },
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );

      // First download (sinceSeq=0) should include snapshotState
      const result1 = await adapter.downloadOps(0);
      expect(result1.snapshotState).toBeDefined();

      // Subsequent download (sinceSeq=1) should NOT include snapshotState
      const result2 = await adapter.downloadOps(1);
      expect(result2.snapshotState).toBeUndefined();
    });

    it('should return latestSeq matching syncVersion even with multiple ops', async () => {
      const syncData = createMockSyncData({
        syncVersion: 5, // Higher syncVersion
        recentOps: [
          {
            id: 'op-1',
            c: 'client1',
            a: 'HA',
            o: 'ADD',
            e: 'TASK',
            d: 'task-1',
            v: { client1: 1 },
            t: Date.now(),
            s: 1,
            p: {},
          },
          {
            id: 'op-2',
            c: 'client1',
            a: 'HA',
            o: 'ADD',
            e: 'TASK',
            d: 'task-2',
            v: { client1: 2 },
            t: Date.now(),
            s: 1,
            p: {},
          },
        ],
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );

      const result = await adapter.downloadOps(0);

      // latestSeq should be syncVersion (5), not recentOps.length (2)
      expect(result.latestSeq).toBe(5);
    });
  });

  describe('archive handling', () => {
    for (const state of [undefined, { tasks: [] }]) {
      it(`does not inherit proof from a remote envelope for ${state ? 'raw' : 'uncaptured'} upload`, async () => {
        const existing = createMockSyncData({ taskArchiveSnapshotVersion: 1 });
        mockProvider.downloadFile.and.resolveTo({
          dataStr: addPrefix(existing),
          rev: 'old-rev',
        });
        await adapter.downloadOps(0);
        await adapter.setLastServerSeq(1);
        mockProvider.uploadFile.and.callFake(async () => ({ rev: 'new-rev' }));

        await adapter.uploadOps([createMockSyncOp()], 'client1', 1, state);

        const primary = mockProvider.uploadFile.calls
          .allArgs()
          .find(([path]) => path === 'sync-data.json');
        expect(primary).toBeDefined();
        expect(
          Object.hasOwn(parseWithPrefix(primary![1]), 'taskArchiveSnapshotVersion'),
        ).toBeFalse();
      });
    }

    it('does not grant proof to a normalized capture or a force-uploaded full state', async () => {
      mockProvider.downloadFile.and.rejectWith(
        new RemoteFileNotFoundAPIError('empty folder'),
      );
      mockProvider.uploadFile.and.callFake(async () => ({ rev: 'r1' }));
      const snapshot = {
        ...mockStateSnapshotService.getStateSnapshotForOperationLog(),
        archiveYoung: mockArchiveYoung,
        archiveOld: mockArchiveOld,
      };
      await adapter.uploadOps(
        [createMockSyncOp()],
        'client1',
        0,
        captureFileState(snapshot, false),
      );
      let primary = mockProvider.uploadFile.calls
        .allArgs()
        .find(([path]) => path === 'sync-data.json');
      expect(
        Object.hasOwn(parseWithPrefix(primary![1]), 'taskArchiveSnapshotVersion'),
      ).toBeFalse();

      mockProvider.uploadFile.calls.reset();
      await adapter.uploadSnapshot(
        snapshot,
        'client1',
        'recovery',
        { client1: 1 },
        1,
        undefined,
        'full-op',
      );
      primary = mockProvider.uploadFile.calls
        .allArgs()
        .find(([path]) => path === 'sync-data.json');
      expect(
        Object.hasOwn(parseWithPrefix(primary![1]), 'taskArchiveSnapshotVersion'),
      ).toBeFalse();
    });

    for (const split of [false, true]) {
      it(`keeps captured archives after restore before ${split ? 'split' : 'v2'} upload`, async () => {
        splitSyncEnabled = split;
        mockProvider.downloadFile.and.rejectWith(
          new RemoteFileNotFoundAPIError('empty folder'),
        );
        const captured = captureFileState(
          {
            ...mockStateSnapshotService.getStateSnapshotForOperationLog(),
            archiveYoung: mockArchiveYoung,
            archiveOld: mockArchiveOld,
          },
          true,
        );
        // The live archive no longer contains the restored owner. Upload must
        // still use the archive matching the captured active-state cutoff.
        mockArchiveDbAdapter.loadArchiveYoung.and.resolveTo(undefined);
        mockArchiveDbAdapter.loadArchiveOld.and.resolveTo(undefined);
        mockProvider.uploadFile.and.callFake(async () => ({ rev: 'new-rev' }));

        await adapter.uploadOps([createMockSyncOp()], 'client1', 0, captured);

        const payloads = mockProvider.uploadFile.calls
          .allArgs()
          .map((args) => parseWithPrefix(args[1]));
        const uploaded = payloads.find((data) => data.archiveYoung !== undefined);
        expect(uploaded).toBeDefined();
        expect(uploaded!.archiveYoung).toEqual(mockArchiveYoung);
        expect(uploaded!.archiveOld).toEqual(mockArchiveOld);
        expect(uploaded!.taskArchiveSnapshotVersion).toBe(split ? undefined : 1);
        expect(uploaded!.state).toEqual(jasmine.objectContaining({ tasks: [] }));
        expect(uploaded!.state).not.toEqual(
          jasmine.objectContaining({ kind: 'capturedFileState' }),
        );
        expect(mockArchiveDbAdapter.loadArchiveYoung).not.toHaveBeenCalled();
        expect(mockArchiveDbAdapter.loadArchiveOld).not.toHaveBeenCalled();
      });
    }
    describe('uploadOps', () => {
      it('should include archiveYoung and archiveOld in upload', async () => {
        mockProvider.downloadFile.and.throwError(
          new RemoteFileNotFoundAPIError('sync-data.json'),
        );

        let uploadedDataStr: string = '';
        mockProvider.uploadFile.and.callFake((_path: string, dataStr: string) => {
          uploadedDataStr = dataStr;
          return Promise.resolve({ rev: 'rev-1' });
        });

        const op = createMockSyncOp();
        await adapter.uploadOps([op], 'client1');

        const uploadedData = parseWithPrefix(uploadedDataStr);
        expect(uploadedData.archiveYoung).toEqual(mockArchiveYoung);
        expect(uploadedData.archiveOld).toEqual(mockArchiveOld);
        expect(uploadedData.taskArchiveSnapshotVersion).toBeUndefined();
        expect(mockArchiveDbAdapter.loadArchiveYoung).toHaveBeenCalled();
        expect(mockArchiveDbAdapter.loadArchiveOld).toHaveBeenCalled();
      });

      it('should handle undefined archive gracefully', async () => {
        mockArchiveDbAdapter.loadArchiveYoung.and.returnValue(Promise.resolve(undefined));
        mockArchiveDbAdapter.loadArchiveOld.and.returnValue(Promise.resolve(undefined));

        mockProvider.downloadFile.and.throwError(
          new RemoteFileNotFoundAPIError('sync-data.json'),
        );

        let uploadedDataStr: string = '';
        mockProvider.uploadFile.and.callFake((_path: string, dataStr: string) => {
          uploadedDataStr = dataStr;
          return Promise.resolve({ rev: 'rev-1' });
        });

        const op = createMockSyncOp();
        await adapter.uploadOps([op], 'client1');

        const uploadedData = parseWithPrefix(uploadedDataStr);
        expect(uploadedData.archiveYoung).toBeUndefined();
        expect(uploadedData.archiveOld).toBeUndefined();
        const uploadedState = uploadedData.state as Record<string, unknown>;
        const globalConfig = uploadedState['globalConfig'] as Record<string, unknown>;
        const sync = globalConfig['sync'] as Record<string, unknown>;
        expect(sync['syncProvider']).toBeNull();
        expect(sync['syncInterval']).toBeUndefined();
        expect(sync['isManualSyncOnly']).toBeUndefined();
      });
    });

    describe('uploadSnapshot', () => {
      it('should include archive data in snapshot', async () => {
        mockProvider.downloadFile.and.throwError(
          new RemoteFileNotFoundAPIError('sync-data.json'),
        );

        let uploadedDataStr: string = '';
        mockProvider.uploadFile.and.callFake((_path: string, dataStr: string) => {
          uploadedDataStr = dataStr;
          return Promise.resolve({ rev: 'rev-1' });
        });

        await adapter.uploadSnapshot(
          {},
          'client1',
          'initial',
          { client1: 1 },
          1,
          undefined, // isPayloadEncrypted
          'test-op-id-4', // opId
        );

        const uploadedData = parseWithPrefix(uploadedDataStr);
        expect(uploadedData.archiveYoung).toEqual(mockArchiveYoung);
        expect(uploadedData.archiveOld).toEqual(mockArchiveOld);
        expect(uploadedData.taskArchiveSnapshotVersion).toBeUndefined();
      });
    });

    describe('downloadOps', () => {
      // NOTE: Archives are NOT written to IndexedDB during downloadOps anymore.
      // They are included in snapshotState and written during hydrateFromRemoteSync.
      // This prevents corrupting local archives if user chooses "Keep local" in conflict dialog.

      it('should NOT write archive to IndexedDB on first download - archives go in snapshotState', async () => {
        const syncData = createMockSyncData({
          archiveYoung: mockArchiveYoung,
          archiveOld: mockArchiveOld,
          state: { tasks: [] },
        });
        mockProvider.downloadFile.and.returnValue(
          Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
        );

        const result = await adapter.downloadOps(0);

        // Archives should NOT be written during downloadOps
        expect(mockArchiveDbAdapter.saveArchiveYoung).not.toHaveBeenCalled();
        expect(mockArchiveDbAdapter.saveArchiveOld).not.toHaveBeenCalled();

        // Archives should be included in snapshotState instead
        expect(result.snapshotState).toBeDefined();
        expect((result.snapshotState as any).archiveYoung).toEqual(mockArchiveYoung);
        expect((result.snapshotState as any).archiveOld).toEqual(mockArchiveOld);
      });

      it('should NOT write archive on subsequent downloads (sinceSeq > 0)', async () => {
        const syncData = createMockSyncData({
          archiveYoung: mockArchiveYoung,
          archiveOld: mockArchiveOld,
        });
        mockProvider.downloadFile.and.returnValue(
          Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
        );

        await adapter.downloadOps(1); // Not first download

        expect(mockArchiveDbAdapter.saveArchiveYoung).not.toHaveBeenCalled();
        expect(mockArchiveDbAdapter.saveArchiveOld).not.toHaveBeenCalled();
      });

      it('should handle missing archive gracefully (backward compatibility)', async () => {
        // Old sync file without archive fields
        const syncData = createMockSyncData({ state: { tasks: [] } });
        delete (syncData as any).archiveYoung;
        delete (syncData as any).archiveOld;

        mockProvider.downloadFile.and.returnValue(
          Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
        );

        const result = await adapter.downloadOps(0);

        // Should not attempt to save undefined archive
        expect(mockArchiveDbAdapter.saveArchiveYoung).not.toHaveBeenCalled();
        expect(mockArchiveDbAdapter.saveArchiveOld).not.toHaveBeenCalled();

        // snapshotState should still be returned but without archives
        expect(result.snapshotState).toBeDefined();
        expect((result.snapshotState as any).archiveYoung).toBeUndefined();
        expect((result.snapshotState as any).archiveOld).toBeUndefined();
      });

      it('should include partial archive (only archiveYoung) in snapshotState', async () => {
        const syncData = createMockSyncData({
          archiveYoung: mockArchiveYoung,
          state: { tasks: [] },
        });
        mockProvider.downloadFile.and.returnValue(
          Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
        );

        const result = await adapter.downloadOps(0);

        // Archives should NOT be written during downloadOps
        expect(mockArchiveDbAdapter.saveArchiveYoung).not.toHaveBeenCalled();
        expect(mockArchiveDbAdapter.saveArchiveOld).not.toHaveBeenCalled();

        // Only archiveYoung should be in snapshotState
        expect(result.snapshotState).toBeDefined();
        expect((result.snapshotState as any).archiveYoung).toEqual(mockArchiveYoung);
        expect((result.snapshotState as any).archiveOld).toBeUndefined();
      });
    });
  });

  describe('conflict prevention after snapshot upload', () => {
    it('should not return snapshotState on download after snapshot upload', async () => {
      // Setup: Simulate that a snapshot was just uploaded
      // The sync file has syncVersion=1, state exists, recentOps is empty
      const snapshotData = createMockSyncData({
        syncVersion: 1,
        state: { tasks: [{ id: 't1' }] },
        recentOps: [],
      });

      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(snapshotData), rev: 'rev-1' }),
      );
      mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-2' }));

      // Act: Upload a snapshot (simulates USE_LOCAL conflict resolution)
      await adapter.uploadSnapshot(
        {},
        'client1',
        'initial',
        { client1: 1 },
        1,
        undefined, // isPayloadEncrypted
        'test-op-id-5', // opId
      );

      // Verify: lastServerSeq should be 1 (not 0)
      const lastSeq = await adapter.getLastServerSeq();
      expect(lastSeq).toBe(1);

      // Act: Download with the stored seq (simulates next sync cycle)
      const downloadResult = await adapter.downloadOps(lastSeq);

      // Verify: snapshotState should NOT be returned (because sinceSeq > 0)
      // If snapshotState were returned, it would trigger LocalDataConflictError
      expect(downloadResult.snapshotState).toBeUndefined();
    });

    it('should prevent repeated conflict dialogs after USE_LOCAL resolution', async () => {
      // This test simulates the exact bug scenario:
      // 1. Snapshot is uploaded (USE_LOCAL resolution)
      // 2. User makes a change (new op pending)
      // 3. Next download should NOT return snapshotState

      const snapshotData = createMockSyncData({
        syncVersion: 1,
        state: { tasks: [] },
        recentOps: [],
      });

      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(snapshotData), rev: 'rev-1' }),
      );
      mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-2' }));

      // Step 1: Upload snapshot (simulates USE_LOCAL)
      await adapter.uploadSnapshot(
        {},
        'client1',
        'initial',
        { client1: 1 },
        1,
        undefined, // isPayloadEncrypted
        'test-op-id-6', // opId
      );

      // Step 2: Verify seq is set correctly to syncVersion
      const seqAfterUpload = await adapter.getLastServerSeq();
      expect(seqAfterUpload).toBe(1);

      // Step 3: Simulate next download (should NOT trigger conflict)
      const result = await adapter.downloadOps(seqAfterUpload);

      // snapshotState should be undefined - this is the key assertion
      // If this is defined, it would trigger LocalDataConflictError
      expect(result.snapshotState).toBeUndefined();
      expect(result.ops).toEqual([]); // No new ops
    });

    it('should return snapshotState only on fresh download (sinceSeq=0)', async () => {
      // This verifies that snapshotState IS returned when expected
      const snapshotData = createMockSyncData({
        syncVersion: 1,
        state: { tasks: [{ id: 't1' }] },
        recentOps: [],
      });

      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(snapshotData), rev: 'rev-1' }),
      );

      // Fresh download (sinceSeq=0) should return snapshotState
      const result = await adapter.downloadOps(0);

      expect(result.snapshotState).toEqual({ tasks: [{ id: 't1' }] });
    });

    it('should detect snapshot replacement when syncVersion remains at 1 (with excludeClient)', async () => {
      // This test verifies the false negative fix using the clientId-based detection.
      // Scenario:
      // 1. Client A has synced before (lastServerSeq=1, syncVersion=1)
      // 2. Client B uploads a snapshot: syncVersion=1, recentOps=[], clientId=client-b
      // 3. Client A downloads with excludeClient='client-a'
      // Expected: Should detect gap because snapshot.clientId !== excludeClient

      // Step 1: Simulate initial download for client-a (has ops)
      const initialData = createMockSyncData({
        syncVersion: 1,
        clientId: 'client-a',
        recentOps: [
          {
            id: 'op1',
            c: 'client-a',
            a: 'HA',
            o: 'CRT',
            e: 'TASK',
            d: 't1',
            p: { title: 'Task 1' },
            v: { client_a: 1 },
            t: Date.now(),
            s: 1,
          },
        ],
      });

      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(initialData), rev: 'rev-1' }),
      );

      // Download with excludeClient='client-a' to establish baseline
      const initialResult = await adapter.downloadOps(0, 'client-a');
      expect(initialResult.ops.length).toBe(0); // Own op filtered out
      expect(initialResult.latestSeq).toBe(1);

      // Update lastServerSeq to 1 (simulates that client-a has synced)
      await adapter.setLastServerSeq(1);

      // Step 2: Another client (client-b) uploads a snapshot
      // syncVersion STAYS at 1 (doesn't increment), recentOps cleared, clientId changes
      const snapshotData = createMockSyncData({
        syncVersion: 1, // SAME VERSION as before
        clientId: 'client-b', // DIFFERENT CLIENT
        recentOps: [], // Snapshot cleared ops
        state: { tasks: [{ id: 't2', title: 'Task 2' }] },
      });

      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(snapshotData), rev: 'rev-2' }),
      );

      // Step 3: Client A downloads again with sinceSeq=1 and excludeClient='client-a'
      const result = await adapter.downloadOps(1, 'client-a');

      // Should detect gap because:
      // - syncData.clientId ('client-b') !== excludeClient ('client-a')
      // - This means another client uploaded, so gap should be detected
      expect(result.gapDetected).toBe(true);
      expect(result.ops.length).toBe(0); // Gap detected, no ops returned
    });

    it('should NOT detect gap when own client uploads snapshot (with excludeClient)', async () => {
      mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-2' }));

      await adapter.uploadSnapshot(
        {},
        'client-a',
        'initial',
        { client_a: 1 },
        1,
        undefined,
        'test-op-id-snapshot',
      );
      // The server returns the snapshot and revision this client just wrote.
      const primaryWrite = mockProvider.uploadFile.calls
        .allArgs()
        .find(([path]) => path === FILE_BASED_SYNC_CONSTANTS.SYNC_FILE)!;
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: primaryWrite[1], rev: 'rev-2' }),
      );

      const seqAfterUpload = await adapter.getLastServerSeq();
      expect(seqAfterUpload).toBe(1);

      const result = await adapter.downloadOps(1, 'client-a');

      expect(result.gapDetected).toBe(false);
      expect(result.snapshotState).toBeUndefined(); // No snapshot state when sinceSeq > 0
    });
  });

  describe('state migration from legacy localStorage keys', () => {
    // These tests create the adapter AFTER setting localStorage, so they need
    // their own setup that bypasses the beforeEach adapter creation.

    it('should migrate from old separate keys to atomic format', async () => {
      const oldVersions = { [SyncProviderId.WebDAV]: 5 };
      const oldSeqCounters = { [SyncProviderId.WebDAV]: 3 };

      localStorage.setItem(
        FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'versions',
        JSON.stringify(oldVersions),
      );
      localStorage.setItem(
        FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'seqCounters',
        JSON.stringify(oldSeqCounters),
      );

      // Create a fresh service instance that will pick up legacy keys
      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          FileBasedSyncAdapterService,
          { provide: ArchiveDbAdapter, useValue: mockArchiveDbAdapter },
          { provide: StateSnapshotService, useValue: mockStateSnapshotService },
        ],
      });
      const freshService = TestBed.inject(FileBasedSyncAdapterService);
      const freshAdapter = freshService.createAdapter(
        mockProvider,
        mockCfg,
        mockEncryptKey,
      );

      // Verify migrated state works correctly
      const seq = await freshAdapter.getLastServerSeq();
      expect(seq).toBe(3);

      // Verify old keys are removed
      expect(
        localStorage.getItem(
          FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'versions',
        ),
      ).toBeNull();
      expect(
        localStorage.getItem(
          FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'seqCounters',
        ),
      ).toBeNull();

      // Verify atomic key is written
      const atomicState = JSON.parse(
        localStorage.getItem(
          FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'state',
        )!,
      );
      expect(atomicState.syncVersions[SyncProviderId.WebDAV]).toBe(5);
      expect(atomicState.seqCounters[SyncProviderId.WebDAV]).toBe(3);
    });

    it('should clean up orphaned processedOps key during migration', async () => {
      localStorage.setItem(
        FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'versions',
        JSON.stringify({ [SyncProviderId.WebDAV]: 1 }),
      );
      localStorage.setItem(
        FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'processedOps',
        JSON.stringify({ someOp: true }),
      );

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          FileBasedSyncAdapterService,
          { provide: ArchiveDbAdapter, useValue: mockArchiveDbAdapter },
          { provide: StateSnapshotService, useValue: mockStateSnapshotService },
        ],
      });
      const freshService = TestBed.inject(FileBasedSyncAdapterService);
      freshService.createAdapter(mockProvider, mockCfg, mockEncryptKey);

      // Verify processedOps key is removed
      expect(
        localStorage.getItem(
          FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'processedOps',
        ),
      ).toBeNull();
    });

    it('should handle missing old keys gracefully (fresh install)', async () => {
      // Ensure NO localStorage keys at all
      localStorage.removeItem(
        FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'versions',
      );
      localStorage.removeItem(
        FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'seqCounters',
      );
      localStorage.removeItem(
        FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'state',
      );

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          FileBasedSyncAdapterService,
          { provide: ArchiveDbAdapter, useValue: mockArchiveDbAdapter },
          { provide: StateSnapshotService, useValue: mockStateSnapshotService },
        ],
      });
      const freshService = TestBed.inject(FileBasedSyncAdapterService);
      const freshAdapter = freshService.createAdapter(
        mockProvider,
        mockCfg,
        mockEncryptKey,
      );

      // Should start with empty state and no errors
      const seq = await freshAdapter.getLastServerSeq();
      expect(seq).toBe(0);
    });

    it('should prefer atomic key over old separate keys', async () => {
      // Set both atomic and old keys with different values
      const atomicState = {
        syncVersions: { [SyncProviderId.WebDAV]: 10 },
        seqCounters: { [SyncProviderId.WebDAV]: 8 },
      };
      localStorage.setItem(
        FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'state',
        JSON.stringify(atomicState),
      );
      localStorage.setItem(
        FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'versions',
        JSON.stringify({ [SyncProviderId.WebDAV]: 2 }),
      );
      localStorage.setItem(
        FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'seqCounters',
        JSON.stringify({ [SyncProviderId.WebDAV]: 1 }),
      );

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          FileBasedSyncAdapterService,
          { provide: ArchiveDbAdapter, useValue: mockArchiveDbAdapter },
          { provide: StateSnapshotService, useValue: mockStateSnapshotService },
        ],
      });
      const freshService = TestBed.inject(FileBasedSyncAdapterService);
      const freshAdapter = freshService.createAdapter(
        mockProvider,
        mockCfg,
        mockEncryptKey,
      );

      // Should use atomic key value (8), not old key value (1)
      const seq = await freshAdapter.getLastServerSeq();
      expect(seq).toBe(8);
    });
  });

  describe('partial-trimming gap detection (syncVersion-based)', () => {
    it('should detect gap when oldestOpSyncVersion > sinceSeq and recentOps is full', async () => {
      // Client last downloaded at sinceSeq=1, but the oldest surviving op was uploaded at sv=5
      // AND the buffer is full → trimming happened → gap
      const maxOps = FILE_BASED_SYNC_CONSTANTS.MAX_RECENT_OPS;
      const fullOps = Array.from({ length: maxOps }, (_, i) => ({
        id: `op-${i}`,
        c: 'other-client',
        a: 'HA',
        o: 'ADD',
        e: 'TASK',
        d: `task-${i}`,
        v: { otherClient: i + 1 },
        t: Date.now() + i,
        s: 1,
        p: {},
        sv: 5 + Math.floor(i / 10), // oldest sv=5
      }));

      const data = createMockSyncData({
        syncVersion: 60,
        recentOps: fullOps,
        oldestOpSyncVersion: 5,
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(data), rev: 'rev-1' }),
      );

      const result = await adapter.downloadOps(1); // sinceSeq=1 < oldestOpSyncVersion=5
      expect(result.gapDetected).toBe(true);
    });

    it('should NOT detect gap when oldestOpSyncVersion <= sinceSeq', async () => {
      const maxOps = FILE_BASED_SYNC_CONSTANTS.MAX_RECENT_OPS;
      const fullOps = Array.from({ length: maxOps }, (_, i) => ({
        id: `op-${i}`,
        c: 'other-client',
        a: 'HA',
        o: 'ADD',
        e: 'TASK',
        d: `task-${i}`,
        v: { otherClient: i + 1 },
        t: Date.now() + i,
        s: 1,
        p: {},
        sv: 1 + Math.floor(i / 10),
      }));

      const data = createMockSyncData({
        syncVersion: 60,
        recentOps: fullOps,
        oldestOpSyncVersion: 1, // oldest sv=1 <= sinceSeq=5
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(data), rev: 'rev-1' }),
      );

      const result = await adapter.downloadOps(5); // sinceSeq=5 >= oldestOpSyncVersion=1
      expect(result.gapDetected).toBeFalsy();
    });

    for (const { oldestBatchComplete, isGap } of [
      { oldestBatchComplete: true, isGap: false },
      { oldestBatchComplete: undefined, isGap: true },
    ]) {
      it(`full buffer at sinceSeq + 1: gap=${isGap}, certified=${oldestBatchComplete} (SPAP-9, #10973)`, async () => {
        // Boundary: the oldest surviving op has sv = sinceSeq + 1. When the writer
        // certifies that batch complete, nothing the client needs was trimmed, so
        // this must NOT be a gap (the old `> sinceSeq` test flagged it, SPAP-9).
        // #10973: without the marker, a released writer may have cut INSIDE batch
        // sinceSeq + 1 of this full buffer, so the client needs the snapshot.
        const maxOps = FILE_BASED_SYNC_CONSTANTS.MAX_RECENT_OPS;
        const fullOps = Array.from({ length: maxOps }, (_, i) => ({
          id: `op-${i}`,
          c: 'other-client',
          a: 'HA',
          o: 'ADD',
          e: 'TASK',
          d: `task-${i}`,
          v: { otherClient: i + 1 },
          t: Date.now() + i,
          s: 1,
          p: {},
          sv: 6 + Math.floor(i / 10), // oldest sv=6
        }));

        const data = createMockSyncData({
          syncVersion: 60,
          recentOps: fullOps,
          oldestOpSyncVersion: 6,
          oldestBatchComplete,
        });
        mockProvider.downloadFile.and.returnValue(
          Promise.resolve({ dataStr: addPrefix(data), rev: 'rev-1' }),
        );

        const result = await adapter.downloadOps(5); // sinceSeq=5, oldest=6
        expect(!!result.gapDetected).toBe(isGap);
      });
    }

    it('should still detect gap when oldestOpSyncVersion > sinceSeq + 1 (ops actually trimmed)', async () => {
      const maxOps = FILE_BASED_SYNC_CONSTANTS.MAX_RECENT_OPS;
      const fullOps = Array.from({ length: maxOps }, (_, i) => ({
        id: `op-${i}`,
        c: 'other-client',
        a: 'HA',
        o: 'ADD',
        e: 'TASK',
        d: `task-${i}`,
        v: { otherClient: i + 1 },
        t: Date.now() + i,
        s: 1,
        p: {},
        sv: 7 + Math.floor(i / 10), // oldest sv=7
      }));

      const data = createMockSyncData({
        syncVersion: 60,
        recentOps: fullOps,
        oldestOpSyncVersion: 7,
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(data), rev: 'rev-1' }),
      );

      const result = await adapter.downloadOps(5); // sinceSeq=5, oldest=7 → op 6 missing
      expect(result.gapDetected).toBe(true);
    });

    // SPAP-33: a gap is proven by oldestOpSyncVersion > sinceSeq+1 alone — the
    // buffer does NOT have to be full. Here the client is at sinceSeq=1 while the
    // oldest retained op is sv=5, so the ops at sv 2..4 (which provably existed —
    // syncVersion reached 10) were trimmed away. The client must fall back to the
    // snapshot; suppressing the gap just because recentOps is short (as the old
    // `recentOps.length >= MAX_RECENT_OPS` clause did) would silently diverge.
    it('detects gap when oldestOpSyncVersion > sinceSeq+1 even if recentOps is short (SPAP-33)', async () => {
      const data = createMockSyncData({
        syncVersion: 10,
        recentOps: [
          {
            id: 'op-1',
            c: 'other-client',
            a: 'HA',
            o: 'ADD',
            e: 'TASK',
            d: 'task-1',
            v: { otherClient: 1 },
            t: Date.now(),
            s: 1,
            p: {},
            sv: 5,
          },
        ],
        oldestOpSyncVersion: 5,
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(data), rev: 'rev-1' }),
      );

      const result = await adapter.downloadOps(1); // sinceSeq=1, oldest=5 → sv 2..4 trimmed
      expect(result.gapDetected).toBe(true);
    });

    it('should NOT detect gap when oldestOpSyncVersion is undefined (backward compat)', async () => {
      // Old sync file without sv on ops → oldestOpSyncVersion is undefined
      const maxOps = FILE_BASED_SYNC_CONSTANTS.MAX_RECENT_OPS;
      const fullOps = Array.from({ length: maxOps }, (_, i) => ({
        id: `op-${i}`,
        c: 'other-client',
        a: 'HA',
        o: 'ADD',
        e: 'TASK',
        d: `task-${i}`,
        v: { otherClient: i + 1 },
        t: Date.now() + i,
        s: 1,
        p: {},
        // no sv field — old format
      }));

      const data = createMockSyncData({
        syncVersion: 10,
        recentOps: fullOps,
        // oldestOpSyncVersion intentionally omitted (undefined)
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(data), rev: 'rev-1' }),
      );

      const result = await adapter.downloadOps(1);
      expect(result.gapDetected).toBeFalsy();
    });

    it('should NOT detect gap when sinceSeq is 0 (fresh download)', async () => {
      // sinceSeq=0 guard prevents false positives on first sync
      const maxOps = FILE_BASED_SYNC_CONSTANTS.MAX_RECENT_OPS;
      const fullOps = Array.from({ length: maxOps }, (_, i) => ({
        id: `op-${i}`,
        c: 'other-client',
        a: 'HA',
        o: 'ADD',
        e: 'TASK',
        d: `task-${i}`,
        v: { otherClient: i + 1 },
        t: Date.now() + i,
        s: 1,
        p: {},
        sv: 5,
      }));

      const data = createMockSyncData({
        syncVersion: 60,
        recentOps: fullOps,
        oldestOpSyncVersion: 5,
        state: { tasks: [] },
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(data), rev: 'rev-1' }),
      );

      const result = await adapter.downloadOps(0); // sinceSeq=0
      // gapDetected should be false — sinceSeq > 0 guard
      expect(result.gapDetected).toBeFalsy();
    });

    it('should disable gap detection when the oldest op has no sync version', async () => {
      // First op has sv=undefined (old), second has sv=3 — oldestOpSyncVersion from first = undefined
      // This tests backward compat: if head op lacks sv, gap detection is disabled
      const maxOps = FILE_BASED_SYNC_CONSTANTS.MAX_RECENT_OPS;
      const mixedOps = Array.from({ length: maxOps }, (_, i) => ({
        id: `op-${i}`,
        c: 'other-client',
        a: 'HA',
        o: 'ADD',
        e: 'TASK',
        d: `task-${i}`,
        v: { otherClient: i + 1 },
        t: Date.now() + i,
        s: 1,
        p: {},
        ...(i > 0 ? { sv: 3 + Math.floor(i / 10) } : {}), // first op has no sv
      }));

      const data = createMockSyncData({
        syncVersion: 60,
        recentOps: mixedOps,
        oldestOpSyncVersion: undefined, // first op has no sv
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(data), rev: 'rev-1' }),
      );

      const result = await adapter.downloadOps(1);
      // Gap detection disabled because oldestOpSyncVersion is undefined
      expect(result.gapDetected).toBeFalsy();
    });

    it('should include oldestOpSyncVersion and sv in uploaded sync data', async () => {
      mockProvider.downloadFile.and.throwError(
        new RemoteFileNotFoundAPIError('sync-data.json'),
      );

      let uploadedDataStr: string = '';
      mockProvider.uploadFile.and.callFake((_path: string, dataStr: string) => {
        uploadedDataStr = dataStr;
        return Promise.resolve({ rev: 'rev-1' });
      });

      const op1 = createMockSyncOp({ id: 'op-1' });
      const op2 = createMockSyncOp({ id: 'op-2' });

      await adapter.uploadOps([op1, op2], 'client1');

      const uploadedData = parseWithPrefix(uploadedDataStr);
      // Both ops should have sv=1 (first upload, syncVersion=0+1)
      expect(uploadedData.recentOps[0].sv).toBe(1);
      expect(uploadedData.recentOps[1].sv).toBe(1);
      // oldestOpSyncVersion should be sv of first op = 1
      expect(uploadedData.oldestOpSyncVersion).toBe(1);
      // #10973: a buffer that starts with this batch holds all of it.
      expect(uploadedData.oldestBatchComplete).toBeTrue();
    });
  });

  describe('benign syncVersion reset gating (SPAP-9)', () => {
    const opAt = (sv: number): FileBasedSyncData['recentOps'][number] => ({
      id: `op-${sv}`,
      c: 'client1',
      a: 'HA',
      o: 'ADD',
      e: 'TASK',
      d: `task-${sv}`,
      v: { client1: sv },
      t: Date.now(),
      s: 1,
      p: {},
      sv,
    });

    it('does NOT flag a gap when syncVersion regresses but the vector clock is unchanged (cosmetic reset)', async () => {
      // First download establishes the expected syncVersion (5) and the last-seen
      // vector clock ({client1:5}).
      const first = createMockSyncData({
        syncVersion: 5,
        vectorClock: { client1: 5 },
        recentOps: [opAt(5)],
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(first), rev: 'rev-1' }),
      );
      await adapter.downloadOps(1);
      await adapter.setLastServerSeq(5);

      // Second download: syncVersion regressed 5 -> 2 (would normally look like a
      // reset), but the causal vector clock is IDENTICAL, so nothing was actually
      // lost. Must NOT trigger the full-gap resync path.
      const second = createMockSyncData({
        syncVersion: 2,
        vectorClock: { client1: 5 },
        recentOps: [opAt(5)],
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(second), rev: 'rev-2' }),
      );
      const result = await adapter.downloadOps(1);
      expect(result.gapDetected).toBeFalsy();
    });

    it('flags a gap when the reset clock strictly dominates the last-seen clock (GREATER_THAN is not proof the ops were received)', async () => {
      // Review follow-up: a strictly-dominating (GREATER_THAN) remote clock is NOT
      // treated as cosmetic. It only proves the writer did more work, not that this
      // client received the intervening ops — a snapshot can compact ops we never
      // saw — so the regression must conservatively trigger a seq-0 resync.
      const first = createMockSyncData({
        syncVersion: 5,
        vectorClock: { client1: 5 },
        recentOps: [opAt(5)],
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(first), rev: 'rev-1' }),
      );
      await adapter.downloadOps(1);
      await adapter.setLastServerSeq(5);

      const second = createMockSyncData({
        syncVersion: 2,
        vectorClock: { client1: 6 }, // GREATER_THAN last-seen — remote strictly ahead
        recentOps: [opAt(6)],
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(second), rev: 'rev-2' }),
      );
      const result = await adapter.downloadOps(1);
      expect(result.gapDetected).toBeTruthy();
    });

    it('STILL flags a gap when the reset clock is causally behind / concurrent (genuine reset)', async () => {
      const first = createMockSyncData({
        syncVersion: 5,
        vectorClock: { client1: 5 },
        recentOps: [opAt(5)],
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(first), rev: 'rev-1' }),
      );
      await adapter.downloadOps(1);
      await adapter.setLastServerSeq(5);

      const second = createMockSyncData({
        syncVersion: 2,
        vectorClock: { client1: 3 }, // LESS_THAN last-seen — remote regressed
        recentOps: [opAt(3)],
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(second), rev: 'rev-2' }),
      );
      const result = await adapter.downloadOps(1);
      expect(result.gapDetected).toBe(true);
    });
  });

  describe('legacy pfapi format detection (v16.x cross-version guard)', () => {
    it('throws LegacySyncFormatDetectedError when __meta_ exists but sync-data.json does not', async () => {
      // Simulate a v16.x provider: __meta_ present, sync-data.json absent
      mockProvider.downloadFile.and.rejectWith(
        new RemoteFileNotFoundAPIError('not found'),
      );
      mockProvider.getFileRev.and.callFake(async (path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.LEGACY_META_FILE)
          return { rev: 'rev-meta' };
        throw new RemoteFileNotFoundAPIError('not found');
      });

      await expectAsync(adapter.downloadOps(0)).toBeRejectedWithError(
        /Sync format mismatch/,
      );
    });

    it('throws LegacySyncFormatDetectedError when __meta_ exists but is unreadable (WebDAV corrupt body)', async () => {
      // Simulate a WebDAV provider with a present-but-corrupt legacy file:
      // downloadFile throws InvalidDataSPError for the legacy probe, but
      // the file exists → still proves v16.x touched this target.
      mockProvider.downloadFile.and.rejectWith(
        new RemoteFileNotFoundAPIError('not found'),
      );
      mockProvider.getFileRev.and.callFake(async (path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.LEGACY_META_FILE)
          throw new InvalidDataSPError('empty body', path);
        throw new RemoteFileNotFoundAPIError('not found');
      });

      await expectAsync(adapter.downloadOps(0)).toBeRejectedWithError(
        /Sync format mismatch/,
      );
    });

    it('treats missing __meta_ as a genuine fresh start (not an error)', async () => {
      // Both sync-data.json and __meta_ absent → fresh install
      mockProvider.downloadFile.and.callFake(async (_path: string) => {
        throw new RemoteFileNotFoundAPIError('not found');
      });
      mockProvider.getFileRev.and.callFake(async (_path: string) => {
        throw new RemoteFileNotFoundAPIError('not found');
      });
      mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-1' }));

      const result = await adapter.downloadOps(0);
      expect(result.ops).toEqual([]);
    });
  });

  describe('atomic remote writes (SPAP-8)', () => {
    const compactOp = (id: string, client = 'client1'): Record<string, unknown> => ({
      id,
      c: client,
      a: 'HA',
      o: 'ADD',
      e: 'TASK',
      d: `task-${id}`,
      v: { [client]: 1 },
      t: Date.now(),
      s: 1,
      p: { title: `Task ${id}` },
    });

    it('(a) writes .bak with the PREVIOUS remote content before overwriting sync-data.json', async () => {
      const prevData = createMockSyncData({
        syncVersion: 3,
        clientId: 'prev-client',
        recentOps: [compactOp('prev-op') as never],
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(prevData), rev: 'rev-1' }),
      );

      const uploadOrder: string[] = [];
      let backupDataStr = '';
      mockProvider.uploadFile.and.callFake((path: string, dataStr: string) => {
        uploadOrder.push(path);
        if (path === FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE) {
          backupDataStr = dataStr;
        }
        return Promise.resolve({ rev: 'rev-2' });
      });

      // Populate the sync-cycle cache (mirrors a real download→upload cycle).
      const downloaded = await adapter.downloadOps(0);
      await adapter.setLastServerSeq(downloaded.latestSeq);

      const op = createMockSyncOp();
      await adapter.uploadOps([op], 'client1');

      const bakIdx = uploadOrder.indexOf(FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE);
      const mainIdx = uploadOrder.indexOf(FILE_BASED_SYNC_CONSTANTS.SYNC_FILE);
      // Backup must exist AND be written strictly before the main overwrite.
      expect(bakIdx).toBeGreaterThanOrEqual(0);
      expect(mainIdx).toBeGreaterThanOrEqual(0);
      expect(bakIdx).toBeLessThan(mainIdx);

      // The backup must contain the PREVIOUS remote content, not the new upload.
      const bak = parseWithPrefix(backupDataStr);
      expect(bak.syncVersion).toBe(3);
      expect(bak.clientId).toBe('prev-client');
      expect(bak.recentOps[0].id).toBe('prev-op');
    });

    it('(a) does NOT write a backup on first sync when no remote file exists yet', async () => {
      mockProvider.downloadFile.and.throwError(
        new RemoteFileNotFoundAPIError('sync-data.json'),
      );
      mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-1' }));

      await adapter.uploadOps([createMockSyncOp()], 'client1');

      expect(mockProvider.uploadFile).not.toHaveBeenCalledWith(
        FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE,
        jasmine.any(String),
        jasmine.anything(),
        jasmine.anything(),
      );
    });

    it('(a) backup-write failure is non-fatal — the main upload still succeeds', async () => {
      const prevData = createMockSyncData({ syncVersion: 2 });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(prevData), rev: 'rev-1' }),
      );
      mockProvider.uploadFile.and.callFake((path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE) {
          // Provider without copy support / transient failure on the backup.
          return Promise.reject(new Error('backup not supported'));
        }
        return Promise.resolve({ rev: 'rev-2' });
      });

      const downloaded = await adapter.downloadOps(0);
      await adapter.setLastServerSeq(downloaded.latestSeq);

      const result = await adapter.uploadOps([createMockSyncOp()], 'client1');
      expect(result.results[0].accepted).toBe(true);
    });

    it('(b) recovers from .bak when the main file is corrupt and surfaces a recovery snack', async () => {
      const backupData = createMockSyncData({
        syncVersion: 2,
        recentOps: [compactOp('recovered-op') as never],
      });
      mockProvider.downloadFile.and.callFake((path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE) {
          return Promise.resolve({ dataStr: addPrefix(backupData), rev: 'bak-rev-1' });
        }
        return Promise.reject(
          new SyncDataCorruptedError('corrupt', FILE_BASED_SYNC_CONSTANTS.SYNC_FILE),
        );
      });

      const result = await adapter.downloadOps(0);

      expect(result.ops.length).toBe(1);
      expect(result.ops[0].op.id).toBe('recovered-op');
      expect(result.latestSeq).toBe(2);
      // User-visible recovery notice.
      expect(mockSnackService.open).toHaveBeenCalled();
    });

    it('(b) recovers from .bak when the main file is empty (InvalidDataSPError)', async () => {
      const backupData = createMockSyncData({
        syncVersion: 4,
        recentOps: [compactOp('from-empty-recovery') as never],
      });
      mockProvider.downloadFile.and.callFake((path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE) {
          return Promise.resolve({ dataStr: addPrefix(backupData), rev: 'bak-rev-2' });
        }
        return Promise.reject(
          new InvalidDataSPError('empty body', FILE_BASED_SYNC_CONSTANTS.SYNC_FILE),
        );
      });

      const result = await adapter.downloadOps(0);

      expect(result.ops.length).toBe(1);
      expect(result.latestSeq).toBe(4);
      expect(mockSnackService.open).toHaveBeenCalled();
    });

    it('(b) never recovers over a primary written in a NEWER format (#8764)', async () => {
      // A newer app version's file is not corrupt. Adopting the older .bak would
      // make this cycle's upload overwrite ("heal") the newer file.
      const newerPrimary = {
        ...createMockSyncData(),
        version: FILE_BASED_SYNC_CONSTANTS.FILE_VERSION + 2,
      };
      mockProvider.downloadFile.and.callFake((path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE) {
          return Promise.resolve({
            dataStr: addPrefix(createMockSyncData()),
            rev: 'bak-rev-older',
          });
        }
        return Promise.resolve({ dataStr: addPrefix(newerPrimary), rev: 'newer-rev' });
      });

      await expectAsync(adapter.downloadOps(0)).toBeRejectedWith(
        jasmine.objectContaining({ isRemoteNewer: true }),
      );
      expect(mockProvider.downloadFile).not.toHaveBeenCalledWith(
        FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE,
      );
      expect(mockSnackService.open).not.toHaveBeenCalled();
    });

    it('(b) rethrows the original corruption error when no usable backup exists', async () => {
      mockProvider.downloadFile.and.callFake((path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE) {
          return Promise.reject(new RemoteFileNotFoundAPIError('no backup'));
        }
        return Promise.reject(
          new SyncDataCorruptedError('corrupt', FILE_BASED_SYNC_CONSTANTS.SYNC_FILE),
        );
      });

      await expectAsync(adapter.downloadOps(0)).toBeRejectedWith(
        jasmine.any(SyncDataCorruptedError),
      );
      expect(mockSnackService.open).not.toHaveBeenCalled();
    });

    it('(b) recovers from .bak when the primary file fails to DECODE (real DecompressError, not an injected error)', async () => {
      // The tests above inject SyncDataCorruptedError/InvalidDataSPError directly.
      // This one drives a REAL decode failure end-to-end: the primary file's prefix
      // claims gzip compression but the body is not valid gzip, so the actual
      // decompressAndDecryptData path throws DecompressError. The encrypted-file
      // case (DecryptError) is symmetric. Without both in _isRecoverableCorruption,
      // recovery silently no-ops for users who enable compression or encryption.
      const backupData = createMockSyncData({
        syncVersion: 5,
        recentOps: [compactOp('recovered-from-decode-failure') as never],
      });
      const undecodableMain =
        getSyncFilePrefix({ isCompress: true, isEncrypt: false, modelVersion: 2 }) +
        'this-is-not-valid-gzip-base64';
      mockProvider.downloadFile.and.callFake((path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE) {
          return Promise.resolve({
            dataStr: addPrefix(backupData),
            rev: 'bak-rev-decode',
          });
        }
        return Promise.resolve({ dataStr: undecodableMain, rev: 'corrupt-main-rev' });
      });

      const result = await adapter.downloadOps(0);

      expect(result.ops.length).toBe(1);
      expect(result.ops[0].op.id).toBe('recovered-from-decode-failure');
      expect(result.latestSeq).toBe(5);
      expect(mockSnackService.open).toHaveBeenCalled();
    });

    it('(b) recovers from .bak when the primary fails to DECRYPT (real DecryptError)', async () => {
      // Same shape as the DecompressError case, driven through a REAL decrypt
      // failure: the adapter holds a key, the primary claims encryption but its
      // body is garbage. Safe against key rotation because uploadSnapshot
      // refreshes .bak with the same payload/key as the primary, so a
      // primary/.bak key mismatch cannot exist on a healthy remote.
      const encAdapter = service.createAdapter(mockProvider, mockCfg, 'test-password');
      const backupData = createMockSyncData({
        syncVersion: 5,
        recentOps: [compactOp('recovered-from-decrypt-failure') as never],
      });
      const undecryptableMain =
        getSyncFilePrefix({ isCompress: false, isEncrypt: true, modelVersion: 2 }) +
        'bm90LXZhbGlkLWNpcGhlcnRleHQ=';
      mockProvider.downloadFile.and.callFake((path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE) {
          return Promise.resolve({
            dataStr: addPrefix(backupData),
            rev: 'bak-rev-decrypt',
          });
        }
        return Promise.resolve({ dataStr: undecryptableMain, rev: 'corrupt-enc-rev' });
      });

      const result = await encAdapter.downloadOps(0);

      expect(result.ops.length).toBe(1);
      expect(result.ops[0].op.id).toBe('recovered-from-decrypt-failure');
      expect(result.latestSeq).toBe(5);
      expect(mockSnackService.open).toHaveBeenCalled();
    });

    it('(b) refuses a PLAINTEXT .bak when encryption is expected (key-suppression vector)', async () => {
      // A plaintext .bak decodes via its own prefix flags even under a
      // wrong/rotated key. Accepting it would suppress the wrong-password
      // dialog and let the heal upload clobber the encrypted primary — the
      // same class as the E2EE-rotation revert. Recovery must refuse it and
      // surface the ORIGINAL DecryptError instead.
      const encAdapter = service.createAdapter(
        mockProvider,
        { isEncrypt: true, isCompress: false },
        'test-password',
      );
      const backupData = createMockSyncData({ syncVersion: 5 });
      const undecryptableMain =
        getSyncFilePrefix({ isCompress: false, isEncrypt: true, modelVersion: 2 }) +
        'bm90LXZhbGlkLWNpcGhlcnRleHQ=';
      mockProvider.downloadFile.and.callFake((path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE) {
          // addPrefix uses mockCfg (plaintext) → a plaintext-prefixed .bak.
          return Promise.resolve({ dataStr: addPrefix(backupData), rev: 'plain-bak' });
        }
        return Promise.resolve({ dataStr: undecryptableMain, rev: 'corrupt-enc-rev' });
      });

      await expectAsync(encAdapter.downloadOps(0)).toBeRejected();
      expect(mockSnackService.open).not.toHaveBeenCalled();
    });

    it('(b) rethrows the ORIGINAL error when both primary and .bak are undecodable', async () => {
      const garbage =
        getSyncFilePrefix({ isCompress: true, isEncrypt: false, modelVersion: 2 }) +
        'not-valid-gzip';
      mockProvider.downloadFile.and.callFake((path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE) {
          return Promise.resolve({ dataStr: garbage, rev: 'bak-corrupt-too' });
        }
        return Promise.resolve({ dataStr: garbage, rev: 'main-corrupt' });
      });

      await expectAsync(adapter.downloadOps(0)).toBeRejected();
      expect(mockSnackService.open).not.toHaveBeenCalled();
    });

    it('(b) after recovery, the next upload heals the corrupt primary via ITS rev (no revToMatch pollution)', async () => {
      // Regression for the self-perpetuating degraded state: recovery must seed the
      // cache with the CORRUPT PRIMARY rev, not the .bak rev, so the follow-up
      // conditional upload matches sync-data.json and overwrites (heals) it.
      const backupData = createMockSyncData({
        syncVersion: 2,
        recentOps: [compactOp('recovered-op') as never],
      });
      const CORRUPT_MAIN_REV = 'corrupt-main-rev-42';
      const undecodableMain =
        getSyncFilePrefix({ isCompress: true, isEncrypt: false, modelVersion: 2 }) +
        'not-valid-gzip';
      mockProvider.downloadFile.and.callFake((path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE) {
          return Promise.resolve({ dataStr: addPrefix(backupData), rev: 'bak-rev-heal' });
        }
        return Promise.resolve({ dataStr: undecodableMain, rev: CORRUPT_MAIN_REV });
      });

      const mainRevToMatch: (string | null)[] = [];
      mockProvider.uploadFile.and.callFake(
        (path: string, _dataStr: string, revToMatch: string | null) => {
          if (path === FILE_BASED_SYNC_CONSTANTS.SYNC_FILE) {
            mainRevToMatch.push(revToMatch);
          }
          return Promise.resolve({ rev: 'healed-rev' });
        },
      );

      // Download recovers from .bak; a subsequent upload should heal the primary.
      const downloaded = await adapter.downloadOps(0);
      await adapter.setLastServerSeq(downloaded.latestSeq);
      await adapter.uploadOps([createMockSyncOp()], 'client1');

      expect(mainRevToMatch).toContain(CORRUPT_MAIN_REV);
      expect(mainRevToMatch).not.toContain('bak-rev-heal');
    });

    it('(c) never issues isForceOverwrite=true on the rev-mismatch retry path', async () => {
      const syncData = createMockSyncData({ syncVersion: 1 });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );

      const mainForceFlags: (boolean | undefined)[] = [];
      let mainAttempts = 0;
      mockProvider.uploadFile.and.callFake(
        (path: string, _d: string, _r: string | null, force?: boolean) => {
          if (path === FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE) {
            return Promise.resolve({ rev: 'bak-1' });
          }
          mainAttempts++;
          mainForceFlags.push(force);
          // Deterministic conditional rejection → exhausts retries → retryable throw.
          return Promise.reject(new UploadRevToMatchMismatchAPIError('Rev mismatch'));
        },
      );

      const downloaded = await adapter.downloadOps(0);
      await adapter.setLastServerSeq(downloaded.latestSeq);

      await expectAsync(
        adapter.uploadOps([createMockSyncOp()], 'client1'),
      ).toBeRejectedWithError(UploadRevToMatchMismatchAPIError);

      // Multiple attempts occurred, but NOT ONE forced.
      expect(mainAttempts).toBeGreaterThan(1);
      expect(mainForceFlags.every((f) => f === false)).toBe(true);
    });

    it("(d) interleaved clients: client A's ops survive when B races; B fails retryably without forcing", async () => {
      // Honest rev model: the remote rev changes whenever its content changes.
      let remote = {
        dataStr: addPrefix(createMockSyncData({ syncVersion: 1, recentOps: [] })),
        rev: 'rev-1',
      };
      const aOp = compactOp('op-A', 'client-A');

      mockProvider.downloadFile.and.callFake((path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE) {
          return Promise.reject(new RemoteFileNotFoundAPIError('no bak'));
        }
        return Promise.resolve({ dataStr: remote.dataStr, rev: remote.rev });
      });

      let sawForceOnMain = false;
      mockProvider.uploadFile.and.callFake(
        (path: string, dataStr: string, revToMatch: string | null, force?: boolean) => {
          if (path === FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE) {
            return Promise.resolve({ rev: 'bak-1' });
          }
          if (force) {
            sawForceOnMain = true;
          }
          // Conditional upload: reject if the expected rev no longer matches remote.
          if (!force && revToMatch !== null && revToMatch !== remote.rev) {
            return Promise.reject(new UploadRevToMatchMismatchAPIError('rev changed'));
          }
          remote = { dataStr, rev: `rev-${Math.random()}` };
          return Promise.resolve({ rev: remote.rev });
        },
      );

      // Client B downloads (caches rev-1).
      const downloaded = await adapter.downloadOps(0);
      await adapter.setLastServerSeq(downloaded.latestSeq);

      // Client A concurrently commits op-A → remote advances to rev-2.
      remote = {
        dataStr: addPrefix(
          createMockSyncData({ syncVersion: 2, recentOps: [aOp as never] }),
        ),
        rev: 'rev-2',
      };

      // Client B now uploads its own op; its cached rev-1 is stale.
      const bOp = createMockSyncOp({ id: 'op-B', clientId: 'client-B' });
      await expectAsync(adapter.uploadOps([bOp], 'client-B')).toBeRejectedWithError(
        UploadRevToMatchMismatchAPIError,
      );

      // A's op must NOT have vanished from the remote, and B must not have forced.
      const finalRemote = parseWithPrefix(remote.dataStr);
      expect(finalRemote.recentOps.some((o) => o.id === 'op-A')).toBe(true);
      expect(sawForceOnMain).toBe(false);
    });

    it('(guard) reconciles a stale in-memory expected syncVersion that is ahead of remote', async () => {
      // Establish expected syncVersion = 5.
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({
          dataStr: addPrefix(createMockSyncData({ syncVersion: 5, recentOps: [] })),
          rev: 'rev-5',
        }),
      );
      await adapter.downloadOps(0);

      // Remote regresses to syncVersion 2 (e.g. another client's recovery snapshot).
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({
          dataStr: addPrefix(createMockSyncData({ syncVersion: 2, recentOps: [] })),
          rev: 'rev-2',
        }),
      );
      const dl = await adapter.downloadOps(1);
      expect(dl.gapDetected).toBe(true);
      // As in production, the gap triggers a seq-0 download that is applied.
      const full = await adapter.downloadOps(0);
      await adapter.setLastServerSeq(full.latestSeq);

      // The next upload must build on the REMOTE version (→ 3), proving the stale
      // in-memory counter (5) was reconciled rather than trusted.
      let uploadedMain = '';
      mockProvider.uploadFile.and.callFake((path: string, dataStr: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.SYNC_FILE) {
          uploadedMain = dataStr;
        }
        return Promise.resolve({ rev: 'rev-new' });
      });
      await adapter.uploadOps([createMockSyncOp()], 'client1');
      expect(parseWithPrefix(uploadedMain).syncVersion).toBe(3);
    });
  });

  describe('remote-rev pre-check (SPAP-10)', () => {
    const STATE_KEY = FILE_BASED_SYNC_CONSTANTS.SYNC_VERSION_STORAGE_KEY_PREFIX + 'state';

    // Simulate crossing a poll boundary: the intra-cycle cache is only meant to
    // dedupe the download+upload of a SINGLE sync cycle. On the next poll it is
    // stale/absent. Clearing it here reproduces that cross-poll condition without
    // waiting out the real 30s TTL.
    const crossPollBoundary = (): void => {
      (
        service as unknown as { _syncCycleCache: Map<string, unknown> }
      )._syncCycleCache.clear();
    };

    // The rev pre-check is enabled for providers with a cheap, content-stable rev.
    // WebDAV (the default mock) is deliberately NOT one of them, so exercise the
    // optimization on Dropbox. Re-create the adapter AFTER switching the id so the
    // provider key captured by the adapter's closures matches.
    beforeEach(() => {
      mockProvider.id = SyncProviderId.Dropbox;
      adapter = service.createAdapter(mockProvider, mockCfg, mockEncryptKey);
    });

    it('(a) skips the full download when the remote rev is unchanged (zero downloadFile calls)', async () => {
      const syncData = createMockSyncData({ syncVersion: 2, recentOps: [] });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );

      // First poll: seeds last-seen rev = 'rev-1' and expected syncVersion = 2.
      await adapter.downloadOps(0);
      // Simulate the caller durably applying the ops: this promotes the rev staged
      // during download to last-seen (same ordering as the seq cursor).
      await adapter.setLastServerSeq(2);

      crossPollBoundary();
      mockProvider.downloadFile.calls.reset();
      // getFileRev reports the SAME rev → remote is byte-identical → nothing new.
      mockProvider.getFileRev.and.callFake(async (path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.SYNC_FILE) return { rev: 'rev-1' };
        throw new RemoteFileNotFoundAPIError('not found');
      });

      const result = await adapter.downloadOps(2);

      // No full download happened.
      expect(mockProvider.downloadFile).not.toHaveBeenCalled();
      // Empty, non-regressing "nothing new" response.
      expect(result.ops).toEqual([]);
      expect(result.hasMore).toBe(false);
      expect(result.latestSeq).toBe(2);
      expect(result.gapDetected).toBeFalsy();
    });

    it('does not refuse uploads before a clock is recorded (#9170)', async () => {
      const replaced = createMockSyncData({
        syncVersion: 2,
        vectorClock: { client2: 5 },
        snapshotBaseClock: { client2: 5 },
        clientId: 'client2',
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(replaced), rev: 'rev-1' }),
      );
      await adapter.downloadOps(0);
      await adapter.setLastServerSeq(2);
      // State persisted before last-seen clocks were: the rev is known, so the
      // pre-check would skip every re-download a refusal relies on.
      service['_lastSeenVectorClocks'].clear();
      crossPollBoundary();
      mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-up' }));

      await expectAsync(
        adapter.uploadOps([createMockSyncOp()], 'client1'),
      ).toBeResolved();
    });

    it('does not flag a snapshot base as a gap before a clock is recorded (#9170)', async () => {
      const base = { client2: 5 };
      const replaced = createMockSyncData({
        syncVersion: 2,
        vectorClock: base,
        snapshotBaseClock: base,
        clientId: 'client2',
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(replaced), rev: 'rev-1' }),
      );
      await adapter.downloadOps(0);
      await adapter.setLastServerSeq(2);
      // First sync after upgrading: persisted state predates last-seen clocks.
      service['_lastSeenVectorClocks'].clear();
      crossPollBoundary();

      // An ordinary tail on top of that base. A gap would force a seq-0
      // download, and with pending local ops a conflict dialog.
      const tail = createMockSyncData({
        syncVersion: 3,
        vectorClock: { client2: 6 },
        snapshotBaseClock: base,
        clientId: 'client2',
        recentOps: [
          {
            id: 'op-tail',
            c: 'client2',
            a: 'HA',
            o: 'ADD',
            e: 'TASK',
            d: 'task-1',
            v: { client2: 6 },
            t: Date.now(),
            s: 1,
            p: { title: 'Task 1' },
            sv: 3,
          } as never,
        ],
      });
      mockProvider.getFileRev.and.callFake(async (path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.SYNC_FILE) return { rev: 'rev-2' };
        throw new RemoteFileNotFoundAPIError('not found');
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(tail), rev: 'rev-2' }),
      );

      const result = await adapter.downloadOps(2);

      expect(result.gapDetected).toBeFalsy();
      expect(result.ops.map(({ op }) => op.id)).toEqual(['op-tail']);
    });

    it('(b) proceeds with the full download when the remote rev changed', async () => {
      const seed = createMockSyncData({ syncVersion: 2, recentOps: [] });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(seed), rev: 'rev-1' }),
      );
      await adapter.downloadOps(0);
      // Simulate the caller durably applying the ops: this promotes the rev staged
      // during download to last-seen (same ordering as the seq cursor).
      await adapter.setLastServerSeq(2);

      crossPollBoundary();
      mockProvider.downloadFile.calls.reset();

      // Remote rev advanced → must NOT short-circuit.
      mockProvider.getFileRev.and.callFake(async (path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.SYNC_FILE) return { rev: 'rev-2' };
        throw new RemoteFileNotFoundAPIError('not found');
      });
      const changed = createMockSyncData({
        syncVersion: 3,
        recentOps: [
          {
            id: 'op-new',
            c: 'client2',
            a: 'HA',
            o: 'ADD',
            e: 'TASK',
            d: 'task-new',
            v: { client2: 1 },
            t: Date.now(),
            s: 1,
            p: {},
          },
        ],
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(changed), rev: 'rev-2' }),
      );

      const result = await adapter.downloadOps(2);

      expect(mockProvider.downloadFile).toHaveBeenCalledTimes(1);
      expect(result.ops.length).toBe(1);
      expect(result.latestSeq).toBe(3);
    });

    it('(c) falls through to the full download when getFileRev throws (generic error)', async () => {
      const seed = createMockSyncData({ syncVersion: 2, recentOps: [] });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(seed), rev: 'rev-1' }),
      );
      await adapter.downloadOps(0);
      // Simulate the caller durably applying the ops: this promotes the rev staged
      // during download to last-seen (same ordering as the seq cursor).
      await adapter.setLastServerSeq(2);

      crossPollBoundary();
      mockProvider.downloadFile.calls.reset();

      mockProvider.getFileRev.and.callFake(async () => {
        throw new Error('network blip');
      });

      const result = await adapter.downloadOps(2);

      // The cheap check failed but the sync did NOT fail — full download ran.
      expect(mockProvider.downloadFile).toHaveBeenCalledTimes(1);
      expect(result.latestSeq).toBe(2);
    });

    it('(c2) falls through to the full download when getFileRev throws RemoteFileNotFoundAPIError', async () => {
      const seed = createMockSyncData({ syncVersion: 2, recentOps: [] });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(seed), rev: 'rev-1' }),
      );
      await adapter.downloadOps(0);
      // Simulate the caller durably applying the ops: this promotes the rev staged
      // during download to last-seen (same ordering as the seq cursor).
      await adapter.setLastServerSeq(2);

      crossPollBoundary();
      mockProvider.downloadFile.calls.reset();

      mockProvider.getFileRev.and.callFake(async () => {
        throw new RemoteFileNotFoundAPIError('gone');
      });

      const result = await adapter.downloadOps(2);

      expect(mockProvider.downloadFile).toHaveBeenCalledTimes(1);
      expect(result.latestSeq).toBe(2);
    });

    it('(d) persists the upload rev so the very next poll short-circuits', async () => {
      const syncData = createMockSyncData({ syncVersion: 1, recentOps: [] });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );
      mockProvider.uploadFile.and.returnValue(Promise.resolve({ rev: 'rev-up' }));

      // Poll 1: download (seeds cache + rev) then upload (clears cache, records upload rev).
      const downloaded = await adapter.downloadOps(0);
      await adapter.setLastServerSeq(downloaded.latestSeq);
      await adapter.uploadOps([createMockSyncOp()], 'client1');

      // Persisted state carries the upload rev.
      const persisted = JSON.parse(localStorage.getItem(STATE_KEY) as string);
      expect(persisted.revs[SyncProviderId.Dropbox]).toBe('rev-up');

      // Poll 2: the cache was cleared by the upload → pre-check is eligible.
      mockProvider.downloadFile.calls.reset();
      mockProvider.getFileRev.and.callFake(async (path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.SYNC_FILE) return { rev: 'rev-up' };
        throw new RemoteFileNotFoundAPIError('not found');
      });

      const result = await adapter.downloadOps(2);

      expect(mockProvider.downloadFile).not.toHaveBeenCalled();
      expect(result.ops).toEqual([]);
      // expected syncVersion after the upload was 2 → no seq regression.
      expect(result.latestSeq).toBe(2);
    });

    it('(e) does NOT skip on the next poll when the ops were never durably applied (no setLastServerSeq)', async () => {
      // Blocking-1 regression: the download stages the rev as pending; it becomes
      // the last-seen rev only after the caller confirms the ops were applied
      // (setLastServerSeq). If processing throws before that, the next poll MUST
      // re-download rather than short-circuit and skip the un-applied ops forever.
      const syncData = createMockSyncData({ syncVersion: 2, recentOps: [] });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );

      // Poll 1: download only. Crucially setLastServerSeq is NOT called (simulating
      // a crash/throw while applying the downloaded ops).
      await adapter.downloadOps(0);

      crossPollBoundary();
      mockProvider.downloadFile.calls.reset();
      // Same rev as poll 1 — a buggy eager-persist would treat this as "nothing new".
      mockProvider.getFileRev.and.callFake(async (path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.SYNC_FILE) return { rev: 'rev-1' };
        throw new RemoteFileNotFoundAPIError('not found');
      });

      const result = await adapter.downloadOps(2);

      // The rev was never promoted, so there is no last-seen rev to match and the
      // full download runs — the un-applied ops are re-fetched, not skipped.
      expect(mockProvider.downloadFile).toHaveBeenCalledTimes(1);
      expect(result.latestSeq).toBe(2);
    });

    it('does NOT pre-check for LocalFile (mtime revs cannot guarantee change detection)', async () => {
      const localMock = jasmine.createSpyObj<FileSyncProvider<SyncProviderId>>(
        'LocalFileProvider',
        ['downloadFile', 'uploadFile', 'removeFile', 'getFileRev'],
      );
      localMock.id = SyncProviderId.LocalFile;
      const seed = createMockSyncData({ syncVersion: 2, recentOps: [] });
      localMock.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(seed), rev: 'rev-1' }),
      );
      // No sync-ops.json on this single-file folder, so the SPAP-11 OFF-path probe
      // sees it absent; SYNC_FILE keeps a stable rev to exercise the SPAP-10 gating.
      localMock.getFileRev.and.callFake(async (path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.OPS_FILE) {
          throw new RemoteFileNotFoundAPIError(path);
        }
        return { rev: 'rev-1' };
      });

      const localAdapter = service.createAdapter(localMock, mockCfg, mockEncryptKey);
      await localAdapter.downloadOps(0);

      (
        service as unknown as { _syncCycleCache: Map<string, unknown> }
      )._syncCycleCache.clear();
      localMock.downloadFile.calls.reset();

      await localAdapter.downloadOps(2);

      // LocalFile is gated out → the full download still runs even though the rev matches.
      expect(localMock.downloadFile).toHaveBeenCalledTimes(1);
    });

    it('(f) forceFromSeq0 (sinceSeq=0) still full-downloads and returns snapshotState when the rev is unchanged', async () => {
      // Review follow-up: a seq-0 download rebuilds local state FROM the remote
      // snapshot (e.g. USE_REMOTE, which first clears local state), so it must NOT
      // be short-circuited by the rev pre-check even when remoteRev === lastSeenRev
      // — otherwise the cleared local state is never repopulated (silent loss).
      const syncData = createMockSyncData({
        syncVersion: 2,
        recentOps: [],
        state: { tasks: [{ id: 'remote-task' }] },
      });
      mockProvider.downloadFile.and.returnValue(
        Promise.resolve({ dataStr: addPrefix(syncData), rev: 'rev-1' }),
      );

      // Seed last-seen rev = 'rev-1' via a completed cycle (download + durable apply).
      await adapter.downloadOps(0);
      await adapter.setLastServerSeq(2);

      crossPollBoundary(); // empty cache — no warm-cache bypass of the precheck
      mockProvider.downloadFile.calls.reset();
      // Remote rev is UNCHANGED — a sinceSeq-blind precheck would wrongly skip.
      // Scope the rev to sync-data.json so the split-migration probe (SPAP-11 Q4,
      // which getFileRev's the ops file when split-sync is OFF) sees no ops file.
      mockProvider.getFileRev.and.callFake(async (path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.SYNC_FILE) return { rev: 'rev-1' };
        throw new RemoteFileNotFoundAPIError(path);
      });

      const result = await adapter.downloadOps(0); // forceFromSeq0

      // Must perform the full download and return the snapshot used to rebuild local.
      expect(mockProvider.downloadFile).toHaveBeenCalledTimes(1);
      expect(result.snapshotState).toBeDefined();
    });

    it('(g) .bak recovery never promotes the corrupt primary rev to last-seen (heal cannot wedge)', async () => {
      // Regression: recovery serves the CORRUPT primary's rev (for the in-cycle
      // heal), and setLastServerSeq promotes staged revs. If the corrupt rev were
      // promoted, every later poll's pre-check would read "unchanged" and skip the
      // full download while the upload path (no .bak recovery) keeps failing on the
      // corrupt primary — sync wedged until another client rewrites the file.
      const CORRUPT_MAIN_REV = 'corrupt-main-rev-wedge';
      const backupData = createMockSyncData({ syncVersion: 2, recentOps: [] });
      const undecodableMain =
        getSyncFilePrefix({ isCompress: true, isEncrypt: false, modelVersion: 2 }) +
        'not-valid-gzip';
      mockProvider.downloadFile.and.callFake((path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.BACKUP_FILE) {
          return Promise.resolve({ dataStr: addPrefix(backupData), rev: 'bak-rev' });
        }
        return Promise.resolve({ dataStr: undecodableMain, rev: CORRUPT_MAIN_REV });
      });

      // Recovery download (nothing new to apply) + the caller persisting the
      // cursor — the promotion point that previously committed the corrupt rev.
      await adapter.downloadOps(2);
      await adapter.setLastServerSeq(2);

      crossPollBoundary();
      mockProvider.downloadFile.calls.reset();
      // The remote is still the same corrupt file.
      mockProvider.getFileRev.and.callFake(async (path: string) => {
        if (path === FILE_BASED_SYNC_CONSTANTS.SYNC_FILE) {
          return { rev: CORRUPT_MAIN_REV };
        }
        throw new RemoteFileNotFoundAPIError(path);
      });

      const result = await adapter.downloadOps(2);

      // Must NOT short-circuit on the corrupt rev: the full download re-recovers
      // and re-seeds the heal cache so a later upload can still heal the primary.
      expect(mockProvider.downloadFile).toHaveBeenCalled();
      expect(result.latestSeq).toBe(2);
    });
  });

  // ═══════════════════════════════════════════════════════════════════════════
  // SPAP-11: split-file ("Surgical sync") format
  // ═══════════════════════════════════════════════════════════════════════════
  describe('SPAP-11: split-file (Surgical sync) format', () => {
    const C = FILE_BASED_SYNC_CONSTANTS;
    const encryptedCfg: EncryptAndCompressCfg = {
      isEncrypt: true,
      isCompress: false,
    };
    const encryptionHandler = new EncryptAndCompressHandlerService();

    const encryptSplitFile = <T>(data: T): Promise<string> =>
      encryptionHandler.compressAndEncryptData(
        encryptedCfg,
        'test-password',
        data,
        C.SPLIT_FILE_VERSION,
      );

    const makeOpsFile = (o: Partial<FileBasedOpsFile> = {}): FileBasedOpsFile => ({
      version: 3,
      syncVersion: 1,
      schemaVersion: 1,
      vectorClock: { client1: 1 },
      lastModified: Date.now(),
      clientId: 'client1',
      recentOps: [],
      snapshotRef: { syncVersion: 1, vectorClock: { client1: 1 }, rev: 'state-rev-1' },
      ...o,
    });

    // Valid compact op (short-key encoded) so _compactToSyncOp() can decode it.
    const makeCompactOp = (over: Record<string, unknown> = {}): never =>
      ({
        id: 'op-1',
        c: 'client1',
        a: 'HA',
        o: 'ADD',
        e: 'TASK',
        d: 'task-1',
        v: { client1: 1 },
        t: Date.now(),
        s: 1,
        p: { title: 'Task 1' },
        ...over,
      }) as never;

    const makeStateFile = (o: Partial<FileBasedStateFile> = {}): FileBasedStateFile => ({
      version: 3,
      syncVersion: 1,
      schemaVersion: 1,
      vectorClock: { client1: 1 },
      lastModified: Date.now(),
      clientId: 'client1',
      state: { tasks: [] },
      ...o,
    });

    // Routes downloadFile by path; unknown paths 404.
    const routeDownloads = (map: Record<string, string>): void => {
      mockProvider.downloadFile.and.callFake(async (path: string) => {
        if (path in map) return { dataStr: map[path], rev: `${path}-rev` };
        throw new RemoteFileNotFoundAPIError(path);
      });
    };

    const recordUploads = (): void => {
      mockProvider.uploadFile.and.callFake(async (path: string) => ({
        rev: `${path}-newrev`,
      }));
    };

    const uploadedPaths = (): string[] =>
      mockProvider.uploadFile.calls.allArgs().map((args) => args[0] as string);

    beforeEach(() => {
      splitSyncEnabled = true;
      recordUploads();
      // No rev pre-check short-circuit by default.
      mockProvider.getFileRev.and.callFake(async () => {
        throw new RemoteFileNotFoundAPIError('no rev');
      });
    });

    for (const encrypted of [false, true]) {
      it(`requires an applied split baseline before even dedup acknowledgements (encrypted=${encrypted})`, async () => {
        const encode = (data: unknown): Promise<string> =>
          encrypted ? encryptSplitFile(data) : Promise.resolve(addPrefix(data, 3));
        const opsFile = makeOpsFile({
          recentOps: [makeCompactOp({ id: 'op-123', sv: 1 })],
        });
        const encodedOps = await encode(opsFile);
        const encodedState = await encode(makeStateFile());
        let rev = 'committed-rev';
        mockProvider.downloadFile.and.callFake(async (path: string) => {
          if (path === C.OPS_FILE) return { dataStr: encodedOps, rev };
          if (path === C.STATE_FILE) return { dataStr: encodedState, rev: 'state' };
          throw new RemoteFileNotFoundAPIError(path);
        });
        const subject = encrypted
          ? service.createAdapter(mockProvider, encryptedCfg, 'test-password')
          : adapter;
        const assertRefused = async (): Promise<void> => {
          await expectAsync(
            subject.uploadOps([createMockSyncOp()], 'client1'),
          ).toBeRejectedWithError(UploadRevToMatchMismatchAPIError);
          expect(mockProvider.uploadFile).not.toHaveBeenCalled();
        };
        await assertRefused(); // cold read with no committed revision
        const downloaded = await subject.downloadOps(0); // migration probe
        await assertRefused(); // warm but unapplied cache
        expect(await subject.getLastServerSeq()).toBe(0);
        await subject.setLastServerSeq(downloaded.latestSeq);
        expect(
          (await subject.uploadOps([createMockSyncOp()], 'client1')).results[0].accepted,
        ).toBe(true);
        service['_splitOpsCache'].clear();
        expect(
          (await subject.uploadOps([createMockSyncOp()], 'client1')).results[0].accepted,
        ).toBe(true);
        rev = 'changed-rev';
        await assertRefused();
        expect(await subject.getLastServerSeq()).toBe(downloaded.latestSeq);
      });
    }

    // Dropbox and OneDrive have no browser harness. Exercise the real adapter's
    // unchanged-revision optimization through their FileSyncProvider transport seam.
    for (const providerId of [SyncProviderId.Dropbox, SyncProviderId.OneDrive]) {
      for (const split of [false, true]) {
        it(`reads once after a clockless upgrade before trusting ${providerId}'s unchanged v${split ? 3 : 2} revision`, async () => {
          splitSyncEnabled = split;
          mockProvider.id = providerId;
          const subject = service.createAdapter(mockProvider, mockCfg, undefined);
          const path = split ? C.OPS_FILE : C.SYNC_FILE;
          const data = split
            ? makeOpsFile({ syncVersion: 3 })
            : createMockSyncData({ syncVersion: 3 });
          routeDownloads({
            [path]: addPrefix(data, split ? 3 : 2),
            ...(split ? { [C.STATE_FILE]: addPrefix(makeStateFile(), 3) } : {}),
          });
          const downloaded = await subject.downloadOps(0);
          await subject.setLastServerSeq(downloaded.latestSeq);
          service['_lastSeenVectorClocks'].clear();
          service['_splitOpsCache'].clear();
          service['_syncCycleCache'].clear();
          mockProvider.getFileRev.and.callFake(async (file: string) => {
            if (file === path) return { rev: `${path}-rev` };
            throw new RemoteFileNotFoundAPIError(file);
          });
          mockProvider.downloadFile.calls.reset();
          const first = await subject.downloadOps(downloaded.latestSeq);
          expect(mockProvider.downloadFile).toHaveBeenCalledWith(path);
          await subject.setLastServerSeq(first.latestSeq);
          service['_splitOpsCache'].clear();
          service['_syncCycleCache'].clear();
          mockProvider.downloadFile.calls.reset();
          await subject.downloadOps(first.latestSeq);
          expect(mockProvider.downloadFile).not.toHaveBeenCalled();
        });
      }
    }

    // (a) op-only sync uploads/downloads ONLY sync-ops.json and never snapshots.
    it('(a) op-only upload touches ONLY sync-ops.json and never calls getStateSnapshot()', async () => {
      // This upload follows an earlier applied download whose revision survived restart.
      service['_lastSeenRevs'].set(SyncProviderId.WebDAV, `${C.OPS_FILE}-rev`);
      const opsFile = makeOpsFile({ syncVersion: 3, recentOps: [] });
      routeDownloads({ [C.OPS_FILE]: addPrefix(opsFile, 3) });

      await adapter.uploadOps([createMockSyncOp()], 'client1');

      // Never builds a snapshot on the op-only path.
      expect(mockStateSnapshotService.getStateSnapshot).not.toHaveBeenCalled();
      // Every upload targeted the ops file or its SPAP-8 backup — never the
      // snapshot (sync-state.json) or legacy (sync-data.json) files.
      const paths = uploadedPaths();
      expect(paths).toContain(C.OPS_FILE);
      paths.forEach((p) => expect([C.OPS_FILE, C.OPS_BACKUP_FILE]).toContain(p as never));
      // Only the ops file was downloaded.
      mockProvider.downloadFile.calls.allArgs().forEach((args) => {
        expect(args[0]).toBe(C.OPS_FILE);
      });
    });

    it('(a) acknowledges an already-committed op retry without appending it again', async () => {
      // This upload follows an earlier applied download whose revision survived restart.
      service['_lastSeenRevs'].set(SyncProviderId.WebDAV, `${C.OPS_FILE}-rev`);
      const opsFile = makeOpsFile({
        syncVersion: 3,
        recentOps: [makeCompactOp({ id: 'op-123', sv: 3 })],
      });
      routeDownloads({ [C.OPS_FILE]: addPrefix(opsFile, 3) });

      const result = await adapter.uploadOps([createMockSyncOp()], 'client1');

      expect(result).toEqual({
        results: [{ opId: 'op-123', accepted: true }],
        latestSeq: 3,
      });
      expect(uploadedPaths()).toEqual([]);
    });

    it('(a) still heals a corrupt primary when every op is already in the recovered .bak', async () => {
      // .bak recovery hands back an ops file that ALREADY contains the pending op
      // (its PUT committed, then the response was lost). The all-duplicates
      // short-circuit must NOT fire here: this cycle's conditional overwrite is
      // the only thing that repairs the corrupt primary.
      const recovered = makeOpsFile({
        syncVersion: 3,
        recentOps: [makeCompactOp({ id: 'op-123', sv: 3 })],
      });
      mockProvider.downloadFile.and.callFake(async (path: string) => {
        if (path === C.OPS_BACKUP_FILE) {
          return { dataStr: addPrefix(recovered, 3), rev: 'ops-bak-rev' };
        }
        if (path === C.STATE_FILE) {
          return { dataStr: addPrefix(makeStateFile(), 3), rev: 'state-rev-1' };
        }
        throw new SyncDataCorruptedError('corrupt', C.OPS_FILE);
      });

      // A backup read must also be applied before it can heal the primary.
      const downloaded = await adapter.downloadOps(0);
      expect(downloaded.snapshotState).toEqual({ tasks: [] });
      expect(downloaded.gapDetected).toBeFalsy();
      await expectAsync(
        adapter.uploadOps([createMockSyncOp()], 'client1'),
      ).toBeRejectedWithError(UploadRevToMatchMismatchAPIError);
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();
      await adapter.setLastServerSeq(downloaded.latestSeq);
      await adapter.uploadOps([createMockSyncOp()], 'client1');

      expect(uploadedPaths()).toContain(C.OPS_FILE);
    });

    it('(a) never recovers over an ops file written in a NEWER format (#8764)', async () => {
      const newerOpsFile = {
        ...makeOpsFile({
          syncVersion: 3,
          recentOps: [],
        }),
        version: C.SPLIT_FILE_VERSION + 1,
      };
      routeDownloads({
        [C.OPS_FILE]: addPrefix(newerOpsFile, 3),
        [C.OPS_BACKUP_FILE]: addPrefix(makeOpsFile({ syncVersion: 2 }), 3),
      });

      await expectAsync(adapter.downloadOps(0)).toBeRejectedWith(
        jasmine.objectContaining({ isRemoteNewer: true }),
      );
      expect(mockProvider.downloadFile).not.toHaveBeenCalledWith(C.OPS_BACKUP_FILE);
    });

    it('(a) op-only download reads ONLY sync-ops.json (no sync-state.json fetch)', async () => {
      const opsFile = makeOpsFile({
        syncVersion: 5,
        recentOps: [makeCompactOp()],
      });
      routeDownloads({
        [C.OPS_FILE]: addPrefix(opsFile, 3),
        [C.STATE_FILE]: addPrefix(makeStateFile({ syncVersion: 1 }), 3),
      });

      await adapter.downloadOps(5, 'client2');

      const downloaded = mockProvider.downloadFile.calls
        .allArgs()
        .map((a) => a[0] as string);
      expect(downloaded).toContain(C.OPS_FILE);
      expect(downloaded).not.toContain(C.STATE_FILE);
      expect(mockStateSnapshotService.getStateSnapshot).not.toHaveBeenCalled();
    });

    it('(a1) identifies the split ops already represented by the snapshot', async () => {
      const snapshotClock = { client1: 4 };
      const remoteLastModified = 1_720_000_000_000;
      const opsFile = makeOpsFile({
        syncVersion: 5,
        vectorClock: { client1: 5 },
        lastModified: remoteLastModified,
        recentOps: [
          makeCompactOp({ id: 'op-in-snapshot', sv: 4, v: snapshotClock }),
          makeCompactOp({ id: 'op-after-snapshot', sv: 5, v: { client1: 5 } }),
        ],
        snapshotRef: { syncVersion: 4, vectorClock: snapshotClock },
      });
      routeDownloads({
        [C.OPS_FILE]: addPrefix(opsFile, 3),
        [C.STATE_FILE]: addPrefix(
          makeStateFile({ syncVersion: 4, vectorClock: snapshotClock }),
          3,
        ),
      });

      const result = await adapter.downloadOps(0, 'client2');

      expect(result.snapshotState).toBeDefined();
      expect(
        (result as { snapshotAppliedOpIds?: string[] }).snapshotAppliedOpIds,
      ).toEqual(['op-in-snapshot']);
      expect(result.snapshotVectorClock).toEqual(snapshotClock);
      expect((result as { remoteLastModified?: number }).remoteLastModified).toBe(
        remoteLastModified,
      );
    });

    // (a2) Regression: the split ops buffer floor is SPLIT_COMPACTION_THRESHOLD
    // (1000), so it routinely exceeds DOWNLOAD_PAGE_SIZE (500). A behind client
    // must receive the NEWEST ops in a single page — the old code returned only
    // the oldest `limit` ops with hasMore=true, and since the caller advances
    // sinceSeq by the returned index-based serverSeq while the adapter ignores
    // sinceSeq, it kept re-fetching the same oldest slice and never converged.
    it('(a2) split download delivers the newest ops when buffer exceeds the page size', async () => {
      const PAGE = 500;
      const total = 600;
      const recentOps = Array.from({ length: total }, (_, i) =>
        makeCompactOp({
          id: `op-${i + 1}`,
          d: `task-${i + 1}`,
          v: { client1: i + 1 },
          sv: i + 1,
        }),
      );
      const opsFile = makeOpsFile({
        syncVersion: total,
        vectorClock: { client1: total },
        recentOps,
        oldestOpSyncVersion: 1,
      });
      routeDownloads({ [C.OPS_FILE]: addPrefix(opsFile, 3) });

      const result = await adapter.downloadOps(1, 'client2', PAGE);

      expect(result.ops.length).toBe(total);
      expect(result.hasMore).toBe(false);
      expect(result.ops.some((o) => o.op.id === 'op-600')).toBe(true);
    });

    // #10119: the download service compares serverSeq with the persisted cursor
    // (the syncVersion of the last processed file), so it must be the version
    // the op was written at, not its array position.
    it('(a2b) split download exposes each op sv as serverSeq (#10119)', async () => {
      const opsFile = makeOpsFile({
        syncVersion: 9,
        vectorClock: { client1: 3 },
        recentOps: [
          makeCompactOp({ id: 'legacy', v: { client1: 1 } }),
          makeCompactOp({ id: 'op-a', v: { client1: 2 }, sv: 7 }),
          makeCompactOp({ id: 'op-b', v: { client1: 3 }, sv: 9 }),
        ],
      });
      routeDownloads({ [C.OPS_FILE]: addPrefix(opsFile, 3) });

      const result = await adapter.downloadOps(9, 'client2');

      expect(result.ops.map((o) => [o.op.id, o.serverSeq])).toEqual([
        ['legacy', 9],
        ['op-a', 7],
        ['op-b', 9],
      ]);
    });

    // (a3) SPAP-33: a short ops buffer (fewer than SPLIT_COMPACTION_THRESHOLD ops)
    // still signals a gap and loads the snapshot when the oldest retained op is
    // past sinceSeq+1. The old `recentOps.length >= SPLIT_COMPACTION_THRESHOLD`
    // clause suppressed this, so a behind client applied ops without the snapshot
    // base and silently diverged.
    it('(a3) split download detects gap + loads snapshot for a short trimmed buffer', async () => {
      const shortOps = Array.from({ length: 3 }, (_, i) =>
        makeCompactOp({ id: `op-${i + 1}`, d: `task-${i + 1}`, sv: 10 }),
      );
      const opsFile = makeOpsFile({
        syncVersion: 20,
        vectorClock: { client1: 20 },
        recentOps: shortOps,
        oldestOpSyncVersion: 10, // oldest sv=10, far past sinceSeq+1
      });
      routeDownloads({
        [C.OPS_FILE]: addPrefix(opsFile, 3),
        [C.STATE_FILE]: addPrefix(makeStateFile({ syncVersion: 1 }), 3),
      });

      const result = await adapter.downloadOps(2, 'client2'); // sinceSeq=2, oldest=10

      expect(result.gapDetected).toBe(true);
      expect(result.snapshotState).toBeDefined();
    });

    // (a4) Same review follow-up as the single-file path: a strictly-dominating
    // (GREATER_THAN) remote clock is NOT proof this client received the ops that
    // a snapshot reset compacted into sync-state.json, so a syncVersion
    // regression must flag a gap. The split fork originally suppressed on
    // EQUAL || GREATER_THAN and silently diverged.
    it('(a4) split download flags a gap when a dominating-clock reset compacted ops the client had not yet seen', async () => {
      // First download establishes expected syncVersion (5) + last-seen clock.
      routeDownloads({
        [C.OPS_FILE]: addPrefix(
          makeOpsFile({
            syncVersion: 5,
            vectorClock: { client1: 5 },
            recentOps: [makeCompactOp({ sv: 5, v: { client1: 5 } })],
            oldestOpSyncVersion: 5,
          }),
          3,
        ),
      });
      await adapter.downloadOps(5, 'client2');
      await adapter.setLastServerSeq(5);

      // A strictly-ahead client snapshot-reset the folder (compacting ops this
      // client never saw into the snapshot) and then made one more edit.
      const stateFile = makeStateFile({
        syncVersion: 1,
        vectorClock: { client1: 6 },
      });
      const opsFile = makeOpsFile({
        syncVersion: 2,
        vectorClock: { client1: 7 }, // GREATER_THAN last-seen {client1: 5}
        recentOps: [makeCompactOp({ id: 'op-post-reset', sv: 2, v: { client1: 7 } })],
        oldestOpSyncVersion: 2,
        snapshotRef: { syncVersion: 1, vectorClock: { client1: 6 }, rev: 'state-rev-x' },
      });
      routeDownloads({
        [C.OPS_FILE]: addPrefix(opsFile, 3),
        [C.STATE_FILE]: addPrefix(stateFile, 3),
      });

      const result = await adapter.downloadOps(5, 'client2');

      expect(result.gapDetected).toBe(true);
      expect(result.snapshotState).toBeDefined();
    });

    it('(a5) split download keeps reset metadata pending when snapshot application is cancelled', async () => {
      routeDownloads({
        [C.OPS_FILE]: addPrefix(
          makeOpsFile({
            syncVersion: 5,
            vectorClock: { original: 5 },
            recentOps: [makeCompactOp({ id: 'op-5', sv: 5, v: { original: 5 } })],
          }),
          3,
        ),
      });
      await adapter.downloadOps(0, 'local-client');
      await adapter.setLastServerSeq(5);

      const resetClock = { reset: 1 };
      routeDownloads({
        [C.OPS_FILE]: addPrefix(
          makeOpsFile({
            syncVersion: 1,
            vectorClock: resetClock,
            recentOps: [],
            snapshotRef: { syncVersion: 1, vectorClock: resetClock },
          }),
          3,
        ),
        [C.STATE_FILE]: addPrefix(
          makeStateFile({ syncVersion: 1, vectorClock: resetClock }),
          3,
        ),
      });
      expect((await adapter.downloadOps(5, 'local-client')).gapDetected).toBe(true);
      await adapter.downloadOps(0, 'local-client');
      // No setLastServerSeq: the user cancelled applying the remote snapshot.

      const advancedClock = { reset: 2 };
      routeDownloads({
        [C.OPS_FILE]: addPrefix(
          makeOpsFile({
            syncVersion: 2,
            vectorClock: advancedClock,
            recentOps: [
              makeCompactOp({
                id: 'op-after-reset',
                sv: 2,
                v: advancedClock,
              }),
            ],
            snapshotRef: { syncVersion: 1, vectorClock: resetClock },
          }),
          3,
        ),
        [C.STATE_FILE]: addPrefix(
          makeStateFile({ syncVersion: 1, vectorClock: resetClock }),
          3,
        ),
      });

      const result = await adapter.downloadOps(5, 'local-client');

      expect(result.gapDetected).toBe(true);
    });

    // (b) compaction triggers when the buffer exceeds MAX_RECENT_OPS, writing
    // state THEN ops.
    it('(b) compaction past MAX_RECENT_OPS writes sync-state.json BEFORE sync-ops.json', async () => {
      // This upload follows an earlier applied download whose revision survived restart.
      service['_lastSeenRevs'].set(SyncProviderId.WebDAV, `${C.OPS_FILE}-rev`);
      const many = Array.from({ length: C.MAX_RECENT_OPS }, () => ({ sv: 1 }) as never);
      const opsFile = makeOpsFile({ syncVersion: 5, recentOps: many });
      routeDownloads({
        [C.OPS_FILE]: addPrefix(opsFile, 3),
        [C.STATE_FILE]: addPrefix(makeStateFile({ syncVersion: 1 }), 3),
      });

      await adapter.uploadOps([createMockSyncOp()], 'client1');

      // Compaction builds a fresh snapshot.
      expect(mockStateSnapshotService.getStateSnapshot).toHaveBeenCalled();
      const paths = uploadedPaths();
      const stateIdx = paths.indexOf(C.STATE_FILE);
      const opsIdx = paths.lastIndexOf(C.OPS_FILE);
      expect(stateIdx).toBeGreaterThanOrEqual(0);
      expect(opsIdx).toBeGreaterThanOrEqual(0);
      // sync-state.json is written before the ops file that references it.
      expect(stateIdx).toBeLessThan(opsIdx);
    });

    it('(b) encrypted compaction rejects a plaintext state file without writing', async () => {
      // This upload follows an earlier applied download whose revision survived restart.
      service['_lastSeenRevs'].set(SyncProviderId.WebDAV, `${C.OPS_FILE}-rev`);
      const many = Array.from({ length: C.MAX_RECENT_OPS }, () => ({ sv: 1 }) as never);
      const opsFile = makeOpsFile({ syncVersion: 5, recentOps: many });
      routeDownloads({
        [C.OPS_FILE]: await encryptSplitFile(opsFile),
        [C.STATE_FILE]: addPrefix(makeStateFile({ syncVersion: 1 }), 3),
      });
      const encryptedAdapter = service.createAdapter(
        mockProvider,
        encryptedCfg,
        'test-password',
      );

      await expectAsync(
        encryptedAdapter.uploadOps([createMockSyncOp()], 'client1'),
      ).toBeRejectedWithError(PlaintextWhenEncryptionExpectedError);

      expect(mockProvider.uploadFile).not.toHaveBeenCalled();
    });

    // (b2) Review regression: once the folder is past SPLIT_COMPACTION_THRESHOLD but
    // still under MAX_RECENT_OPS, op-bearing syncs must stay cheap (no snapshot
    // rebuild). The old code triggered compaction at SPLIT_COMPACTION_THRESHOLD, so
    // it recompacted on EVERY op-bearing sync once the folder crossed 1000.
    it('(b2) does NOT recompact on every op-bearing sync between the threshold and the cap', async () => {
      service['_lastSeenRevs'].set(SyncProviderId.WebDAV, 'ops-5');
      // Buffer sits between the trim target (1000) and the trigger (2000).
      const between = C.SPLIT_COMPACTION_THRESHOLD + 200;
      let remoteOps = {
        dataStr: addPrefix(
          makeOpsFile({
            syncVersion: 5,
            recentOps: Array.from({ length: between }, () => ({ sv: 1 }) as never),
          }),
          3,
        ),
        rev: 'ops-5',
      };
      mockProvider.downloadFile.and.callFake(async (path: string) => {
        if (path === C.OPS_FILE) return remoteOps;
        throw new RemoteFileNotFoundAPIError(path);
      });
      let revision = 5;
      mockProvider.uploadFile.and.callFake(async (path: string, dataStr: string) => {
        const rev = `ops-${++revision}`;
        if (path === C.OPS_FILE) remoteOps = { dataStr, rev };
        return { rev };
      });

      // Two consecutive op-bearing syncs, each appending one op (1201, then 1202) —
      // both still under MAX_RECENT_OPS, so neither may rebuild the snapshot.
      for (let sync = 0; sync < 2; sync++) {
        await adapter.uploadOps([createMockSyncOp({ id: `op-${sync}` })], 'client1');
      }

      // At most one snapshot build across both syncs — ideally zero here.
      expect(mockStateSnapshotService.getStateSnapshot.calls.count()).toBeLessThanOrEqual(
        1,
      );
      expect(mockStateSnapshotService.getStateSnapshot).not.toHaveBeenCalled();
    });

    // (c) crash between the two writes (state written, ops write failed) recovers.
    it('(c) recovers from state-backup when sync-state.json is newer than snapshotRef (crash between writes)', async () => {
      // Old ops file references snapshot syncVersion 1; sync-state.json was
      // overwritten to syncVersion 2 (unreferenced); .bak still holds v1.
      const opsFile = makeOpsFile({
        syncVersion: 5,
        recentOps: [makeCompactOp()],
        snapshotRef: { syncVersion: 1, vectorClock: { client1: 1 }, rev: 'sr1' },
      });
      routeDownloads({
        [C.OPS_FILE]: addPrefix(opsFile, 3),
        [C.STATE_FILE]: addPrefix(
          makeStateFile({
            syncVersion: 2,
            vectorClock: { client1: 2 },
            state: { tasks: ['from-new-unreferenced'] },
          }),
          3,
        ),
        [C.STATE_BACKUP_FILE]: addPrefix(
          makeStateFile({
            syncVersion: 1,
            vectorClock: { client1: 1 },
            state: { tasks: ['from-bak'] },
          }),
          3,
        ),
      });

      const res = await adapter.downloadOps(0, 'client2');

      // No throw, no conflict — recovered the referenced snapshot from .bak.
      expect(res.snapshotState).toBeDefined();
      expect((res.snapshotState as { tasks: string[] }).tasks).toEqual(['from-bak']);
    });

    it('(c) does not adopt a v3 backup over a v4 state file', async () => {
      routeDownloads({
        [C.OPS_FILE]: addPrefix(makeOpsFile(), 3),
        [C.STATE_FILE]: addPrefix({ ...makeStateFile(), version: 4 }, 4),
        [C.STATE_BACKUP_FILE]: addPrefix(makeStateFile(), 3),
      });

      await expectAsync(adapter.downloadOps(0, 'client2')).toBeRejectedWith(
        jasmine.objectContaining({ isRemoteNewer: true }),
      );
      expect(mockProvider.downloadFile).not.toHaveBeenCalledWith(C.STATE_BACKUP_FILE);
    });

    it('(c) does not adopt a v3 fixed state file over a v4 immutable snapshot', async () => {
      const genFile = 'sync-state__1__future.json';
      routeDownloads({
        [C.OPS_FILE]: addPrefix(
          makeOpsFile({
            snapshotRef: {
              syncVersion: 1,
              vectorClock: { client1: 1 },
              rev: 'state-rev-1',
              file: genFile,
            },
          }),
          3,
        ),
        [genFile]: addPrefix({ ...makeStateFile(), version: 4 }, 4),
        [C.STATE_FILE]: addPrefix(makeStateFile(), 3),
      });

      await expectAsync(adapter.downloadOps(0, 'client2')).toBeRejectedWith(
        jasmine.objectContaining({ isRemoteNewer: true }),
      );
      expect(mockProvider.downloadFile).not.toHaveBeenCalledWith(C.STATE_FILE);
    });

    it('(c) aborts compaction before overwriting a v4 fixed state file', async () => {
      // This upload follows an earlier applied download whose revision survived restart.
      service['_lastSeenRevs'].set(SyncProviderId.WebDAV, `${C.OPS_FILE}-rev`);
      const recentOps = Array.from({ length: C.MAX_RECENT_OPS }, (_, i) =>
        makeCompactOp({ id: `op-${i}`, sv: i + 1 }),
      );
      routeDownloads({
        [C.OPS_FILE]: addPrefix(makeOpsFile({ syncVersion: 2000, recentOps }), 3),
        [C.STATE_FILE]: addPrefix({ ...makeStateFile(), version: 4 }, 4),
      });

      await expectAsync(
        adapter.uploadOps([createMockSyncOp({ id: 'fresh-op' })], 'client1'),
      ).toBeRejectedWith(jasmine.objectContaining({ isRemoteNewer: true }));
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();
    });

    it('(c) encrypted download rejects a plaintext state file without adopting its backup', async () => {
      const opsFile = makeOpsFile({
        syncVersion: 5,
        recentOps: [makeCompactOp()],
        snapshotRef: { syncVersion: 1, vectorClock: { client1: 1 }, rev: 'sr1' },
      });
      routeDownloads({
        [C.OPS_FILE]: await encryptSplitFile(opsFile),
        [C.STATE_FILE]: addPrefix(makeStateFile({ syncVersion: 1 }), 3),
        [C.STATE_BACKUP_FILE]: await encryptSplitFile(
          makeStateFile({
            syncVersion: 1,
            vectorClock: { client1: 1 },
            state: { tasks: ['must-not-be-adopted'] },
          }),
        ),
      });
      const encryptedAdapter = service.createAdapter(
        mockProvider,
        encryptedCfg,
        'test-password',
      );

      await expectAsync(encryptedAdapter.downloadOps(0, 'client2')).toBeRejectedWithError(
        PlaintextWhenEncryptionExpectedError,
      );

      const downloadedPaths = mockProvider.downloadFile.calls
        .allArgs()
        .map((args) => args[0] as string);
      expect(downloadedPaths).not.toContain(C.STATE_BACKUP_FILE);
    });

    it('(c2) encrypted download rejects a plaintext immutable snapshot without falling back', async () => {
      // The #9040 gen snapshot is the PRIMARY source once referenced, so a
      // plaintext one must abort like the fixed file — not silently fall back
      // to sync-state.json and mask the downgrade signal.
      const GEN_FILE = 'sync-state-1-tampered.json';
      const opsFile = makeOpsFile({
        syncVersion: 5,
        recentOps: [makeCompactOp()],
        snapshotRef: {
          syncVersion: 1,
          vectorClock: { client1: 1 },
          rev: 'sr1',
          file: GEN_FILE,
        },
      });
      routeDownloads({
        [C.OPS_FILE]: await encryptSplitFile(opsFile),
        [GEN_FILE]: addPrefix(makeStateFile({ syncVersion: 1 }), 3),
        // A perfectly valid encrypted fixed file that WOULD ref-validate — the
        // rejection must fire before it is even consulted.
        [C.STATE_FILE]: await encryptSplitFile(
          makeStateFile({ syncVersion: 1, vectorClock: { client1: 1 } }),
        ),
      });
      const encryptedAdapter = service.createAdapter(
        mockProvider,
        encryptedCfg,
        'test-password',
      );

      await expectAsync(encryptedAdapter.downloadOps(0, 'client2')).toBeRejectedWithError(
        PlaintextWhenEncryptionExpectedError,
      );

      const downloadedPaths = mockProvider.downloadFile.calls
        .allArgs()
        .map((args) => args[0] as string);
      expect(downloadedPaths).toContain(GEN_FILE);
      expect(downloadedPaths).not.toContain(C.STATE_FILE);
    });

    // (d) snapshotRef mismatch (and no usable backup) is treated as a gap.
    it('(d) snapshotRef mismatch with no backup signals a gap (full re-download)', async () => {
      const opsFile = makeOpsFile({
        syncVersion: 5,
        recentOps: [makeCompactOp()],
        snapshotRef: { syncVersion: 5, vectorClock: { client1: 5 }, rev: 'sr5' },
      });
      routeDownloads({
        [C.OPS_FILE]: addPrefix(opsFile, 3),
        // On-disk snapshot is stale (syncVersion 3) → does not match ref (5).
        [C.STATE_FILE]: addPrefix(makeStateFile({ syncVersion: 3 }), 3),
        // no .bak
      });

      const res = await adapter.downloadOps(0, 'client2');

      expect(res.gapDetected).toBe(true);
      expect(res.snapshotState).toBeUndefined();
    });

    // #9040: an ops file with snapshotRef.file reads the immutable snapshot in
    // PREFERENCE to the fixed sync-state.json (which a concurrent compactor may
    // have clobbered with a different generation).
    it('#9040 prefers the immutable snapshotRef.file over the fixed sync-state.json', async () => {
      const clock = { client1: 5 };
      const opsFile = makeOpsFile({
        syncVersion: 5,
        recentOps: [makeCompactOp()],
        snapshotRef: {
          syncVersion: 5,
          vectorClock: clock,
          rev: 'sr5',
          file: 'sync-state__5__client1.json',
        },
      });
      routeDownloads({
        [C.OPS_FILE]: addPrefix(opsFile, 3),
        ['sync-state__5__client1.json']: addPrefix(
          makeStateFile({
            syncVersion: 5,
            vectorClock: clock,
            state: { tasks: ['from-immutable'] },
          }),
          3,
        ),
        // A concurrent compactor clobbered the fixed file with another generation.
        [C.STATE_FILE]: addPrefix(
          makeStateFile({
            syncVersion: 5,
            vectorClock: { client2: 5 },
            state: { tasks: ['clobbered'] },
          }),
          3,
        ),
      });

      const res = await adapter.downloadOps(0, 'client2');

      expect(res.gapDetected).toBeFalsy();
      expect((res.snapshotState as { tasks: string[] }).tasks).toEqual([
        'from-immutable',
      ]);
    });

    // #9040: when the immutable snapshot is missing (e.g. an over-eager GC or a
    // provider hiccup), fall back to the dual-written fixed sync-state.json.
    it('#9040 falls back to sync-state.json when the immutable snapshot is missing', async () => {
      const clock = { client1: 5 };
      const opsFile = makeOpsFile({
        syncVersion: 5,
        recentOps: [makeCompactOp()],
        snapshotRef: {
          syncVersion: 5,
          vectorClock: clock,
          rev: 'sr5',
          file: 'sync-state__5__client1.json',
        },
      });
      routeDownloads({
        [C.OPS_FILE]: addPrefix(opsFile, 3),
        // Immutable file absent (404) → fall back to the fixed compat snapshot.
        [C.STATE_FILE]: addPrefix(
          makeStateFile({
            syncVersion: 5,
            vectorClock: clock,
            state: { tasks: ['from-compat'] },
          }),
          3,
        ),
      });

      const res = await adapter.downloadOps(0, 'client2');

      expect(res.gapDetected).toBeFalsy();
      expect((res.snapshotState as { tasks: string[] }).tasks).toEqual(['from-compat']);
    });

    // (e) legacy v2 sync-data.json migrates in place: state+ops written, tombstone
    // over sync-data.json, .bak neutralized, sync-data.json NOT removed.
    it('(e) migrates legacy v2 sync-data.json to split format with a v3 tombstone', async () => {
      const snapshotBaseClock = { client1: 4 };
      const legacy = createMockSyncData({
        syncVersion: 7,
        vectorClock: { client1: 7 },
        snapshotBaseClock,
        recentOps: [],
        state: { tasks: ['legacy'] },
      });
      routeDownloads({
        [C.SYNC_FILE]: addPrefix(legacy, 2),
        // ops/state files not present yet
      });

      await expectAsync(
        adapter.uploadOps([createMockSyncOp()], 'client1'),
      ).toBeRejectedWithError(UploadRevToMatchMismatchAPIError);

      const paths = uploadedPaths();
      for (const [path, encoded] of mockProvider.uploadFile.calls.allArgs()) {
        if (path === C.OPS_FILE) {
          expect(parseWithPrefix(encoded as string).snapshotBaseClock).toEqual(
            snapshotBaseClock,
          );
        }
      }
      // A conditional pending marker is acquired first. State is then written,
      // followed by the legacy tombstone and the finalized ops commit point.
      const stateIdx = paths.indexOf(C.STATE_FILE);
      const pendingOpsIdx = paths.indexOf(C.OPS_FILE);
      const tombIdx = paths.indexOf(C.SYNC_FILE);
      const finalizedOpsIdx = paths.findIndex(
        (path, index) => path === C.OPS_FILE && index > tombIdx,
      );
      expect(stateIdx).toBeGreaterThanOrEqual(0);
      expect(pendingOpsIdx).toBeGreaterThanOrEqual(0);
      expect(tombIdx).toBeGreaterThanOrEqual(0);
      expect(finalizedOpsIdx).toBeGreaterThanOrEqual(0);
      expect(pendingOpsIdx).toBeLessThan(stateIdx);
      expect(stateIdx).toBeLessThan(tombIdx);
      expect(tombIdx).toBeLessThan(finalizedOpsIdx);

      // sync-data.json overwritten with a v3 split tombstone (never removed).
      expect(mockProvider.removeFile).not.toHaveBeenCalled();
      const tombCall = mockProvider.uploadFile.calls
        .allArgs()
        .find((a) => a[0] === C.SYNC_FILE);
      expect(tombCall![2]).toBe(`${C.SYNC_FILE}-rev`);
      expect(tombCall![3]).toBe(false);
      const tomb = parseWithPrefix(tombCall![1] as string) as unknown as {
        version: number;
        format: string;
      };
      expect(tomb.version).toBe(C.SPLIT_FILE_VERSION);
      expect(tomb.format).toBe(C.SPLIT_TOMBSTONE_FORMAT);

      // .bak neutralized to a v3 tombstone too — and BEFORE the tombstone write,
      // so a crash in between leaves a valid v2 primary (nothing stale to
      // recover) instead of a tombstone + live v2 .bak that an OFF client's
      // SPAP-8 recovery would resurrect over the tombstone.
      const bakIdx = paths.indexOf(C.BACKUP_FILE);
      expect(bakIdx).toBeGreaterThanOrEqual(0);
      expect(bakIdx).toBeLessThan(tombIdx);
      const bakCall = mockProvider.uploadFile.calls
        .allArgs()
        .find((a) => a[0] === C.BACKUP_FILE);
      const bak = parseWithPrefix(bakCall![1] as string) as unknown as {
        version: number;
      };
      expect(bak.version).toBe(C.SPLIT_FILE_VERSION);
      routeDownloads(
        Object.fromEntries(
          mockProvider.uploadFile.calls
            .allArgs()
            .map(([path, encoded]) => [path, encoded]),
        ),
      );
      const migrated = await adapter.downloadOps(0);
      await adapter.setLastServerSeq(migrated.latestSeq);
      expect(
        (await adapter.uploadOps([createMockSyncOp()], 'client1')).results[0].accepted,
      ).toBe(true);
    });

    // #10973: migration copies recentOps unchanged, so it must carry the v2
    // certification; dropping it would flag every migrated reader at oldest-1.
    it('#10973 carries oldestBatchComplete from legacy v2 into the migrated ops file', async () => {
      const recentOps = [makeCompactOp({ id: 'op-6', sv: 6 })];
      const legacy = createMockSyncData({
        syncVersion: 7,
        vectorClock: { client1: 7 },
        recentOps,
        oldestOpSyncVersion: 6,
        oldestBatchComplete: true,
        state: { tasks: ['legacy'] },
      });
      routeDownloads({ [C.SYNC_FILE]: addPrefix(legacy, 2) });

      await expectAsync(
        adapter.uploadOps([createMockSyncOp()], 'client1'),
      ).toBeRejectedWithError(UploadRevToMatchMismatchAPIError);

      const opsWrites = mockProvider.uploadFile.calls
        .allArgs()
        .filter(([path]) => path === C.OPS_FILE)
        .map(([, encoded]) => parseWithPrefix(encoded as string));
      // Pending marker and finalized commit point both carry it.
      expect(opsWrites.length).toBe(2);
      for (const ops of opsWrites) {
        expect(ops.recentOps).toEqual(recentOps);
        expect(ops.oldestBatchComplete).toBe(true);
      }
    });

    it('(e2) resumes a pending migration marker after restart before appending ops', async () => {
      const legacy = createMockSyncData({
        syncVersion: 7,
        vectorClock: { client1: 7 },
        recentOps: [makeCompactOp({ id: 'legacy-op', sv: 7 })],
        state: { tasks: ['legacy'] },
      });
      const pendingOps = makeOpsFile({
        syncVersion: 7,
        vectorClock: { client1: 7 },
        recentOps: legacy.recentOps,
        snapshotRef: { syncVersion: 7, vectorClock: { client1: 7 } },
        migration: {
          status: 'pending',
          legacyRev: `${C.SYNC_FILE}-rev`,
        },
      });
      routeDownloads({
        [C.SYNC_FILE]: addPrefix(legacy, 2),
        [C.OPS_FILE]: addPrefix(pendingOps, 3),
        [C.STATE_FILE]: addPrefix(
          makeStateFile({
            syncVersion: 7,
            vectorClock: { client1: 7 },
            state: { tasks: ['legacy'] },
          }),
          3,
        ),
      });

      const resumed = await adapter.downloadOps(0);
      await adapter.setLastServerSeq(resumed.latestSeq);
      await adapter.uploadOps([createMockSyncOp()], 'client1');

      const paths = uploadedPaths();
      expect(paths).toContain(C.SYNC_FILE);
      const opsUploads = mockProvider.uploadFile.calls
        .allArgs()
        .filter((args) => args[0] === C.OPS_FILE);
      expect(opsUploads.length).toBeGreaterThanOrEqual(2);
      const finalized = parseWithPrefix(
        opsUploads[opsUploads.length - 1][1] as string,
      ) as unknown as FileBasedOpsFile;
      expect(finalized.migration).toBeUndefined();
      expect(finalized.recentOps.some((op) => op.id === 'legacy-op')).toBe(true);
    });

    it('(e2b) resumes a pending migration during the next download cycle', async () => {
      const clock = { client1: 7 };
      const legacy = createMockSyncData({
        syncVersion: 7,
        vectorClock: clock,
        state: { tasks: ['legacy'] },
      });
      const pendingOps = makeOpsFile({
        syncVersion: 7,
        vectorClock: clock,
        snapshotRef: { syncVersion: 7, vectorClock: clock },
        migration: {
          status: 'pending',
          legacyRev: `${C.SYNC_FILE}-rev`,
        },
      });
      routeDownloads({
        [C.SYNC_FILE]: addPrefix(legacy, 2),
        [C.OPS_FILE]: addPrefix(pendingOps, 3),
        [C.STATE_FILE]: addPrefix(
          makeStateFile({
            syncVersion: 7,
            vectorClock: clock,
            state: { tasks: ['legacy'] },
          }),
          3,
        ),
      });

      const result = await adapter.downloadOps(0, 'client2');

      expect(result.snapshotState).toBeDefined();
      expect(uploadedPaths()).toContain(C.SYNC_FILE);
      const finalizedMarker = mockProvider.uploadFile.calls
        .allArgs()
        .filter((args) => args[0] === C.OPS_FILE)
        .map((args) => parseWithPrefix(args[1] as string) as unknown as FileBasedOpsFile)
        .find((opsFile) => opsFile.migration === undefined);
      expect(finalizedMarker).toBeDefined();
    });

    it('(e2c) aborts a pending split migration resume without writing when the target changes mid-download', async () => {
      // The split-format DOWNLOAD path resumes a crashed migration by writing
      // remote files. Task 2's in-flight guard must cover it too: a target
      // switch during the download must abort those writes.
      const clock = { client1: 7 };
      const legacy = createMockSyncData({
        syncVersion: 7,
        vectorClock: clock,
        state: { tasks: ['legacy'] },
      });
      const pendingOps = makeOpsFile({
        syncVersion: 7,
        vectorClock: clock,
        snapshotRef: { syncVersion: 7, vectorClock: clock },
        migration: { status: 'pending', legacyRev: `${C.SYNC_FILE}-rev` },
      });
      const map: Record<string, string> = {
        [C.SYNC_FILE]: addPrefix(legacy, 2),
        [C.OPS_FILE]: addPrefix(pendingOps, 3),
        [C.STATE_FILE]: addPrefix(
          makeStateFile({
            syncVersion: 7,
            vectorClock: clock,
            state: { tasks: ['legacy'] },
          }),
          3,
        ),
      };
      // Simulate a concurrent target switch during the download (before the
      // migration-resume writes) by bumping the generation on the first read.
      let bumped = false;
      mockProvider.downloadFile.and.callFake(async (path: string) => {
        if (!bumped) {
          bumped = true;
          service.invalidateAllTargets();
        }
        if (path in map) return { dataStr: map[path], rev: `${path}-rev` };
        throw new RemoteFileNotFoundAPIError(path);
      });

      await expectAsync(adapter.downloadOps(0, 'client2')).toBeRejectedWithError(
        FileSyncTargetChangedError,
      );
      // No migration-resume write reached the (now switched) target.
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();
    });

    it('(e3) retries migration from a newer legacy revision instead of tombstoning over it', async () => {
      const legacyV7 = createMockSyncData({
        syncVersion: 7,
        vectorClock: { legacy: 7 },
        recentOps: [makeCompactOp({ id: 'legacy-v7', sv: 7, v: { legacy: 7 } })],
        state: { tasks: ['v7'] },
      });
      const legacyV8 = createMockSyncData({
        syncVersion: 8,
        vectorClock: { legacy: 8 },
        recentOps: [makeCompactOp({ id: 'legacy-v8', sv: 8, v: { legacy: 8 } })],
        state: { tasks: ['v8'] },
      });
      let legacyData: unknown = legacyV7;
      let legacyRev = 'legacy-rev-7';
      let stateData: unknown;
      let stateRev = 'state-rev-0';
      let opsData: unknown;
      let opsRev: string | undefined;
      let revCounter = 0;
      let firstTombstoneAttempt = true;

      mockProvider.downloadFile.and.callFake(async (path: string) => {
        if (path === C.SYNC_FILE) {
          return { dataStr: addPrefix(legacyData, 2), rev: legacyRev };
        }
        if (path === C.OPS_FILE) {
          if (!opsData || !opsRev) throw new RemoteFileNotFoundAPIError(path);
          return { dataStr: addPrefix(opsData, 3), rev: opsRev };
        }
        if (path === C.STATE_FILE && stateData) {
          return { dataStr: addPrefix(stateData, 3), rev: stateRev };
        }
        throw new RemoteFileNotFoundAPIError(path);
      });
      mockProvider.uploadFile.and.callFake(
        async (
          path: string,
          dataStr: string,
          revToMatch: string | null,
          isForceOverwrite?: boolean,
        ) => {
          if (path === C.STATE_FILE) {
            stateData = parseWithPrefix(dataStr);
            stateRev = `state-rev-${++revCounter}`;
            return { rev: stateRev };
          }
          if (path === C.OPS_FILE) {
            if (
              (!opsRev && revToMatch !== null) ||
              (opsRev && revToMatch !== opsRev && !isForceOverwrite)
            ) {
              throw new UploadRevToMatchMismatchAPIError();
            }
            opsData = parseWithPrefix(dataStr);
            opsRev = `ops-rev-${++revCounter}`;
            return { rev: opsRev };
          }
          if (path === C.SYNC_FILE) {
            if (firstTombstoneAttempt) {
              firstTombstoneAttempt = false;
              // A legacy writer wins the race after the migrator's first read.
              legacyData = legacyV8;
              legacyRev = 'legacy-rev-8';
              if (!isForceOverwrite) {
                throw new UploadRevToMatchMismatchAPIError();
              }
            }
            legacyData = parseWithPrefix(dataStr);
            legacyRev = `legacy-rev-${++revCounter}`;
            return { rev: legacyRev };
          }
          return { rev: `${path}-rev-${++revCounter}` };
        },
      );

      await expectAsync(
        adapter.uploadOps([createMockSyncOp()], 'client1'),
      ).toBeRejectedWithError(UploadRevToMatchMismatchAPIError);
      const migrated = await adapter.downloadOps(0);
      await adapter.setLastServerSeq(migrated.latestSeq);
      await adapter.uploadOps([createMockSyncOp()], 'client1');

      const finalState = stateData as FileBasedStateFile;
      const finalOps = opsData as FileBasedOpsFile;
      expect(finalState.syncVersion).toBe(8);
      expect((finalState.state as { tasks: string[] }).tasks).toEqual(['v8']);
      expect(finalOps.migration).toBeUndefined();
      expect(finalOps.recentOps.some((op) => op.id === 'legacy-v8')).toBe(true);
      expect(finalOps.recentOps.some((op) => op.id === 'op-123')).toBe(true);
    });

    // (f) setting-OFF client seeing the tombstone raises the actionable notice
    // and does NOT upload/diverge.
    it('(f) OFF client hitting a split tombstone surfaces the enable-setting notice and does not upload', async () => {
      splitSyncEnabled = false; // setting OFF for this client
      const tombstone = {
        version: 3,
        format: 'split',
        migratedAt: Date.now(),
        note: 'x',
      };
      routeDownloads({ [C.SYNC_FILE]: addPrefix(tombstone, 3) });

      await expectAsync(adapter.downloadOps(0)).toBeRejectedWithError(
        SplitSyncFormatDetectedError,
      );

      expect(mockSnackService.open).toHaveBeenCalledWith({
        type: 'ERROR',
        msg: T.F.SYNC.S.SPLIT_FORMAT_ENABLE_SETTING,
      });
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();
    });

    // (g) SPAP-11 Q4: migration crash window. sync-data.json is still a valid v2
    // file but sync-ops.json already exists (crash after the ops commit, before
    // the tombstone write). An OFF client must NOT proceed on the stale v2 file;
    // the ops-file probe surfaces the enable-setting notice and pauses.
    it('(g) OFF client sees v2 sync-data.json + an existing sync-ops.json → notice, no upload', async () => {
      splitSyncEnabled = false; // setting OFF for this client
      const legacyV2 = {
        version: 2,
        syncVersion: 1,
        schemaVersion: 1,
        vectorClock: { client1: 1 },
        lastModified: Date.now(),
        clientId: 'client1',
        state: { tasks: [] },
        recentOps: [],
      };
      routeDownloads({ [C.SYNC_FILE]: addPrefix(legacyV2, 2) });
      // sync-ops.json is present (migration in progress) → getFileRev resolves for it.
      mockProvider.getFileRev.and.callFake(async (path: string) => {
        if (path === C.OPS_FILE) return { rev: 'ops-rev' };
        throw new RemoteFileNotFoundAPIError(path);
      });

      await expectAsync(adapter.downloadOps(0)).toBeRejectedWithError(
        SplitSyncFormatDetectedError,
      );
      expect(mockSnackService.open).toHaveBeenCalledWith({
        type: 'ERROR',
        msg: T.F.SYNC.S.SPLIT_FORMAT_ENABLE_SETTING,
      });
      expect(mockProvider.uploadFile).not.toHaveBeenCalled();
    });

    it('(g) split download stages the ops rev as pending (not committed) until setLastServerSeq', async () => {
      // Crash-safety mirror of the single-file path: a crash between download and
      // durable apply must not strand the rev ahead of the un-applied ops (which
      // the next poll's precheck would then skip for good).
      mockProvider.id = SyncProviderId.Dropbox;
      adapter = service.createAdapter(mockProvider, mockCfg, mockEncryptKey);
      const opsFile = makeOpsFile({ syncVersion: 5, recentOps: [makeCompactOp()] });
      routeDownloads({
        [C.OPS_FILE]: addPrefix(opsFile, 3),
        [C.STATE_FILE]: addPrefix(makeStateFile({ syncVersion: 1 }), 3),
      });
      const lastSeen = (service as unknown as { _lastSeenRevs: Map<string, string> })
        ._lastSeenRevs;

      await adapter.downloadOps(5, 'client2'); // ops downloaded, not yet applied

      // Staged in _pendingRevs, NOT committed to _lastSeenRevs yet.
      expect(lastSeen.get('Dropbox')).toBeUndefined();

      await adapter.setLastServerSeq(5); // caller confirms durable apply
      expect(lastSeen.get('Dropbox')).toBe(`${C.OPS_FILE}-rev`); // now promoted
    });

    it('(h) split forceFromSeq0 (sinceSeq=0) does NOT short-circuit on an unchanged ops rev', async () => {
      // USE_REMOTE / fresh hydration re-pulls the snapshot to rebuild local state,
      // so a seq-0 split download must fetch ops AND state even when the rev matches.
      mockProvider.id = SyncProviderId.Dropbox;
      adapter = service.createAdapter(mockProvider, mockCfg, mockEncryptKey);
      const opsFile = makeOpsFile({ syncVersion: 5, recentOps: [] });
      routeDownloads({
        [C.OPS_FILE]: addPrefix(opsFile, 3),
        [C.STATE_FILE]: addPrefix(
          makeStateFile({ syncVersion: 5, state: { tasks: [{ id: 't' }] } }),
          3,
        ),
      });
      // Seed a matching last-seen rev so an INCREMENTAL poll would short-circuit.
      (service as unknown as { _lastSeenRevs: Map<string, string> })._lastSeenRevs.set(
        'Dropbox',
        `${C.OPS_FILE}-rev`,
      );
      mockProvider.getFileRev.and.callFake(async () => ({ rev: `${C.OPS_FILE}-rev` }));

      await adapter.downloadOps(0, 'client2'); // forceFromSeq0

      const downloaded = mockProvider.downloadFile.calls
        .allArgs()
        .map((a) => a[0] as string);
      expect(downloaded).toContain(C.OPS_FILE);
      expect(downloaded).toContain(C.STATE_FILE);
    });

    it('(i) op upload backs up the current sync-ops.json to .bak BEFORE overwriting it', async () => {
      // This upload follows an earlier applied download whose revision survived restart.
      service['_lastSeenRevs'].set(SyncProviderId.WebDAV, `${C.OPS_FILE}-rev`);
      // sync-ops.json is the hot file (rewritten on every op-bearing sync) — it
      // gets the same SPAP-8 backup-before-overwrite as the single-file format.
      const existing = makeOpsFile({
        syncVersion: 3,
        recentOps: [makeCompactOp({ id: 'op-existing' })],
      });
      routeDownloads({ [C.OPS_FILE]: addPrefix(existing, 3) });

      await adapter.uploadOps([createMockSyncOp()], 'client1');

      const paths = uploadedPaths();
      const bakIdx = paths.indexOf(C.OPS_BACKUP_FILE);
      const opsIdx = paths.lastIndexOf(C.OPS_FILE);
      expect(bakIdx).toBeGreaterThanOrEqual(0);
      expect(bakIdx).toBeLessThan(opsIdx);
      // The .bak preserves the PRE-overwrite remote (syncVersion 3, not the new 4).
      const bakCall = mockProvider.uploadFile.calls
        .allArgs()
        .find((a) => a[0] === C.OPS_BACKUP_FILE);
      const bak = parseWithPrefix(bakCall![1] as string) as unknown as FileBasedOpsFile;
      expect(bak.syncVersion).toBe(3);
    });

    it('(i) recovers a corrupt sync-ops.json from .bak and heals it via ITS rev', async () => {
      const bakOps = makeOpsFile({
        syncVersion: 4,
        recentOps: [makeCompactOp({ id: 'op-from-bak' })],
      });
      const garbage =
        getSyncFilePrefix({ isCompress: true, isEncrypt: false, modelVersion: 3 }) +
        'not-valid-gzip';
      mockProvider.downloadFile.and.callFake(async (path: string) => {
        if (path === C.OPS_FILE) return { dataStr: garbage, rev: 'corrupt-ops-rev' };
        if (path === C.OPS_BACKUP_FILE) {
          return { dataStr: addPrefix(bakOps, 3), rev: 'ops-bak-rev' };
        }
        throw new RemoteFileNotFoundAPIError(path);
      });

      const result = await adapter.downloadOps(1, 'client2');

      expect(result.ops.some((o) => o.op.id === 'op-from-bak')).toBe(true);
      await adapter.setLastServerSeq(result.latestSeq);
      expect(mockSnackService.open).toHaveBeenCalled();

      // The next upload heals the corrupt primary via a conditional PUT matching
      // ITS rev (not the .bak rev, which would mismatch forever).
      const opsRevToMatch: (string | null)[] = [];
      mockProvider.uploadFile.and.callFake(
        async (path: string, _d: string, revToMatch: string | null) => {
          if (path === C.OPS_FILE) opsRevToMatch.push(revToMatch);
          return { rev: `${path}-newrev` };
        },
      );
      await adapter.uploadOps([createMockSyncOp()], 'client1');
      expect(opsRevToMatch).toContain('corrupt-ops-rev');
      expect(opsRevToMatch).not.toContain('ops-bak-rev');
    });

    it('(i) split .bak recovery never promotes the corrupt ops rev to last-seen (heal cannot wedge)', async () => {
      mockProvider.id = SyncProviderId.Dropbox;
      adapter = service.createAdapter(mockProvider, mockCfg, mockEncryptKey);
      const bakOps = makeOpsFile({ syncVersion: 4, recentOps: [] });
      const garbage =
        getSyncFilePrefix({ isCompress: true, isEncrypt: false, modelVersion: 3 }) +
        'not-valid-gzip';
      mockProvider.downloadFile.and.callFake(async (path: string) => {
        if (path === C.OPS_FILE) return { dataStr: garbage, rev: 'corrupt-ops-rev' };
        if (path === C.OPS_BACKUP_FILE) {
          return { dataStr: addPrefix(bakOps, 3), rev: 'ops-bak-rev' };
        }
        throw new RemoteFileNotFoundAPIError(path);
      });

      await adapter.downloadOps(1, 'client2');
      await adapter.setLastServerSeq(4); // the promotion point

      const lastSeen = (service as unknown as { _lastSeenRevs: Map<string, string> })
        ._lastSeenRevs;
      expect(lastSeen.get('Dropbox')).toBeUndefined();
    });

    it('(i) snapshot upload refreshes the OPS .bak before the primary and the state .bak after it', async () => {
      // Rotation-safe replace: sync-ops.json.bak feeds UNVALIDATED recovery, so
      // a pre-snapshot (possibly rotated-key) copy must not survive a snapshot
      // upload. sync-state.json.bak serves the compaction crash window until the
      // new ops file is committed, but must not stay readable afterwards (#12729).
      routeDownloads({});

      await adapter.uploadSnapshot(
        {},
        'client1',
        'recovery',
        { client1: 1 },
        1,
        undefined,
        'op-id-split-snap',
      );

      const paths = uploadedPaths();
      const oBak = paths.indexOf(C.OPS_BACKUP_FILE);
      const oMain = paths.indexOf(C.OPS_FILE);
      expect(oBak).toBeGreaterThanOrEqual(0);
      expect(oMain).toBeGreaterThanOrEqual(0);
      expect(oBak).toBeLessThan(oMain);
      // Identical payloads: the ops .bak IS the fresh snapshot-reset ops file.
      const argAt = (i: number): string =>
        mockProvider.uploadFile.calls.allArgs()[i][1] as string;
      expect(argAt(oBak)).toBe(argAt(oMain));
      const sBak = paths.indexOf(C.STATE_BACKUP_FILE);
      expect(sBak).toBeGreaterThan(oMain);
      expect(argAt(sBak)).toBe(argAt(paths.indexOf(C.STATE_FILE)));
    });

    describe('snapshot upload removes the superseded immutable snapshot (#12729)', () => {
      const OLD_SNAPSHOT = 'sync-state__4__0123456789abcdef.json';

      const opsFileNaming = (file: string): FileBasedOpsFile =>
        makeOpsFile({
          snapshotRef: { syncVersion: 4, vectorClock: { client1: 4 }, file },
        });

      const encryptWith = (key: string, data: unknown): Promise<string> =>
        encryptionHandler.compressAndEncryptData(
          encryptedCfg,
          key,
          data,
          C.SPLIT_FILE_VERSION,
        );

      const storePassword = (encryptKey: string | undefined): void => {
        mockProvider.privateCfg = {
          load: async () => ({ encryptKey }),
        } as unknown as typeof mockProvider.privateCfg;
      };

      /** Runs a snapshot upload and returns the removals, with writes in order. */
      const replaceRemote = async (
        newPassword: string | undefined,
      ): Promise<{ steps: string[]; removed: string[] }> => {
        const steps: string[] = [];
        mockProvider.uploadFile.and.callFake(async (path: string) => {
          steps.push(`write ${path}`);
          return { rev: `${path}-newrev` };
        });
        mockProvider.removeFile.and.callFake(async (path: string) => {
          steps.push(`remove ${path}`);
        });
        const subject = service.createAdapter(
          mockProvider,
          { isEncrypt: !!newPassword, isCompress: false },
          newPassword,
        );
        const result = await subject.uploadSnapshot(
          {},
          'client1',
          'recovery',
          { client1: 5 },
          1,
          !!newPassword,
          'op-id',
        );
        expect(result.accepted).toBe(true);
        return {
          steps,
          removed: mockProvider.removeFile.calls.allArgs().map(([path]) => path),
        };
      };

      it('when encryption is turned on, after the new ops file is committed', async () => {
        storePassword(undefined);
        routeDownloads({ [C.OPS_FILE]: addPrefix(opsFileNaming(OLD_SNAPSHOT), 3) });

        const { steps, removed } = await replaceRemote('new-password');

        expect(removed).toEqual([OLD_SNAPSHOT]);
        expect(steps.indexOf(`remove ${OLD_SNAPSHOT}`)).toBeGreaterThan(
          steps.indexOf(`write ${C.OPS_FILE}`),
        );
      });

      for (const [action, newPassword] of [
        ['changed', 'new-password'],
        ['removed', undefined],
      ] as const) {
        it(`when the password is ${action}, reading the name with the stored one`, async () => {
          storePassword('old-password');
          routeDownloads({
            [C.OPS_FILE]: await encryptWith('old-password', opsFileNaming(OLD_SNAPSHOT)),
          });

          expect((await replaceRemote(newPassword)).removed).toEqual([OLD_SNAPSHOT]);
        });
      }

      it('takes the name from the backup when the ops file is damaged', async () => {
        storePassword(undefined);
        routeDownloads({
          [C.OPS_FILE]: 'pf_3__{"version":3,"snaps',
          [C.OPS_BACKUP_FILE]: addPrefix(opsFileNaming(OLD_SNAPSHOT), 3),
        });

        expect((await replaceRemote(undefined)).removed).toEqual([OLD_SNAPSHOT]);
      });

      it('still replaces the remote when neither copy can be read', async () => {
        storePassword('wrong-password');
        const unreadable = await encryptWith(
          'lost-password',
          opsFileNaming(OLD_SNAPSHOT),
        );
        routeDownloads({ [C.OPS_FILE]: unreadable, [C.OPS_BACKUP_FILE]: unreadable });

        const { steps, removed } = await replaceRemote('new-password');

        expect(removed).toEqual([]);
        expect(steps).toContain(`write ${C.OPS_FILE}`);
      });

      it('still succeeds when the old snapshot cannot be deleted', async () => {
        storePassword(undefined);
        routeDownloads({ [C.OPS_FILE]: addPrefix(opsFileNaming(OLD_SNAPSHOT), 3) });
        mockProvider.removeFile.and.rejectWith(new Error('server error'));

        const result = await adapter.uploadSnapshot(
          {},
          'client1',
          'recovery',
          { client1: 5 },
          1,
          false,
          'op-id',
        );

        expect(result.accepted).toBe(true);
        expect(mockProvider.removeFile).toHaveBeenCalledOnceWith(OLD_SNAPSHOT);
      });

      for (const file of [
        'sync-ops.json',
        '../sync-state__1__ab.json',
        'sync-state__1__../../notes.json',
      ]) {
        it(`never removes a file that is not a snapshot (${file})`, async () => {
          storePassword(undefined);
          routeDownloads({ [C.OPS_FILE]: addPrefix(opsFileNaming(file), 3) });

          expect((await replaceRemote('new-password')).removed).toEqual([]);
        });
      }
    });

    it('(i) deleteAllData removes the split files (BEFORE the tombstone) and their .baks', async () => {
      mockProvider.removeFile.and.returnValue(Promise.resolve(undefined as never));

      await adapter.deleteAllData();

      const removed = mockProvider.removeFile.calls.allArgs().map((a) => a[0] as string);
      expect(removed).toContain(C.OPS_FILE);
      expect(removed).toContain(C.STATE_FILE);
      expect(removed).toContain(C.OPS_BACKUP_FILE);
      expect(removed).toContain(C.STATE_BACKUP_FILE);
      // Split source-of-truth files go before sync-data.json: a partial failure
      // must not leave a deleted tombstone next to live split data (an OFF
      // client would fresh-start a v2 file against it).
      expect(removed.indexOf(C.OPS_FILE)).toBeLessThan(removed.indexOf(C.SYNC_FILE));
      expect(removed.indexOf(C.STATE_FILE)).toBeLessThan(removed.indexOf(C.SYNC_FILE));
    });

    it('(i) deleteAllData FAILS when a split source-of-truth file cannot be deleted', async () => {
      // Reporting success while sync-ops.json still holds user data on the
      // remote would be a lie — only .bak/lock artifacts are best-effort.
      mockProvider.removeFile.and.callFake(async (path: string) => {
        if (path === C.OPS_FILE) throw new Error('server error');
        return undefined as never;
      });

      const res = await adapter.deleteAllData();

      expect(res.success).toBe(false);
    });
  });
});
