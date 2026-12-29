import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import { ImexViewService } from '../../imex/imex-meta/imex-view.service';
import { StateSnapshotService } from './state-snapshot.service';
import { ArchiveDbAdapter } from '../../core/persistence/archive-db-adapter.service';
import { ImportBackupStoreService } from '../persistence/import-backup-store.service';
import {
  ImportBackupMeta,
  ImportBackupReason,
  ImportBackupRef,
} from '../persistence/import-backup-ring.util';
import { countAllTasks } from '../../imex/local-backup/backup-ring.util';
import { hasRecoverableData } from './has-recoverable-data.util';
import { loadAllData } from '../../root-store/meta/load-all-data.action';
import { isDataRepairPossible } from '../validation/is-data-repair-possible.util';
import { recordCriticalErrorTime } from '../../util/critical-error-signal';
import { OpLog } from '../../core/log';
import { BackupRepairFailedError } from '../core/errors/sync-errors';
import {
  AppDataComplete,
  CROSS_MODEL_VERSION,
  AllModelConfig,
  withDefaultModelSlices,
} from '../model/model-config';
import { CompleteBackup } from '../core/types/sync.types';
import { normalizeGlobalConfigStartOfNextDay } from '../../features/config/normalize-start-of-next-day-config';
import { OperationWriteFlushService } from '../sync/operation-write-flush.service';
import { LockService } from '../sync/lock.service';
import { LOCK_NAMES } from '../core/operation-log.const';
import { TaskTimeSyncService } from '../../features/tasks/task-time-sync.service';

/**
 * Service for handling backup import and export operations.
 *
 * This service provides:
 * - Complete backup loading (for export)
 * - Complete backup import (for restore/import)
 *
 * All operations persist to the operation log for sync consistency.
 */
@Injectable({
  providedIn: 'root',
})
export class BackupService {
  private _imexViewService = inject(ImexViewService);
  private _store = inject(Store);
  private _stateSnapshotService = inject(StateSnapshotService);
  private _opLogStore = inject(ImportBackupStoreService);

  /**
   * Ring entry that must survive the pre-restore capture, set only for the
   * duration of `restoreImportBackupById`. Held here rather than threaded
   * through `importCompleteBackup` -> `_persistImportToOperationLog`, which
   * already carries six positional parameters.
   */
  private _protectedBackupId: string | null = null;
  private _writeFlush = inject(OperationWriteFlushService);
  private _archiveDb = inject(ArchiveDbAdapter);
  private _lockService = inject(LockService);
  private _taskTimeSyncService = inject(TaskTimeSyncService);

  /**
   * Loads a complete backup of all application data.
   * Used for error reporting and manual backup creation.
   *
   * @param includeArchives - If true, loads archive data from IndexedDB (slower but complete)
   * @returns CompleteBackup containing all model data
   */
  async loadCompleteBackup(
    includeArchives: boolean = false,
  ): Promise<CompleteBackup<AllModelConfig>> {
    const data = includeArchives
      ? await this._stateSnapshotService.getAllSyncModelDataFromStoreAsync()
      : this._stateSnapshotService.getAllSyncModelDataFromStore();

    return {
      timestamp: Date.now(),
      lastUpdate: Date.now(),
      crossModelVersion: CROSS_MODEL_VERSION,
      data: data as AppDataComplete,
    };
  }

  /**
   * Imports a complete backup, validating and repairing if needed.
   * Persists to operation log and updates NgRx store.
   *
   * @param data - The backup data to import
   * @param isSkipLegacyWarnings - If true, skip legacy data format warnings
   * @param isSkipReload - If true, don't reload the page after import
   * @param isForceConflict - If true, reload page after import
   * @param isSkipPreImportBackup - Keep an existing recovery backup in its
   *   single slot while restoring that exact backup.
   * @param requiredImportBackupId - Abort the destructive commit unless this
   *   backup still occupies the single recovery slot.
   * @param isOwnStateRestore - Restoring this device's own recovery point or
   *   auto-backup: do not refuse state still invalid after repair (#8279).
   */
  async importCompleteBackup(
    data: AppDataComplete | CompleteBackup<AllModelConfig>,
    isSkipLegacyWarnings: boolean = false,
    isSkipReload: boolean = false,
    isForceConflict: boolean = false,
    isSkipPreImportBackup: boolean = false,
    requiredImportBackupId?: string,
    isOwnStateRestore: boolean = false,
  ): Promise<void> {
    if (isSkipPreImportBackup !== (requiredImportBackupId !== undefined)) {
      throw new Error(
        'BackupService: Skipping the pre-import backup requires exactly one verified recovery backup ID.',
      );
    }
    try {
      this._imexViewService.setDataImportInProgress(true);

      // 1. Normalize backup structure
      let backupData: AppDataComplete;

      if ('crossModelVersion' in data && 'timestamp' in data && 'data' in data) {
        backupData = data.data;
      } else {
        backupData = data as AppDataComplete;
      }

      // 2. Migrate legacy backups (pre-v14) that have the old data shape
      const { isLegacyBackupData, migrateLegacyBackup } =
        await import('./migrate-legacy-backup');
      if (isLegacyBackupData(backupData as unknown as Record<string, unknown>)) {
        // migrateLegacyBackup() dereferences the slices it migrates, so a
        // truncated legacy payload has to be refused here rather than inside a
        // migration step, where it would surface as an opaque TypeError.
        if (!isDataRepairPossible(backupData)) {
          // The migration line below never runs on this path, so without this
          // a refused legacy file leaves no trace in the exported log that it
          // was legacy at all, and the thrown message is identical to the
          // modern-path refusal. Fixed string: log history is exportable.
          OpLog.err('BackupService: legacy backup refused, core slice missing');
          recordCriticalErrorTime();
          throw new BackupRepairFailedError();
        }
        OpLog.normal(
          'BackupService: Detected legacy backup format, running migration...',
        );
        backupData = migrateLegacyBackup(
          backupData as unknown as Record<string, unknown>,
        );
      }

      // Guard the RAW payload BEFORE filling defaults. The fill below
      // manufactures every missing slice, including `task` and `project`, so
      // the isDataRepairPossible() refusal further down would never fire again
      // and a truncated backup would REPLACE the user's data with an
      // all-defaults empty store — on every import path (JSON import,
      // local-backup restore, SuperSync restore).
      if (!isDataRepairPossible(backupData)) {
        throw new BackupRepairFailedError();
      }

      // A pre-migration `pf` backup carries only the model keys that database
      // held, so the very file the failed-migration dialog tells the user to
      // import is missing the newer slices too. Without this the promised
      // recovery route fails exactly the way the migration did (#9770).
      backupData = withDefaultModelSlices(backupData);

      const normalizedGlobalConfig = normalizeGlobalConfigStartOfNextDay(
        backupData.globalConfig,
      );
      if (normalizedGlobalConfig) {
        backupData = {
          ...backupData,
          globalConfig: normalizedGlobalConfig,
        };
      }

      // 3. Validate data
      const { validateFull } = await import('../validation/validation-fn');
      const validationResult = validateFull(backupData);
      let validatedData = backupData;

      if (!validationResult.isValid) {
        // Damaged backup data — hold off the rating prompt.
        recordCriticalErrorTime();
        // Try to repair
        OpLog.normal('BackupService: Validation failed, attempting repair...', {
          success: validationResult.typiaResult.success,
          errors:
            'errors' in validationResult.typiaResult
              ? validationResult.typiaResult.errors.length
              : 0,
          hasArchiveYoung: !!backupData.archiveYoung,
          hasArchiveOld: !!backupData.archiveOld,
        });
        if (isDataRepairPossible(backupData)) {
          const errors =
            'errors' in validationResult.typiaResult
              ? validationResult.typiaResult.errors
              : [];
          const { dataRepair } = await import('../validation/data-repair');
          validatedData = dataRepair(backupData, errors).data;
          // The import is persisted and broadcast as BACKUP_IMPORT, so state that
          // repair could not fix would fail validation on every client (#8279).
          // A device's own recovery point or auto-backup was already live here,
          // so it is restored anyway: refusing would strand the user.
          if (!validateFull(validatedData).isValid) {
            if (!isOwnStateRestore) {
              OpLog.err('BackupService: backup refused, still invalid after repair');
              throw new BackupRepairFailedError();
            }
            OpLog.err('BackupService: restoring own state still invalid after repair');
          }
        } else {
          throw new BackupRepairFailedError();
        }
      }

      // 4. Keep a copy of what is here, then replace the archive, which is on disk only.
      // The rest reaches the disk with the command below: field sync notices it.
      await this._writeFlush.flushPendingWrites();
      await this._replaceArchive(
        validatedData,
        isSkipPreImportBackup,
        requiredImportBackupId,
      );
      // Tracked time from before must not be added to the imported data.
      this._taskTimeSyncService.clear();

      // 5. Dispatch to NgRx
      this._store.dispatch(loadAllData({ appDataComplete: validatedData }));

      this._imexViewService.setDataImportInProgress(false);

      // Only reload if explicitly requested (legacy behavior fallback)
      if (!isSkipReload && isForceConflict) {
        window.location.reload();
      }
    } catch (e) {
      this._imexViewService.setDataImportInProgress(false);
      throw e;
    }
  }

  /**
   * Captures a snapshot of the current state into the recovery ring, so it can
   * be restored after a destructive state replacement (e.g. the sync "Use
   * Server Data" path, which clears local ops and replaces NgRx state).
   *
   * Mirrors the pre-import backup taken in `_persistImportToOperationLog`. Errors
   * propagate so the caller can abort the destructive operation rather than wipe
   * local data without a recovery point. Returns the backup's opaque ID plus its
   * display timestamp so the caller can verify that the undo slot has not been
   * replaced by an unrelated write before restoring it. (#8107)
   */
  async captureImportBackup(reason: ImportBackupReason): Promise<ImportBackupRef> {
    const currentState = await this._stateSnapshotService.getStateSnapshotAsync();
    return this._saveRecoveryPoint(currentState, reason, countAllTasks(currentState));
  }

  /**
   * Recovery point before a remote full-state op replaces this device's data
   * (local-recovery-points.md). Captures nothing and returns null only for a
   * pristine device (`hasRecoverableData`) — the typical first sync of a fresh
   * install — so an empty snapshot never rotates a real one out of the ring.
   */
  async captureRecoveryPointIfMeaningful(
    reason: ImportBackupReason,
  ): Promise<ImportBackupMeta | null> {
    const currentState = await this._stateSnapshotService.getStateSnapshotAsync();
    if (!hasRecoverableData(currentState)) {
      return null;
    }
    const taskCount = countAllTasks(currentState);
    const ref = await this._saveRecoveryPoint(currentState, reason, taskCount);
    return { ...ref, reason, taskCount };
  }

  /**
   * On storage quota the ring (up to three full snapshots) is the likeliest
   * culprit: keep one snapshot — the entry being restored if this runs
   * mid-restore, else the newest REMOTE_IMPORT / FORCE_DOWNLOAD one, else the
   * newest — and retry once, so a full device degrades
   * to a ring of two instead of never applying another full-state op. One
   * snapshot is always kept (#10003) — a failed capture must never leave the
   * device with no recovery point. Any other error propagates untouched.
   */
  private async _saveRecoveryPoint(
    state: unknown,
    reason: ImportBackupReason,
    taskCount: number,
  ): Promise<ImportBackupRef> {
    const meta = {
      reason,
      taskCount,
      ...(this._protectedBackupId ? { protectBackupId: this._protectedBackupId } : {}),
    };
    try {
      return await this._opLogStore.saveImportBackup(state, meta);
    } catch (e) {
      if ((e as Error | undefined)?.name !== 'QuotaExceededError') {
        throw e;
      }
      OpLog.warn(
        'BackupService: Recovery point hit storage quota; pruning ring and retrying',
      );
      await this._opLogStore.pruneImportBackups(1, meta.protectBackupId);
      return this._opLogStore.saveImportBackup(state, meta);
    }
  }

  /** Recovery ring metadata, newest first (see local-recovery-points.md). */
  listImportBackups(): Promise<ImportBackupMeta[]> {
    return this._opLogStore.listImportBackups();
  }

  /**
   * Restores a specific ring snapshot. Unlike the Undo path this captures the
   * current state first (as `LOCAL_IMPORT`), so a mistaken restore is itself
   * recoverable. Returns false when the snapshot has rotated out.
   */
  async restoreImportBackupById(backupId: string): Promise<boolean> {
    const backup = await this._opLogStore.loadImportBackupById(backupId);
    if (!backup) {
      return false;
    }
    // The pre-restore capture below rotates the ring, and the entry being
    // restored is the one that rotates out when it is the oldest non-guarded
    // one. The eviction is committed immediately, so a failure further into the
    // import (quota on the full-state write, IDB abort, app kill) would leave
    // the user unable to retry the only snapshot holding their data.
    this._protectedBackupId = backupId;
    try {
      await this.importCompleteBackup(
        backup.state as AppDataComplete,
        true, // isSkipLegacyWarnings
        true, // isSkipReload - loadAllData updates state live
        true, // isForceConflict
        false, // isSkipPreImportBackup
        undefined, // requiredImportBackupId
        true, // isOwnStateRestore
      );
    } finally {
      this._protectedBackupId = null;
    }
    return true;
  }

  /**
   * Restores the import backup snapshot saved by `captureImportBackup()` (or
   * before a backup import) — if one exists. Returns false when there is nothing
   * to restore. Used by the post-replace "Undo" affordance.
   *
   * The backup state is read before `importCompleteBackup` runs. This recovery
   * path skips the normal pre-import snapshot so the original remains durable
   * until the destructive import has fully succeeded.
   *
   * @param expectedBackup - When provided, only restore if the stored backup
   *   still carries this opaque backup ID. The slot is shared with the backup-
   *   import flow, so an intervening import (or a second "Use Server Data")
   *   would overwrite it; restoring that wrong snapshot is silent data loss.
   */
  async restoreImportBackup(expectedBackup?: ImportBackupRef): Promise<boolean> {
    const backup = await this._opLogStore.loadImportBackup();
    if (!backup) {
      return false;
    }
    if (expectedBackup && backup.backupId !== expectedBackup.backupId) {
      OpLog.warn(
        'BackupService: Import backup was superseded since capture; skipping restore to avoid restoring the wrong snapshot.',
      );
      return false;
    }
    await this.importCompleteBackup(
      backup.state as AppDataComplete,
      true, // isSkipLegacyWarnings
      true, // isSkipReload - loadAllData updates state live
      true, // isForceConflict
      true, // keep this exact recovery backup until the full restore succeeds
      backup.backupId,
      true, // isOwnStateRestore
    );
    // Retire the restored slot only if it still has the same opaque identity.
    // The import path or another tab may have created a newer safety backup
    // while the async restore ran; that newer backup must survive. (#8107)
    await this._opLogStore.clearImportBackup(backup.backupId);
    return true;
  }

  private async _replaceArchive(
    { archiveYoung, archiveOld }: AppDataComplete,
    isSkipPreImportBackup: boolean,
    requiredImportBackupId?: string,
  ): Promise<void> {
    if (!isSkipPreImportBackup) {
      try {
        const currentState = await this._stateSnapshotService.getStateSnapshotAsync();
        OpLog.normal('BackupService: Backing up current state before import...');
        await this._saveRecoveryPoint(
          currentState,
          'LOCAL_IMPORT',
          countAllTasks(currentState),
        );
      } catch (e) {
        // `message` is intentionally omitted: log history is user-exportable
        // (CLAUDE.md sync rule 9), and a future validator/IDB error type could
        // interpolate user content into its message. Log the error `name` only.
        OpLog.warn('BackupService: Failed to backup state before import:', {
          name: (e as Error | undefined)?.name,
        });
        throw new Error(
          'BackupService: Pre-import backup failed; aborting import to preserve local state.',
        );
      }
    }
    if (
      requiredImportBackupId !== undefined &&
      (await this._opLogStore.loadImportBackup())?.backupId !== requiredImportBackupId
    ) {
      throw new Error('BackupService: The recovery point was replaced; aborting import.');
    }
    await this._lockService.request(LOCK_NAMES.TASK_ARCHIVE, () =>
      this._archiveDb.saveArchivesAtomic(archiveYoung, archiveOld),
    );
  }
}
