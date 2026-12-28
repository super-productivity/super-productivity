import { inject, Injectable, OnDestroy } from '@angular/core';
import { Observable, Subject, Subscription, timer } from 'rxjs';
import { debounce, filter, switchMap, take, tap } from 'rxjs/operators';
import { isOnline } from '../../util/is-online';
import { SyncProviderManager } from '../sync-providers/provider-manager.service';
import { OperationLogSyncService } from './operation-log-sync.service';
import { isFileBasedProvider, isOperationSyncCapable } from './operation-sync.util';
import { OpLog } from '../../core/log';
import { DataInitStateService } from '../../core/data-init/data-init-state.service';
import { StorageQuotaNoticeService } from './storage-quota-notice.service';
import { SyncBusyService } from '../../imex/sync/sync-busy.service';
import { SyncSessionValidationService } from './sync-session-validation.service';
import { SyncCycleGuardService } from './sync-cycle-guard.service';
import {
  ForceUploadFailedError,
  ForceUploadPendingOpsError,
  IncompleteRemoteOperationsError,
  SyncEpochChangedError,
} from '../core/errors/sync-errors';
import { WrappedProviderService } from '../sync-providers/wrapped-provider.service';
import { SnackService } from '../../core/snack/snack.service';
import { T } from '../../t.const';
import { TaskTextsService } from '../encryption/task-texts.service';

const IMMEDIATE_UPLOAD_DEBOUNCE_MS = 2000;
/** An assistant reads what the server has, also when the app is closed right after a change. */
const DEBOUNCE_WITH_ASSISTANT_MS = 300;

/**
 * Uploads operations to sync providers immediately after they're persisted to IndexedDB.
 *
 * This service provides near-real-time sync by uploading operations as they happen,
 * rather than waiting for periodic sync triggers. Features:
 *
 * - 2000ms debounce to batch rapid operations
 * - Silent failure (normal sync will pick up pending ops)
 * - Handles piggybacked operations from server responses
 *
 * ## Provider Types
 * - **SuperSync**: Uses API-based sync directly - IMMEDIATE UPLOAD ENABLED
 * - **File-based (Dropbox, WebDAV, LocalFile)**: IMMEDIATE UPLOAD DISABLED
 *   (uses periodic sync instead to avoid excessive API calls)
 *
 * ## Checkmark (IN_SYNC) behavior
 *
 * The sync checkmark is ONLY shown when the server confirms there are no pending
 * remote operations (i.e., piggybackedOps is empty). This ensures the checkmark
 * accurately represents "fully in sync" state:
 *
 * - Upload succeeds + no piggybacked ops → Show checkmark (confirmed in sync)
 * - Upload succeeds + piggybacked ops exist → Process them, but NO checkmark
 *   (there may be more remote ops; let normal sync confirm full sync)
 *
 * Guards:
 * - Only uploads when online
 * - Only uploads for SuperSync (not file-based providers)
 * - Waits while other sync work is running (#12694)
 * - Skips for fresh clients (no history)
 */
@Injectable({
  providedIn: 'root',
})
export class ImmediateUploadService implements OnDestroy {
  private _providerManager = inject(SyncProviderManager);
  private _syncService = inject(OperationLogSyncService);
  private _dataInitStateService = inject(DataInitStateService);
  private _syncBusy = inject(SyncBusyService);
  private _sessionValidation = inject(SyncSessionValidationService);
  private _syncCycleGuard = inject(SyncCycleGuardService);
  private _snackService = inject(SnackService);
  private _taskTexts = inject(TaskTextsService);
  private _wrappedProvider = inject(WrappedProviderService);
  private _storageQuotaNotice = inject(StorageQuotaNoticeService);

  private _uploadTrigger$ = new Subject<void>();
  private _subscription: Subscription | null = null;
  private _isInitialized = false;
  private _pendingTriggerCount = 0;

  constructor() {
    // Initialize only after data is loaded to avoid race condition where
    // upload attempts happen before sync config is loaded from IndexedDB.
    // This prevents 404 errors to default baseUrl during app startup.
    this._dataInitStateService.isAllDataLoadedInitially$
      .pipe(filter(Boolean), take(1))
      .subscribe(() => {
        this.initialize();
      });
  }

  /**
   * Initializes the immediate upload pipeline.
   * Call once after app initialization.
   */
  initialize(): void {
    if (this._subscription) {
      return; // Already initialized
    }

    this._subscription = this._uploadTrigger$
      .pipe(
        debounce(() =>
          timer(
            this._taskTexts.salt()
              ? DEBOUNCE_WITH_ASSISTANT_MS
              : IMMEDIATE_UPLOAD_DEBOUNCE_MS,
          ),
        ),
        filter(() => this._canUpload()),
        // switchMap keeps a single waiter. It never cuts an upload short: a started
        // upload runs to its end, and until then the next trigger finds sync busy.
        switchMap(() =>
          this._syncBusy.isBusy ? this._retriggerWhenIdle() : this._performUpload(),
        ),
      )
      .subscribe();

    this._isInitialized = true;

    if (this._pendingTriggerCount > 0) {
      OpLog.verbose(
        `ImmediateUploadService: Replaying ${this._pendingTriggerCount} queued trigger(s)`,
      );
      this._uploadTrigger$.next();
      this._pendingTriggerCount = 0;
    }

    OpLog.verbose('ImmediateUploadService: Initialized');
  }

  /**
   * Trigger an immediate upload attempt.
   * Called by OperationLogEffects after persisting an operation.
   */
  trigger(): void {
    if (this._isInitialized) {
      this._uploadTrigger$.next();
    } else {
      this._pendingTriggerCount++;
    }
  }

  /**
   * Whatever is running may have read the pending ops before this trigger's op was
   * written, so the trigger must outlive it (#12694). It goes through the debounce
   * again instead of uploading at once: a sync that somebody is waiting to start
   * right after the current work (e.g. after setup) skips if the cycle is taken.
   *
   * Dropped if the sync target changed meanwhile: the new target's own first sync
   * decides what goes there. This compares syncEpoch, not configEpoch, because the
   * latter also moves for saves and token rotations that no sync has to follow.
   */
  private _retriggerWhenIdle(): Observable<boolean> {
    OpLog.verbose('ImmediateUploadService: Sync is busy, upload waits for it to end');
    const syncEpoch = this._providerManager.syncEpoch;
    return this._syncBusy.isBusy$.pipe(
      filter((isBusy) => !isBusy),
      take(1),
      filter(() => this._providerManager.syncEpoch === syncEpoch),
      tap(() => this._uploadTrigger$.next()),
    );
  }

  /**
   * Synchronous guard checks before attempting upload.
   * Immediate upload is ONLY for SuperSync - file-based providers use periodic sync.
   */
  private _canUpload(): boolean {
    // E2E tests set this flag to prevent background uploads that interfere
    // with controlled, sequential sync via syncAndWait()
    if ((globalThis as any).__SP_E2E_BLOCK_IMMEDIATE_UPLOAD) {
      return false;
    }

    // Must be online
    if (!isOnline()) {
      return false;
    }

    // Must have an active provider
    const provider = this._providerManager.getActiveProvider();
    if (!provider) {
      return false;
    }

    // IMPORTANT: Only enable immediate upload for SuperSync (API-based sync).
    // File-based providers (Dropbox, WebDAV, LocalFile) should use periodic sync
    // to avoid excessive API calls and rate limiting.
    if (isFileBasedProvider(provider)) {
      return false;
    }

    // Must support operation sync (SuperSync implements this directly)
    if (!isOperationSyncCapable(provider)) {
      return false;
    }

    return true;
  }

  /**
   * Performs the immediate upload with all async checks and error handling.
   *
   * Uses OperationLogSyncService.uploadPendingOps() which includes:
   * - Server migration detection and SYNC_IMPORT creation
   * - Processing of piggybacked ops from server
   * - Handling of rejected ops
   *
   * Note: This is only called for SuperSync (file-based providers are filtered in _canUpload)
   *
   * ## Session boundary (#7330)
   *
   * uploadPendingOps() processes piggybacked remote ops, which run
   * post-sync validation (`RemoteOpsProcessingService.validateAfterSync`).
   * On corruption, validation flips the SyncSessionValidationService latch.
   * Without an explicit `withSession()` wrapper here, the latch flip would
   * either fire outside any session (logged as a contract violation and
   * silently dropped by the next normal sync's reset) or — worse — go
   * unread while `_performUpload` claimed `IN_SYNC` based purely on
   * `result.uploadedCount`. That reproduces the exact #7330 surface on
   * the immediate-upload path.
   */
  private async _performUpload(): Promise<void> {
    // #8309: claim the sync cycle. A background upload must not mutate state /
    // flip the session-validation latch while another cycle (the main sync, a
    // force flow, or the WS-download side channel) or its conflict dialog is
    // open. The pipeline checked isBusy in the same synchronous step, so a
    // refusal is not expected here; the claim is what guarantees exclusion.
    if (!this._syncCycleGuard.tryBegin()) {
      OpLog.verbose(
        'ImmediateUploadService: Skipping immediate upload — another sync cycle is active',
      );
      return;
    }
    try {
      await this._performUploadInner();
    } finally {
      this._syncCycleGuard.end();
    }
  }

  private async _performUploadInner(): Promise<void> {
    // #9074: the (provider, epoch) pair MUST be read in one synchronous block
    // — see the matching note in SyncWrapperService._syncBody.
    const provider = this._providerManager.getActiveProvider();
    const fenceEpoch = this._providerManager.syncEpoch;
    if (!provider) {
      return;
    }

    // Check provider is ready (authenticated)
    if (!(await provider.isReady())) {
      OpLog.verbose('ImmediateUploadService: Provider not ready, skipping');
      return;
    }

    // After a switch, leave it to the full sync: the user may have to choose
    // which side to keep first (#12690). Checked here, not in _canUpload(), so
    // that an edit made during that sync still waits for its end (#12694).
    if (await this._providerManager.isSyncTargetSwitch(provider)) {
      return;
    }

    // Provider is already validated as OperationSyncCapable in _canUpload();
    // the wrapper adds the per-cycle epoch guard (#9074) so a provider
    // switch/encryption op mid-upload aborts before any remote/cursor write.
    const syncCapableProvider = await this._wrappedProvider.getOperationSyncCapable(
      provider,
      { fenceEpoch },
    );
    if (!syncCapableProvider) {
      return;
    }

    return this._sessionValidation.withSession(async () => {
      try {
        OpLog.verbose('ImmediateUploadService: Starting immediate upload...');

        // An assistant may have been cut off while this device was away. Then its tasks need
        // another salt, and only the log says so. Anything unusual is left to the full sync.
        if (this._taskTexts.salt()) {
          const news = await this._syncService.downloadRemoteOps(syncCapableProvider, {
            fenceEpoch,
          });
          if (news.kind !== 'no_new_ops' && news.kind !== 'ops_processed') return;
        }

        // Use sync service's uploadPendingOps which includes migration detection callback.
        // This ensures SYNC_IMPORT is created when switching to a new/empty server.
        const result = await this._syncService.uploadPendingOps(syncCapableProvider, {
          fenceEpoch,
        });
        if (result.kind === 'blocked_fresh_client') {
          OpLog.verbose('ImmediateUploadService: Upload blocked (fresh client)');
          return;
        }

        if (result.kind === 'cancelled') {
          OpLog.verbose(
            'ImmediateUploadService: Upload cancelled (piggybacked SYNC_IMPORT conflict)',
          );
          return;
        }

        if (result.kind === 'blocked_incompatible') {
          OpLog.warn(
            'ImmediateUploadService: Piggyback processing blocked by an incompatible operation',
          );
          this._providerManager.setSyncStatus('ERROR');
          return;
        }

        // result.kind === 'completed' from here

        // If LWW local-wins created new update ops from piggybacked ops,
        // do a follow-up upload to push them to the server immediately
        let finalResult = result;
        let totalUploadedCount = result.uploadedCount;
        let hasPermanentRejection = result.permanentRejectionCount > 0;
        let encryptionRequiredKeyMissing = result.encryptionRequiredKeyMissing === true;
        let blockedByRejectedFullState = result.blockedByRejectedFullState === true;
        if (result.localWinOpsCreated > 0) {
          OpLog.verbose(
            `ImmediateUploadService: LWW created ${result.localWinOpsCreated} local-win op(s), re-uploading`,
          );
          const followUpResult = await this._syncService.uploadPendingOps(
            syncCapableProvider,
            { fenceEpoch },
          );
          if (followUpResult.kind === 'blocked_incompatible') {
            OpLog.warn(
              'ImmediateUploadService: Local-win follow-up blocked by an incompatible operation',
            );
            this._providerManager.setSyncStatus('ERROR');
            return;
          }
          if (
            followUpResult.kind === 'cancelled' ||
            followUpResult.kind === 'blocked_fresh_client'
          ) {
            return;
          }
          finalResult = followUpResult;
          totalUploadedCount += followUpResult.uploadedCount;
          hasPermanentRejection ||= followUpResult.permanentRejectionCount > 0;
          encryptionRequiredKeyMissing ||=
            followUpResult.encryptionRequiredKeyMissing === true;
          blockedByRejectedFullState ||=
            followUpResult.blockedByRejectedFullState === true;
        }

        // Read the validation latch BEFORE any IN_SYNC / deferred-checkmark
        // decision. A failure during piggybacked-op processing (or the
        // re-upload above) is otherwise lost when the next normal sync
        // resets the latch on entry.
        if (this._sessionValidation.hasFailed()) {
          OpLog.err(
            'ImmediateUploadService: Post-sync validation failed during immediate upload — reporting ERROR',
          );
          this._providerManager.setSyncStatus('ERROR');
          return;
        }

        // Don't show checkmark when piggybacked ops exist - there may be more
        // remote ops pending. Let normal sync cycle confirm full sync state.
        if (hasPermanentRejection) {
          this._providerManager.setSyncStatus('ERROR');
          return;
        }

        if (blockedByRejectedFullState) {
          this._providerManager.setSyncStatus('ERROR');
          return;
        }

        if (encryptionRequiredKeyMissing) {
          this._providerManager.setSyncStatus('UNKNOWN_OR_CHANGED');
          return;
        }

        if (
          finalResult.piggybackedOpsCount > 0 ||
          finalResult.hasMorePiggyback ||
          finalResult.localWinOpsCreated > 0
        ) {
          OpLog.verbose(
            `ImmediateUploadService: Uploaded ${totalUploadedCount} ops, ` +
              `processed ${finalResult.piggybackedOpsCount} piggybacked (checkmark deferred)`,
          );
          return;
        }

        // Show checkmark ONLY when server confirms no pending remote ops
        // (empty piggybackedOps means we're confirmed in sync)
        if (totalUploadedCount > 0) {
          this._providerManager.setSyncStatus('IN_SYNC');
          OpLog.verbose(
            `ImmediateUploadService: Uploaded ${totalUploadedCount} ops, confirmed in sync`,
          );
        }
      } catch (e) {
        if (e instanceof SyncEpochChangedError) {
          // #9074: a provider switch/encryption op landed mid-upload; this
          // cycle is stale by design — silent skip, no ERROR status. The new
          // epoch's own sync picks up whatever is still pending.
          OpLog.verbose(
            'ImmediateUploadService: Sync epoch changed mid-upload, abandoning stale cycle',
          );
          return;
        }
        if (e instanceof ForceUploadPendingOpsError) {
          this._providerManager.setSyncStatus('UNKNOWN_OR_CHANGED');
          return;
        }

        if (e instanceof ForceUploadFailedError) {
          this._providerManager.setSyncStatus('ERROR');
          this._snackService.open({
            msg: T.F.SYNC.S.FORCE_UPLOAD_FAILED,
            type: 'ERROR',
          });
          return;
        }

        if (e instanceof IncompleteRemoteOperationsError) {
          this._providerManager.setSyncStatus('ERROR');
          if (!this._snackService.hasPendingPersistentAction()) {
            this._snackService.open({
              msg: T.F.SYNC.S.INCOMPLETE_REMOTE_OPERATIONS,
              type: 'ERROR',
              config: { duration: 0 },
            });
          }
          return;
        }

        // Check for storage quota exceeded - this requires user action
        const message = e instanceof Error ? e.message : 'Unknown error';
        this._storageQuotaNotice.handle(message);

        // Validation failure is structural state corruption, not a transient
        // network/throttle error — surface ERROR even though the upload
        // itself threw afterward.
        if (this._sessionValidation.hasFailed()) {
          this._providerManager.setSyncStatus('ERROR');
        }

        // Silent failure for other errors - normal sync will pick up pending ops
        OpLog.warn(
          'ImmediateUploadService: Immediate upload failed, will retry on normal sync',
          e,
        );
        // Don't emit ERROR state for non-validation failures - transient failures are expected
      }
    });
  }

  ngOnDestroy(): void {
    this._subscription?.unsubscribe();
    this._subscription = null;
  }
}
