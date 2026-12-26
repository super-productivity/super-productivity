import { TestBed } from '@angular/core/testing';
import { provideMockStore } from '@ngrx/store/testing';
import { TranslateService } from '@ngx-translate/core';
import { SyncHydrationService } from '../../persistence/sync-hydration.service';
import { OperationLogStoreService } from '../../persistence/operation-log-store.service';
import { ValidateStateService } from '../../validation/validate-state.service';
import { validateAppDataProperty } from '../../validation/validation-fn';
import {
  createValidAppData,
  createValidTask,
} from '../../validation/state-validity-test-utils';
import { ArchiveDbAdapter } from '../../../core/persistence/archive-db-adapter.service';
import { StateSnapshotService } from '../../backup/state-snapshot.service';
import { ClientIdService } from '../../../core/util/client-id.service';
import { VectorClockService } from '../../sync/vector-clock.service';
import { SyncSessionValidationService } from '../../sync/sync-session-validation.service';
import { LockService } from '../../sync/lock.service';
import { TaskTimeSyncService } from '../../../features/tasks/task-time-sync.service';
import { SnackService } from '../../../core/snack/snack.service';
import { DEFAULT_GLOBAL_CONFIG } from '../../../features/config/default-global-config.const';
import { selectSyncConfig } from '../../../features/config/store/global-config.reducer';
import { ArchiveModel } from '../../../features/archive/archive.model';
import { Task } from '../../../features/tasks/task.model';

/**
 * Integration test for #12190: file-sync snapshot hydration must persist the
 * repaired archive into the archive store rather than the original downloaded
 * archive.
 *
 * Wires the real SyncHydrationService, ValidateStateService (real Typia +
 * cross-model validation and real dataRepair), OperationLogStoreService, and
 * ArchiveDbAdapter against IndexedDB.
 */
describe('File-sync snapshot hydration archive repair integration (#12190)', () => {
  let syncHydration: SyncHydrationService;
  let validateState: ValidateStateService;
  let opLogStore: OperationLogStoreService;
  let archiveDb: ArchiveDbAdapter;
  let sessionValidation: SyncSessionValidationService;

  const emptyArchive = (): ArchiveModel => ({
    task: { ids: [], entities: {} },
    timeTracking: { project: {}, tag: {} },
    lastTimeTrackingFlush: 0,
  });

  const createArchivedTask = (id: string): Task =>
    createValidTask(id, {
      isDone: true,
      doneOn: 1_700_000_000_000,
      projectId: 'INBOX',
    });

  beforeEach(async () => {
    // Avoid leaking recordCriticalErrorTime() into Karma's shared localStorage.
    spyOn(localStorage, 'setItem');

    TestBed.configureTestingModule({
      providers: [
        provideMockStore({
          selectors: [
            {
              selector: selectSyncConfig,
              value: DEFAULT_GLOBAL_CONFIG.sync,
            },
          ],
        }),
        SyncHydrationService,
        ValidateStateService,
        OperationLogStoreService,
        ArchiveDbAdapter,
        StateSnapshotService,
        ClientIdService,
        VectorClockService,
        SyncSessionValidationService,
        LockService,
        TaskTimeSyncService,
        { provide: SnackService, useValue: { open: jasmine.createSpy('open') } },
        {
          provide: TranslateService,
          useValue: { instant: (key: string) => key },
        },
      ],
    });

    syncHydration = TestBed.inject(SyncHydrationService);
    validateState = TestBed.inject(ValidateStateService);
    opLogStore = TestBed.inject(OperationLogStoreService);
    archiveDb = TestBed.inject(ArchiveDbAdapter);
    sessionValidation = TestBed.inject(SyncSessionValidationService);

    await opLogStore.init();
    await opLogStore._clearAllDataForTesting();
    await archiveDb.saveArchiveYoung(emptyArchive());
    await archiveDb.saveArchiveOld(emptyArchive());
  });

  it('persists the repaired archiveYoung after hydrating a snapshot with a dangling task ID', async () => {
    const validTask = createArchivedTask('archived-task-1');
    const danglingTaskId = 'missing-archived-task';
    const baseSnapshot = createValidAppData();
    const corruptArchiveYoung: ArchiveModel = {
      ...baseSnapshot.archiveYoung,
      task: {
        ids: [validTask.id, danglingTaskId],
        entities: {
          [validTask.id]: validTask,
        },
      },
    };
    const downloadedSnapshot = createValidAppData({
      archiveYoung: corruptArchiveYoung,
    });

    const preValidation = await validateState.validateState(
      downloadedSnapshot as unknown as Record<string, unknown>,
    );
    expect(preValidation.isValid).toBeFalse();

    await sessionValidation.withSession(() =>
      syncHydration.hydrateFromRemoteSync(
        downloadedSnapshot as unknown as Record<string, unknown>,
        { remoteClient: 1 },
      ),
    );

    expect(sessionValidation.hasFailed()).toBeFalse();

    const persistedArchiveYoung = await archiveDb.loadArchiveYoung();
    expect(persistedArchiveYoung).toBeDefined();
    expect(persistedArchiveYoung!.task.ids).toEqual([validTask.id]);
    expect(persistedArchiveYoung!.task.entities[validTask.id]).toEqual(
      jasmine.objectContaining({
        id: validTask.id,
        title: validTask.title,
        isDone: true,
      }),
    );
    expect(persistedArchiveYoung!.task.entities[danglingTaskId]).toBeUndefined();

    const stateCache = await opLogStore.loadStateCache();
    expect(stateCache).toBeTruthy();
    const reloadedValidation = await validateState.validateState({
      ...(stateCache!.state as Record<string, unknown>),
      archiveYoung: persistedArchiveYoung,
    });
    expect(reloadedValidation.isValid).toBeTrue();
    expect(
      validateAppDataProperty('archiveYoung', persistedArchiveYoung!).success,
    ).toBeTrue();
  });

  it('persists a healthy archiveYoung intact without modifying valid tasks', async () => {
    const validTask = createArchivedTask('archived-task-healthy');
    const baseSnapshot = createValidAppData();
    const healthyArchiveYoung: ArchiveModel = {
      ...baseSnapshot.archiveYoung,
      task: {
        ids: [validTask.id],
        entities: {
          [validTask.id]: validTask,
        },
      },
    };
    const downloadedSnapshot = createValidAppData({
      archiveYoung: healthyArchiveYoung,
    });

    const preValidation = await validateState.validateState(
      downloadedSnapshot as unknown as Record<string, unknown>,
    );
    expect(preValidation.isValid).toBeTrue();

    await sessionValidation.withSession(() =>
      syncHydration.hydrateFromRemoteSync(
        downloadedSnapshot as unknown as Record<string, unknown>,
        { remoteClient: 1 },
      ),
    );

    expect(sessionValidation.hasFailed()).toBeFalse();

    const persistedArchiveYoung = await archiveDb.loadArchiveYoung();
    expect(persistedArchiveYoung).toBeDefined();
    expect(persistedArchiveYoung!.task.ids).toEqual([validTask.id]);
    expect(persistedArchiveYoung!.task.entities[validTask.id]).toEqual(
      jasmine.objectContaining({
        id: validTask.id,
        title: validTask.title,
        isDone: true,
      }),
    );

    const stateCache = await opLogStore.loadStateCache();
    expect(stateCache).toBeTruthy();
    const reloadedValidation = await validateState.validateState({
      ...(stateCache!.state as Record<string, unknown>),
      archiveYoung: persistedArchiveYoung,
    });
    expect(reloadedValidation.isValid).toBeTrue();
    expect(
      validateAppDataProperty('archiveYoung', persistedArchiveYoung!).success,
    ).toBeTrue();
  });
});
