import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import { MatDialog } from '@angular/material/dialog';
import { deepEqual } from '@sp/sync-core';
import { firstValueFrom } from 'rxjs';
import { OperationSyncCapable } from '../sync-providers/provider.interface';
import { OperationLogStoreService } from '../persistence/operation-log-store.service';
import { VectorClockService } from './vector-clock.service';
import { incrementVectorClock, mergeVectorClocks } from '../../core/util/vector-clock';
import { StateSnapshotService } from '../backup/state-snapshot.service';
import { ValidateStateService } from '../validation/validate-state.service';
import { SnackService } from '../../core/snack/snack.service';
import { UserInputWaitStateService } from '../../imex/sync/user-input-wait-state.service';
import { T } from '../../t.const';
import { loadAllData } from '../../root-store/meta/load-all-data.action';
import { CURRENT_SCHEMA_VERSION } from '../persistence/schema-migration.service';
import { ActionType, Operation, OpType, SyncImportReason } from '../core/operation.types';
import { uuidv7 } from '../../util/uuid-v7';
import { OpLog } from '../../core/log';
import { CLIENT_ID_PROVIDER } from '../util/client-id.provider';
import { DialogServerMigrationConfirmComponent } from './dialog-server-migration-confirm/dialog-server-migration-confirm.component';
import { hasMeaningfulStateData } from '../validation/has-meaningful-state-data.util';
import { AppDataComplete, MODEL_CONFIGS } from '../model/model-config';
import { OperationWriteFlushService } from './operation-write-flush.service';
import {
  mayHealRejectedSuperSyncFullState,
  recordRejectedSuperSyncFullStateHeal,
} from './super-sync-rejected-full-state-heal';

const MEANINGFUL_ENTITY_STATE_KEYS = new Set(['task', 'project', 'tag', 'note']);

/**
 * What {@link ServerMigrationService.handleServerMigration} did (#9932).
 * `created` appended a SYNC_IMPORT; `reused_pending` found an unsynced
 * SERVER_MIGRATION import already queued, which still ships the state;
 * `skipped` shipped nothing. What a caller may safely do with each is the
 * caller's policy — see `DownloadOutcome` in core/types/sync-results.types.ts.
 */
export type ServerMigrationOutcome =
  | { kind: 'created'; opId: string }
  | { kind: 'reused_pending' }
  | {
      kind: 'skipped';
      reason: 'server_not_empty' | 'empty_state' | 'validation_failed' | 'no_client_id';
    };

const hasServerMigrationStateData = (state: unknown): boolean => {
  if (!state || typeof state !== 'object') {
    return false;
  }
  const s = state as Record<string, unknown>;

  if (hasMeaningfulStateData(s)) {
    return true;
  }

  for (const [key, config] of Object.entries(MODEL_CONFIGS)) {
    if (MEANINGFUL_ENTITY_STATE_KEYS.has(key)) {
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(s, key) || s[key] === undefined) {
      continue;
    }
    if (!deepEqual(s[key], config.defaultData)) {
      return true;
    }
  }

  return false;
};

/**
 * Service responsible for handling server migration scenarios.
 *
 * ## What is Server Migration?
 * Server migration occurs when a client with existing synced data connects to
 * a new/empty sync server. This can happen when:
 * 1. User switches to a new sync provider
 * 2. Sync server is reset/cleared
 * 3. User restores from a backup on a fresh server
 *
 * ## Why is it needed?
 * Without server migration handling, incremental operations uploaded to the new
 * server would reference entities (tasks, projects, tags) that don't exist on
 * the server, causing sync failures for other clients.
 *
 * ## The Solution
 * When migration is detected, this service creates a SYNC_IMPORT operation
 * containing the full current state. This ensures all entities exist on the
 * server before incremental operations are applied.
 */
@Injectable({
  providedIn: 'root',
})
export class ServerMigrationService {
  private store = inject(Store);
  private opLogStore = inject(OperationLogStoreService);
  private vectorClockService = inject(VectorClockService);
  private validateStateService = inject(ValidateStateService);
  private stateSnapshotService = inject(StateSnapshotService);
  private snackService = inject(SnackService);
  private clientIdProvider = inject(CLIENT_ID_PROVIDER);
  private _matDialog = inject(MatDialog);
  private _userInputWaitState = inject(UserInputWaitStateService);
  private writeFlushService = inject(OperationWriteFlushService);
  /**
   * Automatic seeding re-runs on every sync while the local state fails
   * validation (the client stays blocked rather than stranding its state,
   * #9921), so the error snack is shown once per session; the not-in-sync
   * status stays visible. Reset once a SYNC_IMPORT is created again.
   */
  private _validationFailureNotified = false;

  /**
   * Checks if we're connecting to a new/empty server and handles migration if needed.
   *
   * ## Detection Logic
   * Server migration is detected when ALL of these conditions are true:
   * 1. This is a sync-capable provider (supports operation-based sync)
   * 2. lastServerSeq is 0 (first time connecting to this server)
   * 3. Server is empty (no operations to download)
   * 4. Client has PREVIOUSLY synced operations (not a fresh client)
   *
   * ## Why "previously synced" matters
   * A fresh client with only local (unsynced) ops is NOT a migration scenario.
   * Fresh clients should just upload their ops normally without creating a SYNC_IMPORT.
   *
   * @param syncProvider - The sync provider to check against
   */
  async checkAndHandleMigration(syncProvider: OperationSyncCapable): Promise<void> {
    // Check if lastServerSeq is 0 (first time connecting to this server)
    const lastServerSeq = await syncProvider.getLastServerSeq();
    if (lastServerSeq !== 0) {
      // We've synced with this server before, no migration needed
      return;
    }

    if (await this._skipOrThrowForOutstandingServerMigration(syncProvider)) {
      return;
    }

    // Check if server is empty by doing a minimal download request
    const response = await syncProvider.downloadOps(0, undefined, 1);
    if (response.latestSeq !== 0) {
      // Server has data — check if this is a provider switch with stale syncedAt
      const hasSyncedOps = await this.opLogStore.hasSyncedOps();
      if (hasSyncedOps) {
        const confirmed = await this._confirmMigrationToNonEmptyServer();
        if (confirmed) {
          // The user just asked for this explicitly, so a failure must be reported.
          this._validationFailureNotified = false;
          await this.handleServerMigration(syncProvider, {
            skipServerEmptyCheck: true,
            syncImportReason: 'SERVER_MIGRATION',
          });
        }
      }
      return;
    }

    // CRITICAL: Check if this client has PREVIOUSLY synced operations.
    // A client that has never synced (only local ops) is NOT a migration case.
    // It's just a fresh client that should upload its ops normally.
    const hasSyncedOps = await this.opLogStore.hasSyncedOps();
    if (!hasSyncedOps) {
      OpLog.normal(
        'ServerMigrationService: Empty server detected, but no previously synced ops. ' +
          'This is a fresh client, not a server migration. Proceeding with normal upload.',
      );
      return;
    }

    // Server is empty AND we have PREVIOUSLY SYNCED ops AND lastServerSeq is 0
    // This is a server migration - create SYNC_IMPORT with full state
    OpLog.warn(
      'ServerMigrationService: Server migration detected during upload check. ' +
        'Empty server with previously synced ops. Creating full state SYNC_IMPORT.',
    );
    await this.handleServerMigration(syncProvider);
  }

  /**
   * Handles server migration by creating a SYNC_IMPORT operation with full current state.
   *
   * ## Process
   * 1. Double-check server is still empty (in case another client just uploaded)
   *    - Unless skipServerEmptyCheck is true (for force upload scenarios)
   * 2. Get current state from NgRx store
   * 3. Skip if state is empty (nothing to migrate)
   * 4. Validate and repair state (prevent propagating corruption)
   * 5. Create SYNC_IMPORT operation with full state (with merged vector clocks)
   * 6. Append to operation log for upload
   *
   * ## State Validation
   * Before creating SYNC_IMPORT, the state is validated and repaired if needed.
   * This prevents corrupted state (e.g., orphaned references) from propagating
   * to other clients via the full state import.
   *
   * ## Vector Clock Merging
   * The SYNC_IMPORT's vector clock must dominate ALL existing local operations.
   * We merge all local op clocks to ensure that when SyncImportFilterService
   * compares operations, all pre-import ops are LESS_THAN the import.
   *
   * @param syncProvider - The sync provider to use for double-check
   * @param options - Optional configuration
   * @param options.skipServerEmptyCheck - If true, creates SYNC_IMPORT even if server has data.
   *   Used for "USE_LOCAL" conflict resolution to force overwrite remote with local state.
   * @returns What happened — see {@link ServerMigrationOutcome}.
   */
  async handleServerMigration(
    syncProvider: OperationSyncCapable,
    options?: { skipServerEmptyCheck?: boolean; syncImportReason?: SyncImportReason },
  ): Promise<ServerMigrationOutcome> {
    const isServerMigration =
      (options?.syncImportReason ?? 'SERVER_MIGRATION') === 'SERVER_MIGRATION';
    if (
      isServerMigration &&
      (await this._skipOrThrowForOutstandingServerMigration(syncProvider))
    ) {
      return { kind: 'reused_pending' };
    }

    // Double-check server is still empty (in case another client just uploaded).
    // The final append is deduplicated inside the operation-log mutation barrier.
    // Skip this check when forcing upload (conflict resolution "USE_LOCAL").
    if (!options?.skipServerEmptyCheck) {
      // A server that is down can look empty too (#12876). Asked before the re-read
      // below, so a server that comes back in between is read again, not replaced.
      await syncProvider.assertStorageAnswers?.();
      const freshCheck = await syncProvider.downloadOps(0, undefined, 1);
      if (freshCheck.latestSeq !== 0) {
        OpLog.warn(
          'ServerMigrationService: Server no longer empty, aborting SYNC_IMPORT. ' +
            'Another client may have just uploaded.',
        );
        return { kind: 'skipped', reason: 'server_not_empty' };
      }
    }

    OpLog.warn(
      'ServerMigrationService: Server migration detected. Creating full state SYNC_IMPORT.',
    );

    // Drain already-captured writes, then keep snapshot capture, validation, clock
    // construction, and append behind the same mutation barrier. This makes the
    // full-state operation's local seq an exact cutoff: every earlier op is in the
    // snapshot, and any action captured while this runs is appended afterwards.
    // flushThenRunExclusive owns the flush→lock→recheck retry loop (bounded, so
    // continuous dispatch cannot livelock the migration; it re-triggers on the
    // next sync).
    return this.writeFlushService.flushThenRunExclusive(async () => {
      // Another tab may have appended the same multi-megabyte migration op
      // while this tab was probing the server or waiting for confirmation.
      // Re-check inside the cross-tab operation-log barrier before snapshotting.
      if (
        isServerMigration &&
        (await this._skipOrThrowForOutstandingServerMigration(syncProvider))
      ) {
        return { kind: 'reused_pending' };
      }

      // Get current full state from NgRx store (async to include archives from IndexedDB)
      // Cast to Record for validation compatibility
      let currentState: Record<string, unknown> =
        (await this.stateSnapshotService.getStateSnapshotForOperationLogAsync()) as unknown as Record<
          string,
          unknown
        >;

      // Skip if local state is effectively empty
      if (!hasServerMigrationStateData(currentState)) {
        OpLog.warn(
          'ServerMigrationService: Skipping SYNC_IMPORT - local state is empty.',
        );
        return { kind: 'skipped', reason: 'empty_state' };
      }

      // Validate and repair state before creating SYNC_IMPORT
      // This prevents corrupted state (e.g., orphaned menuTree references) from
      // propagating to other clients via the full state import. Runs inside the
      // sp_op_log lock (flushThenRunExclusive) during automatic sync, so rely on
      // the non-interactive default — no blocking dialog under the lock (#9026).
      const validationResult =
        await this.validateStateService.validateAndRepair(currentState);

      // If state is invalid and couldn't be repaired, abort - don't propagate corruption
      if (!validationResult.isValid) {
        OpLog.err(
          'ServerMigrationService: Cannot create SYNC_IMPORT - state validation failed.',
          validationResult.error || validationResult.crossModelError,
        );
        // A user-driven force upload always reports; only the automatic path is
        // throttled (see _validationFailureNotified).
        if (!isServerMigration || !this._validationFailureNotified) {
          this.snackService.open({
            type: 'ERROR',
            msg: T.F.SYNC.S.SERVER_MIGRATION_VALIDATION_FAILED,
          });
        }
        if (isServerMigration) {
          this._validationFailureNotified = true;
        }
        return { kind: 'skipped', reason: 'validation_failed' };
      }

      // If state was repaired, use the repaired version
      if (validationResult.repairedState) {
        OpLog.warn(
          'ServerMigrationService: State repaired before creating SYNC_IMPORT',
          validationResult.repairSummary,
        );
        currentState = validationResult.repairedState;

        // Also update NgRx store with repaired state so local client is consistent
        this.store.dispatch(
          loadAllData({
            appDataComplete: validationResult.repairedState as AppDataComplete,
          }),
        );
      }

      // Get client ID
      const clientId = await this.clientIdProvider.loadClientId();
      if (!clientId) {
        OpLog.err(
          'ServerMigrationService: Cannot create SYNC_IMPORT - no client ID available.',
        );
        return { kind: 'skipped', reason: 'no_client_id' };
      }

      // Build vector clock by merging ALL local operation clocks.
      // This ensures the SYNC_IMPORT's clock dominates all pre-import ops,
      // so when SyncImportFilterService compares them, all prior ops are
      // LESS_THAN (not CONCURRENT) and can be properly filtered.
      const allLocalOps = await this.opLogStore.getOpsAfterSeq(0);
      let mergedClock = await this.vectorClockService.getCurrentVectorClock();
      for (const entry of allLocalOps) {
        mergedClock = mergeVectorClocks(mergedClock, entry.op.vectorClock);
      }
      // Store-owned pruning (#9096) preserves self — the author of the
      // SYNC_IMPORT built here, whose entry the sync-import filter's rescue
      // predicate reads on peers — and, harmlessly, the author of the stored
      // import this one supersedes.
      const newClock = await this.opLogStore.pruneClockForStorage(
        incrementVectorClock(mergedClock, clientId),
      );

      OpLog.normal(
        `ServerMigrationService: Merged ${allLocalOps.length} local op clocks into SYNC_IMPORT vector clock.`,
      );

      // Create SYNC_IMPORT operation with full state
      // NOTE: Use raw state directly (not wrapped in appDataComplete).
      // The snapshot endpoint expects raw state, and the hydrator handles
      // both formats on extraction.
      const op: Operation = {
        id: uuidv7(),
        actionType: ActionType.LOAD_ALL_DATA,
        opType: OpType.SyncImport,
        entityType: 'ALL',
        payload: currentState,
        clientId,
        vectorClock: newClock,
        timestamp: Date.now(),
        schemaVersion: CURRENT_SCHEMA_VERSION,
        syncImportReason: options?.syncImportReason ?? 'SERVER_MIGRATION',
      };

      // Append to operation log - will be uploaded via snapshot endpoint.
      // The rebasing append also advances the stored vector clock; a plain
      // append left it behind, so this device's next op reused the import's
      // clock and peers that had applied the import skipped it (#11651).
      await this.opLogStore.appendMixedSourceBatchSkipDuplicates([
        { ops: [op], source: 'local' },
      ]);

      OpLog.normal(
        'ServerMigrationService: Created SYNC_IMPORT operation for server migration. ' +
          'Will be uploaded immediately via follow-up upload.',
      );
      this._validationFailureNotified = false;
      return { kind: 'created', opId: op.id };
    });
  }

  private async _skipOrThrowForOutstandingServerMigration(
    syncProvider: OperationSyncCapable,
  ): Promise<boolean> {
    const entries = await this.opLogStore.getOpsAfterSeq(0);
    const existing = [...entries]
      .reverse()
      .find(
        (entry) =>
          entry.source === 'local' &&
          entry.op.opType === OpType.SyncImport &&
          entry.op.syncImportReason === 'SERVER_MIGRATION' &&
          !entry.syncedAt,
      );

    if (!existing) {
      return false;
    }
    if (existing.rejectedAt) {
      // #11344: a file-based remote never rejects a snapshot on its merits, so
      // this rejection is a misclassified upload error from an older version.
      // Seed again from the current state, which includes every later local
      // change. The callers still check the remote first: an empty one gets
      // the new snapshot, a seeded one goes through the usual confirmation.
      // The new full-state op also releases the upload barrier.
      if (syncProvider.providerMode === 'fileSnapshotOps') {
        OpLog.warn(
          `ServerMigrationService: Previous server-migration snapshot ${existing.op.id} ` +
            'was rejected by a file-based provider; seeding again from current state.',
        );
        return false;
      }
      // #11671: the rejection may be a misclassified upload error from a
      // version before v20.1.0. Seed again once per device; a genuine
      // rejection of the new snapshot then stops here as before.
      if (mayHealRejectedSuperSyncFullState(existing.op.id)) {
        recordRejectedSuperSyncFullStateHeal(existing.op.id);
        OpLog.warn(
          `ServerMigrationService: Previous server-migration snapshot ${existing.op.id} ` +
            'was rejected, possibly by an older version; seeding again from current state.',
        );
        return false;
      }
      throw new Error(
        'A previous server-migration snapshot was rejected; refusing to create another snapshot.',
      );
    }

    OpLog.normal(
      'ServerMigrationService: Reusing the existing pending server-migration snapshot.',
    );
    return true;
  }

  /**
   * Shows a confirmation dialog when connecting to a non-empty server with
   * previously synced ops (provider switch scenario).
   */
  private async _confirmMigrationToNonEmptyServer(): Promise<boolean> {
    const stopWaiting = this._userInputWaitState.startWaiting('server-migration-confirm');

    try {
      const dialogRef = this._matDialog.open(DialogServerMigrationConfirmComponent, {
        disableClose: true,
        restoreFocus: true,
      });

      const result = await firstValueFrom(dialogRef.afterClosed());
      return result === true;
    } finally {
      stopWaiting();
    }
  }
}
