import { inject, Injectable } from '@angular/core';
import { clearSessionKeyCache } from '@sp/sync-core';
import type { SuperSyncPrivateCfg } from '@sp/sync-providers/super-sync';
import { EncryptionPasswordChangeService } from '../imex/sync/encryption-password-change.service';
import {
  SnapshotUploadResult,
  SnapshotUploadService,
} from '../imex/sync/snapshot-upload.service';
import { SyncBeforeReplacingRemoteService } from '../imex/sync/sync-before-replacing-remote.service';
import { SyncWrapperService } from '../imex/sync/sync-wrapper.service';
import { SyncProviderManager } from '../op-log/sync-providers/provider-manager.service';
import { SyncProviderId } from '../op-log/sync-providers/provider.const';
import { FieldSyncDownloadService } from '../field-sync/field-sync-download.service';
import { SomethingNewError } from './simple-log';
import { SimpleOpLogSyncService } from './simple-op-log-sync.service';

/** The first password of an account, from the setup or an imported backup. */
@Injectable({ providedIn: 'root' })
export class SimpleSnapshotUploadService extends SnapshotUploadService {
  private readonly _manager = inject(SyncProviderManager);
  private readonly _sync = inject(SimpleOpLogSyncService);

  override async deleteAndReuploadWithNewEncryption({
    encryptKey,
    isEncryptionEnabled,
  }: {
    encryptKey: string | undefined;
    isEncryptionEnabled: boolean;
    logPrefix: string;
  }): Promise<SnapshotUploadResult & { existingCfg: SuperSyncPrivateCfg | null }> {
    if (!isEncryptionEnabled || !encryptKey)
      throw new Error('The simpler log sends nothing without encryption');
    const provider = this.getValidatedSuperSyncProvider();
    const existingCfg = (await provider.privateCfg.load()) as SuperSyncPrivateCfg | null;
    // First the server, then the note here: if the app is closed in between, it asks for
    // the password. The other way round it would take its own rows for somebody else's.
    await this._sync.replaceRemote(provider, encryptKey, 'PASSWORD_CHANGED');
    await this._manager.setProviderConfig(SyncProviderId.SuperSync, {
      ...existingCfg,
      encryptKey,
      isEncryptionEnabled: true,
    } as SuperSyncPrivateCfg);
    return { accepted: true, existingCfg };
  }
}

/** Another password: everything is encrypted again and replaces what is on the server. */
@Injectable({ providedIn: 'root' })
export class SimplePasswordChangeService extends EncryptionPasswordChangeService {
  private readonly _snapshot = inject(SimpleSnapshotUploadService);
  private readonly _download = inject(FieldSyncDownloadService);
  private readonly _wrapper = inject(SyncWrapperService);
  private readonly _syncBefore = inject(SyncBeforeReplacingRemoteService);

  override async changePassword(
    newPassword: string,
    options?: { allowUnsyncedOps?: boolean; skipSync?: boolean },
  ): Promise<void> {
    for (let i = 0; ; i++)
      try {
        return await this._change(newPassword, options?.skipSync);
      } catch (e) {
        // Another device sent something meanwhile: it is fetched, and then once more.
        if (!(e instanceof SomethingNewError) || i === 3) throw e;
      }
  }

  private async _change(newPassword: string, isSkippingSync?: boolean): Promise<void> {
    // A device without the right password can only start over, and was asked about that.
    if (!isSkippingSync && !this._download.getUndecryptableRemoteOps())
      await this._syncBefore.syncOrThrow();
    await this._wrapper.runWithSyncBlocked(async () => {
      await this._snapshot.deleteAndReuploadWithNewEncryption({
        encryptKey: newPassword,
        isEncryptionEnabled: true,
        logPrefix: 'SimpleSync',
      });
      clearSessionKeyCache();
    });
  }
}
