import { inject, Injectable, Injector } from '@angular/core';
import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import { applyRemoteOperations } from '@sp/sync-core';
import { OperationLogStoreService } from '../persistence/operation-log-store.service';
import {
  ConflictResult,
  EntityConflict,
  extractFullStateFromPayload,
  FULL_STATE_OP_TYPES,
  isWrappedFullStatePayload,
  Operation,
  VectorClock,
} from '../core/operation.types';
import { OpLog } from '../../core/log';
import { OperationApplierService } from '../apply/operation-applier.service';
import { ConflictResolutionService } from './conflict-resolution.service';
import { ValidateStateService } from '../validation/validate-state.service';
import { SyncSessionValidationService } from './sync-session-validation.service';
import { VectorClockService } from './vector-clock.service';
import { RowlessCatchUpService } from './rowless-catch-up.service';
import { SchemaMigrationService } from '../persistence/schema-migration.service';
import { SnackService } from '../../core/snack/snack.service';
import { T } from '../../t.const';
import { LOCK_NAMES } from '../core/operation-log.const';
import { LockService } from './lock.service';
import { OperationLogCompactionService } from '../persistence/operation-log-compaction.service';
import { SyncImportFilterService } from './sync-import-filter.service';
import { OperationWriteFlushService } from './operation-write-flush.service';
import { processDeferredActionsAfterRemoteApply } from './process-deferred-actions-flush.util';
import {
  IncompleteRemoteOperationsError,
  ManualConflictResolutionRequiredError,
} from '../core/errors/sync-errors';
import { getRemoteOpBlockReason, RemoteOpBlockReason } from './remote-op-block.util';
import { RepairSyncContextService } from '../validation/repair-sync-context.service';
import { selectSyncConfig } from '../../features/config/store/global-config.reducer';
import {
  applyLocalOnlySyncSettingsToAppData,
  LocalOnlySyncSettings,
} from '../../features/config/local-only-sync-settings.util';
import { HydrationStateService } from '../apply/hydration-state.service';
import { SyncProviderManager } from '../sync-providers/provider-manager.service';
import { BackupService } from '../backup/backup.service';
import { RecoveryPointBannerService } from '../../imex/local-backup/recovery-point-banner.service';
import { countAllTasks } from '../../imex/local-backup/backup-ring.util';
import { SupersededOperationResolverService } from './superseded-operation-resolver.service';
import {
  CrossedDayPlan,
  findCrossedDayPlans,
  reissueCrossedDayPlans,
} from './task-day-crossing.util';
import {
  createFinalOps,
  createRowsForSubtasksMovedIntoDeletedTask,
  findLostRows,
  findWaitingRows,
} from './subtask-move-crossing.util';
import { CLIENT_ID_PROVIDER } from '../util/client-id.provider';
import { reclassifyDominatedTaskPatches } from './time-preserving-task-snapshot.util';

/** The state that ends up applied when a batch carries several full-state ops. */
const lastFullStateOp = (ops: Operation[]): Operation | undefined =>
  ops.filter((op) => FULL_STATE_OP_TYPES.has(op.opType)).at(-1);

/**
 * Handles the core pipeline for processing remote operations.
 *
 * Responsibilities:
 * - Schema migration (receiver-side)
 * - SYNC_IMPORT filtering
 * - Conflict detection via vector clocks
 * - Applying non-conflicting operations with crash safety
 * - State validation after sync (Checkpoint D)
 *
 * This service is used by OperationLogSyncService after downloading
 * remote operations or receiving piggybacked operations from upload.
 */
@Injectable({
  providedIn: 'root',
})
export class RemoteOpsProcessingService {
  private repairSyncContext = inject(RepairSyncContextService);
  private store = inject(Store);
  private opLogStore = inject(OperationLogStoreService);
  private operationApplier = inject(OperationApplierService);
  private conflictResolutionService = inject(ConflictResolutionService);
  private supersededOperationResolver = inject(SupersededOperationResolverService);
  private validateStateService = inject(ValidateStateService);
  private sessionValidation = inject(SyncSessionValidationService);
  private vectorClockService = inject(VectorClockService);
  private schemaMigrationService = inject(SchemaMigrationService);
  private snackService = inject(SnackService);
  private lockService = inject(LockService);
  private compactionService = inject(OperationLogCompactionService);
  private syncImportFilterService = inject(SyncImportFilterService);
  private writeFlushService = inject(OperationWriteFlushService);
  private hydrationStateService = inject(HydrationStateService);
  private providerManager = inject(SyncProviderManager);
  private backupService = inject(BackupService);
  private recoveryPointBanner = inject(RecoveryPointBannerService);
  private rowlessCatchUp = inject(RowlessCatchUpService);
  private clientIdProvider = inject(CLIENT_ID_PROVIDER);
  private injector = inject(Injector);

  /** Flag to show version-incompatibility warnings only once per session */
  private _hasWarnedVersionBlockThisSession = false;

  /** Flag to show migration failure warning only once per session */
  private _hasWarnedMigrationFailureThisSession = false;

  /**
   * Core pipeline for processing remote operations.
   *
   * ## Processing Steps
   * 1. **Schema Migration** - Migrate ops to current schema version
   * 2. **SYNC_IMPORT Filtering** - Discard ops invalidated by full-state imports
   * 3. **Full-State Check** - Skip conflict detection for SYNC_IMPORT/BACKUP_IMPORT
   * 4. **Conflict Detection** - Compare vector clocks with local pending ops
   * 5. **Resolution/Application**:
   *    - If conflicts: Pause for a choice when configured; otherwise resolve with LWW
   *    - If no conflicts: Apply ops directly
   * 6. **Validation** - Checkpoint D: validate and repair state
   *
   * @param remoteOps - Operations received from remote storage
   * @returns Object with processing results including filter metadata
   */
  async processRemoteOps(
    remoteOps: Operation[],
    options?: {
      skipConflictDetection?: boolean;
      callerHoldsOperationLogLock?: boolean;
      /**
       * The caller already captured a pre-replacement recovery point (raw
       * rebuild / "Use server data"). A second capture here would move the undo
       * pointer and break that flow's Undo offer.
       */
      skipRecoveryPoint?: boolean;
      /**
       * Raw rebuild onto default state (USE_REMOTE on an API provider): the
       * ops are the whole history from seq 0. Lets the client's own leading
       * genesis op replay as full state (#9863). Never set on the file-provider
       * snapshot + suffix path, where a snapshot was hydrated first.
       */
      isReplayFromEmptyBaseline?: boolean;
      ignoredLocalFullStateOpIds?: readonly string[];
      /**
       * Final full-state conflict check. Runs with the operation-log lock held,
       * immediately before the destructive reducer application. Returning false
       * aborts the apply so the caller can show UI after the lock is released.
       */
      beforeFullStateApply?: (fullStateOps: Operation[]) => Promise<boolean>;
      /**
       * Sync epoch captured at cycle start (#9074). Re-asserted INSIDE each
       * apply-lock closure (i.e. after the lock wait), so a stale cycle that
       * queued behind a destructive replacement (e.g. createCleanSlate) cannot
       * apply old-epoch ops onto the fresh state.
       */
      fenceEpoch?: number;
      /** SuperSync can recover receipts if a kept delta was already uploaded. */
      rebaseKeptTimeDeltas?: boolean;
    },
  ): Promise<{
    localWinOpsCreated: number;
    allOpsFilteredBySyncImport: boolean;
    filteredOpCount: number;
    filteringImport?: Operation;
    isLocalUnsyncedImport: boolean;
    blockedByIncompatibleOp: boolean;
    /**
     * Full-state operations whose application completed (or was already
     * deduplicated as applied) before this result was returned. Populated even
     * when a later incompatible op blocks the remaining batch suffix.
     */
    committedFullStateOpIds?: string[];
    /** True when beforeFullStateApply vetoed the destructive state replacement. */
    fullStateApplyBlockedByLocalConflict?: boolean;
  }> {
    // Validation failure surfaces via the SyncSessionValidationService latch
    // (#7330). `validateAfterSync` and the conflict-resolution validation path
    // both flip the latch on failure; the sync wrapper reads it once before
    // deciding IN_SYNC vs ERROR. No need to thread the boolean through this
    // return shape.
    // ─────────────────────────────────────────────────────────────────────────
    // STEP 1: Schema Migration (Receiver-Side)
    // Migrate ops from older schema versions to current version.
    //
    // Blocking semantics: an op that cannot be terminally processed here —
    // below MIN_SUPPORTED_SCHEMA_VERSION, from a NEWER schema version (real
    // migrations rename/split fields, so a future op applied verbatim corrupts
    // state), or throwing during migration — STOPS the batch at that op. Ops
    // before the block are processed normally; the blocked op and everything
    // after are neither stored nor applied. Callers must NOT advance the
    // server cursor when `blockedByIncompatibleOp` is true, so the blocked op
    // is re-downloaded and retried after an app update / migration fix instead
    // of being skipped forever (already-processed prefix ops are deduplicated
    // by the appliedOpIds download filter). Ops migrated to `null` are an
    // intentional terminal drop and do NOT block.
    // ─────────────────────────────────────────────────────────────────────────
    const currentVersion = this.schemaMigrationService.getCurrentVersion();
    const migratedOps: Operation[] = [];
    const droppedEntityIds = new Set<string>();
    let blockReason: RemoteOpBlockReason = 'MIGRATION_FAILED';
    let blockedOp: Operation | null = null;

    for (const op of remoteOps) {
      // Shared with the pre-processing prefix cut (conflict gate) so nothing
      // acts on an op this loop will refuse. Reasons are documented there.
      const preMigrationBlockReason = getRemoteOpBlockReason(op, currentVersion);
      if (preMigrationBlockReason !== null) {
        blockedOp = op;
        blockReason = preMigrationBlockReason;
        break;
      }

      try {
        const migrated = this.schemaMigrationService.migrateOperation(op);
        if (migrated === null) {
          // Track dropped entity IDs for dependency warning
          if (op.entityId) {
            droppedEntityIds.add(op.entityId);
          }
          if (op.entityIds) {
            op.entityIds.forEach((id) => droppedEntityIds.add(id));
          }
          OpLog.verbose(
            `RemoteOpsProcessingService: Dropped op ${op.id} (migrated to null)`,
          );
        } else if (Array.isArray(migrated)) {
          // Operation was split into multiple operations
          migratedOps.push(...migrated);
        } else {
          migratedOps.push(migrated);
        }
      } catch (e) {
        OpLog.err(`RemoteOpsProcessingService: Migration failed for op ${op.id}`, e);
        blockedOp = op;
        blockReason = 'MIGRATION_FAILED';
        break;
      }
    }

    if (blockedOp) {
      OpLog.err(
        `RemoteOpsProcessingService: Blocked at op ${blockedOp.id} (${blockReason}, ` +
          `schemaVersion=${blockedOp.schemaVersion ?? 1}, current=${currentVersion}). ` +
          'Processing the batch prefix only; cursor must not advance past this op.',
      );
      this._notifyBlockedOp(blockReason);
      // A REPAIR minted while applying/validating the prefix must not claim
      // the downloaded cursor as its causal base: that cursor covers the
      // blocked suffix, which this client never applied. A falsely causal
      // REPAIR would be auto-accepted by other devices and would let the
      // upload path advance this client's cursor past the blocked op.
      this.repairSyncContext.dropBaseServerSeqForCurrentRun();
    }

    if (migratedOps.length === 0) {
      if (remoteOps.length > 0 && !blockedOp) {
        OpLog.normal(
          'RemoteOpsProcessingService: All remote ops were dropped during migration.',
        );
      }
      return {
        localWinOpsCreated: 0,
        allOpsFilteredBySyncImport: false,
        filteredOpCount: 0,
        isLocalUnsyncedImport: false,
        blockedByIncompatibleOp: blockedOp !== null,
      };
    }
    const blockedByIncompatibleOp = blockedOp !== null;

    // ─────────────────────────────────────────────────────────────────────────
    // STEP 2: Filter ops invalidated by SYNC_IMPORT
    // When a full-state import happens, ops from OTHER clients created BEFORE the
    // import reference entities that were wiped. These must be discarded.
    // This also checks the LOCAL STORE for imports downloaded in previous sync cycles.
    // ─────────────────────────────────────────────────────────────────────────
    const { validOps, invalidatedOps, filteringImport, isLocalUnsyncedImport } =
      await this.syncImportFilterService.filterOpsInvalidatedBySyncImport(migratedOps, {
        ignoredLocalFullStateOpIds: options?.ignoredLocalFullStateOpIds,
      });

    if (invalidatedOps.length > 0) {
      OpLog.warn(
        `RemoteOpsProcessingService: Discarded ${invalidatedOps.length} ops invalidated by SYNC_IMPORT. ` +
          `These ops were created before the import and reference the old state.`,
        {
          discardedOpIds: invalidatedOps.map((op) => op.id),
          discardedActionTypes: invalidatedOps.map((op) => op.actionType),
        },
      );
    }

    if (validOps.length === 0) {
      OpLog.normal(
        'RemoteOpsProcessingService: No valid ops to process after SYNC_IMPORT filtering.',
      );
      return {
        localWinOpsCreated: 0,
        allOpsFilteredBySyncImport: invalidatedOps.length > 0,
        filteredOpCount: invalidatedOps.length,
        filteringImport,
        isLocalUnsyncedImport,
        blockedByIncompatibleOp,
      };
    }

    // ─────────────────────────────────────────────────────────────────────────
    // STEP 3: Check for full-state operations
    // These replace the entire state, so conflict detection doesn't apply.
    // ─────────────────────────────────────────────────────────────────────────
    const hasFullStateOp = validOps.some((op) => FULL_STATE_OP_TYPES.has(op.opType));

    if (hasFullStateOp) {
      OpLog.normal(
        'RemoteOpsProcessingService: Full-state operation detected, skipping conflict detection.',
      );
      const callerHoldsOperationLogLock = options?.callerHoldsOperationLogLock ?? false;
      const applyAndValidateWithOperationLogLockHeld = async (): Promise<{
        committedFullStateOpIds: string[];
        blockedByLocalConflict: boolean;
      }> => {
        // #9074: asserted AFTER the lock wait — the highest-value fence site
        // for full-state ops (a stale SYNC_IMPORT applied wholesale after a
        // clean-slate/switch is the worst interleave).
        this.providerManager.assertSyncEpochUnchanged(
          options?.fenceEpoch,
          'full-state apply',
        );
        // The operation-log lock blocks cross-tab operation writes, while this
        // hold makes same-tab reducer actions enter the deferred queue. Together
        // they keep the final pending-work read and destructive apply stable.
        const releaseApplyingRemoteOpsHold =
          this.hydrationStateService.acquireApplyingRemoteOpsHold();
        const fullStateApplyResult: {
          committedFullStateOpIds: string[];
          blockedByLocalConflict: boolean;
        } = {
          committedFullStateOpIds: [],
          blockedByLocalConflict: false,
        };
        let hasPrimaryError = false;
        try {
          if (
            options?.beforeFullStateApply &&
            !(await options.beforeFullStateApply(validOps))
          ) {
            fullStateApplyResult.blockedByLocalConflict = true;
          } else {
            // The apply below replaces this device's data wholesale, and under
            // E2EE the server cannot hand it back — keep a local recovery point
            // first (local-recovery-points.md). A failed capture throws and so
            // aborts the apply; the ops stay undownloaded and retry next cycle.
            const recoveryPoint =
              options?.skipRecoveryPoint || !(await this._hasNewFullStateOp(validOps))
                ? null
                : await this.backupService.captureRecoveryPointIfMeaningful(
                    'REMOTE_IMPORT',
                  );
            fullStateApplyResult.committedFullStateOpIds =
              await this.applyNonConflictingOps(validOps, true, {
                skipDeferredActionDrain: true,
                isRowlessCatchUpAllowed: !options?.skipConflictDetection,
              });
            if (recoveryPoint) {
              this.recoveryPointBanner.showIfShrunk(
                recoveryPoint.taskCount,
                countAllTasks(
                  extractFullStateFromPayload(lastFullStateOp(validOps)?.payload),
                ),
              );
            }
          }
        } catch (error) {
          hasPrimaryError = true;
          throw error;
        } finally {
          releaseApplyingRemoteOpsHold();
          try {
            await processDeferredActionsAfterRemoteApply(this.injector, true);
          } catch (deferredError) {
            if (!hasPrimaryError) {
              throw deferredError;
            }
            OpLog.err(
              'RemoteOpsProcessingService: Deferred-action drain also failed after full-state processing error',
              { name: (deferredError as Error | undefined)?.name },
            );
          }
        }

        if (!fullStateApplyResult.blockedByLocalConflict) {
          // Clean Slate Semantics: SYNC_IMPORT/BACKUP_IMPORT replaces entire state.
          // Local synced ops are NOT replayed - the import is an explicit user action
          // to restore all clients to a specific point in time. Validate after the
          // deferred local actions, preserving the established apply pipeline order.
          await this.validateAfterSync(true);
        }
        return fullStateApplyResult;
      };

      // Take UPLOAD before OPERATION_LOG, matching the established server-migration
      // lock order. The outer lock prevents another tab from starting an upload
      // selection/acknowledgement round during the cutoff; the inner lock keeps the
      // final pending-work read, full-state reducer, deferred capture drain, and
      // validation atomic with operation capture. Callers already inside OPERATION_LOG
      // must not re-enter either path or flush while holding its non-reentrant lock.
      const fullStateApplyResult = callerHoldsOperationLogLock
        ? await applyAndValidateWithOperationLogLockHeld()
        : await this.lockService.request(LOCK_NAMES.UPLOAD, () =>
            this.writeFlushService.flushThenRunExclusive(
              applyAndValidateWithOperationLogLockHeld,
            ),
          );

      return {
        localWinOpsCreated: 0,
        allOpsFilteredBySyncImport: false,
        filteredOpCount: 0,
        isLocalUnsyncedImport: false,
        blockedByIncompatibleOp,
        committedFullStateOpIds: fullStateApplyResult.committedFullStateOpIds,
        fullStateApplyBlockedByLocalConflict: fullStateApplyResult.blockedByLocalConflict,
      };
    }

    // ─────────────────────────────────────────────────────────────────────────
    // STEP 4: Conflict Detection
    // Compare remote ops against local pending ops using vector clocks.
    // NOTE: A client with 0 pending ops can still have an entity frontier from
    // already-synced ops. The frontier tracks ALL applied ops, not just pending.
    //
    // SKIP when skipConflictDetection is true (e.g., forceDownloadRemoteState).
    // The user has explicitly chosen to accept server state — conflict detection
    // is semantically wrong because the NgRx store was just reset to empty state,
    // causing all entities to appear missing and CONCURRENT ops to be discarded.
    // Flush is also skipped: any pending writes that slip through after
    // forceDownloadRemoteState() clears the op-log will be uploaded on the next
    // sync cycle with stale vector clocks, and the server will reject them as
    // concurrent with or older than the SYNC_IMPORT that seeded the remote state.
    // ─────────────────────────────────────────────────────────────────────────

    if (options?.skipConflictDetection) {
      OpLog.normal(
        'RemoteOpsProcessingService: Skipping conflict detection (skipConflictDetection=true). ' +
          `Applying ${validOps.length} ops directly.`,
      );
      this.providerManager.assertSyncEpochUnchanged(options?.fenceEpoch, 'direct apply');
      await this.applyNonConflictingOps(
        validOps,
        options.callerHoldsOperationLogLock ?? false,
        {
          isReplayFromEmptyBaseline: options.isReplayFromEmptyBaseline,
        },
      );
      await this.validateAfterSync(options.callerHoldsOperationLogLock ?? false);
      return {
        localWinOpsCreated: 0,
        allOpsFilteredBySyncImport: false,
        filteredOpCount: 0,
        isLocalUnsyncedImport: false,
        blockedByIncompatibleOp,
      };
    }

    // CRITICAL: Flush pending operation writes before conflict detection.
    // The NgRx effect that writes operations uses concatMap for sequential processing.
    // If a user action (e.g., rename) was dispatched but the effect hasn't written it
    // to IndexedDB yet, the operation won't appear in getUnsyncedByEntity() and the
    // conflict won't be detected. This causes the remote op (e.g., moveToArchive) to
    // be applied as non-conflicting, and the local op gets uploaded later — potentially
    // resurrecting archived entities via LWW Update (Bug B).
    await this.writeFlushService.flushPendingWrites();

    // Acquire the same lock used by writeOperation effects.
    // This ensures no NEW writes can start while we read the frontier,
    // detect conflicts, AND apply resolutions.
    let localWinOpsCreated = 0;
    await this.lockService.request(LOCK_NAMES.OPERATION_LOG, async () => {
      // #9074: asserted AFTER the lock wait — a stale cycle that queued behind
      // a destructive replacement must not apply old-epoch ops onto it.
      this.providerManager.assertSyncEpochUnchanged(
        options?.fenceEpoch,
        'remote-ops apply',
      );
      const { frontier: appliedFrontierByEntity, retainedOpsByEntity } =
        await this.vectorClockService.getEntityFrontierWithOps();
      const clientId = await this.clientIdProvider.loadClientId();
      const crossedDayPlans = await findCrossedDayPlans(
        validOps,
        this.opLogStore,
        clientId,
        this._getTask,
      );
      const conflictResult = await this.detectConflicts(
        validOps,
        appliedFrontierByEntity,
        retainedOpsByEntity,
      );
      const { nonConflicting, conflicts } = conflictResult;
      if (conflicts.length > 0) {
        const syncConfig = await firstValueFrom(this.store.select(selectSyncConfig));
        if (syncConfig.isAutoConflictResolutionEnabled === false) {
          throw new ManualConflictResolutionRequiredError();
        }
      }
      const waitingRows = await findWaitingRows(this.opLogStore);
      const putBackRows = await this._putBackMovedSubtasks(conflictResult, clientId);

      // ─────────────────────────────────────────────────────────────────────────
      // STEP 5: Handle Results - Resolve Conflicts with the Configured Policy
      // IMPORTANT: If conflicts exist, we must NOT apply non-conflicting ops first.
      // They may depend on entities in the conflict (e.g., Task depends on Project).
      // Instead, piggyback them to ConflictResolutionService for batched application.
      // ─────────────────────────────────────────────────────────────────────────
      if (conflicts.length > 0) {
        OpLog.warn(
          `RemoteOpsProcessingService: Detected ${conflicts.length} conflicts. Auto-resolving with LWW.`,
          {
            conflicts: conflicts.map((conflict) => ({
              entityType: conflict.entityType,
              entityId: conflict.entityId,
              localOpIds: conflict.localOps.map((op) => op.id),
              remoteOpIds: conflict.remoteOps.map((op) => op.id),
            })),
          },
        );
        // Auto-resolve conflicts using Last-Write-Wins strategy.
        // Piggyback non-conflicting ops so they're applied with resolved conflicts.
        // Validation failure is surfaced via the session-validation latch.
        // The disjoint-merge half of the original #9061 freeze was UNFROZEN for
        // #9095: with the merge disabled, concurrent edits to DIFFERENT fields
        // of one entity resolve by whole-entity LWW and the earlier side's edit
        // is silently and permanently lost on every client (a rename dies when
        // another device marks the task done). The merged op is a standard LWW
        // Update whose 'patch' payload released clients apply via updateOne, so
        // re-enabling it ships no wire format they cannot handle.
        const lwwResult = await this.conflictResolutionService.autoResolveConflictsLWW(
          conflicts,
          nonConflicting,
          {
            callerHoldsOperationLogLock: true,
            ...(options?.rebaseKeptTimeDeltas
              ? {
                  rebaseKeptTimeDeltas: true,
                  assertFence: (context: string) =>
                    this.providerManager.assertSyncEpochUnchanged(
                      options.fenceEpoch,
                      context,
                    ),
                }
              : {}),
          },
        );
        localWinOpsCreated = lwwResult.localWinOpsCreated;
      } else if (nonConflicting.length > 0) {
        // ───────────────────────────────────────────────────────────────────────
        // STEP 6: No Conflicts - Apply directly and validate
        // ───────────────────────────────────────────────────────────────────────
        await this.applyNonConflictingOps(nonConflicting, true, {
          isRowlessCatchUpAllowed: true,
        });
        await this.validateAfterSync(true); // Inside sp_op_log lock
      }

      localWinOpsCreated += await this._reissueDayPlans(crossedDayPlans);
      localWinOpsCreated += await this._replacePutBackRows(
        [...putBackRows, ...(await findLostRows(waitingRows, this.opLogStore))],
        validOps,
      );

      // #10377: a pending reorder that crossed a competing order or a delete
      // applied above is reissued now, before it can upload stale.
      localWinOpsCreated += (
        await this.supersededOperationResolver.reissueCrossedPendingReorders()
      ).created;
    });
    return {
      localWinOpsCreated,
      allOpsFilteredBySyncImport: false,
      filteredOpCount: 0,
      isLocalUnsyncedImport: false,
      blockedByIncompatibleOp,
    };
  }

  private _getTask = (id: string): Promise<unknown> =>
    this.conflictResolutionService.getCurrentEntityState('TASK', id);

  /** #12623: caller holds the operation-log lock. */
  private async _reissueDayPlans(crossed: CrossedDayPlan[]): Promise<number> {
    const ops = await reissueCrossedDayPlans(crossed, this.opLogStore, this._getTask);
    return this._applyWrittenOps(ops, 'Wrote crossed day plans again');
  }

  /** #12633: before the delete of their new parent applies; caller holds the operation-log lock. */
  private async _putBackMovedSubtasks(
    conflictResult: ConflictResult,
    clientId: string | null,
  ): Promise<Operation[]> {
    const rows = await createRowsForSubtasksMovedIntoDeletedTask(
      conflictResult,
      this.opLogStore,
      clientId,
      this._getTask,
    );
    const written = await this._appendLocalOps(rows);
    await this._applyWrittenOps(
      written,
      'Put subtasks back that were moved into a deleted task',
    );
    return written;
  }

  /** #12633: the final ops hold what is already live here, so there is nothing to apply. */
  private async _replacePutBackRows(
    rows: Operation[],
    remoteOps: Operation[],
  ): Promise<number> {
    if (rows.length === 0) return 0;
    const written = await this._appendLocalOps(
      await createFinalOps(rows, remoteOps, this._getTask),
    );
    // Not in the same transaction: the resolver may have rejected a row already.
    await this.opLogStore.markRejected(rows.map(({ id }) => id));
    return written.length;
  }

  private async _appendLocalOps(ops: Operation[]): Promise<Operation[]> {
    if (ops.length === 0) return [];
    const { written } = await this.opLogStore.appendMixedSourceBatchSkipDuplicates([
      { ops, source: 'local' },
    ]);
    return written.map((entry) => entry.op);
  }

  private async _applyWrittenOps(ops: Operation[], logMessage: string): Promise<number> {
    if (ops.length === 0) return 0;
    OpLog.normal(`RemoteOpsProcessingService: ${logMessage}`, {
      taskIds: ops.map((op) => op.entityId),
      opIds: ops.map((op) => op.id),
    });
    try {
      await this.operationApplier.applyOperations(ops, {
        skipDeferredLocalActions: true,
      });
    } finally {
      await processDeferredActionsAfterRemoteApply(this.injector, true);
    }
    return ops.length;
  }

  /**
   * User notification for a version/migration block, once per session per
   * category to avoid snack spam from periodic sync retries (the block persists
   * until an app update or migration fix, and every retry re-hits it).
   */
  private _notifyBlockedOp(reason: RemoteOpBlockReason): void {
    if (this.snackService.hasPendingPersistentAction()) {
      // Never replace a visible persistent recovery action (e.g. the USE_REMOTE
      // Undo — the only entry point to the pre-replace backup). The block
      // persists, so the latch stays unset and a later retry re-warns.
      return;
    }
    if (reason === 'MIGRATION_FAILED' || reason === 'INVALID_SCHEMA_VERSION') {
      if (!this._hasWarnedMigrationFailureThisSession) {
        this._hasWarnedMigrationFailureThisSession = true;
        this.snackService.open({
          type: 'ERROR',
          msg: T.F.SYNC.S.MIGRATION_FAILED,
        });
      }
      return;
    }
    if (!this._hasWarnedVersionBlockThisSession) {
      this._hasWarnedVersionBlockThisSession = true;
      if (reason === 'VERSION_UNSUPPORTED') {
        // Below-minimum data: updating THIS device cannot help, so no
        // download action — the fix lives on the device that produced it.
        this.snackService.open({
          type: 'ERROR',
          msg: T.F.SYNC.S.VERSION_UNSUPPORTED,
        });
      } else {
        this.snackService.open({
          type: 'ERROR',
          msg: T.F.SYNC.S.VERSION_TOO_OLD,
          actionStr: T.PS.UPDATE_APP,
          actionFn: () =>
            window.open('https://super-productivity.com/download', '_blank'),
        });
      }
    }
  }

  /**
   * Applies non-conflicting operations with crash-safe tracking.
   *
   * ## Crash Safety Protocol
   * 1. Store ops with `pendingApply: true` flag
   * 2. Apply ops to NgRx store
   * 3. Mark ops as applied (removes pendingApply flag)
   *
   * If crash occurs between steps 1-2, ops will be retried on startup.
   * If crash occurs between steps 2-3, ops may be re-applied (idempotent).
   *
   * @param ops - Non-conflicting operations to apply
   * @param callerHoldsLock - If true, deferred local actions reuse the caller's
   *        sp_op_log lock after remote clocks are merged.
   * @param options.skipDeferredActionDrain - If true, the caller owns a wider
   *        apply window and drains deferred actions after validation or abort.
   * @param options.isRowlessCatchUpAllowed - Set by the ordinary download only;
   *        see RowlessCatchUpService.
   * @throws Re-throws if application fails (ops marked as failed first)
   */
  /**
   * A full-state op already in the log is skipped by `appendBatchSkipDuplicates`
   * and never replaces state, so a re-delivered duplicate (forced download from
   * seq 0, #9975) must not rotate a real recovery point out of the ring.
   */
  private async _hasNewFullStateOp(ops: Operation[]): Promise<boolean> {
    for (const op of ops) {
      if (this._isFullStateOperation(op) && !(await this.opLogStore.hasOp(op.id))) {
        return true;
      }
    }
    return false;
  }

  async applyNonConflictingOps(
    ops: Operation[],
    callerHoldsLock: boolean = false,
    options: {
      skipDeferredActionDrain?: boolean;
      isReplayFromEmptyBaseline?: boolean;
      isRowlessCatchUpAllowed?: boolean;
    } = {},
  ): Promise<string[]> {
    const locallyReplayableOps =
      await this._withLocalOnlySyncSettingsForFullStateOps(ops);

    await this._logFullStateApplyDiagnostics(locallyReplayableOps);

    // Mirror autoResolveConflictsLWW: once the incoming remote clocks are
    // durable, flush deferred local actions even if reducer dispatch or later
    // apply bookkeeping throws. A failed pre-apply clock merge never starts
    // the reducer/deferred-action window. (#7700)
    let canDrainDeferredActions = false;
    let hasPrimaryError = false;
    let committedFullStateOpIds: string[] = [];
    try {
      // Core owns the generic crash-safety ordering. Angular diagnostics,
      // validation, and user notifications stay in this service.
      const result = await this.rowlessCatchUp.apply(
        locallyReplayableOps,
        (store) =>
          applyRemoteOperations({
            ops: locallyReplayableOps,
            store,
            applier: {
              applyOperations: (opsToApply, applyOptions) =>
                this.operationApplier.applyOperations(opsToApply, {
                  skipDeferredLocalActions: true,
                  onReducersCommitted: applyOptions?.onReducersCommitted,
                  ...(options.isReplayFromEmptyBaseline
                    ? { isReplayFromEmptyBaseline: true }
                    : {}),
                }),
            },
            isFullStateOperation: this._isFullStateOperation,
            // The core invokes this before reducer application starts, after the
            // incoming clock frontier is durable. Any subsequent failure can safely
            // drain actions buffered by the reducer window.
            onRemoteClocksDurable: () => {
              canDrainDeferredActions = true;
            },
          }),
        options.isRowlessCatchUpAllowed ?? false,
      );

      committedFullStateOpIds = result.appliedOps
        .filter((op) => FULL_STATE_OP_TYPES.has(op.opType))
        .map((op) => op.id);

      if (result.skippedCount > 0) {
        OpLog.verbose(
          `RemoteOpsProcessingService: Skipping ${result.skippedCount} duplicate op(s)`,
        );
      }

      if (result.clearedFullStateOpCount > 0) {
        OpLog.normal(
          `RemoteOpsProcessingService: Cleared ${result.clearedFullStateOpCount} old full-state op(s) after applying new one.`,
        );
      }

      if (result.appliedSeqs.length > 0) {
        OpLog.normal(
          `RemoteOpsProcessingService: Applied and marked ${result.appliedSeqs.length} remote ops`,
        );
      }

      // Handle partial failure
      if (result.failedOp) {
        OpLog.err(
          `RemoteOpsProcessingService: ${result.appliedOps.length} ops applied before failure. ` +
            `Marking ${result.failedOpIds.length} ops as failed.`,
          result.failedOp.error,
        );

        // Same reasoning as the blocked-op withdrawal above: the cursor the
        // caller supplied covers ops this client did NOT apply, so a REPAIR
        // minted by the validation below must not claim it. A falsely causal
        // REPAIR is auto-accepted by receivers, which then DROP their
        // concurrent prefix ops (`SyncImportFilterService`, isPrefixOp +
        // repairBaseServerSeq !== undefined) instead of replaying them after
        // the repair boundary — deleting work the snapshot never contained.
        this.repairSyncContext.dropBaseServerSeqForCurrentRun();

        await this._validateAndFlagSession(
          'partial-apply-failure',
          callerHoldsLock,
          'RemoteOpsProcessingService: State validation failed after partial apply failure',
        );

        this.snackService.open({
          type: 'ERROR',
          msg: T.F.SYNC.S.PARTIAL_APPLY_FAILURE,
        });

        // The deferred-actions flush in the finally below runs before the
        // throw propagates.
        throw new IncompleteRemoteOperationsError(result.failedOp.error);
      }
    } catch (error) {
      hasPrimaryError = true;
      throw error;
    } finally {
      if (canDrainDeferredActions && !options.skipDeferredActionDrain) {
        try {
          await processDeferredActionsAfterRemoteApply(this.injector, callerHoldsLock);
        } catch (deferredError) {
          if (!hasPrimaryError) {
            throw deferredError;
          }
          OpLog.err(
            'RemoteOpsProcessingService: Deferred-action drain also failed after the primary remote-apply error',
            { name: (deferredError as Error | undefined)?.name },
          );
        }
      }
    }
    return committedFullStateOpIds;
  }

  private async _withLocalOnlySyncSettingsForFullStateOps(
    ops: Operation[],
  ): Promise<Operation[]> {
    const hasFullStateOp = ops.some((op) => this._isFullStateOperation(op));
    if (!hasFullStateOp) {
      return ops;
    }

    const currentSyncConfig = await firstValueFrom(this.store.select(selectSyncConfig));
    const localOnlySettings: LocalOnlySyncSettings = {
      isEnabled: currentSyncConfig.isEnabled,
      isEncryptionEnabled: currentSyncConfig.isEncryptionEnabled,
      syncProvider: currentSyncConfig.syncProvider,
      syncInterval: currentSyncConfig.syncInterval,
      isManualSyncOnly: currentSyncConfig.isManualSyncOnly,
      isAutoConflictResolutionEnabled: currentSyncConfig.isAutoConflictResolutionEnabled,
    };

    return ops.map((op) => {
      if (!this._isFullStateOperation(op)) {
        return op;
      }

      const fullState = extractFullStateFromPayload(op.payload);
      const localReplayPayload = applyLocalOnlySyncSettingsToAppData(
        fullState,
        localOnlySettings,
      );
      if (localReplayPayload === fullState) {
        return op;
      }

      return {
        ...op,
        payload: isWrappedFullStatePayload(op.payload)
          ? { ...op.payload, appDataComplete: localReplayPayload }
          : localReplayPayload,
      };
    });
  }

  private _isFullStateOperation(op: Operation): boolean {
    return FULL_STATE_OP_TYPES.has(op.opType);
  }

  /**
   * Logs receiver state before full-state remote ops land. This diagnostic is
   * app-side because it reads SP's operation store and uses exportable app logs.
   */
  private async _logFullStateApplyDiagnostics(ops: Operation[]): Promise<void> {
    const fullStateOps = ops.filter(this._isFullStateOperation);
    if (fullStateOps.length === 0) {
      return;
    }

    // Snapshot the receiver's prior clock and unsynced-op tally before the
    // batch lands. After append, the receiver's state advances and we can no
    // longer reconstruct what was about to be wiped. Captures both the prior
    // vector clock (whose entries the SYNC_IMPORT will collapse) and the
    // count of local unsynced user work that the SyncImportFilter will then
    // discard — that count answers the "post-import edits failed to upload
    // vs. dropped by the filter" question on the next incident.
    const priorClock = await this.opLogStore.getVectorClock();
    const priorUnsynced = await this.opLogStore.getUnsynced();
    const priorUnsyncedByOpType = priorUnsynced.reduce<Record<string, number>>(
      (acc, entry) => {
        const key = entry.op.opType;
        acc[key] = (acc[key] ?? 0) + 1;
        return acc;
      },
      {},
    );
    OpLog.log(
      `RemoteOpsProcessingService: APPLYING FULL-STATE OP(s): ${fullStateOps.map((op) => `${op.opType} from ${op.clientId}`).join(', ')}`,
      {
        incoming: fullStateOps.map((op) => ({
          opType: op.opType,
          clientId: op.clientId,
          syncImportReason: op.syncImportReason ?? null,
          vectorClock: op.vectorClock,
        })),
        // eslint-disable-next-line local-rules/no-user-content-in-logs -- grandfathered log baseline (2026-09), not yet triaged
        priorClock: priorClock ?? null,
        priorClockSize: priorClock ? Object.keys(priorClock).length : 0,
        priorUnsyncedCount: priorUnsynced.length,
        priorUnsyncedByOpType,
      },
    );
  }

  /**
   * Detects conflicts between remote operations and local pending operations.
   *
   * ## How It Works
   * For each remote op, we compare its vector clock against the local "frontier"
   * (merged clock of all applied + pending ops for that entity).
   *
   * ## Vector Clock Comparison Results
   * | Result       | Meaning                        | Action                    |
   * |--------------|--------------------------------|---------------------------|
   * | LESS_THAN    | Remote is newer                | Apply (non-conflicting)   |
   * | GREATER_THAN | Local is newer (remote superseded) | Skip remote op       |
   * | EQUAL        | Same op (duplicate)            | Skip remote op            |
   * | CONCURRENT   | True conflict                  | Add to conflicts list     |
   *
   * ## Fast Path Optimization
   * If an entity has no local PENDING ops, there's no conflict possible.
   * Conflicts require concurrent modifications from both sides.
   *
   * @param remoteOps - Remote operations to check for conflicts
   * @param appliedFrontierByEntity - Per-entity vector clocks of applied ops
   * @param retainedOpsByEntity - Per-entity retained (non-rejected) ops from the
   *        same scan as the frontier; reconstructs the local side of no-pending
   *        CONCURRENT crossings (#9073)
   * @returns Object with `nonConflicting` ops to apply and `conflicts` to resolve
   */
  async detectConflicts(
    remoteOps: Operation[],
    appliedFrontierByEntity: Map<string, VectorClock>,
    retainedOpsByEntity: Map<string, Operation[]>,
  ): Promise<ConflictResult> {
    const localPendingOpsByEntity = await this.opLogStore.getUnsyncedByEntity();
    const conflicts: EntityConflict[] = [];
    const nonConflicting: Operation[] = [];

    // Get the snapshot vector clock as a fallback for entities not in the frontier map
    const snapshotVectorClock = await this.vectorClockService.getSnapshotVectorClock();
    const hasNoSnapshotClock =
      !snapshotVectorClock || Object.keys(snapshotVectorClock).length === 0;

    // Get snapshot entity keys to distinguish entities that existed at compaction time
    const snapshotEntityKeys = await this.vectorClockService.getSnapshotEntityKeys();

    // Handle old snapshot format migration
    this._handleOldSnapshotFormat(snapshotEntityKeys);

    // PERF: Process in batches and yield to event loop to prevent UI hangs
    const CONFLICT_CHECK_BATCH_SIZE = 100;
    for (let i = 0; i < remoteOps.length; i++) {
      const remoteOp = remoteOps[i];
      const result = await this.conflictResolutionService.checkOpForConflicts(remoteOp, {
        localPendingOpsByEntity,
        appliedFrontierByEntity,
        retainedOpsByEntity,
        snapshotVectorClock,
        snapshotEntityKeys,
        hasNoSnapshotClock,
      });

      if (result.conflicts.length > 0) {
        conflicts.push(...result.conflicts);
      } else if (!result.isSupersededOrDuplicate) {
        nonConflicting.push(remoteOp);
      }

      // Yield to event loop after each batch to keep UI responsive
      if ((i + 1) % CONFLICT_CHECK_BATCH_SIZE === 0 && i + 1 < remoteOps.length) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
    return reclassifyDominatedTaskPatches(
      remoteOps,
      nonConflicting,
      conflicts,
      localPendingOpsByEntity,
    );
  }

  /**
   * Handles old snapshot format by triggering compaction asynchronously.
   */
  private _handleOldSnapshotFormat(snapshotEntityKeys: Set<string> | undefined): void {
    if (snapshotEntityKeys === undefined) {
      OpLog.warn(
        'RemoteOpsProcessingService: Old snapshot format detected - missing snapshotEntityKeys. Triggering compaction.',
      );
      this.compactionService.compact().catch((err) => {
        OpLog.err('RemoteOpsProcessingService: Failed to compact old snapshot', err);
      });
    }
  }

  /**
   * CHECKPOINT D: Validates state after applying remote operations.
   * If validation fails, attempts repair and creates a REPAIR operation.
   *
   * @param callerHoldsLock - If true, skip lock acquisition in repair operation.
   *        Pass true when calling from within the sp_op_log lock.
   * @returns `true` if state is valid (or was successfully repaired), `false`
   *          otherwise. On failure the SyncSessionValidationService latch is
   *          flipped so the wrapper can refuse to claim IN_SYNC (#7330).
   */
  async validateAfterSync(callerHoldsLock: boolean = false): Promise<boolean> {
    return await this._validateAndFlagSession(
      'sync',
      callerHoldsLock,
      'RemoteOpsProcessingService: State validation failed after sync',
      T.F.SYNC.S.SYNC_VALIDATION_FAILED,
    );
  }

  private async _validateAndFlagSession(
    context: 'sync' | 'partial-apply-failure',
    callerHoldsLock: boolean,
    errorMessage: string,
    snackMessage?: string,
  ): Promise<boolean> {
    const isValid = await this.validateStateService.validateAndRepairCurrentState(
      context,
      { callerHoldsLock },
    );
    if (!isValid) {
      OpLog.err(errorMessage);
      this.sessionValidation.setFailed();
      if (snackMessage) {
        this.snackService.open({
          type: 'ERROR',
          msg: snackMessage,
        });
      }
    }
    return isValid;
  }
}
