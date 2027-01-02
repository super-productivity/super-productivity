import { inject, Injectable, Injector } from '@angular/core';
import { OperationLogStoreService } from '../persistence/operation-log-store.service';
import { OpLog } from '../../core/log';
import { OperationSyncCapable } from '../sync-providers/provider.interface';
import { OperationLogUploadService } from './operation-log-upload.service';
import {
  DownloadOutcome,
  SuccessfulDownloadResult,
  UploadOutcome,
} from '../core/types/sync-results.types';
import { OperationLogDownloadService } from './operation-log-download.service';
import { IncompleteRemoteOperationsError } from '../core/errors/sync-errors';
import { SuperSyncStatusService } from './super-sync-status.service';
import {
  isKeptPrefixDecryptErrorSuperseded,
  toDownloadResultForRejection,
} from './download-outcome.util';
import { ServerMigrationService } from './server-migration.service';
import { OperationWriteFlushService } from './operation-write-flush.service';
import { RepairSyncContextService } from '../validation/repair-sync-context.service';
import { RemoteOpsProcessingService } from './remote-ops-processing.service';
import {
  DownloadResultForRejection,
  RejectedOpsHandlerService,
  RejectionHandlingResult,
} from './rejected-ops-handler.service';
import {
  SyncImportConflictData,
  SyncImportConflictResolution,
} from './dialog-sync-import-conflict/dialog-sync-import-conflict.component';
import {
  IncomingFullStateConflictGateResult,
  SyncImportConflictGateService,
} from './sync-import-conflict-gate.service';
import { OperationLogHydratorService } from '../persistence/operation-log-hydrator.service';
import { SyncProviderManager } from '../sync-providers/provider-manager.service';
import { SyncLocalStateService } from './sync-local-state.service';
import {
  ForceUploadResult,
  SyncImportConflictCoordinatorService,
} from './sync-import-conflict-coordinator.service';
import { Operation } from '../core/operation.types';
import { processDeferredActions } from './process-deferred-actions-flush.util';
import { RemoteStateRebuildService } from './remote-state-rebuild.service';
import {
  DownloadRemoteOpsOptions,
  DownloadResultProcessorService,
  GuardedRemoteOpsProcessingResult,
  ProcessRemoteOpsWithStartupCleanupOptions,
} from './download-result-processor.service';

/**
 * Orchestrates synchronization of the Operation Log with remote storage.
 *
 * ## Overview
 * This service is the main coordinator for syncing operations between clients.
 * It handles uploading local changes, downloading remote changes, detecting conflicts,
 * and ensuring data consistency across all clients.
 *
 * ## Sync Flow
 * ```
 * ┌─────────────────────────────────────────────────────────────────────────┐
 * │                           UPLOAD FLOW                                   │
 * ├─────────────────────────────────────────────────────────────────────────┤
 * │  1. Check if fresh client (block upload if no history)                 │
 * │  2. Upload pending ops via OperationLogUploadService                   │
 * │  3. Process piggybacked ops FIRST (triggers conflict detection)        │
 * │  4. Mark server-rejected ops as rejected                               │
 * └─────────────────────────────────────────────────────────────────────────┘
 *
 * ┌─────────────────────────────────────────────────────────────────────────┐
 * │                          DOWNLOAD FLOW                                  │
 * ├─────────────────────────────────────────────────────────────────────────┤
 * │  1. Download remote ops via OperationLogDownloadService                │
 * │  2. Fresh client? → Show confirmation dialog                           │
 * │  3. Process remote ops (_processRemoteOps)                             │
 * └─────────────────────────────────────────────────────────────────────────┘
 *
 * ┌─────────────────────────────────────────────────────────────────────────┐
 * │                     PROCESS REMOTE OPS FLOW                             │
 * ├─────────────────────────────────────────────────────────────────────────┤
 * │  1. Schema migration (receiver-side)                                   │
 * │  2. Filter ops invalidated by SYNC_IMPORT                              │
 * │  3. Full-state op? → Skip conflict detection, apply directly           │
 * │  4. Conflict detection via vector clocks                               │
 * │  5. Conflicts? → Auto-resolve with LWW, piggyback non-conflicting ops  │
 * │  6. No conflicts? → Apply ops directly                                 │
 * │  7. Validate state (Checkpoint D)                                      │
 * └─────────────────────────────────────────────────────────────────────────┘
 * ```
 *
 * ## Key Concepts
 *
 * ### Piggybacked Operations
 * When uploading, the server may return ops from other clients in the same response.
 * These are processed BEFORE marking rejected ops so conflict detection works properly.
 *
 * ### Non-Conflicting Ops Piggybacking
 * When conflicts are detected, non-conflicting ops are passed to ConflictResolutionService
 * to be applied together with resolved conflicts. This ensures dependency sorting works
 * (e.g., Task depends on Project from a resolved conflict).
 *
 * ### Fresh Client Safety
 * A client with no history must download before uploading to prevent overwriting
 * valid remote data with empty state. Fresh clients also see a confirmation dialog.
 *
 * ## Delegated Services
 * - **OperationLogUploadService**: Handles server communication for uploads
 * - **OperationLogDownloadService**: Handles server communication for downloads
 * - **ConflictResolutionService**: Presents conflicts to user and applies resolutions
 * - **VectorClockService**: Manages vector clock state and entity frontiers
 * - **OperationApplierService**: Applies operations to NgRx store
 * - **ValidateStateService**: Validates and repairs state after sync (Checkpoint D)
 */
@Injectable({
  providedIn: 'root',
})
export class OperationLogSyncService {
  private opLogStore = inject(OperationLogStoreService);
  private uploadService = inject(OperationLogUploadService);
  private downloadService = inject(OperationLogDownloadService);
  private superSyncStatusService = inject(SuperSyncStatusService);
  private serverMigrationService = inject(ServerMigrationService);
  private writeFlushService = inject(OperationWriteFlushService);
  private repairSyncContext = inject(RepairSyncContextService);

  // Extracted services
  private remoteOpsProcessingService = inject(RemoteOpsProcessingService);
  private rejectedOpsHandlerService = inject(RejectedOpsHandlerService);
  private syncImportConflictGateService = inject(SyncImportConflictGateService);
  private syncLocalStateService = inject(SyncLocalStateService);
  private syncImportConflictCoordinator = inject(SyncImportConflictCoordinatorService);
  private providerManager = inject(SyncProviderManager);
  private injector = inject(Injector);
  private remoteStateRebuild = inject(RemoteStateRebuildService);
  private downloadResultProcessor = inject(DownloadResultProcessorService);

  /**
   * Checks if this client is "wholly fresh" - meaning it has never synced before
   * and has no local operation history. A fresh client accepting remote data
   * should require user confirmation to prevent accidental data loss.
   *
   * @returns true if this is a fresh client with no history
   */
  async isWhollyFreshClient(): Promise<boolean> {
    return this.syncLocalStateService.isWhollyFreshClient();
  }

  /**
   * Whether this client has ever completed a sync, for the SYNC_IMPORT conflict gate's
   * never-synced guard. The orchestrator (SyncWrapperService) MUST read this BEFORE
   * download and thread it into both downloadRemoteOps() and uploadPendingOps(): a sync
   * persists downloaded ops with `syncedAt` and marks accepted uploads synced, so a read
   * taken mid-cycle would see the sync's own writes and disarm the guard.
   */
  async hasSyncedOps(): Promise<boolean> {
    return this.opLogStore.hasSyncedOps();
  }

  /**
   * Upload pending local operations to remote storage.
   * Any piggybacked operations received during upload are automatically processed.
   *
   * IMPORTANT: The order of operations is critical:
   * 1. Upload ops → server may reject some with CONFLICT_CONCURRENT
   * 2. Process piggybacked ops FIRST → triggers conflict detection with local pending ops
   * 3. THEN mark server-rejected ops as rejected (if not already resolved via conflict dialog)
   *
   * This order ensures users see conflict dialogs when the server rejects their changes,
   * rather than having their local changes silently discarded.
   *
   * SAFETY: A wholly fresh client (no snapshot, no operations) should NOT upload.
   * Fresh clients must first download and apply remote data before they can contribute.
   * This prevents scenarios where a fresh/empty client overwrites existing remote data.
   *
   * SERVER MIGRATION: When a client with history connects to an empty server for the
   * first time (server migration scenario), we create a SYNC_IMPORT with full state
   * before uploading regular ops. This ensures all data is transferred to the new server.
   */
  async uploadPendingOps(
    syncProvider: OperationSyncCapable,
    options?: {
      isNeverSynced?: boolean;
      /** Sync epoch captured at cycle start (#9074); fences local writes. */
      fenceEpoch?: number;
    },
  ): Promise<UploadOutcome> {
    // CRITICAL: Ensure all pending write operations have completed before uploading.
    // The effect that writes operations uses concatMap for sequential processing,
    // but if sync is triggered before all operations are written to IndexedDB,
    // we would upload an incomplete set. This flush waits for all queued writes.
    await this._flushLocalWritesIncludingDeferredActions();
    await this._assertNoIncompleteRemoteOperations();

    // Capture never-synced status before the upload runs. The orchestrator passes a
    // value captured even earlier (pre-download, since download persists synced ops);
    // fall back to a local read for standalone upload callers.
    const isNeverSyncedAtSyncStart =
      options?.isNeverSynced ?? !(await this.opLogStore.hasSyncedOps());

    // SAFETY: Block upload from wholly fresh clients
    // A fresh client has nothing meaningful to upload and uploading could overwrite
    // valid remote data with empty/default state.
    const isFresh = await this.isWhollyFreshClient();
    if (isFresh) {
      OpLog.warn(
        'OperationLogSyncService: Upload blocked - this is a fresh client with no history. ' +
          'Download remote data first before uploading.',
      );
      return { kind: 'blocked_fresh_client' };
    }

    // SERVER MIGRATION CHECK: Run inside upload serialization before pending ops
    // are captured. ServerMigrationService deduplicates the final append inside
    // the cross-tab operation-log barrier.
    const result = await this.uploadService.uploadPendingOps(syncProvider, {
      preUploadCallback: () =>
        this.serverMigrationService.checkAndHandleMigration(syncProvider),
      // Keep accepted operations pending until piggyback processing commits. This
      // preserves the conflict gate across cancellation and crash/retry boundaries.
      deferAcknowledgement: true,
      ...(options?.fenceEpoch !== undefined ? { fenceEpoch: options.fenceEpoch } : {}),
    });

    // STEP 1: Process piggybacked ops FIRST
    // This is critical: piggybacked ops may contain the "winning" remote versions
    // that caused our local ops to be rejected. By processing them first while our
    // local ops are still in the pending list, conflict detection will work properly
    // and the user will see a conflict dialog to choose which version to keep.
    //
    // STEP 2: Now handle server-rejected operations
    // At this point, conflicts have been detected and presented to the user.
    // We mark remaining rejected ops (those not already resolved via conflict dialog)
    // as rejected so they won't be re-uploaded.
    //
    // CRITICAL: Use try-finally to ensure rejected ops are ALWAYS handled,
    // even if processing throws. Otherwise rejected ops remain in pending
    // state and get re-uploaded infinitely.
    let localWinOpsCreated = 0;
    let rejectionResult: RejectionHandlingResult = {
      kind: 'completed',
      mergedOpsCreated: 0,
      permanentRejectionCount: 0,
    };

    if (result.piggybackedOps.length > 0) {
      // No further work this cycle: a dialog settled it, or the batch is retried.
      const settledOutcome: UploadOutcome = {
        kind: 'completed',
        uploadedCount: result.uploadedCount,
        piggybackedOpsCount: result.piggybackedOps.length,
        localWinOpsCreated: 0,
        permanentRejectionCount: 0,
        hasMorePiggyback: false,
        rejectedOps: [],
      };
      let startupOpIdsToDiscard: string[] = [];
      let startupCleanupFullStateOpId: string | undefined;
      // Check for piggybacked SYNC_IMPORT — mirrors the download path check (lines 552-604).
      // Without this, a SYNC_IMPORT from another client arriving as a piggybacked op
      // would silently replace local state via processRemoteOps().
      const piggybackedConflict =
        await this.syncImportConflictGateService.checkIncomingFullStateConflict(
          result.piggybackedOps,
          {
            isNeverSynced: isNeverSyncedAtSyncStart,
            flushPendingWrites: true,
            preCapturedPendingOps: result.selectedPendingOps ?? [],
          },
        );
      if (piggybackedConflict.fullStateOp) {
        const { fullStateOp, pendingOps, dialogData, deferredRepairOpId } =
          piggybackedConflict;

        // Existing synced store data is not a conflict here. Prompt only when
        // local pending user changes would be discarded; otherwise an old client
        // can accidentally force-upload stale state over the remote import.
        // (PASSWORD_CHANGED SYNC_IMPORTs without pending ops also fall through
        // to silent acceptance via this gate — the data is identical, only the
        // encryption changed.)
        if (dialogData) {
          OpLog.warn(
            `OperationLogSyncService: Piggybacked ${fullStateOp.opType} from client ${fullStateOp.clientId} ` +
              `with ${pendingOps.length} pending local ops. Showing conflict dialog.`,
          );

          const conflictResult = await this._handleSyncImportConflict(
            syncProvider,
            dialogData,
            'OperationLogSyncService (piggybacked full-state op)',
          );
          if (conflictResult === 'CANCEL') {
            return { kind: 'cancelled' };
          }
          // USE_LOCAL or USE_REMOTE was handled — report as completed with no further work.
          // Validation failure (if any during USE_REMOTE force-download) is on the
          // session-validation latch already; the wrapper reads it. (#7330)
          return settledOutcome;
        } else if (deferredRepairOpId) {
          OpLog.normal(
            `OperationLogSyncService: Deferring piggybacked REPAIR from client ` +
              `${fullStateOp.clientId}; ${pendingOps.length} pending local op(s) ` +
              `keep their place and this client repairs its own state instead.`,
          );
        } else {
          // Known limitation (#7985, upload→piggyback path): example-task ops accepted earlier in
          // THIS same upload round were already marked synced, so they have left
          // getUnsynced() and are absent from discardablePendingOpIds here — they remain on
          // the server. State stays correct because receivers drop them as CONCURRENT
          // against the import (SyncImportFilterService). Only reachable in the narrow window
          // where example tasks are created on a still-empty server and uploaded just as a
          // remote import arrives; afterInitialSyncDoneStrict$ shrinks it further.
          startupOpIdsToDiscard = piggybackedConflict.discardablePendingOpIds;
          startupCleanupFullStateOpId = fullStateOp.id;
          OpLog.normal(
            `OperationLogSyncService: Accepting piggybacked ${fullStateOp.opType} from client ` +
              `${fullStateOp.clientId} without conflict dialog; ` +
              `${pendingOps.length} pending op(s), no meaningful pending user changes.`,
          );
        }
      }

      const processResult = await this._processRemoteOpsWithStartupCleanup(
        result.piggybackedOps,
        startupCleanupFullStateOpId,
        startupOpIdsToDiscard,
        {
          repairBaseServerSeq: result.lastServerSeqToPersist,
          rebaseKeptTimeDeltas: syncProvider.providerMode === 'superSyncOps',
          conflictRecheck: {
            isNeverSynced: isNeverSyncedAtSyncStart,
            preCapturedPendingOps: result.selectedPendingOps ?? [],
          },
          fenceEpoch: options?.fenceEpoch,
          ...(piggybackedConflict.deferredRepairOpId
            ? { deferredRepairOpId: piggybackedConflict.deferredRepairOpId }
            : {}),
        },
      );
      localWinOpsCreated = processResult.localWinOpsCreated;
      // Validation failure (if any) is on the session-validation latch.

      if (processResult.preApplyFullStateConflict?.dialogData) {
        const { fullStateOp, pendingOps, dialogData } =
          processResult.preApplyFullStateConflict;
        OpLog.warn(
          `OperationLogSyncService: ${fullStateOp?.opType ?? 'Full-state op'} gained ` +
            `${pendingOps.length} pending local op(s) before piggyback apply. Showing conflict dialog.`,
        );
        const conflictResult = await this._handleSyncImportConflict(
          syncProvider,
          dialogData,
          'OperationLogSyncService (piggybacked full-state pre-apply recheck)',
        );
        if (conflictResult === 'CANCEL') {
          return { kind: 'cancelled' };
        }
        return settledOutcome;
      }

      if (processResult.preApplyRepairDeferred) {
        // Cursor stays behind the repair (the persist below is skipped), so the
        // batch comes back next cycle and the gate defers the repair up front.
        OpLog.normal(
          'OperationLogSyncService: Pending work appeared before the piggybacked REPAIR apply; ' +
            'retrying the batch next cycle.',
        );
        if (result.errorAfterUploadedBatches !== undefined) {
          throw result.errorAfterUploadedBatches;
        }
        return settledOutcome;
      }

      if (processResult.blockedByIncompatibleOp) {
        return { kind: 'blocked_incompatible' };
      }

      // #8304: Persist lastServerSeq ONLY now that the piggybacked ops have been applied
      // above. The upload service deferred this (see UploadResult.lastServerSeqToPersist)
      // so that a crash — or a cancelled/USE_REMOTE/USE_LOCAL SYNC_IMPORT dialog, all of
      // which return early ABOVE without reaching here — cannot advance the seq past ops
      // that were never stored. Mirrors the download path's invariant.
      // A version/migration block keeps the cursor behind the blocked op so it is
      // re-downloaded and retried after an app update instead of skipped forever.
      if (processResult.deferredRepairHealFailed) {
        // Heal-substitute for the deferred piggybacked REPAIR failed. Skip ONLY
        // the cursor persist — the repair snapshot is the one known fix, so it
        // must be re-downloadable next cycle. Everything below still runs;
        // above all the deferred acknowledgement MUST proceed, because the gate
        // defers the repair precisely while meaningful pending ops exist:
        // skipping markSynced would keep those (server-accepted) ops pending
        // forever, re-arming the deferral every cycle — a livelock with no
        // exit. With the ack drained, the next cycle's gate lets the repair
        // through and it heals the state the local attempt could not.
        OpLog.err(
          'OperationLogSyncService: Local heal after deferring a piggybacked REPAIR failed; ' +
            'keeping the cursor behind the repair for retry.',
        );
      } else if (result.lastServerSeqToPersist !== undefined) {
        await syncProvider.setLastServerSeq(result.lastServerSeqToPersist);
      }
    }

    const pendingAcknowledgementSeqs = result.pendingAcknowledgementSeqs ?? [];
    if (pendingAcknowledgementSeqs.length > 0) {
      // #9074: never acknowledge ops against a changed sync target.
      this.providerManager.assertSyncEpochUnchanged(
        options?.fenceEpoch,
        'deferred acknowledgement',
      );
      await this.opLogStore.markSynced(
        pendingAcknowledgementSeqs,
        result.pendingAcknowledgementOriginals,
      );
    }

    // STEP 2: resolve rejections and count merged ops needing upload.
    // Pass a download callback so the handler can trigger downloads for concurrent mods.
    //
    // NOTE: This must NOT run after a SYNC_IMPORT conflict dialog resolution (USE_LOCAL,
    // USE_REMOTE, CANCEL) — those paths return early above to avoid stale rejection handling.
    const downloadCallback = async (downloadOptions?: {
      forceFromSeq0?: boolean;
      isReDeliveryRetry?: boolean;
      ignoredLocalFullStateOpIds?: string[];
    }): Promise<DownloadResultForRejection> => {
      const outcome = await this.downloadRemoteOps(syncProvider, {
        ...downloadOptions,
        isNeverSynced: isNeverSyncedAtSyncStart,
        ...(options?.fenceEpoch !== undefined ? { fenceEpoch: options.fenceEpoch } : {}),
      });
      return toDownloadResultForRejection(outcome, await syncProvider.getLastServerSeq());
    };
    try {
      // #9074: the rejection handler appends merged/local-win ops and flips
      // rejection markers — old-epoch writes that would resurrect data around
      // a clean-slate replacement. It re-asserts before its in-place rebase.
      const assertFence = (context: string): void =>
        this.providerManager.assertSyncEpochUnchanged(options?.fenceEpoch, context);
      assertFence('rejected-ops handling');
      rejectionResult = await this.rejectedOpsHandlerService.handleRejectedOps(
        result.rejectedOps,
        downloadCallback,
        assertFence,
      );
      if (rejectionResult.kind === 'cancelled') {
        return { kind: 'cancelled' };
      }
      localWinOpsCreated += rejectionResult.mergedOpsCreated;
    } catch (rejectionError) {
      // FIX #6571: Propagate rejection handler errors instead of swallowing them.
      // Previously, errors here were logged but not rethrown, causing uploadPendingOps
      // to return kind='completed' with permanentRejectionCount=0, masking the failure.
      OpLog.err('OperationLogSyncService: Error handling rejected ops', rejectionError);
      throw rejectionError;
    }

    // Update pending ops status for UI indicator
    const pendingOps = await this.opLogStore.getUnsynced();
    this.superSyncStatusService.updatePendingOpsStatus(pendingOps.length > 0);

    // Detect (warn-only) an encryption-state mismatch in piggybacked ops — never auto-disable
    await this.warnOnEncryptionStateMismatch(
      syncProvider,
      result.piggybackHasOnlyUnencryptedData,
    );

    // #13077: everything the server took is committed; report the failed batch
    // now. A permanent rejection outranks it: it is only reported this once.
    if (
      result.errorAfterUploadedBatches !== undefined &&
      rejectionResult.permanentRejectionCount === 0
    ) {
      throw result.errorAfterUploadedBatches;
    }

    return {
      kind: 'completed',
      uploadedCount: result.uploadedCount,
      piggybackedOpsCount: result.piggybackedOps.length,
      localWinOpsCreated,
      permanentRejectionCount: rejectionResult.permanentRejectionCount,
      hasMorePiggyback: result.hasMorePiggyback ?? false,
      rejectedOps: result.rejectedOps,
      ...(result.encryptionRequiredKeyMissing
        ? { encryptionRequiredKeyMissing: true }
        : {}),
      ...(result.blockedByRejectedFullState ? { blockedByRejectedFullState: true } : {}),
      ...(result.fullStateUploadDeferred ? { fullStateUploadDeferred: true } : {}),
    };
  }

  /**
   * Download and process remote operations from storage.
   * For fresh clients (no local history), shows a confirmation dialog before accepting remote data
   * to prevent accidental data overwrites.
   *
   * When server migration is detected (gap on empty server), triggers a full state upload
   * to ensure all local data is transferred to the new server.
   *
   * @param syncProvider - The sync provider to download from
   * @param options.forceFromSeq0 - Force download from seq 0 to rebuild clock state
   * @returns Result indicating whether server migration was handled (requires follow-up upload)
   *          and how many local-win ops were created during LWW resolution
   */
  async downloadRemoteOps(
    syncProvider: OperationSyncCapable,
    options?: DownloadRemoteOpsOptions,
  ): Promise<DownloadOutcome> {
    // Crash-resume: a prior USE_REMOTE rebuild committed its baseline
    // replacement but crashed before the replay finished. The normal download
    // path excludes this client's own ops server-side, so resuming through it
    // would silently lose them — redo the raw rebuild instead.
    if (await this.opLogStore.isRawRebuildIncomplete()) {
      // #9074: the raw rebuild replaces local state wholesale — never from a
      // stale cycle. (Provider I/O below is fenced by the provider delegate;
      // these explicit asserts cover the LOCAL writes.)
      this.providerManager.assertSyncEpochUnchanged(
        options?.fenceEpoch,
        'raw-rebuild resume',
      );
      await this._resumeInterruptedRawRebuild(syncProvider, true);
      // State was replaced wholesale, exactly like a snapshot hydration.
      return { kind: 'snapshot_hydrated' };
    }

    await this._flushLocalWritesIncludingDeferredActions();
    // Another tab can commit the destructive replacement while this caller is
    // waiting for the operation-log flush barrier. Re-read the marker after the
    // barrier and resume the raw rebuild instead of entering the normal download
    // path with a partial baseline.
    if (await this.opLogStore.isRawRebuildIncomplete()) {
      this.providerManager.assertSyncEpochUnchanged(
        options?.fenceEpoch,
        'raw-rebuild resume (post-flush)',
      );
      await this._resumeInterruptedRawRebuild(syncProvider, false);
      return { kind: 'snapshot_hydrated' };
    }
    await this._assertNoIncompleteRemoteOperations();

    const result = await this.downloadService.downloadRemoteOps(syncProvider, options);

    // FIX #6571: Check download success before processing results.
    // Previously, success=false was ignored and treated as "no new ops",
    // causing sync to report IN_SYNC despite a failed download.
    if (!result.success) {
      throw new Error(
        'Download failed - partial or no data received. ' +
          `failedFileCount=${result.failedFileCount}`,
      );
    }
    const outcome = await this._processDownloadResult(syncProvider, result, options);
    // #9256: the kept prefix is applied and its cursor persisted; report the failed
    // page now, unless this cycle's outcome supersedes the decrypt error.
    if (
      result.decryptErrorAfterKeptPrefix &&
      !isKeptPrefixDecryptErrorSuperseded(outcome, {
        prefixCursor: result.latestServerSeq,
        persistedCursor: await syncProvider.getLastServerSeq(),
      })
    ) {
      throw result.decryptErrorAfterKeptPrefix;
    }
    return outcome;
  }

  private async _processDownloadResult(
    syncProvider: OperationSyncCapable,
    result: SuccessfulDownloadResult,
    options: DownloadRemoteOpsOptions | undefined,
  ): Promise<DownloadOutcome> {
    return this.downloadResultProcessor.processDownloadResult(
      syncProvider,
      result,
      options,
      {
        processRemoteOpsWithStartupCleanup: (
          remoteOps,
          fullStateOpId,
          startupOpIds,
          processOptions,
        ) =>
          this._processRemoteOpsWithStartupCleanup(
            remoteOps,
            fullStateOpId,
            startupOpIds,
            processOptions,
          ),
        handleSyncImportConflict: (provider, dialogData, logPrefix) =>
          this._handleSyncImportConflict(provider, dialogData, logPrefix),
        discardStartupOps: (opIds) => this._discardStartupOps(opIds),
        warnOnEncryptionStateMismatch: (provider, serverHasOnlyUnencryptedData) =>
          this.warnOnEncryptionStateMismatch(provider, serverHasOnlyUnencryptedData),
      },
    );
  }

  private async _processRemoteOpsWithStartupCleanup(
    remoteOps: Operation[],
    fullStateOpId: string | undefined,
    startupOpIds: string[],
    options?: ProcessRemoteOpsWithStartupCleanupOptions,
  ): Promise<GuardedRemoteOpsProcessingResult> {
    const startupOpIdsToDiscard = new Set(startupOpIds);
    let preApplyFullStateConflict: IncomingFullStateConflictGateResult | undefined;
    let preApplyRepairDeferred = false;
    let deferredRepairHealFailed = false;
    // Drop the deferred repair, then treat the rest of the batch as ordinary
    // remote ops. The snapshot is not lost work: this client already applies
    // every op the repair was built from, so only the correction itself is
    // skipped — and the post-apply validation below recomputes that locally.
    const opsToProcess = options?.deferredRepairOpId
      ? remoteOps.filter((op) => op.id !== options.deferredRepairOpId)
      : remoteOps;
    try {
      const conflictRecheck = options?.conflictRecheck;
      const beforeFullStateApply = conflictRecheck
        ? async (fullStateOps: Operation[]): Promise<boolean> => {
            const conflict =
              await this.syncImportConflictGateService.checkIncomingFullStateConflict(
                fullStateOps,
                { ...conflictRecheck, assumeRepairPrefixHeld: true },
              );
            for (const opId of conflict.discardablePendingOpIds) {
              startupOpIdsToDiscard.add(opId);
            }
            if (conflict.deferredRepairOpId) {
              // Too late to drop the repair from this batch — it is already
              // partitioned for a wholesale apply. Block the apply and leave
              // the cursor behind it; the next cycle's gate check runs before
              // partitioning and defers it properly (#9773).
              preApplyRepairDeferred = true;
              return false;
            }
            if (conflict.dialogData) {
              preApplyFullStateConflict = conflict;
              return false;
            }
            return true;
          }
        : undefined;
      const result = await this.repairSyncContext.runWithBaseServerSeq(
        options?.repairBaseServerSeq,
        async () => {
          const processed = await this.remoteOpsProcessingService.processRemoteOps(
            opsToProcess,
            {
              ...(options?.ignoredLocalFullStateOpIds?.length
                ? {
                    ignoredLocalFullStateOpIds: options.ignoredLocalFullStateOpIds,
                  }
                : {}),
              ...(beforeFullStateApply ? { beforeFullStateApply } : {}),
              ...(options?.rebaseKeptTimeDeltas ? { rebaseKeptTimeDeltas: true } : {}),
              ...(options?.fenceEpoch !== undefined
                ? { fenceEpoch: options.fenceEpoch }
                : {}),
            },
          );
          if (options?.deferredRepairOpId && !preApplyRepairDeferred) {
            // Heal even when the deferred repair was the only op. Keep its causal
            // server context so receivers preserve their concurrent work.
            deferredRepairHealFailed =
              !(await this.remoteOpsProcessingService.validateAfterSync());
          }
          return processed;
        },
      );
      if (
        result.fullStateApplyBlockedByLocalConflict &&
        !preApplyFullStateConflict?.dialogData &&
        !preApplyRepairDeferred
      ) {
        throw new Error(
          'Full-state apply was blocked without conflict data for resolution.',
        );
      }
      await this._discardStartupOpsIfFullStateCommitted(
        fullStateOpId,
        [...startupOpIdsToDiscard],
        result.committedFullStateOpIds,
      );
      return {
        ...result,
        ...(preApplyFullStateConflict ? { preApplyFullStateConflict } : {}),
        ...(preApplyRepairDeferred ? { preApplyRepairDeferred } : {}),
        ...(deferredRepairHealFailed ? { deferredRepairHealFailed } : {}),
      };
    } catch (error) {
      try {
        // The reducer/apply transaction can commit the full-state op before a
        // later validation or deferred-action drain throws. Query persistence
        // so obsolete startup ops cannot replay after an already-applied import.
        await this._discardStartupOpsIfFullStateCommitted(
          fullStateOpId,
          [...startupOpIdsToDiscard],
          [],
          true,
        );
      } catch (cleanupError) {
        // Preserve the primary processing error. A later retry can re-check and
        // clean up once persistence is available again.
        OpLog.err(
          'OperationLogSyncService: Failed to verify startup-op cleanup after remote processing error.',
          { name: (cleanupError as Error | undefined)?.name },
        );
      }
      throw error;
    }
  }

  private async _discardStartupOpsIfFullStateCommitted(
    fullStateOpId: string | undefined,
    startupOpIds: string[],
    committedFullStateOpIds: string[] = [],
    acceptReducerCommittedFailureStatus: boolean = false,
  ): Promise<void> {
    if (!fullStateOpId || startupOpIds.length === 0) {
      return;
    }

    const applicationStatus = (await this.opLogStore.getOpById(fullStateOpId))
      ?.applicationStatus;
    const isCommitted =
      committedFullStateOpIds.includes(fullStateOpId) ||
      applicationStatus === 'applied' ||
      (acceptReducerCommittedFailureStatus &&
        (applicationStatus === 'archive_pending' || applicationStatus === 'failed'));
    if (isCommitted) {
      await this._discardStartupOps(startupOpIds);
    }
  }

  /**
   * Rejects startup-only ops so they are NOT uploaded after an authoritative remote
   * state is accepted silently. They were already excluded from the conflict gate's
   * "meaningful work" check (see SyncImportConflictGateService); rejecting them keeps
   * the op-log consistent with the just-applied remote data.
   *
   * These ids always come from getUnsynced() (local pending ops, never remote ops),
   * so a remote startup marker can never reach this path.
   */
  private async _discardStartupOps(opIds: string[]): Promise<void> {
    if (opIds.length > 0) {
      await this.opLogStore.markRejected(opIds);
    }
  }

  /**
   * Shows the SYNC_IMPORT conflict dialog and executes the user's chosen action.
   *
   * This consolidates the repeated dialog + switch pattern used when a SYNC_IMPORT
   * conflicts with local data (piggybacked upload, incoming download, or local
   * import filtering remote ops).
   *
   * @param syncProvider - The sync provider to use for force upload/download
   * @param dialogData - Data passed to the conflict dialog
   * @param logPrefix - Prefix for log messages to identify the calling context
   * @returns The user's resolution choice after the action has been executed
   */
  private async _handleSyncImportConflict(
    syncProvider: OperationSyncCapable,
    dialogData: SyncImportConflictData,
    logPrefix: string,
  ): Promise<SyncImportConflictResolution> {
    return this.syncImportConflictCoordinator.handleSyncImportConflict(
      syncProvider,
      dialogData,
      logPrefix,
      {
        useLocal: () => this.forceUploadLocalState(syncProvider),
        useRemote: () => this.forceDownloadRemoteState(syncProvider),
      },
    );
  }

  /**
   * Force upload local state as a SYNC_IMPORT, replacing all remote data.
   * This is used when user explicitly chooses "USE_LOCAL" in conflict resolution.
   *
   * Unlike server migration, this does NOT check if server is empty - it always
   * creates a SYNC_IMPORT to override remote state with local state.
   *
   * @param syncProvider - The sync provider to upload to
   */
  async forceUploadLocalState(
    syncProvider: OperationSyncCapable,
  ): Promise<ForceUploadResult> {
    return this.syncImportConflictCoordinator.forceUploadLocalState(syncProvider);
  }

  /**
   * Force download all remote state, replacing local data (USE_REMOTE).
   * Kept here as the entry point; the rebuild lives in
   * {@link RemoteStateRebuildService.forceDownloadRemoteState}.
   */
  async forceDownloadRemoteState(
    syncProvider: OperationSyncCapable,
    options?: { isCrashResume?: boolean },
  ): Promise<void> {
    return this.remoteStateRebuild.forceDownloadRemoteState(syncProvider, options);
  }

  private async _flushLocalWritesIncludingDeferredActions(): Promise<void> {
    await this.writeFlushService.flushPendingWrites();
    await processDeferredActions(this.injector, false);
    // Deferred writes are awaited directly, but this second barrier also
    // catches ordinary actions dispatched while their drain was running.
    await this.writeFlushService.flushPendingWrites();
  }

  private async _assertNoIncompleteRemoteOperations(): Promise<void> {
    const state = await this._readIncompleteRemoteOperationsState();
    if (!state.isBlocked) {
      return;
    }

    // One in-session repair attempt when the ONLY blockers are quarantined
    // archive failures: their reducers already committed, and the archive-only
    // retry is idempotent (ARCHIVE_AFFECTING_ACTION_TYPES invariant). Without
    // this, a transient archive failure wedges sync until the next app start —
    // the error snack's "restart" advice — even though a retry would succeed
    // immediately. Never attempted while a raw rebuild is incomplete or
    // reducer-uncommitted `pending` rows exist (retrying those would be wrong).
    if (!state.isRawRebuildIncomplete && state.pendingCount === 0) {
      await this.injector.get(OperationLogHydratorService).retryFailedRemoteOps();
      const recheck = await this._readIncompleteRemoteOperationsState();
      if (!recheck.isBlocked) {
        OpLog.normal(
          'OperationLogSyncService: In-session archive retry cleared the incomplete-remote gate.',
        );
        return;
      }
    }

    throw new IncompleteRemoteOperationsError();
  }

  private async _readIncompleteRemoteOperationsState(): Promise<{
    isBlocked: boolean;
    isRawRebuildIncomplete: boolean;
    pendingCount: number;
    failedCount: number;
  }> {
    const [isRawRebuildIncomplete, pendingRemoteOps, failedRemoteOps] = await Promise.all(
      [
        this.opLogStore.isRawRebuildIncomplete(),
        this.opLogStore.getPendingRemoteOps(),
        this.opLogStore.getFailedRemoteOps(),
      ],
    );
    return {
      isBlocked:
        isRawRebuildIncomplete ||
        pendingRemoteOps.length > 0 ||
        failedRemoteOps.length > 0,
      isRawRebuildIncomplete,
      pendingCount: pendingRemoteOps.length,
      failedCount: failedRemoteOps.length,
    };
  }

  private async _resumeInterruptedRawRebuild(
    syncProvider: OperationSyncCapable,
    flushLocalWrites: boolean,
  ): Promise<void> {
    OpLog.warn(
      'OperationLogSyncService: Interrupted USE_REMOTE rebuild detected — redoing the raw rebuild.',
    );
    try {
      if (flushLocalWrites) {
        // Flush belongs inside the recovery boundary: if persistence is still
        // unhealthy, the pre-replace backup is the only safe rollback and its
        // Undo affordance must remain visible.
        await this._flushLocalWritesIncludingDeferredActions();
      }
      await this.forceDownloadRemoteState(syncProvider, { isCrashResume: true });
    } catch (error) {
      // The prior attempt already committed the destructive baseline (that is
      // why we are resuming), so the user's original data now lives only in
      // the pre-replace backup. If this resume cannot finish — empty/newer-
      // schema remote, or a persistent download failure — forceDownloadRemoteState
      // throws in its download/validate phase, before it can offer Undo, and
      // the backup would otherwise stay stranded with no restore affordance.
      await this.remoteStateRebuild.offerStrandedRebuildBackup();
      throw error;
    }
  }

  /** See {@link RemoteStateRebuildService.offerInterruptedRebuildRecovery}. */
  async offerInterruptedRebuildRecovery(): Promise<void> {
    return this.remoteStateRebuild.offerInterruptedRebuildRecovery();
  }

  /**
   * Detects an encryption-state mismatch: the server has only unencrypted data
   * while local config has encryption enabled. Detect-and-warn ONLY — it never
   * mutates config. The "server is unencrypted" signal is attacker-controllable
   * (GHSA-vrc7-775g-ggqc), so adopting a plaintext remote must be a deliberate
   * user action in Sync settings, never an automatic downgrade. The download
   * path additionally fails closed on the plaintext blob itself
   * (PlaintextWhenEncryptionExpectedError).
   *
   * @param syncProvider - The sync provider to check
   * @param serverHasOnlyUnencryptedData - Whether all downloaded/piggybacked ops were unencrypted
   */
  async warnOnEncryptionStateMismatch(
    syncProvider: OperationSyncCapable,
    serverHasOnlyUnencryptedData: boolean | undefined,
  ): Promise<void> {
    // No detection possible if we didn't download any ops
    if (!serverHasOnlyUnencryptedData) {
      return;
    }

    // Check if local config has encryption enabled
    const localEncryptKey = syncProvider.getEncryptKey
      ? await syncProvider.getEncryptKey()
      : undefined;

    // No mismatch if local config also has no encryption
    if (!localEncryptKey) {
      return;
    }

    // Mismatch detected: server has only unencrypted data but local has encryption enabled.
    //
    // GHSA-vrc7-775g-ggqc: NEVER auto-disable encryption to match a plaintext
    // server. The "server is unencrypted" signal is attacker-controllable — a
    // compromised remote or a MITM can strip encryption — so silently flipping
    // the user's encryption setting off to match it is a downgrade that would
    // leak subsequent uploads as plaintext. Encryption reflects the user's
    // explicit intent; adopting a plaintext remote must be a deliberate action
    // in Sync settings, never an automatic reaction. This was already the
    // behavior for SuperSync (mandatory encryption); it now applies to every
    // provider. The download path additionally fails closed on the plaintext
    // blob itself (PlaintextWhenEncryptionExpectedError).
    OpLog.warn(
      'OperationLogSyncService: Encryption state mismatch detected — server has ' +
        'only unencrypted data but local encryption is enabled. NOT auto-disabling; ' +
        'the user must change this in Sync settings if intended.',
    );
  }
}
