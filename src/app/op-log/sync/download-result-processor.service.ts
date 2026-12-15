import { inject, Injectable, Injector } from '@angular/core';
import { Store } from '@ngrx/store';
import { planSnapshotHydration } from '@sp/sync-core';
import {
  VectorClock,
  compareVectorClocks,
  isVectorClockEmpty,
} from '../../core/util/vector-clock';
import { OperationLogStoreService } from '../persistence/operation-log-store.service';
import { OpLog } from '../../core/log';
import { OperationSyncCapable } from '../sync-providers/provider.interface';
import {
  DownloadOutcome,
  SuccessfulDownloadResult,
} from '../core/types/sync-results.types';
import { SnackService } from '../../core/snack/snack.service';
import { T } from '../../t.const';
import { LocalDataConflictError } from '../core/errors/sync-errors';
import { SuperSyncStatusService } from './super-sync-status.service';
import { ServerMigrationService } from './server-migration.service';
import { OperationWriteFlushService } from './operation-write-flush.service';
import { RemoteOpsProcessingService } from './remote-ops-processing.service';
import { VectorClockService } from './vector-clock.service';
import { SyncHydrationService } from '../persistence/sync-hydration.service';
import {
  SyncImportConflictData,
  SyncImportConflictResolution,
} from './dialog-sync-import-conflict/dialog-sync-import-conflict.component';
import {
  IncomingFullStateConflictGateResult,
  SyncImportConflictGateService,
} from './sync-import-conflict-gate.service';
import { SyncProviderManager } from '../sync-providers/provider-manager.service';
import { SyncLocalStateService } from './sync-local-state.service';
import { isExampleTaskCreateOp } from '../validation/is-example-task-op.util';
import { isFullStateOpType, Operation, OperationLogEntry } from '../core/operation.types';
import {
  canKeepPendingOnSnapshot,
  reapplyKeptPendingOps,
} from './keep-pending-on-snapshot.util';
import { OperationApplierService } from '../apply/operation-applier.service';
import { processDeferredActions } from './process-deferred-actions-flush.util';
import { HydrationStateService } from '../apply/hydration-state.service';
import { TabSeqFrontierService } from '../persistence/tab-seq-frontier.service';
import { partitionSnapshotOps } from './partition-snapshot-ops.util';
import { getDeferredActions } from '../capture/operation-capture.meta-reducer';

export type RemoteOpsProcessingResult = Awaited<
  ReturnType<RemoteOpsProcessingService['processRemoteOps']>
>;

export type GuardedRemoteOpsProcessingResult = RemoteOpsProcessingResult & {
  preApplyFullStateConflict?: IncomingFullStateConflictGateResult;
  /**
   * Pending work appeared between the gate check and the apply, and the
   * incoming full-state op was a causal REPAIR. Nothing was applied; the
   * caller must leave the cursor behind the batch and retry (#9773).
   */
  preApplyRepairDeferred?: boolean;
  /**
   * A causal REPAIR was deferred but the substitute local heal FAILED —
   * this client's state is still invalid and the skipped snapshot is the
   * one known fix. The caller must skip ONLY the cursor persist (so the
   * next cycle re-downloads the repair) while letting the rest of the
   * cycle — in particular the deferred upload acknowledgement — proceed:
   * once the pending ops are acknowledged the gate stops deferring the
   * repair and applies it. Early-returning instead would keep the pending
   * set non-empty and re-arm the deferral forever (#9777 follow-up).
   */
  deferredRepairHealFailed?: boolean;
};

export interface DownloadRemoteOpsOptions {
  forceFromSeq0?: boolean;
  isReDeliveryRetry?: boolean;
  isNeverSynced?: boolean;
  ignoredLocalFullStateOpIds?: string[];
  /** Sync epoch captured at cycle start (#9074); fences local writes. */
  fenceEpoch?: number;
  /** Top-level cycle downloads only (#9256); see `isDecryptedPrefixKeepable`. */
  keepDecryptedPrefix?: boolean;
}

export interface ProcessRemoteOpsWithStartupCleanupOptions {
  repairBaseServerSeq?: number;
  rebaseKeptTimeDeltas?: boolean;
  ignoredLocalFullStateOpIds?: readonly string[];
  conflictRecheck?: {
    isNeverSynced?: boolean;
    preCapturedPendingOps?: OperationLogEntry[];
  };
  /** Sync epoch captured at cycle start (#9074); fences the apply. */
  fenceEpoch?: number;
  /** Causal REPAIR the gate deferred; dropped from this batch (#9773). */
  deferredRepairOpId?: string;
}

export interface DownloadResultProcessingCallbacks {
  processRemoteOpsWithStartupCleanup: (
    remoteOps: Operation[],
    fullStateOpId: string | undefined,
    startupOpIds: string[],
    options?: ProcessRemoteOpsWithStartupCleanupOptions,
  ) => Promise<GuardedRemoteOpsProcessingResult>;
  handleSyncImportConflict: (
    syncProvider: OperationSyncCapable,
    dialogData: SyncImportConflictData,
    logPrefix: string,
  ) => Promise<SyncImportConflictResolution>;
  discardStartupOps: (opIds: string[]) => Promise<void>;
  warnOnEncryptionStateMismatch: (
    syncProvider: OperationSyncCapable,
    serverHasOnlyUnencryptedData: boolean | undefined,
  ) => Promise<void>;
}

/**
 * Processes a downloaded sync result: server migration seeding, file-based
 * full-state snapshot hydration (including conflict classification and
 * exclusive deferred-action replay), fresh-client confirmation, incoming
 * full-state conflict gating, and post-download cursor/status updates.
 *
 * Extracted from {@link OperationLogSyncService} as a pure-move collaborator;
 * `OperationLogSyncService` remains the public entry point.
 */
@Injectable({
  providedIn: 'root',
})
export class DownloadResultProcessorService {
  private store = inject(Store);
  private opLogStore = inject(OperationLogStoreService);
  private snackService = inject(SnackService);
  private superSyncStatusService = inject(SuperSyncStatusService);
  private serverMigrationService = inject(ServerMigrationService);
  private writeFlushService = inject(OperationWriteFlushService);
  private tabSeqFrontier = inject(TabSeqFrontierService);
  private remoteOpsProcessingService = inject(RemoteOpsProcessingService);
  private vectorClockService = inject(VectorClockService);
  private syncHydrationService = inject(SyncHydrationService);
  private syncImportConflictGateService = inject(SyncImportConflictGateService);
  private syncLocalStateService = inject(SyncLocalStateService);
  private providerManager = inject(SyncProviderManager);
  private operationApplier = inject(OperationApplierService);
  private hydrationState = inject(HydrationStateService);
  private injector = inject(Injector);

  async processDownloadResult(
    syncProvider: OperationSyncCapable,
    result: SuccessfulDownloadResult,
    options: DownloadRemoteOpsOptions | undefined,
    callbacks: DownloadResultProcessingCallbacks,
  ): Promise<DownloadOutcome> {
    // Server migration detected: gap on empty server
    // Create a SYNC_IMPORT operation with full local state to seed the new server
    if (result.needsFullStateUpload) {
      // #9074: appends a SYNC_IMPORT locally — old-epoch state must not seed
      // the new epoch's server.
      this.providerManager.assertSyncEpochUnchanged(
        options?.fenceEpoch,
        'server migration',
      );
      const outcome =
        await this.serverMigrationService.handleServerMigration(syncProvider);
      // #9932: blocking this cycle's upload is right only when this client HAS
      // state that failed to ship AND the server still holds no base state for
      // the ordinary ops that would follow (see `server_migration_skipped` in
      // DownloadOutcome). Only these two reasons are that case.
      //
      // `server_not_empty` is NOT: the fresh check found that someone seeded the
      // server meanwhile, so a base state exists and the ordinary path applies —
      // blocking there strands a cycle for nothing, and the client reports
      // not-in-sync with its ops still pending. `empty_state` has nothing to
      // ship at all. Both fall through to the ordinary upload, as before #9932.
      const seedingFailed =
        outcome.kind === 'skipped' &&
        (outcome.reason === 'validation_failed' || outcome.reason === 'no_client_id');
      if (seedingFailed) {
        OpLog.warn(
          `OperationLogSyncService: Server-reset seeding created no SYNC_IMPORT (${outcome.reason}).`,
        );
        return { kind: 'server_migration_skipped' };
      }
      // Persist lastServerSeq=0 for the migration case (server was reset)
      if (result.latestServerSeq !== undefined) {
        await syncProvider.setLastServerSeq(result.latestServerSeq);
      }
      if (outcome.kind === 'skipped') {
        OpLog.normal(
          `OperationLogSyncService: Server was reset but nothing was seeded (${outcome.reason}); continuing with the ordinary upload.`,
        );
        return { kind: 'no_new_ops' };
      }
      return { kind: 'server_migration_handled' };
    }

    // FILE-BASED SYNC: Handle full state snapshot from fresh download
    // When downloading from seq 0 on file-based providers (Dropbox, WebDAV, LocalFile),
    // we receive the complete application state in snapshotState. This must be hydrated
    // directly instead of processing incremental ops (which are already reflected in the state).
    if (result.providerMode === 'fileSnapshotOps' && result.snapshotState) {
      // Issue #7339: a file-based snapshot whose vector clock is dominated by the
      // local clock contains nothing the local client doesn't already have. Hydrating
      // would discard local-only ops and a conflict dialog has nothing to resolve.
      // Without this short-circuit, FileBasedSyncAdapter's snapshot-replacement gap
      // detection re-fires every sync for clients that haven't uploaded their own
      // snapshot, trapping them in a perpetual conflict-dialog loop.
      //
      // Both clocks must be non-empty for the comparison to be meaningful: an empty
      // remote clock would compare EQUAL to a fresh local client and incorrectly skip
      // hydrating a snapshot that may carry real state from a legacy file.
      let hydrationPlan = planSnapshotHydration({
        snapshotVectorClock: result.snapshotVectorClock,
      });
      if (hydrationPlan.reason === 'missing-local-clock') {
        const localClock = await this.opLogStore.getVectorClock();
        hydrationPlan = planSnapshotHydration({
          localVectorClock: localClock,
          snapshotVectorClock: result.snapshotVectorClock,
        });
      }
      if (await this.syncLocalStateService.confirmSnapshotSkip(hydrationPlan, result)) {
        OpLog.normal(
          `OperationLogSyncService: Local vector clock ${hydrationPlan.comparison} remote snapshot — ` +
            'skipping snapshot hydration (local already has all remote data).',
        );
        // Deliberately do NOT append operations already represented by the
        // snapshot. Split files can also return a newer suffix, however, and
        // snapshot-clock dominance says nothing about that suffix. Apply it
        // normally before advancing the cursor.
        // VectorClockService.getEntityFrontier() builds per-entity frontiers
        // by iterating the op log in seq order with last-write-wins semantics.
        // Appending historical remote ops at the current tail would regress
        // the frontier for any entity where local already has newer ops,
        // which then lets future remote ops be classified as non-conflicting
        // and silently overwrite local changes.
        //
        // The trade-off: snapshot-included ops keep coming back in result.newOps on each
        // sync until the file's snapshot advances or the user uploads their
        // own snapshot. They are never re-applied to state, because (a) the
        // dominate-check skips state mutation, and (b) the regular hydration
        // path replaces state wholesale from snapshotState, not by replaying
        // individual ops. So the cost is bounded re-download bandwidth, not
        // data corruption.
        const { postSnapshotOps } = this._partitionSnapshotOps(
          result.newOps,
          result.snapshotAppliedOpIds,
        );
        let suffixProcessResult: RemoteOpsProcessingResult | undefined;
        if (postSnapshotOps.length > 0) {
          suffixProcessResult = await callbacks.processRemoteOpsWithStartupCleanup(
            postSnapshotOps,
            undefined,
            [],
            { fenceEpoch: options?.fenceEpoch },
          );
          if (suffixProcessResult.blockedByIncompatibleOp) {
            return { kind: 'blocked_incompatible' };
          }
        }
        if (result.latestServerSeq !== undefined) {
          await syncProvider.setLastServerSeq(result.latestServerSeq);
        }
        return suffixProcessResult
          ? {
              kind: 'ops_processed',
              newOpsCount: postSnapshotOps.length,
              localWinOpsCreated: suffixProcessResult.localWinOpsCreated,
              allOpClocks: result.allOpClocks,
              snapshotVectorClock: result.snapshotVectorClock,
            }
          : {
              kind: 'no_new_ops',
              allOpClocks: result.allOpClocks,
              snapshotVectorClock: result.snapshotVectorClock,
            };
      }

      OpLog.normal(
        'OperationLogSyncService: Received snapshotState from file-based sync. Hydrating...',
      );

      // Check if client has unsynced local ops that would be lost
      const unsyncedOps = await this.opLogStore.getUnsynced();
      const hasLocalChanges = unsyncedOps.length > 0;

      // Nothing from this sync is persisted yet, so these live reads reflect
      // whether the client completed a prior sync cycle.
      const isNeverSyncedAtSyncStart =
        options?.isNeverSynced ?? !(await this.opLogStore.hasSyncedOps());
      // A local state-cache snapshot is only a last-synced baseline after a
      // completed sync: fresh clients can already have a snapshot containing
      // local changes, and using its clock would suppress the count-free
      // first-sync overwrite warning (#9166). Missing synced op rows cannot
      // prove "never synced" either (a snapshot-only first sync commits zero
      // synced rows, and compaction can prune them all later), so also consult
      // the persisted per-provider cursor, which only advances after a
      // completed, durably applied sync (setLastServerSeq below). Captured once
      // here so every conflict surfaced during this snapshot attempt uses the
      // same baseline decision, including the late-durable-op recheck inside
      // _hydrateSnapshotExclusive().
      const hasCompletedSyncBaseline =
        !isNeverSyncedAtSyncStart || (await syncProvider.getLastServerSeq()) > 0;
      const lastSyncedVectorClock = hasCompletedSyncBaseline
        ? ((await this.vectorClockService.getSnapshotVectorClock()) ?? null)
        : null;

      // Collected here, applied AFTER hydrateFromRemoteSync succeeds so a
      // hydration failure doesn't permanently drop discardable startup ops
      // while leaving the user without the remote snapshot.
      let startupOpIdsToDiscard: string[] = [];
      let keepPendingOps = false;

      if (hasLocalChanges) {
        // Throw LocalDataConflictError if unsynced ops contain meaningful user data
        // OR if the NgRx store has meaningful data (tasks, projects, tags, notes).
        // The store check catches provider-switch scenarios: user switches from
        // SuperSync→Dropbox, only has a config-change op (not "meaningful"), but the
        // store is full of real data that would be overwritten by old Dropbox state.
        //
        // #7985: hasMeaningfulStoreData() counts ANY task, including onboarding example
        // tasks (they carry the isExampleTask marker only on their op-log ops, not in NgRx
        // state). Derive the example task ids from the pending example-create ops and let
        // the store check ignore them, so a fresh file-based client (Dropbox/WebDAV) that
        // only has example tasks adopts remote silently instead of hitting the spurious
        // conflict dialog #7976/#7980 removed for the SuperSync path. Scope: this fires only
        // while the example create ops are still pending (a never-synced file client) —
        // exactly the reachable scenario. A real (non-example) task / non-INBOX project /
        // non-system tag / note still reads as meaningful and shows the dialog.
        const exampleTaskEntries = unsyncedOps.filter(isExampleTaskCreateOp);
        const exampleTaskIds = new Set(
          exampleTaskEntries
            .map((entry) => entry.op.entityId)
            .filter((id): id is string => id !== undefined),
        );
        const pendingOpClassification = {
          hasCompletedInitialSync: !isNeverSyncedAtSyncStart,
        };
        const discardableStartupOpIds =
          this.syncImportConflictGateService.getDiscardablePendingOpIds(
            unsyncedOps,
            pendingOpClassification,
          );
        const hasMeaningfulUserData =
          this.syncImportConflictGateService.hasMeaningfulPendingOps(
            unsyncedOps,
            pendingOpClassification,
          ) || (await this.syncLocalStateService.hasMeaningfulStoreData(exampleTaskIds));

        if (hasMeaningfulUserData) {
          // SPAP-9: before surfacing the binary USE_LOCAL/USE_REMOTE dialog, use
          // the vector clocks to decide the safe outcome by causality. Only a
          // client with genuine sync history (a populated local clock) can be
          // auto-resolved — a missing/empty local clock (provider switch, legacy
          // store-only data) still falls through to the dialog, preserving the
          // existing "genuinely can't auto-decide" behaviour.
          const localClock = await this.opLogStore.getVectorClock();
          const gate = this._classifySnapshotConflict(
            localClock,
            result.snapshotVectorClock,
          );

          if (gate === 'keep-local') {
            // Local strictly dominates the snapshot: keep local, no dialog. The
            // pending ops are left untouched so the normal upload phase ships them.
            OpLog.normal(
              'OperationLogSyncService: Local vector clock strictly ahead of remote snapshot — ' +
                'keeping local and deferring to the upload phase (no conflict dialog).',
            );
            if (result.latestServerSeq !== undefined) {
              await syncProvider.setLastServerSeq(result.latestServerSeq);
            }
            return {
              kind: 'no_new_ops',
              allOpClocks: result.allOpClocks,
              snapshotVectorClock: result.snapshotVectorClock,
            };
          }

          keepPendingOps =
            gate === 'dialog' &&
            (await canKeepPendingOnSnapshot(result, unsyncedOps, syncProvider));

          if (gate === 'dialog' && !keepPendingOps) {
            // Client has meaningful user data and clocks can't be auto-resolved -
            // show conflict dialog.
            OpLog.warn(
              `OperationLogSyncService: Client has ${unsyncedOps.length} unsynced local ops ` +
                'with meaningful user data (pending ops or store data). ' +
                'Throwing LocalDataConflictError for conflict resolution dialog.',
            );

            throw new LocalDataConflictError(
              unsyncedOps.length,
              result.snapshotState as Record<string, unknown>,
              result.snapshotVectorClock,
              lastSyncedVectorClock,
              result.remoteLastModified,
            );
          }

          // gate === 'apply-snapshot': the remote snapshot strictly dominates the
          // local clock, so local holds nothing the snapshot lacks. Adopt the
          // snapshot without a dialog by falling through to hydration below.
          startupOpIdsToDiscard = discardableStartupOpIds;
          OpLog.normal(
            keepPendingOps
              ? 'OperationLogSyncService: Catch-up snapshot — keeping pending ops on top.'
              : 'OperationLogSyncService: Remote snapshot strictly ahead of local clock — ' +
                  'applying snapshot without conflict dialog.',
          );
        } else {
          // Defer the markRejected call until hydration has succeeded — see
          // the declaration of startupOpIdsToDiscard above for rationale.
          startupOpIdsToDiscard = discardableStartupOpIds;
          // Only system/config ops AND no meaningful store data - proceed with download
          OpLog.normal(
            `OperationLogSyncService: Client has ${unsyncedOps.length} unsynced ops but no meaningful user data. ` +
              'Proceeding with snapshot download (no conflict dialog needed).',
          );
        }
      }

      // Only show confirmation for wholly fresh clients without any local changes
      if (
        !hasLocalChanges &&
        !(await this.syncLocalStateService.confirmSnapshotWithoutPendingOps(
          result,
          lastSyncedVectorClock,
        ))
      ) {
        this.snackService.open({ msg: T.F.SYNC.S.FRESH_CLIENT_SYNC_CANCELLED });
        return { kind: 'cancelled' };
      }

      const initialUnsyncedOpIds = new Set(unsyncedOps.map((entry) => entry.op.id));

      // Single-file snapshots are current through every returned recent op. Split
      // snapshots can lag behind sync-ops.json, so only the explicitly-listed
      // snapshot ops may be recorded as already applied; the remaining suffix
      // must run through normal remote-op processing before the cursor advances.
      // An absent list keeps the legacy single-file contract (all ops included).
      const { snapshotIncludedOps, postSnapshotOps } = this._partitionSnapshotOps(
        result.newOps,
        result.snapshotAppliedOpIds,
      );

      // #9074: hydration replaces local state wholesale from the downloaded
      // snapshot — the single worst write a stale cycle can make after a
      // provider/target switch (an old provider's snapshot over new state).
      this.providerManager.assertSyncEpochUnchanged(
        options?.fenceEpoch,
        'snapshot hydration',
      );
      await this.writeFlushService.flushThenRunExclusive(() =>
        this._hydrateSnapshotExclusive(
          result,
          initialUnsyncedOpIds,
          snapshotIncludedOps,
          lastSyncedVectorClock,
          keepPendingOps ? { discardOpIds: startupOpIdsToDiscard } : undefined,
        ),
      );

      // Now that the remote snapshot is applied, it's safe to drop the
      // startup ops we previously decided were obsolete. Doing this
      // after hydration ensures a hydration failure leaves the queue intact
      // so the next attempt can retry. The keep path rejected them in-transaction.
      if (!keepPendingOps) await callbacks.discardStartupOps(startupOpIdsToDiscard);
      let suffixProcessResult: RemoteOpsProcessingResult | undefined;
      if (postSnapshotOps.length > 0) {
        suffixProcessResult = await callbacks.processRemoteOpsWithStartupCleanup(
          postSnapshotOps,
          undefined,
          [],
          { fenceEpoch: options?.fenceEpoch },
        );
        if (suffixProcessResult.blockedByIncompatibleOp) {
          return { kind: 'blocked_incompatible' };
        }
      }
      // Kept ops were checked against the old state only; a suffix may skip
      // validation when every op in it is filtered.
      if (keepPendingOps) await this.remoteOpsProcessingService.validateAfterSync();

      // Persist lastServerSeq after hydration
      if (result.latestServerSeq !== undefined) {
        await syncProvider.setLastServerSeq(result.latestServerSeq);
      }

      OpLog.normal('OperationLogSyncService: Snapshot hydration complete.');

      return suffixProcessResult
        ? {
            kind: 'ops_processed',
            newOpsCount: postSnapshotOps.length,
            localWinOpsCreated: suffixProcessResult.localWinOpsCreated,
            allOpClocks: result.allOpClocks,
            snapshotVectorClock: result.snapshotVectorClock,
          }
        : {
            kind: 'snapshot_hydrated',
            allOpClocks: result.allOpClocks,
            snapshotVectorClock: result.snapshotVectorClock,
          };
    }

    if (result.newOps.length === 0) {
      // FIX I.2: Pre-op-log client with meaningful data on empty server. It can't
      // upload (isWhollyFreshClient blocks it), server migration won't trigger
      // (hasSyncedOps=false), and no remote ops exist to raise a conflict dialog.
      // Seed via SYNC_IMPORT. Same for a never-synced genesis client (#9863).
      const isEmptyServer = result.latestServerSeq === 0;
      if (isEmptyServer) {
        const isFresh =
          await this.syncLocalStateService.isFreshOrNeverSyncedGenesisClient(
            result.newOps,
          );
        if (isFresh && (await this.syncLocalStateService.hasMeaningfulStoreData())) {
          OpLog.warn(
            'OperationLogSyncService: Pre-op-log client with meaningful local data on empty server. ' +
              'Creating SYNC_IMPORT via server migration to seed the server.',
          );
          this.providerManager.assertSyncEpochUnchanged(
            options?.fenceEpoch,
            'empty-server migration',
          );
          const outcome = await this.serverMigrationService.handleServerMigration(
            syncProvider,
            { syncImportReason: 'SERVER_MIGRATION' },
          );
          // No SYNC_IMPORT → nothing shipped the state → skip this cycle's upload
          // (see DownloadOutcome) so the next download re-evaluates. (#9921)
          // `empty_state` is unreachable here (the gate above is a subset of the
          // seeding's own check) and would strand the genesis state, so it is
          // not exempted like in the server-reset branch.
          if (outcome.kind === 'skipped') {
            OpLog.warn(
              `OperationLogSyncService: Empty-server seeding created no SYNC_IMPORT (${outcome.reason}).`,
            );
            return { kind: 'server_migration_skipped' };
          }
          // The SYNC_IMPORT makes the client non-fresh; upload proceeds normally.
          return { kind: 'server_migration_handled' };
        }
      }

      OpLog.normal(
        'OperationLogSyncService: No new remote operations to process after download.',
      );
      // IMPORTANT: Persist lastServerSeq even when no ops - keeps client in sync with server.
      // This is safe because we're not storing any ops, so there's no risk of localStorage
      // getting ahead of IndexedDB.
      if (result.latestServerSeq !== undefined) {
        await syncProvider.setLastServerSeq(result.latestServerSeq);
      }
      return {
        kind: 'no_new_ops',
        allOpClocks: result.allOpClocks,
        snapshotVectorClock: result.snapshotVectorClock,
      };
    }

    // SAFETY: a wholly fresh client — or a never-synced genesis client on the
    // otherwise silent path (#9863) — receiving remote data for the first time.
    const isFreshClient =
      await this.syncLocalStateService.isFreshOrNeverSyncedGenesisClient(result.newOps);
    if (isFreshClient && result.newOps.length > 0) {
      if (await this.syncLocalStateService.hasMeaningfulStoreData()) {
        OpLog.warn(
          `OperationLogSyncService: Fresh client has local data and ${result.newOps.length} remote ops. Showing conflict dialog.`,
        );
        // No last-synced clock (SPAP-7) or remote snapshot (#9391) on this path.
        // Pending count: 0 when wholly fresh, >= 1 for a genesis client.
        const unsyncedCount = (await this.opLogStore.getUnsynced()).length;
        throw new LocalDataConflictError(unsyncedCount, null, undefined, null);
      }

      OpLog.warn(
        `OperationLogSyncService: Fresh client detected. Requesting confirmation before accepting ${result.newOps.length} remote ops.`,
      );

      const confirmed = this.syncLocalStateService.confirmFreshClientSync(
        result.newOps.length,
      );
      if (!confirmed) {
        OpLog.normal(
          'OperationLogSyncService: User cancelled fresh client sync. Remote data not applied.',
        );
        this.snackService.open({
          msg: T.F.SYNC.S.FRESH_CLIENT_SYNC_CANCELLED,
        });
        return { kind: 'cancelled' };
      }

      OpLog.normal(
        'OperationLogSyncService: User confirmed fresh client sync. Proceeding with remote data.',
      );
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Check for incoming SYNC_IMPORT with conflicting local ops.
    // This prevents a deadlock where:
    // 1. Client A enables encryption → uploads SYNC_IMPORT
    // 2. Client B downloads SYNC_IMPORT, applies it (replacing state)
    // 3. Client B uploads its pending local ops (now invalid)
    // 4. Client A silently filters them → both show "in sync" but no data exchanges
    //
    // By checking BEFORE processing, we give the user a choice:
    // - USE_REMOTE: discard local ops, apply the remote SYNC_IMPORT
    // - USE_LOCAL: force upload local state (overriding remote)
    // ─────────────────────────────────────────────────────────────────────────
    // Flush in-flight captured ops before reading pending state. Without this,
    // an op enqueued in OperationCaptureService but not yet drained to
    // IndexedDB would be invisible to getUnsynced(), the gate would silently
    // accept the import, and SyncImportFilterService would then discard the
    // just-landed op as CONCURRENT.
    const incomingConflict =
      await this.syncImportConflictGateService.checkIncomingFullStateConflict(
        result.newOps,
        {
          flushPendingWrites: true,
          // Pre-download snapshot from the orchestrator (falls back to a live read here,
          // which is correct on this path: no ops are persisted until processRemoteOps).
          isNeverSynced: options?.isNeverSynced,
        },
      );
    let startupOpIdsToDiscard: string[] = [];
    let startupCleanupFullStateOpId: string | undefined;
    if (incomingConflict.fullStateOp) {
      const { fullStateOp, pendingOps, dialogData, deferredRepairOpId } =
        incomingConflict;
      // Existing synced store data is not a conflict here. Prompt only when
      // local pending user changes would be discarded; otherwise an old client
      // can accidentally force-upload stale state over the remote import.
      // (PASSWORD_CHANGED SYNC_IMPORTs without pending ops also fall through
      // to silent acceptance via this gate — the data is identical, only the
      // encryption changed.)
      if (dialogData) {
        OpLog.warn(
          `OperationLogSyncService: Incoming ${fullStateOp.opType} from client ${fullStateOp.clientId} ` +
            `with ${pendingOps.length} pending local ops. Showing conflict dialog.`,
        );

        const conflictResult = await callbacks.handleSyncImportConflict(
          syncProvider,
          dialogData,
          'OperationLogSyncService (incoming full-state op)',
        );
        if (conflictResult === 'CANCEL') {
          return { kind: 'cancelled' };
        }
        // Validation failure (if any during USE_REMOTE force-download) is on
        // the session-validation latch — wrapper reads it. (#7330)
        return { kind: 'no_new_ops' };
      } else if (deferredRepairOpId) {
        OpLog.normal(
          `OperationLogSyncService: Deferring incoming REPAIR from client ` +
            `${fullStateOp.clientId}; ${pendingOps.length} pending local op(s) ` +
            `keep their place and this client repairs its own state instead.`,
        );
      } else {
        startupOpIdsToDiscard = incomingConflict.discardablePendingOpIds;
        startupCleanupFullStateOpId = fullStateOp.id;
        OpLog.normal(
          `OperationLogSyncService: Accepting incoming ${fullStateOp.opType} from client ` +
            `${fullStateOp.clientId} without conflict dialog; ` +
            `${pendingOps.length} pending op(s), no meaningful pending user changes.`,
        );
      }
    }

    const processResult = await callbacks.processRemoteOpsWithStartupCleanup(
      result.newOps,
      startupCleanupFullStateOpId,
      startupOpIdsToDiscard,
      {
        repairBaseServerSeq: result.latestServerSeq,
        rebaseKeptTimeDeltas: syncProvider.providerMode === 'superSyncOps',
        ignoredLocalFullStateOpIds: options?.ignoredLocalFullStateOpIds,
        conflictRecheck: { isNeverSynced: options?.isNeverSynced },
        fenceEpoch: options?.fenceEpoch,
        ...(incomingConflict.deferredRepairOpId
          ? { deferredRepairOpId: incomingConflict.deferredRepairOpId }
          : {}),
      },
    );

    if (processResult.preApplyRepairDeferred) {
      // Cursor stays behind the repair (the persist below is skipped), so the
      // batch comes back next cycle and the gate defers the repair up front.
      OpLog.normal(
        'OperationLogSyncService: Pending work appeared before the incoming REPAIR apply; ' +
          'retrying the batch next cycle.',
      );
      return { kind: 'no_new_ops' };
    }

    if (processResult.preApplyFullStateConflict?.dialogData) {
      const { fullStateOp, pendingOps, dialogData } =
        processResult.preApplyFullStateConflict;
      OpLog.warn(
        `OperationLogSyncService: ${fullStateOp?.opType ?? 'Full-state op'} gained ` +
          `${pendingOps.length} pending local op(s) before download apply. Showing conflict dialog.`,
      );
      const conflictResult = await callbacks.handleSyncImportConflict(
        syncProvider,
        dialogData,
        'OperationLogSyncService (incoming full-state pre-apply recheck)',
      );
      if (conflictResult === 'CANCEL') {
        return { kind: 'cancelled' };
      }
      return { kind: 'no_new_ops' };
    }

    if (processResult.blockedByIncompatibleOp) {
      return { kind: 'blocked_incompatible' };
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Handle SYNC_IMPORT conflict: all remote ops filtered by STORED local import.
    // This happens when user imports/restores data locally, and other devices
    // have been creating changes without knowledge of that import.
    //
    // We show the dialog when the filtering import was created locally (source='local').
    // If the import is from another client (source='remote'), we silently
    // discard the old ops - the import was already accepted from the remote source.
    // ─────────────────────────────────────────────────────────────────────────
    if (
      processResult.allOpsFilteredBySyncImport &&
      processResult.filteredOpCount > 0 &&
      processResult.isLocalUnsyncedImport
    ) {
      OpLog.warn(
        `OperationLogSyncService: All ${processResult.filteredOpCount} remote ops filtered by local SYNC_IMPORT. ` +
          `Showing conflict resolution dialog (local import detected).`,
      );

      const conflictResult = await callbacks.handleSyncImportConflict(
        syncProvider,
        {
          filteredOpCount: processResult.filteredOpCount,
          localImportTimestamp: processResult.filteringImport?.timestamp ?? Date.now(),
          syncImportReason: processResult.filteringImport?.syncImportReason,
          scenario: 'LOCAL_IMPORT_FILTERS_REMOTE',
        },
        'OperationLogSyncService (local SYNC_IMPORT filters remote)',
      );
      if (conflictResult === 'CANCEL') {
        return { kind: 'cancelled' };
      }
      // Validation failure (if any during USE_REMOTE force-download) is on
      // the session-validation latch — wrapper reads it. (#7330)
      return { kind: 'no_new_ops' };
    } else if (
      processResult.allOpsFilteredBySyncImport &&
      processResult.filteredOpCount > 0
    ) {
      // Ops were filtered by a remote import (from another client).
      // This is expected behavior - old ops from before a previously-accepted
      // remote import are silently discarded. No dialog needed because the
      // import was already accepted when it was downloaded.
      OpLog.normal(
        `OperationLogSyncService: ${processResult.filteredOpCount} remote ops silently filtered by ` +
          `remote SYNC_IMPORT (not showing dialog - import came from another client).`,
      );
    }

    // IMPORTANT: Persist lastServerSeq AFTER ops are stored in IndexedDB.
    // This ensures localStorage and IndexedDB stay in sync. If we crash before this point,
    // lastServerSeq won't be updated, and the client will re-download the ops on next sync.
    // This is the correct behavior - better to re-download than to skip ops.
    // A version/migration block keeps the cursor behind the blocked op so it is
    // re-downloaded and retried after an app update instead of skipped forever.
    if (processResult.deferredRepairHealFailed) {
      // The substitute local heal after deferring an incoming REPAIR failed:
      // state is still invalid and the deferred snapshot is the one known fix.
      // Skip ONLY the cursor persist so the next cycle re-downloads the repair
      // — once this cycle's uploads are acknowledged the gate stops deferring
      // it and applies it (see the piggyback-path twin). Everything else
      // proceeds normally; re-downloaded ops are deduped by appliedOpIds, and
      // the session-validation latch already reports the failure (sync shows
      // ERROR).
      OpLog.err(
        'OperationLogSyncService: Local heal after deferring an incoming REPAIR failed; ' +
          'keeping the cursor behind the repair for retry.',
      );
    } else if (result.latestServerSeq !== undefined) {
      await syncProvider.setLastServerSeq(result.latestServerSeq);
    }

    // Update pending ops status for UI indicator
    const pendingOps = await this.opLogStore.getUnsynced();
    this.superSyncStatusService.updatePendingOpsStatus(pendingOps.length > 0);

    // Detect (warn-only) an encryption-state mismatch — never auto-disable local encryption
    await callbacks.warnOnEncryptionStateMismatch(
      syncProvider,
      result.serverHasOnlyUnencryptedData,
    );

    return {
      kind: 'ops_processed',
      newOpsCount: result.newOps.length,
      localWinOpsCreated: processResult.localWinOpsCreated,
      allOpClocks: result.allOpClocks,
      snapshotVectorClock: result.snapshotVectorClock,
    };
  }

  private _partitionSnapshotOps(
    ops: Operation[],
    snapshotAppliedOpIds: string[] | undefined,
  ): { snapshotIncludedOps: Operation[]; postSnapshotOps: Operation[] } {
    return partitionSnapshotOps(ops, snapshotAppliedOpIds);
  }

  /**
   * Body of the exclusive file-snapshot hydration section: hydrates the remote
   * snapshot while user actions are deferred, persists the buffered intents on
   * top of it, and replays their archive side effects. Runs inside
   * `writeFlushService.flushThenRunExclusive` — no other op-log writer can
   * interleave.
   */
  private async _hydrateSnapshotExclusive(
    result: {
      snapshotState?: unknown;
      snapshotVectorClock?: Record<string, number>;
      remoteLastModified?: number;
    },
    initialUnsyncedOpIds: Set<string>,
    snapshotIncludedOps: Operation[],
    // Baseline decision captured by the caller before the snapshot attempt, so
    // the late-durable-op conflict below classifies never-synced clients the
    // same way as the pre-hydration conflict gate (#9166).
    lastSyncedVectorClock: Record<string, number> | null,
    // #10972: keep pending ops on top; `discardOpIds` are startup ops to drop.
    keepPending?: { discardOpIds: readonly string[] },
  ): Promise<void> {
    let deferredActionsOverwrittenBySnapshot: ReturnType<typeof getDeferredActions> = [];
    let didReplaceArchive = false;
    let didCommitStateLoad = false;
    let hydrationFailed = false;
    let hydrationError: unknown;
    let isRemoteApplyWindowOpen = true;
    // Keep capture in deferred mode from the last pre-hydration durability
    // check through the snapshot dispatch. Otherwise an action can be
    // persisted against the old state and then silently overwritten by
    // loadAllData while this async hydration is in progress.
    this.hydrationState.startApplyingRemoteOps();
    try {
      try {
        const pendingAtHydrationCutoff = await this.opLogStore.getUnsynced();
        const lateDurableOps = pendingAtHydrationCutoff.filter(
          (entry) => !initialUnsyncedOpIds.has(entry.op.id),
        );
        const keepsLate =
          keepPending && !lateDurableOps.some((e) => isFullStateOpType(e.op.opType));
        if (lateDurableOps.length > 0 && !keepsLate) {
          throw new LocalDataConflictError(
            pendingAtHydrationCutoff.length,
            result.snapshotState as Record<string, unknown>,
            result.snapshotVectorClock,
            lastSyncedVectorClock,
            result.remoteLastModified,
          );
        }

        // Hydrate state from snapshot. No SYNC_IMPORT is created, so
        // concurrent ops from other clients are not clean-slate filtered.
        await this.syncHydrationService.hydrateFromRemoteSync(
          result.snapshotState as Record<string, unknown>,
          result.snapshotVectorClock,
          {
            snapshotIncludedOps,
            // Capture only actions that ran on the old state. Actions emitted
            // by loadAllData effects run after the snapshot reducer and are
            // already valid on top of the new state, so replaying those would
            // double-apply additive reducers.
            beforeStateLoad: () => {
              deferredActionsOverwrittenBySnapshot = getDeferredActions();
            },
            afterStateLoad: () => {
              didCommitStateLoad = true;
            },
            afterArchiveReplacement: () => {
              didReplaceArchive = true;
            },
            keepPendingOps: keepPending,
          },
        );
        if (keepPending && didCommitStateLoad) {
          const { opLogStore, operationApplier, snackService, tabSeqFrontier } = this;
          const deps = { opLogStore, operationApplier, snackService, tabSeqFrontier };
          await reapplyKeptPendingOps(deps);
        }
      } catch (error) {
        hydrationFailed = true;
        hydrationError = error;
      }

      // The file snapshot baseline transaction either committed state, clock,
      // archives, and included remote ops together or left the old baseline
      // intact. Deferred intents therefore always drain against a complete
      // frontier, including when hydration failed before live-state dispatch.
      await this._processSnapshotDeferredActionsWithRetry();

      if (didCommitStateLoad) {
        // Persistent actions dispatched before loadAllData already ran once on
        // the old NgRx state. Re-dispatch remote-marked clones synchronously on
        // top of the snapshot without capturing a second operation.
        for (const action of deferredActionsOverwrittenBySnapshot) {
          this.store.dispatch({
            ...action,
            meta: {
              ...action.meta,
              isRemote: true,
            },
          });
        }
      }

      if (didReplaceArchive) {
        // Hydration also replaces archive stores. Re-run archive side effects
        // for every local intent created since the cutoff, in durable seq order.
        // Keep looping until both the deferred queue and durable archive work
        // are empty. The final queue check and remote-window close are
        // synchronous, so an action cannot land in the handoff gap.
        // Kept pending ops lost their archive effects with the old archive too.
        const restoredLocalOpIds = new Set(keepPending ? [] : initialUnsyncedOpIds);
        while (true) {
          while (getDeferredActions().length > 0) {
            await this._processSnapshotDeferredActionsWithRetry();
          }

          const localOpsNeedingArchiveRestore = (await this.opLogStore.getUnsynced())
            .filter((entry) => !restoredLocalOpIds.has(entry.op.id))
            .sort((a, b) => a.seq - b.seq)
            .map((entry) => entry.op);
          if (localOpsNeedingArchiveRestore.length === 0) {
            if (getDeferredActions().length > 0) continue;
            this.hydrationState.endApplyingRemoteOps();
            isRemoteApplyWindowOpen = false;
            break;
          }

          const applyResult = await this.operationApplier.applyOperations(
            localOpsNeedingArchiveRestore,
            {
              isLocalHydration: false,
              skipDeferredLocalActions: true,
              skipReducerDispatch: true,
              remoteApplyWindowAlreadyOpen: true,
            },
          );
          if (
            applyResult.failedOp ||
            applyResult.appliedOps.length !== localOpsNeedingArchiveRestore.length
          ) {
            throw new Error(
              'Snapshot hydration incomplete: local archive changes could not be restored.',
            );
          }
          for (const op of localOpsNeedingArchiveRestore) {
            restoredLocalOpIds.add(op.id);
          }
        }
      } else {
        while (getDeferredActions().length > 0) {
          await this._processSnapshotDeferredActionsWithRetry();
        }
        this.hydrationState.endApplyingRemoteOps();
        isRemoteApplyWindowOpen = false;
      }

      if (hydrationFailed) throw hydrationError;
    } finally {
      if (isRemoteApplyWindowOpen) {
        this.hydrationState.endApplyingRemoteOps();
      }
    }
  }

  private async _processSnapshotDeferredActionsWithRetry(): Promise<void> {
    try {
      await processDeferredActions(this.injector, true);
    } catch (error) {
      OpLog.warn(
        'OperationLogSyncService: deferred snapshot action drain failed; retrying once',
        { name: (error as Error | undefined)?.name },
      );
      await processDeferredActions(this.injector, true);
    }
  }

  /**
   * SPAP-9: classify a seq-0 file-based snapshot conflict by causality so we can
   * avoid the binary USE_LOCAL/USE_REMOTE dialog when the vector clocks make the
   * safe outcome unambiguous.
   *
   * Comparison direction is snapshot-vs-local:
   * - GREATER_THAN / EQUAL → remote strictly ahead (or identical): apply snapshot.
   * - LESS_THAN            → local strictly ahead: keep local, upload later.
   * - CONCURRENT           → true divergence: show the conflict dialog.
   *
   * A missing or empty local clock means a client with no genuine sync history
   * (provider switch, legacy store-only data). Such a client cannot be
   * auto-resolved, so it keeps the existing dialog behaviour — mirroring the
   * fresh-client throws elsewhere in this method.
   */
  private _classifySnapshotConflict(
    localClock: VectorClock | null | undefined,
    snapshotClock: Record<string, number> | undefined,
  ): 'apply-snapshot' | 'keep-local' | 'dialog' {
    if (
      !localClock ||
      isVectorClockEmpty(localClock) ||
      !snapshotClock ||
      isVectorClockEmpty(snapshotClock)
    ) {
      return 'dialog';
    }

    switch (compareVectorClocks(snapshotClock, localClock)) {
      case 'GREATER_THAN':
      case 'EQUAL':
        return 'apply-snapshot';
      case 'LESS_THAN':
        return 'keep-local';
      case 'CONCURRENT':
        return 'dialog';
    }
  }
}
