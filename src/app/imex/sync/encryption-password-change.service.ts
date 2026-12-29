import { inject, Injectable } from '@angular/core';
import { clearSessionKeyCache } from '@sp/sync-core';
import { FieldSyncEngineService } from '../../field-sync/field-sync-engine.service';
import { SnapshotUploadService } from './snapshot-upload.service';
import { SyncBeforeReplacingRemoteService } from './sync-before-replacing-remote.service';
import { SyncWrapperService } from './sync-wrapper.service';

/** Another password: everything is encrypted again and replaces what is on the server. */
@Injectable({ providedIn: 'root' })
export class EncryptionPasswordChangeService {
  private readonly _snapshot = inject(SnapshotUploadService);
  private readonly _engine = inject(FieldSyncEngineService);
  private readonly _wrapper = inject(SyncWrapperService);
  private readonly _syncBefore = inject(SyncBeforeReplacingRemoteService);

  async changePassword(
    newPassword: string,
    options?: { skipSync?: boolean },
  ): Promise<void> {
    // A device without the right password can only start over, and was asked about that.
    if (!options?.skipSync && !this._engine.unreadableCount)
      await this._syncBefore.syncOrThrow();
    await this._wrapper.runWithSyncBlocked(async () => {
      await this._snapshot.replaceWithNewPassword(newPassword);
      clearSessionKeyCache();
    });
  }
}
