import { inject, Injectable } from '@angular/core';
import type { SyncCredentialStorePort } from '@sp/sync-providers/credential-store';
import {
  SUPER_SYNC_DEFAULT_BASE_URL,
  type SuperSyncPrivateCfg,
} from '@sp/sync-providers/super-sync';
import { ClientIdService } from '../core/util/client-id.service';
import { DownloadOutcome, UploadOutcome } from '../op-log/core/types/sync-results.types';
import { OperationLogStoreService } from '../op-log/persistence/operation-log-store.service';
import { OperationSyncCapable } from '../op-log/sync-providers/provider.interface';
import { OperationLogSyncService } from '../op-log/sync/operation-log-sync.service';
import { SuperSyncStatusService } from '../op-log/sync/super-sync-status.service';
import { FieldSyncEngineService } from './field-sync-engine.service';
import { askServer, FieldSyncProvider, MAX_ROWS } from './field-sync-transport';

/**
 * Stands in for today's engine in the trial build. The sync button, the timers, the
 * WebSocket and all dialogs stay as they are; only what happens on "download" and
 * "upload" is different.
 */
@Injectable({ providedIn: 'root' })
export class FieldSyncOpLogSyncService extends OperationLogSyncService {
  private readonly _engine = inject(FieldSyncEngineService);
  private readonly _clientId = inject(ClientIdService);
  private readonly _status = inject(SuperSyncStatusService);
  private readonly _log = inject(OperationLogStoreService);

  override async hasSyncedOps(): Promise<boolean> {
    return this._engine.hasSynced;
  }

  override async isWhollyFreshClient(): Promise<boolean> {
    return false;
  }

  override async offerInterruptedRebuildRecovery(): Promise<void> {
    // Field sync never rebuilds anything step by step.
  }

  /** One request does both ways; without a password only the way down. */
  override async downloadRemoteOps(
    syncProvider: OperationSyncCapable,
  ): Promise<DownloadOutcome> {
    const { received } = await this._exchange(syncProvider);
    return received
      ? { kind: 'ops_processed', newOpsCount: received, localWinOpsCreated: 0 }
      : { kind: 'no_new_ops' };
  }

  override async uploadPendingOps(
    syncProvider: OperationSyncCapable,
  ): Promise<UploadOutcome> {
    const key = await syncProvider.getEncryptKey?.();
    // What was sent on the way down is not sent again: usually nothing is left.
    const { sent, received } =
      key && this._engine.hasUnsent
        ? await this._exchange(syncProvider)
        : { sent: this._sentBefore, received: 0 };
    this._sentBefore = 0;
    return {
      kind: 'completed',
      uploadedCount: sent,
      piggybackedOpsCount: received,
      localWinOpsCreated: 0,
      permanentRejectionCount: 0,
      hasMorePiggyback: false,
      rejectedOps: [],
      encryptionRequiredKeyMissing: !key && this._engine.hasUnsent,
    };
  }

  private _sentBefore = 0;

  /** The trial is for test accounts on a server of one's own. */
  private async _refuseProduction(provider: FieldSyncProvider): Promise<void> {
    const { privateCfg } = provider as unknown as {
      privateCfg: SyncCredentialStorePort<string, SuperSyncPrivateCfg>;
    };
    const url = (await privateCfg.load())?.baseUrl || SUPER_SYNC_DEFAULT_BASE_URL;
    if (/(^|\.)super-productivity\.com$/i.test(new URL(url).hostname))
      throw new Error('The field sync trial does not talk to the production server');
  }

  /**
   * Empties the account and fills it with this device's rows under another password. Who
   * still has the old one can add nothing to them: the account has a new life.
   */
  async replaceRemote(syncProvider: OperationSyncCapable, newKey: string): Promise<void> {
    await this._exchange(syncProvider, newKey);
  }

  private async _exchange(
    provider: FieldSyncProvider,
    replaceWith?: string,
  ): Promise<{ sent: number; received: number }> {
    const [key, clientId, noted] = await Promise.all([
      replaceWith ?? provider.getEncryptKey?.(),
      this._clientId.getOrGenerateClientId(),
      this._log.getUnsynced(),
    ]);
    let isReplaceAll = !!replaceWith;
    await this._refuseProduction(provider);
    let head = 0;
    const result = await this._engine.sync(
      (question) =>
        askServer(question, {
          provider,
          clientId,
          key,
          isReplaceAll,
          onAnswer: (time, askedAt, answeredAt, newest) => {
            isReplaceAll = false;
            head = newest;
            this._engine.setServerTime(time, askedAt, answeredAt);
          },
        }),
      { isPullOnly: !key, maxRows: MAX_ROWS, isReplacing: isReplaceAll },
    );
    // The operation log goes on as a diary. What the app reads in it is only whether
    // something is still waiting to be sent.
    if (key && noted.length) await this._log.markSynced(noted.map(({ seq }) => seq));
    this._sentBefore = result.sent;
    // The WebSocket compares it with what it announces.
    await provider.setLastServerSeq(head);
    this._status.updatePendingOpsStatus(this._engine.hasUnsent);
    if (key) this._status.markRemoteChecked();
    return result;
  }
}
