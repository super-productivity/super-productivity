import { inject, Injectable } from '@angular/core';
import { OpLog } from '../../core/log';
import { OperationSyncCapable } from '../sync-providers/provider.interface';
import {
  SyncImportConflictData,
  SyncImportConflictResolution,
} from './dialog-sync-import-conflict/dialog-sync-import-conflict.component';
import { OperationLogUploadService } from './operation-log-upload.service';
import { ServerMigrationService } from './server-migration.service';
import { SyncImportConflictDialogService } from './sync-import-conflict-dialog.service';
import {
  EncryptNoPasswordError,
  ForceUploadFailedError,
  ForceUploadPendingOpsError,
} from '../core/errors/sync-errors';
import { OperationLogStoreService } from '../persistence/operation-log-store.service';
import { SyncLocalStateService } from './sync-local-state.service';
import { OperationLogDownloadService } from './operation-log-download.service';

type SyncImportConflictActions = {
  useLocal: () => Promise<ForceUploadResult>;
  useRemote: () => Promise<void>;
};

export interface ForceUploadResult {
  readonly hasUnresolvedOps: boolean;
}

@Injectable({
  providedIn: 'root',
})
export class SyncImportConflictCoordinatorService {
  private syncImportConflictDialogService = inject(SyncImportConflictDialogService);
  private serverMigrationService = inject(ServerMigrationService);
  private uploadService = inject(OperationLogUploadService);
  private opLogStore = inject(OperationLogStoreService);
  private syncLocalStateService = inject(SyncLocalStateService);
  private downloadService = inject(OperationLogDownloadService);

  async handleSyncImportConflict(
    syncProvider: OperationSyncCapable,
    dialogData: SyncImportConflictData,
    logPrefix: string,
    actions: SyncImportConflictActions,
  ): Promise<SyncImportConflictResolution> {
    // Synced before, but holds no position in this SuperSync account: its synced
    // data came from elsewhere, so the account may have none of it (#12900).
    const isNewToAccount =
      dialogData.scenario === 'INCOMING_IMPORT' &&
      !dialogData.isNeverSynced &&
      syncProvider.providerMode === 'superSyncOps' &&
      (await syncProvider.getLastServerSeq()) === 0;
    const resolution = await this.syncImportConflictDialogService.showConflictDialog(
      isNewToAccount ? { ...dialogData, isNewToAccount } : dialogData,
    );

    switch (resolution) {
      case 'USE_LOCAL':
        // #9256: the force upload deletes remote ops this device could not
        // decrypt (a kept prefix can raise this dialog); declining is CANCEL.
        if (!this.syncLocalStateService.confirmOverwriteOfUndecryptableRemoteOps()) {
          OpLog.normal(`${logPrefix}: USE_LOCAL declined over undecryptable remote ops.`);
          return 'CANCEL';
        }
        OpLog.normal(`${logPrefix}: User chose USE_LOCAL. Force uploading local state.`);
        if ((await actions.useLocal()).hasUnresolvedOps) {
          throw new ForceUploadPendingOpsError(
            'Force upload succeeded with operations still pending.',
          );
        }
        return 'USE_LOCAL';
      case 'USE_REMOTE':
        OpLog.normal(
          `${logPrefix}: User chose USE_REMOTE. Force downloading remote state.`,
        );
        await actions.useRemote();
        return 'USE_REMOTE';
      case 'CANCEL':
      default:
        OpLog.normal(`${logPrefix}: User cancelled SYNC_IMPORT conflict resolution.`);
        return 'CANCEL';
    }
  }

  async forceUploadLocalState(
    syncProvider: OperationSyncCapable,
  ): Promise<ForceUploadResult> {
    OpLog.warn(
      'SyncImportConflictCoordinatorService: Force uploading local state - creating SYNC_IMPORT to override remote.',
    );

    const migrationOutcome = await this.serverMigrationService.handleServerMigration(
      syncProvider,
      {
        skipServerEmptyCheck: true,
        syncImportReason: 'FORCE_UPLOAD',
      },
    );

    // FORCE_UPLOAD never reuses a pending SERVER_MIGRATION import, so anything
    // but `created` means no SYNC_IMPORT exists to force-upload.
    if (migrationOutcome.kind !== 'created') {
      throw new ForceUploadFailedError(
        'Force upload failed because no SYNC_IMPORT was created.',
      );
    }
    const forceUploadOpId = migrationOutcome.opId;

    const uploadResult = await this.uploadService.uploadPendingOps(syncProvider, {
      skipPiggybackProcessing: true,
      isCleanSlate: true,
    });

    if (uploadResult.encryptionRequiredKeyMissing) {
      throw new EncryptNoPasswordError(
        'Force upload requires an encryption key, but none is configured.',
      );
    }

    const forceUploadEntry = await this.opLogStore.getOpById(forceUploadOpId);
    if (!forceUploadEntry?.syncedAt) {
      throw new ForceUploadFailedError(
        'Force upload failed because the SYNC_IMPORT was not accepted.',
      );
    }

    // The clean slate deleted the server ops this device could not decrypt.
    this.downloadService.clearUndecryptableRemoteOps();
    OpLog.normal('SyncImportConflictCoordinatorService: Force upload complete.');
    return { hasUnresolvedOps: uploadResult.rejectedCount > 0 };
  }
}
