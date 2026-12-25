import { fakeAsync, flushMicrotasks, TestBed, tick } from '@angular/core/testing';
import { BehaviorSubject, of, Subject } from 'rxjs';
import { LocalBackupService } from './local-backup.service';
import { LocalBackupMeta } from './local-backup.model';
import { GlobalConfigService } from '../../features/config/global-config.service';
import { StateSnapshotService } from '../../op-log/backup/state-snapshot.service';
import { BackupService } from '../../op-log/backup/backup.service';
import { LocalDraftService } from '../../core/draft/local-draft.service';
import { SnackService } from '../../core/snack/snack.service';
import { TranslateService } from '@ngx-translate/core';
import { ArchiveModel } from '../../features/archive/archive.model';
import { initialTimeTrackingState } from '../../features/time-tracking/store/time-tracking.reducer';
import { CapacitorPlatformService } from '../../core/platform/capacitor-platform.service';
import { AppDataComplete } from '../../op-log/model/model-config';
import { T } from '../../t.const';
import { LOCAL_ACTIONS } from '../../util/local-actions.token';
import { Action } from '@ngrx/store';
import { DEFAULT_MAX_BACKUP_FILES } from '../../../../electron/shared-with-frontend/backup-file-cleanup.util';
import { LS } from '../../core/persistence/storage-keys.const';
import { Log } from '../../core/log';
import { BackupRepairFailedError } from '../../op-log/core/errors/sync-errors';

const BACKUP_INTERVAL = 5 * 60 * 1000;
const DATA_CHANGE_DEBOUNCE = 30 * 1000;

type LocalBackupServiceWithPrivate = {
  _backup: () => Promise<void>;
};

type LocalBackupServiceWithBackupIos = {
  _backupIOS: (data: AppDataComplete) => Promise<void>;
};

type LocalBackupServiceWithBackupElectron = {
  _backupElectron: (data: AppDataComplete) => Promise<void>;
};

type LocalBackupServiceWithPlatformFlags = {
  _isAndroidWebView: boolean;
  _isElectron: boolean;
};

describe('LocalBackupService', () => {
  let service: LocalBackupService;
  let stateSnapshotServiceSpy: jasmine.SpyObj<StateSnapshotService>;
  let globalConfigServiceSpy: jasmine.SpyObj<GlobalConfigService>;
  let backupServiceSpy: jasmine.SpyObj<BackupService>;
  let localDraftServiceSpy: jasmine.SpyObj<LocalDraftService>;
  let snackServiceSpy: jasmine.SpyObj<SnackService>;
  let translateServiceSpy: jasmine.SpyObj<TranslateService>;
  let platformServiceSpy: jasmine.SpyObj<CapacitorPlatformService>;
  let originalElectronApi: typeof window.ea | undefined;

  const DEFAULT_ARCHIVE: ArchiveModel = {
    task: { ids: [], entities: {} },
    timeTracking: initialTimeTrackingState,
    lastTimeTrackingFlush: 0,
  };

  const mockArchiveYoung: ArchiveModel = {
    task: {
      ids: ['archivedTask1'],
      entities: {
        archivedTask1: {
          id: 'archivedTask1',
          title: 'Archived Task',
          tagIds: ['tag1'],
          isDone: true,
        } as any,
      },
    },
    timeTracking: initialTimeTrackingState,
    lastTimeTrackingFlush: 1000,
  };

  const mockArchiveOld: ArchiveModel = {
    task: {
      ids: ['oldArchivedTask1'],
      entities: {
        oldArchivedTask1: {
          id: 'oldArchivedTask1',
          title: 'Old Archived Task',
          tagIds: ['tag2'],
          isDone: true,
        } as any,
      },
    },
    timeTracking: initialTimeTrackingState,
    lastTimeTrackingFlush: 500,
  };

  beforeEach(() => {
    originalElectronApi = window.ea;
    stateSnapshotServiceSpy = jasmine.createSpyObj('StateSnapshotService', [
      'getAllSyncModelDataFromStore',
      'getAllSyncModelDataFromStoreAsync',
    ]);
    globalConfigServiceSpy = jasmine.createSpyObj('GlobalConfigService', [], {
      cfg$: of({ localBackup: { isEnabled: false } }),
    });
    backupServiceSpy = jasmine.createSpyObj('BackupService', ['importCompleteBackup']);
    localDraftServiceSpy = jasmine.createSpyObj('LocalDraftService', ['deleteAllDrafts']);
    snackServiceSpy = jasmine.createSpyObj('SnackService', ['open']);
    translateServiceSpy = jasmine.createSpyObj('TranslateService', ['instant']);
    platformServiceSpy = jasmine.createSpyObj('CapacitorPlatformService', ['isIOS']);
    platformServiceSpy.isIOS.and.returnValue(false);

    // Mock sync method to return empty archives (current buggy behavior)
    stateSnapshotServiceSpy.getAllSyncModelDataFromStore.and.returnValue({
      task: {
        ids: ['task1'],
        entities: { task1: { id: 'task1', title: 'Active Task' } },
      },
      project: { ids: [], entities: {} },
      tag: { ids: [], entities: {} },
      archiveYoung: DEFAULT_ARCHIVE,
      archiveOld: DEFAULT_ARCHIVE,
    } as any);

    // Mock async method to return real archives
    stateSnapshotServiceSpy.getAllSyncModelDataFromStoreAsync.and.returnValue(
      Promise.resolve({
        task: {
          ids: ['task1'],
          entities: { task1: { id: 'task1', title: 'Active Task' } },
        },
        project: { ids: [], entities: {} },
        tag: { ids: [], entities: {} },
        archiveYoung: mockArchiveYoung,
        archiveOld: mockArchiveOld,
      } as any),
    );

    TestBed.configureTestingModule({
      providers: [
        LocalBackupService,
        { provide: GlobalConfigService, useValue: globalConfigServiceSpy },
        { provide: StateSnapshotService, useValue: stateSnapshotServiceSpy },
        { provide: BackupService, useValue: backupServiceSpy },
        { provide: LocalDraftService, useValue: localDraftServiceSpy },
        { provide: SnackService, useValue: snackServiceSpy },
        { provide: TranslateService, useValue: translateServiceSpy },
        { provide: CapacitorPlatformService, useValue: platformServiceSpy },
        // Default is an inert stream; the data-change trigger specs override.
        { provide: LOCAL_ACTIONS, useValue: new Subject<Action>() },
      ],
    });

    service = TestBed.inject(LocalBackupService);
  });

  afterEach(() => {
    window.ea = originalElectronApi as typeof window.ea;
  });

  describe('backup data should include archives', () => {
    it('should use async method to get data with archives (not sync method)', async () => {
      // This test verifies that the service uses getAllSyncModelDataFromStoreAsync()
      // which loads archives from IndexedDB, not the sync method which returns empty archives.

      // Call the internal backup method via reflection (it's private)
      await (service as unknown as LocalBackupServiceWithPrivate)._backup();

      // Verify the ASYNC method was called (which includes real archives)
      expect(
        stateSnapshotServiceSpy.getAllSyncModelDataFromStoreAsync,
      ).toHaveBeenCalled();

      // Verify the SYNC method was NOT called (which returns empty archives)
      expect(stateSnapshotServiceSpy.getAllSyncModelDataFromStore).not.toHaveBeenCalled();
    });

    it('should include archive data in backup (not empty DEFAULT_ARCHIVE)', async () => {
      (
        service as unknown as {
          _platformService: Pick<CapacitorPlatformService, 'isIOS'>;
        }
      )._platformService = { isIOS: () => true };
      const backupIosSpy = spyOn(
        service as unknown as LocalBackupServiceWithBackupIos,
        '_backupIOS',
      ).and.resolveTo();

      await (service as unknown as LocalBackupServiceWithPrivate)._backup();

      expect(backupIosSpy).toHaveBeenCalledTimes(1);
      const backupData = backupIosSpy.calls.mostRecent().args[0];

      expect(backupData.archiveYoung.task.ids).toEqual(['archivedTask1']);
      expect(backupData.archiveOld.task.ids).toEqual(['oldArchivedTask1']);
      expect(backupData.archiveYoung.task.entities['archivedTask1']).toEqual(
        jasmine.objectContaining({
          id: 'archivedTask1',
          title: 'Archived Task',
        }),
      );
      expect(backupData.archiveOld.task.entities['oldArchivedTask1']).toEqual(
        jasmine.objectContaining({
          id: 'oldArchivedTask1',
          title: 'Old Archived Task',
        }),
      );
    });

    it('should pass the configured desktop backup file limit to Electron', async () => {
      (window as unknown as { ea: { backupAppData: jasmine.Spy } }).ea = {
        backupAppData: jasmine.createSpy('backupAppData'),
      };

      globalConfigServiceSpy = jasmine.createSpyObj('GlobalConfigService', [], {
        cfg$: of({ localBackup: { isEnabled: true, maxBackupFiles: 7 } }),
      });

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          LocalBackupService,
          { provide: GlobalConfigService, useValue: globalConfigServiceSpy },
          { provide: StateSnapshotService, useValue: stateSnapshotServiceSpy },
          { provide: BackupService, useValue: backupServiceSpy },
          { provide: LocalDraftService, useValue: localDraftServiceSpy },
          { provide: SnackService, useValue: snackServiceSpy },
          { provide: TranslateService, useValue: translateServiceSpy },
          { provide: CapacitorPlatformService, useValue: platformServiceSpy },
          { provide: LOCAL_ACTIONS, useValue: new Subject<Action>() },
        ],
      });
      service = TestBed.inject(LocalBackupService);

      const backupData =
        (await stateSnapshotServiceSpy.getAllSyncModelDataFromStoreAsync()) as AppDataComplete;
      await (service as unknown as LocalBackupServiceWithBackupElectron)._backupElectron(
        backupData,
      );

      expect(window.ea.backupAppData).toHaveBeenCalledOnceWith({
        data: jasmine.any(String),
        maxBackupFiles: 7,
      });
      const { data } = (window.ea.backupAppData as jasmine.Spy).calls.mostRecent()
        .args[0] as { data: string };
      expect(JSON.parse(data)).toEqual(backupData);
    });

    it('should use the default desktop backup file limit for legacy config', async () => {
      (window as unknown as { ea: { backupAppData: jasmine.Spy } }).ea = {
        backupAppData: jasmine.createSpy('backupAppData'),
      };

      const backupData =
        (await stateSnapshotServiceSpy.getAllSyncModelDataFromStoreAsync()) as AppDataComplete;
      await (service as unknown as LocalBackupServiceWithBackupElectron)._backupElectron(
        backupData,
      );

      expect(window.ea.backupAppData).toHaveBeenCalledOnceWith({
        data: jasmine.any(String),
        maxBackupFiles: DEFAULT_MAX_BACKUP_FILES,
      });
    });
  });

  describe('empty-state guard (#7901)', () => {
    const setIosPlatform = (): jasmine.Spy => {
      (
        service as unknown as {
          _platformService: Pick<CapacitorPlatformService, 'isIOS'>;
        }
      )._platformService = { isIOS: () => true };
      return spyOn(
        service as unknown as LocalBackupServiceWithBackupIos,
        '_backupIOS',
      ).and.resolveTo();
    };

    it('should NOT write a backup when the store has no meaningful data', async () => {
      // Simulates a post-eviction boot: empty store (no tasks, only INBOX
      // project, only system tags, no notes). hasMeaningfulStateData → false.
      stateSnapshotServiceSpy.getAllSyncModelDataFromStoreAsync.and.resolveTo({
        task: { ids: [], entities: {} },
        project: { ids: [], entities: {} },
        tag: { ids: [], entities: {} },
        note: { ids: [], entities: {} },
        archiveYoung: DEFAULT_ARCHIVE,
        archiveOld: DEFAULT_ARCHIVE,
      } as any);
      const backupIosSpy = setIosPlatform();

      await (service as unknown as LocalBackupServiceWithPrivate)._backup();

      expect(backupIosSpy).not.toHaveBeenCalled();
    });

    it('should write a backup when the store has meaningful data', async () => {
      // Default mock has task1 → hasMeaningfulStateData → true.
      const backupIosSpy = setIosPlatform();

      await (service as unknown as LocalBackupServiceWithPrivate)._backup();

      expect(backupIosSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('iOS backup ring (#7901)', () => {
    const PRIMARY = 'super-productivity-backup.json';
    const PREV = 'super-productivity-backup.prev.json';

    type LocalBackupServiceWithIosRing = {
      _readIOSExistingSlotOrThrow: (path: string) => Promise<string | null>;
      _readIOSFileOrNull: (path: string) => Promise<string | null>;
      _readIOSFileRaw: (path: string) => Promise<string>;
      _iosFileExists: (path: string) => Promise<boolean>;
      _writeIOSFile: (path: string, data: string) => Promise<void>;
    };

    beforeEach(() => {
      (
        service as unknown as {
          _platformService: Pick<CapacitorPlatformService, 'isIOS'>;
        }
      )._platformService = { isIOS: () => true };
    });

    it('promotes the existing backup to the prev slot before overwriting', async () => {
      const existing = JSON.stringify({ task: { ids: ['existing'] } });
      spyOn(
        service as unknown as LocalBackupServiceWithIosRing,
        '_readIOSExistingSlotOrThrow',
      ).and.resolveTo(existing);
      const writeSpy = spyOn(
        service as unknown as LocalBackupServiceWithIosRing,
        '_writeIOSFile',
      ).and.resolveTo();

      await (service as unknown as LocalBackupServiceWithPrivate)._backup();

      // First write promotes the existing blob to prev, second writes the new primary.
      expect(writeSpy).toHaveBeenCalledTimes(2);
      expect(writeSpy.calls.first().args).toEqual([PREV, existing]);
      expect(writeSpy.calls.mostRecent().args[0]).toBe(PRIMARY);
    });

    it('skips promotion when there is no existing backup yet', async () => {
      spyOn(
        service as unknown as LocalBackupServiceWithIosRing,
        '_readIOSExistingSlotOrThrow',
      ).and.resolveTo(null);
      const writeSpy = spyOn(
        service as unknown as LocalBackupServiceWithIosRing,
        '_writeIOSFile',
      ).and.resolveTo();

      await (service as unknown as LocalBackupServiceWithPrivate)._backup();

      expect(writeSpy).toHaveBeenCalledTimes(1);
      expect(writeSpy.calls.mostRecent().args[0]).toBe(PRIMARY);
    });

    it('bails without writing when the existing slot read fails transiently (#8414)', async () => {
      // A transient read failure must NOT be mistaken for "no backup yet": the
      // primary stays untouched (no prev promotion, no overwrite), preserving both
      // ring slots so the next cycle can retry. Mirrors the Android guard.
      spyOn(
        service as unknown as LocalBackupServiceWithIosRing,
        '_readIOSExistingSlotOrThrow',
      ).and.rejectWith(new Error('transient read failure'));
      const writeSpy = spyOn(
        service as unknown as LocalBackupServiceWithIosRing,
        '_writeIOSFile',
      ).and.resolveTo();

      await (service as unknown as LocalBackupServiceWithPrivate)._backup();

      expect(writeSpy).not.toHaveBeenCalled();
    });

    it('still writes the primary on the first-ever backup when the raw read throws (#8414)', async () => {
      // Capacitor signals a missing file by THROWING (same as a transient
      // failure), so the absent re-probe must let the write proceed end-to-end —
      // the overwrite guard must not over-correct and block a legitimate first
      // backup. Exercises _readIOSExistingSlotOrThrow's raw-throw + confirmed-absent
      // branch through _backup().
      spyOn(
        service as unknown as LocalBackupServiceWithIosRing,
        '_readIOSFileRaw',
      ).and.rejectWith(new Error('File does not exist'));
      spyOn(
        service as unknown as LocalBackupServiceWithIosRing,
        '_iosFileExists',
      ).and.resolveTo(false);
      const writeSpy = spyOn(
        service as unknown as LocalBackupServiceWithIosRing,
        '_writeIOSFile',
      ).and.resolveTo();

      await (service as unknown as LocalBackupServiceWithPrivate)._backup();

      // No prev promotion (nothing to promote) — just the single primary write.
      expect(writeSpy).toHaveBeenCalledTimes(1);
      expect(writeSpy.calls.mostRecent().args[0]).toBe(PRIMARY);
    });

    it('loadBackupIOS resolves to "" (never throws) when no usable backup exists', async () => {
      // Guards the fire-and-forget startup path from an unhandled rejection.
      spyOn(
        service as unknown as LocalBackupServiceWithIosRing,
        '_readIOSFileOrNull',
      ).and.resolveTo(null);

      await expectAsync(service.loadBackupIOS()).toBeResolvedTo('');
    });
  });

  describe('_readIOSExistingSlotOrThrow (write-path read, #8414)', () => {
    type LocalBackupServiceWithIosSlotRead = {
      _readIOSExistingSlotOrThrow: (path: string) => Promise<string | null>;
      _readIOSFileRaw: (path: string) => Promise<string>;
      _iosFileExists: (path: string) => Promise<boolean>;
    };

    it('returns the file contents when the read succeeds', async () => {
      spyOn(
        service as unknown as LocalBackupServiceWithIosSlotRead,
        '_readIOSFileRaw',
      ).and.resolveTo('the-backup');

      const result = await (
        service as unknown as LocalBackupServiceWithIosSlotRead
      )._readIOSExistingSlotOrThrow('some-path');

      expect(result).toBe('the-backup');
    });

    it('returns null when the read fails AND the file is confirmed absent', async () => {
      // First-ever backup: no file exists. The write must be allowed to proceed.
      spyOn(
        service as unknown as LocalBackupServiceWithIosSlotRead,
        '_readIOSFileRaw',
      ).and.rejectWith(new Error('File does not exist'));
      spyOn(
        service as unknown as LocalBackupServiceWithIosSlotRead,
        '_iosFileExists',
      ).and.resolveTo(false);

      const result = await (
        service as unknown as LocalBackupServiceWithIosSlotRead
      )._readIOSExistingSlotOrThrow('some-path');

      expect(result).toBeNull();
    });

    it('rethrows when the read fails but the file still exists (transient failure)', async () => {
      // The slot is there but momentarily unreadable: we must NOT treat this as
      // "no backup" — rethrow so the caller bails without overwriting.
      const readErr = new Error('transient read failure');
      spyOn(
        service as unknown as LocalBackupServiceWithIosSlotRead,
        '_readIOSFileRaw',
      ).and.rejectWith(readErr);
      spyOn(
        service as unknown as LocalBackupServiceWithIosSlotRead,
        '_iosFileExists',
      ).and.resolveTo(true);

      await expectAsync(
        (
          service as unknown as LocalBackupServiceWithIosSlotRead
        )._readIOSExistingSlotOrThrow('some-path'),
      ).toBeRejectedWith(readErr);
    });
  });

  describe('automatic backup timer', () => {
    it('should stop creating automatic backups when disabled after being enabled', fakeAsync(() => {
      const cfg$ = new BehaviorSubject({
        localBackup: { isEnabled: true },
      });
      globalConfigServiceSpy = jasmine.createSpyObj('GlobalConfigService', [], {
        cfg$,
      });

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          LocalBackupService,
          { provide: GlobalConfigService, useValue: globalConfigServiceSpy },
          { provide: StateSnapshotService, useValue: stateSnapshotServiceSpy },
          { provide: BackupService, useValue: backupServiceSpy },
          { provide: LocalDraftService, useValue: localDraftServiceSpy },
          { provide: SnackService, useValue: snackServiceSpy },
          { provide: TranslateService, useValue: translateServiceSpy },
          { provide: CapacitorPlatformService, useValue: platformServiceSpy },
          { provide: LOCAL_ACTIONS, useValue: new Subject<Action>() },
        ],
      });
      service = TestBed.inject(LocalBackupService);
      spyOn(
        service as unknown as LocalBackupServiceWithPrivate,
        '_backup',
      ).and.resolveTo();

      service.init();
      tick(BACKUP_INTERVAL);

      expect(
        (service as unknown as LocalBackupServiceWithPrivate)._backup,
      ).toHaveBeenCalledTimes(1);

      cfg$.next({ localBackup: { isEnabled: false } });
      tick(BACKUP_INTERVAL);

      expect(
        (service as unknown as LocalBackupServiceWithPrivate)._backup,
      ).toHaveBeenCalledTimes(1);
    }));
  });

  describe('near-empty overwrite guard (A3, #7925)', () => {
    type LocalBackupServiceWithA3 = {
      _isNearEmptyOverwrite: (
        newData: AppDataComplete,
        existingRaw: string | null,
      ) => boolean;
    };

    type LocalBackupServiceWithIosRing = {
      _readIOSExistingSlotOrThrow: (path: string) => Promise<string | null>;
      _writeIOSFile: (path: string, data: string) => Promise<void>;
    };

    const makeData = (taskCount: number): AppDataComplete =>
      ({
        task: {
          ids: Array.from({ length: taskCount }, (_, i) => `t${i}`),
          entities: {},
        },
        archiveYoung: { task: { ids: [], entities: {} } },
        archiveOld: { task: { ids: [], entities: {} } },
      }) as unknown as AppDataComplete;

    const makeStoredBackup = (activeTasks: number, archivedTasks: number = 0): string =>
      JSON.stringify({
        task: {
          ids: Array.from({ length: activeTasks }, (_, i) => `t${i}`),
          entities: {},
        },
        archiveYoung: {
          task: {
            ids: Array.from({ length: archivedTasks }, (_, i) => `a${i}`),
            entities: {},
          },
        },
        archiveOld: { task: { ids: [], entities: {} } },
      });

    describe('_isNearEmptyOverwrite (pure)', () => {
      it('blocks when new < 3 tasks AND existing >= 10 tasks', () => {
        const guard = (service as unknown as LocalBackupServiceWithA3)
          ._isNearEmptyOverwrite;
        expect(guard.call(service, makeData(0), makeStoredBackup(10))).toBe(true);
        expect(guard.call(service, makeData(2), makeStoredBackup(10))).toBe(true);
        expect(guard.call(service, makeData(2), makeStoredBackup(50))).toBe(true);
      });

      it('counts archived tasks toward the "substantial" threshold', () => {
        // 4 active + 8 archived = 12 → still substantial.
        const guard = (service as unknown as LocalBackupServiceWithA3)
          ._isNearEmptyOverwrite;
        expect(guard.call(service, makeData(1), makeStoredBackup(4, 8))).toBe(true);
      });

      it('allows when the new snapshot is not near-empty', () => {
        const guard = (service as unknown as LocalBackupServiceWithA3)
          ._isNearEmptyOverwrite;
        expect(guard.call(service, makeData(3), makeStoredBackup(100))).toBe(false);
        expect(guard.call(service, makeData(10), makeStoredBackup(10))).toBe(false);
      });

      it('allows when the existing backup is not substantial', () => {
        // A legitimate fresh-start scenario: existing has only a few tasks too.
        const guard = (service as unknown as LocalBackupServiceWithA3)
          ._isNearEmptyOverwrite;
        expect(guard.call(service, makeData(1), makeStoredBackup(9))).toBe(false);
        expect(guard.call(service, makeData(0), makeStoredBackup(0))).toBe(false);
      });

      it('allows when there is no existing backup or it is corrupt', () => {
        // First-ever write must not be blocked, and a corrupt slot must not
        // pretend to be a substantial backup.
        const guard = (service as unknown as LocalBackupServiceWithA3)
          ._isNearEmptyOverwrite;
        expect(guard.call(service, makeData(0), null)).toBe(false);
        expect(guard.call(service, makeData(0), '')).toBe(false);
        expect(guard.call(service, makeData(0), '{broken')).toBe(false);
      });
    });

    describe('integration via _backupIOS', () => {
      beforeEach(() => {
        (
          service as unknown as {
            _platformService: Pick<CapacitorPlatformService, 'isIOS'>;
          }
        )._platformService = { isIOS: () => true };
      });

      it('skips the overwrite when a near-empty snapshot would clobber a substantial backup', async () => {
        stateSnapshotServiceSpy.getAllSyncModelDataFromStoreAsync.and.resolveTo(
          makeData(1) as any,
        );
        spyOn(
          service as unknown as LocalBackupServiceWithIosRing,
          '_readIOSExistingSlotOrThrow',
        ).and.resolveTo(makeStoredBackup(20));
        const writeSpy = spyOn(
          service as unknown as LocalBackupServiceWithIosRing,
          '_writeIOSFile',
        ).and.resolveTo();

        await (service as unknown as LocalBackupServiceWithPrivate)._backup();

        // Guard fired before any write — neither the prev promotion nor the
        // primary overwrite happened, so the good backup is preserved.
        expect(writeSpy).not.toHaveBeenCalled();
      });

      it('writes normally when the new snapshot is not near-empty', async () => {
        stateSnapshotServiceSpy.getAllSyncModelDataFromStoreAsync.and.resolveTo(
          makeData(5) as any,
        );
        spyOn(
          service as unknown as LocalBackupServiceWithIosRing,
          '_readIOSExistingSlotOrThrow',
        ).and.resolveTo(makeStoredBackup(20));
        const writeSpy = spyOn(
          service as unknown as LocalBackupServiceWithIosRing,
          '_writeIOSFile',
        ).and.resolveTo();

        await (service as unknown as LocalBackupServiceWithPrivate)._backup();

        // Prev-promotion + primary write = 2 calls.
        expect(writeSpy).toHaveBeenCalledTimes(2);
      });
    });
  });

  describe('debounced data-change trigger (A2, #7925)', () => {
    const setup = (
      isEnabled: boolean,
    ): { actions$: Subject<Action>; backupSpy: jasmine.Spy } => {
      const actions$ = new Subject<Action>();
      const cfg$ = new BehaviorSubject({ localBackup: { isEnabled } });
      globalConfigServiceSpy = jasmine.createSpyObj('GlobalConfigService', [], {
        cfg$,
      });

      TestBed.resetTestingModule();
      TestBed.configureTestingModule({
        providers: [
          LocalBackupService,
          { provide: GlobalConfigService, useValue: globalConfigServiceSpy },
          { provide: StateSnapshotService, useValue: stateSnapshotServiceSpy },
          { provide: BackupService, useValue: backupServiceSpy },
          { provide: LocalDraftService, useValue: localDraftServiceSpy },
          { provide: SnackService, useValue: snackServiceSpy },
          { provide: TranslateService, useValue: translateServiceSpy },
          { provide: CapacitorPlatformService, useValue: platformServiceSpy },
          { provide: LOCAL_ACTIONS, useValue: actions$ },
        ],
      });
      service = TestBed.inject(LocalBackupService);
      const backupSpy = spyOn(
        service as unknown as LocalBackupServiceWithPrivate,
        '_backup',
      ).and.resolveTo();
      service.init();
      return { actions$, backupSpy };
    };

    it('fires one backup after the debounce settles, regardless of action count', fakeAsync(() => {
      const { actions$, backupSpy } = setup(true);

      actions$.next({ type: 'SomeAction' });
      actions$.next({ type: 'AnotherAction' });
      actions$.next({ type: 'YetAnother' });

      // Inside the debounce window — no backup yet.
      tick(DATA_CHANGE_DEBOUNCE - 1);
      expect(backupSpy).not.toHaveBeenCalled();

      // Window settles — exactly one backup.
      tick(1);
      expect(backupSpy).toHaveBeenCalledTimes(1);
    }));

    it('resets the debounce on each new action', fakeAsync(() => {
      const { actions$, backupSpy } = setup(true);

      actions$.next({ type: 'A' });
      tick(DATA_CHANGE_DEBOUNCE - 1);
      // New action just before the window closes — debounce resets.
      actions$.next({ type: 'B' });
      tick(DATA_CHANGE_DEBOUNCE - 1);
      expect(backupSpy).not.toHaveBeenCalled();

      tick(1);
      expect(backupSpy).toHaveBeenCalledTimes(1);
    }));

    it('does not fire when isEnabled is false', fakeAsync(() => {
      const { actions$, backupSpy } = setup(false);

      actions$.next({ type: 'SomeAction' });
      tick(DATA_CHANGE_DEBOUNCE);
      tick(BACKUP_INTERVAL);

      expect(backupSpy).not.toHaveBeenCalled();
    }));

    it('contains a failed backup and handles a later trigger', fakeAsync(() => {
      const { actions$, backupSpy } = setup(true);
      const error = new DOMException(
        'An internal error was encountered in the Indexed Database server',
        'UnknownError',
      );
      const logSpy = spyOn(Log, 'err');
      backupSpy.and.rejectWith(error);

      actions$.next({ type: 'FirstAction' });
      tick(DATA_CHANGE_DEBOUNCE);
      flushMicrotasks();

      expect(logSpy).toHaveBeenCalledWith('LocalBackupService: Backup failed', error);

      backupSpy.and.resolveTo();
      actions$.next({ type: 'SecondAction' });
      tick(DATA_CHANGE_DEBOUNCE);
      flushMicrotasks();

      expect(backupSpy).toHaveBeenCalledTimes(2);
    }));

    it('drops an overlapping trigger and handles one after completion', fakeAsync(() => {
      const { actions$, backupSpy } = setup(true);
      let resolveFirstBackup: (() => void) | undefined;
      backupSpy.and.returnValue(
        new Promise<void>((resolve) => {
          resolveFirstBackup = resolve;
        }),
      );

      actions$.next({ type: 'FirstAction' });
      tick(DATA_CHANGE_DEBOUNCE);
      expect(backupSpy).toHaveBeenCalledTimes(1);

      actions$.next({ type: 'OverlappingAction' });
      tick(DATA_CHANGE_DEBOUNCE);
      expect(backupSpy).toHaveBeenCalledTimes(1);

      resolveFirstBackup?.();
      flushMicrotasks();

      backupSpy.and.resolveTo();
      actions$.next({ type: 'LaterAction' });
      tick(DATA_CHANGE_DEBOUNCE);
      flushMicrotasks();

      expect(backupSpy).toHaveBeenCalledTimes(2);
    }));

    it('keeps the overlap gate closed until the Electron write completes', fakeAsync(() => {
      const { actions$, backupSpy } = setup(true);
      let resolveFirstWrite: (() => void) | undefined;
      const firstWrite = new Promise<void>((resolve) => {
        resolveFirstWrite = resolve;
      });
      const electronBackupSpy = jasmine
        .createSpy('backupAppData')
        .and.returnValues(firstWrite, Promise.resolve());
      (window as unknown as { ea: { backupAppData: jasmine.Spy } }).ea = {
        backupAppData: electronBackupSpy,
      };
      backupSpy.and.callFake(() =>
        (service as unknown as LocalBackupServiceWithBackupElectron)._backupElectron(
          {} as AppDataComplete,
        ),
      );

      actions$.next({ type: 'FirstAction' });
      tick(DATA_CHANGE_DEBOUNCE);
      flushMicrotasks();
      expect(electronBackupSpy).toHaveBeenCalledTimes(1);

      // The IPC write is still pending — without awaiting it, exhaustMap's
      // gate would already be open and this trigger would start a second write.
      actions$.next({ type: 'OverlappingAction' });
      tick(DATA_CHANGE_DEBOUNCE);
      flushMicrotasks();
      expect(electronBackupSpy).toHaveBeenCalledTimes(1);

      resolveFirstWrite?.();
      flushMicrotasks();

      actions$.next({ type: 'LaterAction' });
      tick(DATA_CHANGE_DEBOUNCE);
      flushMicrotasks();
      expect(electronBackupSpy).toHaveBeenCalledTimes(2);
    }));
  });

  describe('informed mobile restore prompt (#7901)', () => {
    type LocalBackupServiceWithPrompt = {
      _restoreMobilePromptMsg: (backupData: string) => string;
    };

    it('names the task and project counts when the backup parses', () => {
      translateServiceSpy.instant.and.returnValue('msg');
      const backupData = JSON.stringify({
        task: { ids: ['a', 'b'], entities: {} },
        project: { ids: ['p1'], entities: {} },
      });

      (service as unknown as LocalBackupServiceWithPrompt)._restoreMobilePromptMsg(
        backupData,
      );

      expect(translateServiceSpy.instant).toHaveBeenCalledWith(
        T.CONFIRM.RESTORE_FILE_BACKUP_MOBILE,
        { tasks: 2, projects: 1 },
      );
    });

    it('falls back to the generic prompt for an unparseable backup', () => {
      translateServiceSpy.instant.and.returnValue('msg');

      (service as unknown as LocalBackupServiceWithPrompt)._restoreMobilePromptMsg(
        '{corrupt',
      );

      expect(translateServiceSpy.instant).toHaveBeenCalledWith(
        T.CONFIRM.RESTORE_FILE_BACKUP_ANDROID,
      );
    });
  });

  describe('informed Electron restore prompt (#9945)', () => {
    type LocalBackupServiceWithElectronPrompt = {
      _restoreElectronPromptMsg: (
        backupMeta: LocalBackupMeta,
        backupData: string,
      ) => string;
    };
    const META: LocalBackupMeta = {
      name: '2026-09-05_162948.json',
      path: '/backups/2026-09-05_162948.json',
      folder: '/backups',
      created: 1757090988000,
    };
    const promptMsg = (backupData: string): string =>
      (
        service as unknown as LocalBackupServiceWithElectronPrompt
      )._restoreElectronPromptMsg(META, backupData);

    it('names the task and project counts when the backup parses', () => {
      translateServiceSpy.instant.and.returnValue('msg');

      promptMsg(
        JSON.stringify({
          task: { ids: ['a', 'b'], entities: {} },
          project: { ids: ['p1'], entities: {} },
        }),
      );

      expect(translateServiceSpy.instant).toHaveBeenCalledWith(
        T.CONFIRM.RESTORE_FILE_BACKUP_WITH_COUNTS,
        {
          dir: '/backups',
          from: new Date(META.created).toLocaleString(),
          tasks: 2,
          projects: 1,
        },
      );
    });

    it('falls back to the count-less prompt for an unparseable backup', () => {
      translateServiceSpy.instant.and.returnValue('msg');

      promptMsg('{corrupt');

      expect(translateServiceSpy.instant).toHaveBeenCalledWith(
        T.CONFIRM.RESTORE_FILE_BACKUP,
        { dir: '/backups', from: new Date(META.created).toLocaleString() },
      );
    });

    describe('_askForElectronBackupRestore()', () => {
      type LocalBackupServiceWithElectronRestore = {
        _askForElectronBackupRestore: () => Promise<void>;
      };
      const BACKUP_STR = JSON.stringify({
        task: { ids: ['a'], entities: {} },
        project: { ids: [], entities: {} },
      });
      const restore = (): Promise<void> =>
        (
          service as unknown as LocalBackupServiceWithElectronRestore
        )._askForElectronBackupRestore();

      beforeEach(() => {
        translateServiceSpy.instant.and.returnValue('msg');
        backupServiceSpy.importCompleteBackup.and.resolveTo();
        (window.confirm as jasmine.Spy).calls.reset();
      });

      it('imports the newest backup when the user confirms', async () => {
        spyOn(service, 'checkBackupAvailable').and.resolveTo(META);
        spyOn(service, 'loadBackupElectron').and.resolveTo(BACKUP_STR);
        (window.confirm as jasmine.Spy).and.returnValue(true);

        await restore();

        // Own backup: restored even if still invalid after repair (#8279).
        expect(backupServiceSpy.importCompleteBackup).toHaveBeenCalledWith(
          jasmine.any(Object),
          false,
          true,
          true,
          false,
          undefined,
          true,
        );
      });

      it('does not import when the user declines', async () => {
        spyOn(service, 'checkBackupAvailable').and.resolveTo(META);
        spyOn(service, 'loadBackupElectron').and.resolveTo(BACKUP_STR);
        (window.confirm as jasmine.Spy).and.returnValue(false);

        await restore();

        expect(backupServiceSpy.importCompleteBackup).not.toHaveBeenCalled();
      });

      it('does not prompt when no backup is available', async () => {
        spyOn(service, 'checkBackupAvailable').and.resolveTo(false);
        const loadSpy = spyOn(service, 'loadBackupElectron');

        await restore();

        expect(loadSpy).not.toHaveBeenCalled();
        expect(window.confirm).not.toHaveBeenCalled();
      });

      it('stays silent when the newest backup cannot be read', async () => {
        spyOn(service, 'checkBackupAvailable').and.resolveTo(META);
        spyOn(service, 'loadBackupElectron').and.rejectWith(new Error('EACCES'));

        await restore();

        expect(window.confirm).not.toHaveBeenCalled();
        expect(backupServiceSpy.importCompleteBackup).not.toHaveBeenCalled();
      });
    });
  });

  describe('import backup', () => {
    it('should import with force conflict to reset vector clock', async () => {
      backupServiceSpy.importCompleteBackup.and.resolveTo();

      await (service as any)._importBackup(JSON.stringify({ task: { ids: [] } }));

      expect(backupServiceSpy.importCompleteBackup).toHaveBeenCalledWith(
        jasmine.any(Object),
        false,
        true,
        true,
        false,
        undefined,
        true,
      );
    });

    it('should clear crash-safe drafts after a restore', async () => {
      // The restore replaced the notes wholesale, so every draft's
      // baseContent now refers to content that no longer exists and would only
      // offer misleading recovery.
      backupServiceSpy.importCompleteBackup.and.resolveTo();

      await (service as any)._importBackup(JSON.stringify({ task: { ids: [] } }));

      expect(localDraftServiceSpy.deleteAllDrafts).toHaveBeenCalledTimes(1);
    });

    it('should not clear drafts when the import fails', async () => {
      // Nothing was replaced, so the drafts still refer to live content. Move the
      // cleanup out of the success path (e.g. into a finally) and this goes red.
      backupServiceSpy.importCompleteBackup.and.rejectWith(new Error('boom'));

      await (service as any)._importBackup(JSON.stringify({ task: { ids: [] } }));

      expect(localDraftServiceSpy.deleteAllDrafts).not.toHaveBeenCalled();
    });

    it('should explain an unrepairable backup instead of the generic error (#8279)', async () => {
      backupServiceSpy.importCompleteBackup.and.rejectWith(new BackupRepairFailedError());

      const didImport = await (service as any)._importBackup(
        JSON.stringify({ task: { ids: [] } }),
      );

      expect(didImport).toBe(false);
      expect(snackServiceSpy.open).toHaveBeenCalledWith({
        type: 'ERROR',
        msg: T.FILE_IMEX.S_ERR_IMPORT_UNREPAIRABLE,
      });
    });
  });

  describe('restoreLatestMobileBackupFromSettings()', () => {
    const setAndroidMode = (): void => {
      (service as unknown as LocalBackupServiceWithPlatformFlags)._isAndroidWebView =
        true;
    };

    beforeEach(() => {
      backupServiceSpy.importCompleteBackup.and.resolveTo();
      (window.confirm as jasmine.Spy).calls.reset();
      snackServiceSpy.open.calls.reset();
      translateServiceSpy.instant.and.callFake((key: string) => key);
    });

    it('should restore the latest Android backup after confirmation', async () => {
      setAndroidMode();
      const backupData = JSON.stringify({
        task: { ids: ['task1'], entities: {} },
        project: { ids: ['project1'], entities: {} },
      });
      spyOn(service, 'loadBackupAndroid').and.resolveTo(backupData);
      (window.confirm as jasmine.Spy).and.returnValue(true);

      await service.restoreLatestMobileBackupFromSettings();

      expect(translateServiceSpy.instant).toHaveBeenCalledWith(
        T.CONFIRM.RESTORE_FILE_BACKUP_MOBILE_FROM_SETTINGS,
        { tasks: 1, projects: 1 },
      );
      expect(window.confirm).toHaveBeenCalledWith(
        T.CONFIRM.RESTORE_FILE_BACKUP_MOBILE_FROM_SETTINGS,
      );
      expect(backupServiceSpy.importCompleteBackup).toHaveBeenCalledWith(
        jasmine.objectContaining({
          task: jasmine.objectContaining({ ids: ['task1'] }),
          project: jasmine.objectContaining({ ids: ['project1'] }),
        }),
        false,
        true,
        true,
        false,
        undefined,
        true,
      );
      expect(snackServiceSpy.open).toHaveBeenCalledWith({
        type: 'SUCCESS',
        msg: T.GCF.AUTO_BACKUPS.S_RESTORE_SUCCESS,
      });
    });

    it('should not show a success snackbar when the import fails', async () => {
      setAndroidMode();
      spyOn(service, 'loadBackupAndroid').and.resolveTo(
        JSON.stringify({ task: { ids: ['task1'], entities: {} } }),
      );
      (window.confirm as jasmine.Spy).and.returnValue(true);
      backupServiceSpy.importCompleteBackup.and.rejectWith(new Error('boom'));

      await service.restoreLatestMobileBackupFromSettings();

      expect(snackServiceSpy.open).not.toHaveBeenCalledWith({
        type: 'SUCCESS',
        msg: T.GCF.AUTO_BACKUPS.S_RESTORE_SUCCESS,
      });
    });

    it('should show a snackbar when no Android backup exists', async () => {
      setAndroidMode();
      spyOn(service, 'loadBackupAndroid').and.resolveTo('');

      await service.restoreLatestMobileBackupFromSettings();

      expect(snackServiceSpy.open).toHaveBeenCalledWith({
        type: 'WARNING',
        msg: T.GCF.AUTO_BACKUPS.S_NO_BACKUP_AVAILABLE,
      });
      expect(window.confirm).not.toHaveBeenCalled();
      expect(backupServiceSpy.importCompleteBackup).not.toHaveBeenCalled();
    });

    [
      {
        label: 'corrupt',
        backupData: '{broken',
      },
      {
        label: 'data-less',
        backupData: JSON.stringify({
          task: { ids: [], entities: {} },
          project: { ids: [], entities: {} },
          tag: { ids: [], entities: {} },
          note: { ids: [], entities: {} },
        }),
      },
    ].forEach(({ label, backupData }) => {
      it(`should not restore a ${label} Android backup`, async () => {
        setAndroidMode();
        spyOn(service, 'loadBackupAndroid').and.resolveTo(backupData);

        await service.restoreLatestMobileBackupFromSettings();

        expect(snackServiceSpy.open).toHaveBeenCalledWith({
          type: 'WARNING',
          msg: T.GCF.AUTO_BACKUPS.S_NO_BACKUP_AVAILABLE,
        });
        expect(window.confirm).not.toHaveBeenCalled();
        expect(backupServiceSpy.importCompleteBackup).not.toHaveBeenCalled();
      });
    });

    it('should not import when the restore confirmation is cancelled', async () => {
      setAndroidMode();
      spyOn(service, 'loadBackupAndroid').and.resolveTo(
        JSON.stringify({ task: { ids: ['task1'], entities: {} } }),
      );
      (window.confirm as jasmine.Spy).and.returnValue(false);

      await service.restoreLatestMobileBackupFromSettings();

      expect(window.confirm).toHaveBeenCalled();
      expect(backupServiceSpy.importCompleteBackup).not.toHaveBeenCalled();
    });
  });

  describe('askForFileStoreBackupIfAvailable() — mobile auto-restore (#7901)', () => {
    const setAndroidMode = (): void => {
      (service as unknown as LocalBackupServiceWithPlatformFlags)._isAndroidWebView =
        true;
    };
    // Native ring slots as the startup restore reads them.
    const setSlots = (latest: string | null, previous: string | null = null): void => {
      spyOn(
        service as unknown as { _nativeDbLoad: (k: string) => Promise<string | null> },
        '_nativeDbLoad',
      ).and.callFake(async (k: string) => (k === 'backup' ? latest : previous));
    };

    beforeEach(() => {
      backupServiceSpy.importCompleteBackup.and.resolveTo();
      (window.confirm as jasmine.Spy).calls.reset();
      snackServiceSpy.open.calls.reset();
      translateServiceSpy.instant.and.callFake((key: string) => key);
      platformServiceSpy.isIOS.and.returnValue(false);
    });

    it('auto-restores a usable backup without confirmation and shows a snack', async () => {
      setAndroidMode();
      const backupData = JSON.stringify({
        task: { ids: ['task1'], entities: {} },
        project: { ids: ['project1'], entities: {} },
      });
      setSlots(backupData);

      await service.askForFileStoreBackupIfAvailable();

      // No dismissable gate — recovery just happens.
      expect(window.confirm).not.toHaveBeenCalled();
      expect(backupServiceSpy.importCompleteBackup).toHaveBeenCalledWith(
        jasmine.objectContaining({
          task: jasmine.objectContaining({ ids: ['task1'] }),
          project: jasmine.objectContaining({ ids: ['project1'] }),
        }),
        false,
        true,
        true,
        false,
        undefined,
        true,
      );
      expect(snackServiceSpy.open).toHaveBeenCalledWith({
        type: 'SUCCESS',
        msg: T.GCF.AUTO_BACKUPS.S_AUTO_RESTORED,
        translateParams: { tasks: 1, projects: 1 },
      });
    });

    it('does not show the auto-restore snack when the import fails', async () => {
      setAndroidMode();
      setSlots(JSON.stringify({ task: { ids: ['task1'], entities: {} } }));
      backupServiceSpy.importCompleteBackup.and.rejectWith(new Error('boom'));

      await service.askForFileStoreBackupIfAvailable();

      expect(snackServiceSpy.open).not.toHaveBeenCalledWith(
        jasmine.objectContaining({ msg: T.GCF.AUTO_BACKUPS.S_AUTO_RESTORED }),
      );
    });

    it('falls back to the informed prompt for a non-empty but unusable backup', async () => {
      setAndroidMode();
      setSlots('{corrupt');
      (window.confirm as jasmine.Spy).and.returnValue(false);

      await service.askForFileStoreBackupIfAvailable();

      expect(window.confirm).toHaveBeenCalled();
      expect(backupServiceSpy.importCompleteBackup).not.toHaveBeenCalled();
    });

    it('does NOT auto-restore a data-less (valid JSON) backup — falls back to prompt', async () => {
      setAndroidMode();
      setSlots(
        JSON.stringify({
          task: { ids: [], entities: {} },
          project: { ids: [], entities: {} },
          tag: { ids: [], entities: {} },
          note: { ids: [], entities: {} },
        }),
      );
      (window.confirm as jasmine.Spy).and.returnValue(false);

      await service.askForFileStoreBackupIfAvailable();

      // isUsableBackupStr is false → never silently imported.
      expect(window.confirm).toHaveBeenCalled();
      expect(backupServiceSpy.importCompleteBackup).not.toHaveBeenCalled();
      expect(snackServiceSpy.open).not.toHaveBeenCalledWith(
        jasmine.objectContaining({ msg: T.GCF.AUTO_BACKUPS.S_AUTO_RESTORED }),
      );
    });

    it('does NOT auto-restore a SYNC-configured backup — falls back to prompt (#7901)', async () => {
      setAndroidMode();
      // Usable data, but the backup shows sync was enabled: auto-restoring would
      // re-baseline the sync account and could drop other devices' work, so it
      // must require explicit confirmation.
      setSlots(
        JSON.stringify({
          task: { ids: ['task1'], entities: {} },
          project: { ids: ['project1'], entities: {} },
          globalConfig: { sync: { isEnabled: true, syncProvider: 'WebDAV' } },
        }),
      );
      (window.confirm as jasmine.Spy).and.returnValue(false);

      await service.askForFileStoreBackupIfAvailable();

      expect(window.confirm).toHaveBeenCalled();
      expect(backupServiceSpy.importCompleteBackup).not.toHaveBeenCalled();
      expect(snackServiceSpy.open).not.toHaveBeenCalledWith(
        jasmine.objectContaining({ msg: T.GCF.AUTO_BACKUPS.S_AUTO_RESTORED }),
      );
    });

    it('auto-restores a usable backup whose sync is explicitly disabled', async () => {
      setAndroidMode();
      setSlots(
        JSON.stringify({
          task: { ids: ['task1'], entities: {} },
          globalConfig: { sync: { isEnabled: false, syncProvider: null } },
        }),
      );

      await service.askForFileStoreBackupIfAvailable();

      expect(window.confirm).not.toHaveBeenCalled();
      expect(backupServiceSpy.importCompleteBackup).toHaveBeenCalled();
    });

    it('does nothing (no prompt, no import) when no backup exists', async () => {
      setAndroidMode();
      setSlots('');

      await service.askForFileStoreBackupIfAvailable();

      expect(window.confirm).not.toHaveBeenCalled();
      expect(backupServiceSpy.importCompleteBackup).not.toHaveBeenCalled();
      expect(snackServiceSpy.open).not.toHaveBeenCalled();
    });

    it('prompts instead of auto-restoring when only the previous slot is usable (#7892)', async () => {
      setAndroidMode();
      const previous = JSON.stringify({ task: { ids: ['old1', 'old2'], entities: {} } });
      setSlots('{half-written', previous);
      (window.confirm as jasmine.Spy).and.returnValue(true);

      await service.askForFileStoreBackupIfAvailable();

      expect(window.confirm).toHaveBeenCalled();
      expect(translateServiceSpy.instant).toHaveBeenCalledWith(
        T.CONFIRM.RESTORE_FILE_BACKUP_MOBILE,
        { tasks: 2, projects: 0 },
      );
      expect(backupServiceSpy.importCompleteBackup).toHaveBeenCalledWith(
        jasmine.objectContaining({
          task: jasmine.objectContaining({ ids: ['old1', 'old2'] }),
        }),
        false,
        true,
        true,
        false,
        undefined,
        true,
      );
    });

    it('auto-restores the latest slot even when a previous one exists', async () => {
      setAndroidMode();
      setSlots(
        JSON.stringify({ task: { ids: ['new1'], entities: {} } }),
        JSON.stringify({ task: { ids: ['old1', 'old2'], entities: {} } }),
      );

      await service.askForFileStoreBackupIfAvailable();

      expect(window.confirm).not.toHaveBeenCalled();
      expect(backupServiceSpy.importCompleteBackup).toHaveBeenCalledWith(
        jasmine.objectContaining({ task: jasmine.objectContaining({ ids: ['new1'] }) }),
        false,
        true,
        true,
        false,
        undefined,
        true,
      );
    });
  });

  describe('getLastBackupTime() (#7901)', () => {
    afterEach(() => {
      localStorage.removeItem(LS.LAST_LOCAL_BACKUP);
    });

    it('returns null when no backup has been recorded', () => {
      localStorage.removeItem(LS.LAST_LOCAL_BACKUP);
      expect(service.getLastBackupTime()).toBeNull();
    });

    it('records the time after a meaningful backup and reads it back', async () => {
      (service as unknown as LocalBackupServiceWithPlatformFlags)._isAndroidWebView =
        true;
      // Resolves true = a real write happened, which is what advances the time.
      spyOn(
        service as unknown as { _backupAndroid: () => Promise<boolean> },
        '_backupAndroid',
      ).and.resolveTo(true);

      await (service as unknown as LocalBackupServiceWithPrivate)._backup();

      const ts = service.getLastBackupTime();
      expect(ts).not.toBeNull();
      expect(Math.abs((ts as number) - Date.now())).toBeLessThan(5000);
    });

    it('does NOT record the time when the A3 guard skips the write (#7925)', async () => {
      localStorage.removeItem(LS.LAST_LOCAL_BACKUP);
      (service as unknown as LocalBackupServiceWithPlatformFlags)._isAndroidWebView =
        true;
      // Resolves false = the near-empty-over-substantial guard skipped the write,
      // so the "last backup" time must stay put (the older backup is still current).
      spyOn(
        service as unknown as { _backupAndroid: () => Promise<boolean> },
        '_backupAndroid',
      ).and.resolveTo(false);

      await (service as unknown as LocalBackupServiceWithPrivate)._backup();

      expect(service.getLastBackupTime()).toBeNull();
    });

    it('records the time after a successful Electron write', async () => {
      localStorage.removeItem(LS.LAST_LOCAL_BACKUP);
      (service as unknown as LocalBackupServiceWithPlatformFlags)._isElectron = true;
      spyOn(
        service as unknown as LocalBackupServiceWithBackupElectron,
        '_backupElectron',
      ).and.resolveTo();

      await (service as unknown as LocalBackupServiceWithPrivate)._backup();

      expect(service.getLastBackupTime()).not.toBeNull();
    });

    it('does NOT record the time when the Electron write fails (#10022)', async () => {
      localStorage.removeItem(LS.LAST_LOCAL_BACKUP);
      (service as unknown as LocalBackupServiceWithPlatformFlags)._isElectron = true;
      const error = new Error('BACKUP failed: Error (code: ENOSPC)');
      spyOn(
        service as unknown as LocalBackupServiceWithBackupElectron,
        '_backupElectron',
      ).and.rejectWith(error);

      // The rejection reaches the trigger pipeline's catchError, which logs it.
      await expectAsync(
        (service as unknown as LocalBackupServiceWithPrivate)._backup(),
      ).toBeRejectedWith(error);
      expect(service.getLastBackupTime()).toBeNull();
    });
  });

  // PR #8402: Android native-KV read/write resilience. These spy the `_nativeDb*`
  // seams (thin wrappers over the window.SUPAndroid singleton, which is undefined
  // off-device) so the read-degradation + write-path bail logic runs in CI without
  // an emulator. The real CursorWindow limit is covered by KeyValStoreInstrumentedTest.
  describe('Android native KV read/write resilience (#8402)', () => {
    type NativeSeams = {
      _backupAndroid: (data: AppDataComplete) => Promise<boolean>;
      _loadAndroidDbValueSafe: (key: string) => Promise<string | null>;
      _nativeDbLoad: (key: string) => Promise<string | null>;
      _nativeDbSave: (key: string, value: string) => Promise<void>;
    };
    // Ring-slot keys — module-private constants in the service under test.
    const PRIMARY = 'backup';
    const PREV = 'backup_prev';
    // >= 3 tasks so the A3 near-empty guard (#7925) never fires here.
    const dataWith3Tasks = {
      task: {
        ids: ['t1', 't2', 't3'],
        entities: {
          t1: { id: 't1', title: 'a' },
          t2: { id: 't2', title: 'b' },
          t3: { id: 't3', title: 'c' },
        },
      },
      archiveYoung: DEFAULT_ARCHIVE,
      archiveOld: DEFAULT_ARCHIVE,
      project: { ids: [], entities: {} },
      tag: { ids: [], entities: {} },
    } as unknown as AppDataComplete;
    const seams = (): NativeSeams => service as unknown as NativeSeams;

    it('read degrades to null (never throws) when the native read fails', async () => {
      spyOn(seams(), '_nativeDbLoad').and.rejectWith(new Error('Java exception'));

      expect(await seams()._loadAndroidDbValueSafe(PRIMARY)).toBeNull();
    });

    it('read passes the value through on success', async () => {
      spyOn(seams(), '_nativeDbLoad').and.resolveTo('the-backup-blob');

      expect(await seams()._loadAndroidDbValueSafe(PRIMARY)).toBe('the-backup-blob');
    });

    it('write BAILS (no overwrite) when the existing-slot read fails — preserves both ring slots (#7901)', async () => {
      spyOn(seams(), '_nativeDbLoad').and.rejectWith(new Error('read failed'));
      const saveSpy = spyOn(seams(), '_nativeDbSave').and.resolveTo();

      const didWrite = await seams()._backupAndroid(dataWith3Tasks);

      expect(didWrite).toBe(false);
      expect(saveSpy).not.toHaveBeenCalled();
    });

    it('write rotates prev then writes primary when an existing backup is present', async () => {
      spyOn(seams(), '_nativeDbLoad').and.resolveTo('EXISTING_BLOB');
      const saveSpy = spyOn(seams(), '_nativeDbSave').and.resolveTo();

      const didWrite = await seams()._backupAndroid(dataWith3Tasks);

      expect(didWrite).toBe(true);
      expect(saveSpy).toHaveBeenCalledWith(PREV, 'EXISTING_BLOB');
      expect(saveSpy).toHaveBeenCalledWith(PRIMARY, JSON.stringify(dataWith3Tasks));
    });

    it('write skips rotation and writes primary when there is no existing backup', async () => {
      spyOn(seams(), '_nativeDbLoad').and.resolveTo(null);
      const saveSpy = spyOn(seams(), '_nativeDbSave').and.resolveTo();

      const didWrite = await seams()._backupAndroid(dataWith3Tasks);

      expect(didWrite).toBe(true);
      expect(saveSpy).toHaveBeenCalledOnceWith(PRIMARY, JSON.stringify(dataWith3Tasks));
      expect(saveSpy).not.toHaveBeenCalledWith(PREV, jasmine.anything());
    });
  });

  describe('mobile ring keeps the last substantial generation (#7892 gap B)', () => {
    type RingSeams = {
      _backup: () => Promise<void>;
      _nativeDbLoad: (key: string) => Promise<string | null>;
      _nativeDbSave: (key: string, value: string) => Promise<void>;
      _readIOSFileRaw: (path: string) => Promise<string>;
      _iosFileExists: (path: string) => Promise<boolean>;
      _writeIOSFile: (path: string, data: string) => Promise<void>;
    };
    const seams = (): RingSeams => service as unknown as RingSeams;

    const makeState = (taskCount: number, prefix: string = 't'): AppDataComplete =>
      ({
        task: {
          ids: Array.from({ length: taskCount }, (_, i) => `${prefix}${i}`),
          entities: {},
        },
        project: { ids: [], entities: {} },
        tag: { ids: [], entities: {} },
        note: { ids: [], entities: {} },
        archiveYoung: DEFAULT_ARCHIVE,
        archiveOld: DEFAULT_ARCHIVE,
      }) as unknown as AppDataComplete;

    const taskCountsInSlots = (kv: Map<string, string>, keys: string[]): number[] =>
      keys.map((k) => {
        const raw = kv.get(k);
        return raw
          ? (JSON.parse(raw) as { task: { ids: string[] } }).task.ids.length
          : -1;
      });

    /**
     * Runs the real `_backup()` once per live state, in order — the way the 5 min
     * interval / 30 s debounce trigger would after a blank boot that was NOT
     * auto-restored (import failed, synced backup declined at the prompt, ...).
     */
    const runBackupCycles = async (states: AppDataComplete[]): Promise<void> => {
      for (const s of states) {
        stateSnapshotServiceSpy.getAllSyncModelDataFromStoreAsync.and.resolveTo(s);
        await seams()._backup();
      }
    };

    // blank boot → onboarding example task → user starts over with a few tasks
    const AFTER_UNRESTORED_BLANK_BOOT = [
      makeState(0),
      makeState(1, 'ex'),
      makeState(3, 'n'),
      makeState(4, 'n'),
      makeState(5, 'n'),
    ];

    describe('Android', () => {
      let kv: Map<string, string>;

      beforeEach(() => {
        (service as unknown as LocalBackupServiceWithPlatformFlags)._isAndroidWebView =
          true;
        kv = new Map();
        spyOn(seams(), '_nativeDbLoad').and.callFake(async (k) => kv.get(k) ?? null);
        spyOn(seams(), '_nativeDbSave').and.callFake(async (k, v) => {
          kv.set(k, v);
        });
      });

      it('still holds the 50-task backup after the store restarted near-empty', async () => {
        kv.set('backup', JSON.stringify(makeState(50)));
        kv.set('backup_prev', JSON.stringify(makeState(49)));

        await runBackupCycles(AFTER_UNRESTORED_BLANK_BOOT);

        const [latest, previous] = taskCountsInSlots(kv, ['backup', 'backup_prev']);
        expect(latest).toBe(5);
        expect(previous).toBe(50);
        // ...and it is reachable from Settings → backups list.
        const slots = await service.listMobileBackupSlots();
        expect(slots.map((s) => s.slot)).toEqual(['latest', 'previous']);
      });

      it('keeps a small (light-user) backup the A3 guard does not cover', async () => {
        // 6 tasks is below SUBSTANTIAL_EXISTING_TASKS, so A3 lets the lone
        // example-task state overwrite it on the first cycle.
        kv.set('backup', JSON.stringify(makeState(6)));

        await runBackupCycles([
          makeState(0),
          makeState(1, 'ex'),
          makeState(2),
          makeState(2),
        ]);

        expect(taskCountsInSlots(kv, ['backup', 'backup_prev'])).toEqual([2, 6]);
      });

      it('resumes normal newest-first rotation once the data has grown back', async () => {
        kv.set('backup', JSON.stringify(makeState(50)));

        await runBackupCycles([
          makeState(3),
          makeState(10),
          makeState(30),
          makeState(31),
        ]);

        expect(taskCountsInSlots(kv, ['backup', 'backup_prev'])).toEqual([31, 30]);
      });

      it('keeps the previous slot (still writing the primary) when it cannot be read', async () => {
        kv.set('backup', JSON.stringify(makeState(3)));
        kv.set('backup_prev', JSON.stringify(makeState(50)));
        (seams()._nativeDbLoad as jasmine.Spy).and.callFake(async (k: string) => {
          if (k === 'backup_prev') {
            throw new Error('read failed');
          }
          return kv.get(k) ?? null;
        });

        await runBackupCycles([makeState(40)]);

        expect(taskCountsInSlots(kv, ['backup', 'backup_prev'])).toEqual([40, 50]);
      });

      it('leaves both slots alone while the state is unchanged, keeping the older generation', async () => {
        localStorage.removeItem(LS.LAST_LOCAL_BACKUP);
        kv.set('backup', JSON.stringify(makeState(10)));
        kv.set('backup_prev', JSON.stringify(makeState(9)));

        await runBackupCycles([makeState(10), makeState(10)]);

        expect(seams()._nativeDbSave).not.toHaveBeenCalled();
        expect(taskCountsInSlots(kv, ['backup', 'backup_prev'])).toEqual([10, 9]);
        // An up-to-date backup still counts as a successful run.
        expect(service.getLastBackupTime()).not.toBeNull();
        localStorage.removeItem(LS.LAST_LOCAL_BACKUP);
      });

      it('never promotes a corrupt primary over a good previous slot', async () => {
        kv.set('backup', '{half-written');
        kv.set('backup_prev', JSON.stringify(makeState(5)));

        await runBackupCycles([makeState(4)]);

        expect(kv.get('backup_prev')).toBe(JSON.stringify(makeState(5)));
        expect(taskCountsInSlots(kv, ['backup'])).toEqual([4]);
      });
    });

    describe('iOS', () => {
      let files: Map<string, string>;

      beforeEach(() => {
        platformServiceSpy.isIOS.and.returnValue(true);
        files = new Map();
        spyOn(seams(), '_readIOSFileRaw').and.callFake(async (p) => {
          const v = files.get(p);
          if (v === undefined) {
            throw new Error('File does not exist');
          }
          return v;
        });
        spyOn(seams(), '_iosFileExists').and.callFake(async (p) => files.has(p));
        spyOn(seams(), '_writeIOSFile').and.callFake(async (p, d) => {
          files.set(p, d);
        });
      });

      it('still holds the 50-task backup after the store restarted near-empty', async () => {
        files.set('super-productivity-backup.json', JSON.stringify(makeState(50)));

        await runBackupCycles(AFTER_UNRESTORED_BLANK_BOOT);

        expect(
          taskCountsInSlots(files, [
            'super-productivity-backup.json',
            'super-productivity-backup.prev.json',
          ]),
        ).toEqual([5, 50]);
      });

      it('leaves both files alone while the state is unchanged', async () => {
        files.set('super-productivity-backup.json', JSON.stringify(makeState(10)));
        files.set('super-productivity-backup.prev.json', JSON.stringify(makeState(9)));

        await runBackupCycles([makeState(10), makeState(10)]);

        expect(seams()._writeIOSFile).not.toHaveBeenCalled();
        expect(
          taskCountsInSlots(files, [
            'super-productivity-backup.json',
            'super-productivity-backup.prev.json',
          ]),
        ).toEqual([10, 9]);
      });

      it('keeps the previous file when it exists but cannot be read', async () => {
        files.set('super-productivity-backup.json', JSON.stringify(makeState(3)));
        files.set('super-productivity-backup.prev.json', JSON.stringify(makeState(50)));
        (seams()._readIOSFileRaw as jasmine.Spy).and.callFake(async (p: string) => {
          if (p === 'super-productivity-backup.prev.json') {
            throw new Error('transient read failure');
          }
          return files.get(p) as string;
        });

        await runBackupCycles([makeState(40)]);

        expect(
          taskCountsInSlots(files, [
            'super-productivity-backup.json',
            'super-productivity-backup.prev.json',
          ]),
        ).toEqual([40, 50]);
      });
    });
  });
  describe('writeVerifiedAndroidBackup() (legacy online-mode handover, #8832)', () => {
    type KvSeams = {
      _nativeDbLoad: (key: string) => Promise<string | null>;
      _nativeDbSave: (key: string, value: string) => Promise<void>;
    };
    const seams = (): KvSeams => service as unknown as KvSeams;
    let kv: Map<string, string>;

    beforeEach(() => {
      kv = new Map();
      spyOn(seams(), '_nativeDbLoad').and.callFake(async (k) => kv.get(k) ?? null);
    });

    it('returns true once the primary slot holds the current state', async () => {
      spyOn(seams(), '_nativeDbSave').and.callFake(async (k, v) => {
        kv.set(k, v);
      });

      expect(await service.writeVerifiedAndroidBackup()).toBe(true);
      expect(JSON.parse(kv.get('backup') as string).task.ids).toEqual(['task1']);
    });

    it('returns false when the write did not land', async () => {
      kv.set('backup', '{"task":{"ids":["stale"],"entities":{}}}');
      spyOn(seams(), '_nativeDbSave').and.resolveTo();

      expect(await service.writeVerifiedAndroidBackup()).toBe(false);
    });

    it('returns false and writes nothing for an empty store', async () => {
      stateSnapshotServiceSpy.getAllSyncModelDataFromStoreAsync.and.resolveTo({
        task: { ids: [], entities: {} },
        project: { ids: [], entities: {} },
        tag: { ids: [], entities: {} },
        note: { ids: [], entities: {} },
        archiveYoung: DEFAULT_ARCHIVE,
        archiveOld: DEFAULT_ARCHIVE,
      } as any);
      const saveSpy = spyOn(seams(), '_nativeDbSave').and.resolveTo();

      expect(await service.writeVerifiedAndroidBackup()).toBe(false);
      expect(saveSpy).not.toHaveBeenCalled();
    });
  });
});
