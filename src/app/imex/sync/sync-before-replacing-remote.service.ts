import { inject, Injectable } from '@angular/core';
import { SyncLog } from '../../core/log';
import { SyncStatus } from '../../op-log/sync-providers/provider.const';
import { OperationLogDownloadService } from '../../op-log/sync/operation-log-download.service';
import { SyncCycleGuardService } from '../../op-log/sync/sync-cycle-guard.service';
import { SyncWrapperService } from './sync-wrapper.service';
import { SYNC_WAIT_TIMEOUT_MS } from './sync.const';

const COMPLETED_SYNC_STATUSES: ReadonlySet<SyncStatus | 'HANDLED_ERROR'> = new Set([
  SyncStatus.InSync,
  SyncStatus.UpdateLocal,
  SyncStatus.UpdateLocalAll,
  SyncStatus.UpdateRemote,
  SyncStatus.UpdateRemoteAll,
]);

/**
 * Turning encryption on or off and changing its password replace everything on the
 * remote with this device's state. Without a sync right before, that drops whatever
 * other devices synced in the meantime (#12189), or the whole account, if this
 * device does not have its password.
 */
@Injectable({
  providedIn: 'root',
})
export class SyncBeforeReplacingRemoteService {
  private _syncWrapper = inject(SyncWrapperService);
  private _syncCycleGuard = inject(SyncCycleGuardService);
  private _downloadService = inject(OperationLogDownloadService);

  /**
   * Syncs, still under the old protection.
   *
   * shortcut: a peer upload between this sync and the replacement is still
   * overwritten. Closing that needs a conditional write of the remote.
   *
   * @throws if the sync did not complete. The remote must stay as it is then.
   */
  async syncOrThrow(): Promise<void> {
    // sync() gives up at once while another sync or an immediate upload runs.
    await this._syncCycleGuard.waitUntilFree(SYNC_WAIT_TIMEOUT_MS);
    const status = await this._syncWrapper.sync(true, {
      suppressEncryptionRequiredSnack: true,
    });
    // A very large backlog takes several syncs, and each of them reports success.
    const hasUnseenRemoteOps = this._downloadService.hasUnseenRemoteOps();
    if (!COMPLETED_SYNC_STATUSES.has(status) || hasUnseenRemoteOps) {
      SyncLog.warn('SyncBeforeReplacingRemoteService: Sync did not complete', {
        status,
        hasUnseenRemoteOps,
      });
      throw new Error(
        'Sync did not complete, so encryption was not changed. Please sync, then try again.',
      );
    }
  }
}
