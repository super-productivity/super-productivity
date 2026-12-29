import { inject, Injectable, Injector, OnDestroy } from '@angular/core';
import { Subscription } from 'rxjs';
import { debounceTime, filter, scan } from 'rxjs/operators';
import { SuperSyncWebSocketService } from './super-sync-websocket.service';
import { FieldSyncService } from '../../field-sync/field-sync.service';
import { SyncProviderManager } from '../sync-providers/provider-manager.service';
import { WrappedProviderService } from '../sync-providers/wrapped-provider.service';
import { SyncCycleGuardService } from './sync-cycle-guard.service';
import { SyncWrapperService } from '../../imex/sync/sync-wrapper.service';
import { lazyInject } from '../../util/lazy-inject';
import { SyncLog } from '../../core/log';
import { AuthFailSPError, MissingCredentialsSPError } from '../sync-exports';
import {
  ClientUpdateRequiredSPError,
  SyncEpochChangedError,
} from '../core/errors/sync-errors';

const WS_DOWNLOAD_DEBOUNCE_MS = 500;
const WS_GATE_RETRY_MS = 250;
const WS_DOWNLOAD_RETRY_BASE_MS = 1_000;
const WS_DOWNLOAD_MAX_RETRIES = 3;

/**
 * Triggers operation downloads when WebSocket notifications arrive.
 *
 * Debounced notifications are coalesced into a one-item high-watermark queue.
 * A blocked or in-flight download leaves the newest server sequence pending,
 * so realtime catch-up resumes after the active sync/encryption cycle ends.
 * Reuses the existing OperationLogSyncService.downloadRemoteOps() code path.
 */
@Injectable({
  providedIn: 'root',
})
export class WsTriggeredDownloadService implements OnDestroy {
  private _wsService = inject(SuperSyncWebSocketService);
  private _fieldSync = inject(FieldSyncService);
  private _providerManager = inject(SyncProviderManager);
  private _wrappedProvider = inject(WrappedProviderService);
  private _syncCycleGuard = inject(SyncCycleGuardService);
  private _injector = inject(Injector);

  // Resolved lazily to break the DI cycle: SyncWrapperService injects this
  // service to start/stop the WS connection, so this service cannot
  // constructor-inject SyncWrapperService. By the time a WS notification can
  // arrive, the connection has been started from inside SyncWrapperService, so
  // the instance already exists.
  private _getSyncWrapper = lazyInject(this._injector, SyncWrapperService);

  private _subscription: Subscription | null = null;
  private _pendingLatestSeq: number | undefined;
  private _drainTimer: ReturnType<typeof setTimeout> | null = null;
  private _isDraining = false;
  private _downloadRetryCount = 0;

  /**
   * Whether an encryption operation (password change, enable/disable, force
   * upload) is running. Mirrors {@link ImmediateUploadService}, which gates the
   * other side channel on the same flag — a WS-triggered download must not
   * decrypt/apply remote ops while the key or full-state import is mid-flight.
   */
  private get _isEncryptionOperationInProgress(): boolean {
    return this._getSyncWrapper().isEncryptionOperationInProgress;
  }

  start(): void {
    if (this._subscription) {
      return;
    }

    this._subscription = this._wsService.newOpsNotification$
      .pipe(
        // Snapshot retries can announce an older sequence after a newer upload.
        // Preserve the maximum before debounceTime discards earlier messages.
        scan((latestSeq, notification) => Math.max(latestSeq, notification.latestSeq), 0),
        debounceTime(WS_DOWNLOAD_DEBOUNCE_MS),
        filter(() => !(globalThis as any).__SP_E2E_BLOCK_WS_DOWNLOAD),
      )
      .subscribe((latestSeq) => {
        this._pendingLatestSeq = Math.max(this._pendingLatestSeq ?? 0, latestSeq);
        this._scheduleDrain(0);
      });

    SyncLog.log('WsTriggeredDownloadService: Started listening for WS notifications');
  }

  stop(): void {
    this._subscription?.unsubscribe();
    this._subscription = null;
    this._pendingLatestSeq = undefined;
    this._downloadRetryCount = 0;
    if (this._drainTimer !== null) {
      clearTimeout(this._drainTimer);
      this._drainTimer = null;
    }
    SyncLog.log('WsTriggeredDownloadService: Stopped');
  }

  ngOnDestroy(): void {
    this.stop();
  }

  private _scheduleDrain(delayMs: number): void {
    if (
      !this._subscription ||
      this._drainTimer !== null ||
      this._isDraining ||
      this._pendingLatestSeq === undefined
    ) {
      return;
    }

    this._drainTimer = setTimeout(() => {
      this._drainTimer = null;
      void this._drainPending();
    }, delayMs);
  }

  private async _drainPending(): Promise<void> {
    if (!this._subscription || this._isDraining || this._pendingLatestSeq === undefined) {
      return;
    }

    if (this._providerManager.isSyncInProgress) {
      SyncLog.log('WsTriggeredDownloadService: Sync in progress, queueing WS download');
      this._scheduleDrain(WS_GATE_RETRY_MS);
      return;
    }

    if (this._isEncryptionOperationInProgress) {
      SyncLog.log(
        'WsTriggeredDownloadService: Encryption operation in progress, queueing WS download',
      );
      this._scheduleDrain(WS_GATE_RETRY_MS);
      return;
    }

    // #8309: claim the sync cycle. This check, the isSyncInProgress check, and
    // the encryption check above are all synchronous (no await between), so the
    // claim is atomic.
    // Skip if any cycle (main sync, force flow, or the immediate-upload side
    // channel) is active — its apply or its conflict dialog must not race this
    // download's gate decision / setLastServerSeq, and overlapping withSession()
    // calls would misattribute the validation latch.
    if (!this._syncCycleGuard.tryBegin()) {
      SyncLog.log(
        'WsTriggeredDownloadService: Another sync cycle is active, queueing WS download',
      );
      this._scheduleDrain(WS_GATE_RETRY_MS);
      return;
    }

    const latestSeq = this._pendingLatestSeq;
    this._pendingLatestSeq = undefined;
    this._isDraining = true;
    let retryDelayMs = 0;
    try {
      const shouldRetry = await this._downloadOpsInner(latestSeq);
      if (shouldRetry && this._subscription) {
        if (this._downloadRetryCount < WS_DOWNLOAD_MAX_RETRIES) {
          this._pendingLatestSeq = Math.max(this._pendingLatestSeq ?? 0, latestSeq);
          const retryMultiplier = 2 ** this._downloadRetryCount;
          retryDelayMs = WS_DOWNLOAD_RETRY_BASE_MS * retryMultiplier;
          this._downloadRetryCount++;
        } else {
          this._downloadRetryCount = 0;
          SyncLog.err(
            'WsTriggeredDownloadService: Download retry limit reached — reporting ERROR',
          );
          this._providerManager.setSyncStatus('ERROR');
        }
      } else {
        this._downloadRetryCount = 0;
      }
    } finally {
      this._syncCycleGuard.end();
      this._isDraining = false;
      this._scheduleDrain(retryDelayMs);
    }
  }

  private async _downloadOpsInner(latestSeq: number): Promise<boolean> {
    try {
      // #9074: the (provider, epoch) pair MUST be read in one synchronous
      // block — see the matching note in SyncWrapperService._syncBody.
      const rawProvider = this._providerManager.getActiveProvider();
      const fenceEpoch = this._providerManager.syncEpoch;
      if (!rawProvider) {
        SyncLog.log(
          'WsTriggeredDownloadService: No active provider, skipping WS download',
        );
        return false;
      }

      const syncCapableProvider = await this._wrappedProvider.getOperationSyncCapable(
        rawProvider,
        { fenceEpoch },
      );
      if (!syncCapableProvider) {
        SyncLog.log(
          'WsTriggeredDownloadService: Provider not operation-sync capable, skipping',
        );
        return false;
      }

      // The full sync may have to ask first which side to keep (#12709).
      if (await this._providerManager.isLocalDataFromOtherTarget(rawProvider)) {
        SyncLog.log(
          'WsTriggeredDownloadService: Sync target switch pending, leaving it to the full sync',
        );
        return false;
      }

      const localServerSeq = await syncCapableProvider.getLastServerSeq();
      if (localServerSeq >= latestSeq) {
        SyncLog.log(
          `WsTriggeredDownloadService: Local cursor ${localServerSeq} already covers WS notification ${latestSeq}`,
        );
        return false;
      }

      SyncLog.log(
        `WsTriggeredDownloadService: Downloading ops triggered by WS notification (latestSeq=${latestSeq})`,
      );

      await this._fieldSync.download(syncCapableProvider);
      return false;
    } catch (err) {
      if (err instanceof SyncEpochChangedError) {
        // #9074: a provider switch/encryption op landed mid-download; this
        // cycle is stale by design. No retry, no ERROR — the new epoch's own
        // sync covers catch-up.
        SyncLog.log(
          'WsTriggeredDownloadService: Sync epoch changed mid-download, abandoning stale cycle',
        );
        return false;
      }
      if (err instanceof AuthFailSPError || err instanceof MissingCredentialsSPError) {
        SyncLog.warn('WsTriggeredDownloadService: Auth failure during download', err);
        this.stop();
        return false;
      }
      if (err instanceof ClientUpdateRequiredSPError) {
        // The server refuses this app version until it is updated, so a retry
        // cannot succeed. The regular sync shows the update notice.
        SyncLog.warn('WsTriggeredDownloadService: Server requires an app update');
        this.stop();
        return false;
      }
      SyncLog.warn('WsTriggeredDownloadService: Download failed, queueing WS retry', err);
      return true;
    }
  }
}
