import { inject, Injectable } from '@angular/core';
import { Store } from '@ngrx/store';
import { firstValueFrom } from 'rxjs';
import { takeInterpretableOpPrefix } from './remote-op-block.util';
import {
  SyncImportConflictChange,
  summarizePendingOps,
} from './sync-import-conflict-change-summary.util';
import { selectTaskEntities } from '../../features/tasks/store/task.selectors';
import { OperationLogStoreService } from '../persistence/operation-log-store.service';
import {
  ActionType,
  extractFullStateFromPayload,
  FULL_STATE_OP_TYPES,
  Operation,
  OperationLogEntry,
  OpType,
} from '../core/operation.types';
import { OperationWriteFlushService } from './operation-write-flush.service';
import { SyncImportConflictData } from './dialog-sync-import-conflict/dialog-sync-import-conflict.component';
import { isExampleTaskCreateOp } from '../validation/is-example-task-op.util';
import { OpLog } from '../../core/log';
import { countAllTasks } from '../../imex/local-backup/backup-ring.util';
import type { OperationSyncProviderMode } from '../sync-providers/provider.interface';

/**
 * Enabling/configuring sync on a never-synced client necessarily writes the
 * sync config section before the first download. That setup-only operation is
 * not local user data divergence. Other GLOBAL_CONFIG sections remain protected.
 */
const isInitialSyncSetupOp = (entry: OperationLogEntry): boolean =>
  entry.op.actionType === ActionType.GLOBAL_CONFIG_UPDATE_SECTION &&
  entry.op.opType === OpType.Update &&
  entry.op.entityType === 'GLOBAL_CONFIG' &&
  entry.op.entityId === 'sync';

interface PendingOpClassificationOptions {
  hasCompletedInitialSync: boolean;
}

export interface IncomingFullStateConflictGateResult {
  fullStateOp?: Operation;
  pendingOps: OperationLogEntry[];
  hasMeaningfulPending: boolean;
  discardablePendingOpIds: string[];
  dialogData?: SyncImportConflictData;
  /**
   * Incoming causal REPAIR to skip this cycle rather than prompt for (#9773).
   * Set only when this device holds meaningful pending work and has its base.
   */
  deferredRepairOpId?: string;
}

/**
 * A causal REPAIR proves its snapshot covered the whole server prefix; a legacy
 * one carries no base cursor and proves nothing, so it keeps import handling.
 */
const isCausalRepair = (op: Operation): boolean =>
  op.opType === OpType.Repair && op.repairBaseServerSeq !== undefined;

/**
 * Decides whether an incoming full-state operation would discard meaningful local work.
 *
 * This service intentionally stops at detection: it reads pending local ops and builds
 * dialog data, but leaves dialog display and resolution side effects to
 * OperationLogSyncService. That keeps the same decision usable from both download
 * and piggyback-upload paths without coupling the gate to sync-provider actions.
 */
@Injectable({
  providedIn: 'root',
})
export class SyncImportConflictGateService {
  private opLogStore = inject(OperationLogStoreService);
  private writeFlushService = inject(OperationWriteFlushService);
  private store = inject(Store);

  /**
   * Every pending op is user work unless it is an onboarding example-task create,
   * or the sync-section setup write on a client that has never completed sync.
   * Full-state ops are always meaningful because applying a newer full-state op
   * can invalidate their local import/repair semantics.
   *
   * The lifecycle default is deliberately conservative: a caller that does not
   * know whether initial sync completed must protect startup-entity changes.
   */
  hasMeaningfulPendingOps(
    ops: OperationLogEntry[],
    options: PendingOpClassificationOptions = {
      hasCompletedInitialSync: true,
    },
  ): boolean {
    return ops.some((entry) => {
      if (FULL_STATE_OP_TYPES.has(entry.op.opType as OpType)) {
        return true;
      }
      if (isExampleTaskCreateOp(entry)) {
        return false;
      }
      if (isInitialSyncSetupOp(entry)) {
        return options.hasCompletedInitialSync;
      }
      return true;
    });
  }

  getDiscardablePendingOpIds(
    ops: OperationLogEntry[],
    options: PendingOpClassificationOptions,
  ): string[] {
    return ops
      .filter(
        (entry) =>
          isExampleTaskCreateOp(entry) ||
          (!options.hasCompletedInitialSync && isInitialSyncSetupOp(entry)),
      )
      .map((entry) => entry.op.id);
  }

  /**
   * @param options.preCapturedPendingOps - Exact pending ops selected by the upload
   *        round, unioned with a live read. NOTE: accepted ops of the current round
   *        are still in the live set when this gate runs (acknowledgement is
   *        deferred until piggyback processing commits), so the union is NOT what
   *        protects them. Its own coverage is the narrower set of ops removed from
   *        the live set mid-upload: a local SYNC_IMPORT deleted on
   *        SYNC_IMPORT_EXISTS, full-state ops perma-rejected by the server, and a
   *        concurrent tab marking ops synced between lock release and this read.
   */
  async checkIncomingFullStateConflict(
    incomingOps: Operation[],
    options: {
      flushPendingWrites?: boolean;
      isNeverSynced?: boolean;
      preCapturedPendingOps?: OperationLogEntry[];
      coveredRepairIds?: ReadonlySet<string>;
      providerMode?: OperationSyncProviderMode;
    } = {},
  ): Promise<IncomingFullStateConflictGateResult> {
    // Only the prefix this client can process may prompt: processRemoteOps
    // blocks at the first op with unknown vocabulary (#8764), so a full-state
    // op after it — or one whose own syncImportReason is unknown — must not
    // open a conflict dialog the user cannot evaluate and this client will
    // refuse anyway.
    const fullStateOps = takeInterpretableOpPrefix(incomingOps).filter((op) =>
      FULL_STATE_OP_TYPES.has(op.opType),
    );
    const fullStateOp = fullStateOps[0];

    if (!fullStateOp) {
      return {
        pendingOps: [],
        hasMeaningfulPending: false,
        discardablePendingOpIds: [],
      };
    }

    if (options.flushPendingWrites) {
      // Download can race with captured operations that are not persisted yet.
      // Piggyback upload already flushed before uploading, so callers opt in only
      // when they need this second pre-check flush.
      await this.writeFlushService.flushPendingWrites();
    }

    const livePendingOps = await this.opLogStore.getUnsynced();
    const pendingOps = options.preCapturedPendingOps
      ? this._mergePendingOps(options.preCapturedPendingOps, livePendingOps)
      : livePendingOps;

    // Preserve the cheap example-task-only path. If nothing could be meaningful
    // even for a synced client, there is no reason to read sync history.
    const canContainMeaningfulPending = this.hasMeaningfulPendingOps(pendingOps);
    if (!canContainMeaningfulPending) {
      return {
        fullStateOp,
        pendingOps,
        hasMeaningfulPending: false,
        discardablePendingOpIds: this.getDiscardablePendingOpIds(livePendingOps, {
          hasCompletedInitialSync: true,
        }),
      };
    }

    const isNeverSynced =
      options.isNeverSynced ?? !(await this.opLogStore.hasSyncedOps());
    const classificationOptions = {
      hasCompletedInitialSync: !isNeverSynced,
    };
    const hasMeaningfulPending = this.hasMeaningfulPendingOps(
      pendingOps,
      classificationOptions,
    );
    // Only live pending ops may be rejected. A pre-captured upload snapshot can
    // include ops already acknowledged by the server, which must not be rewritten
    // as rejected locally.
    const discardablePendingOpIds = this.getDiscardablePendingOpIds(
      livePendingOps,
      classificationOptions,
    );

    const result = {
      fullStateOp,
      pendingOps,
      hasMeaningfulPending,
      discardablePendingOpIds,
    };

    if (!hasMeaningfulPending) {
      return result;
    }

    // The local heal can stand in for the repair only when this device has
    // the repair's base. After a fast-forward the snapshot can be the sole
    // source of missing remote edits (#12203).
    const isRepairCatchUp = isCausalRepair(fullStateOp);
    // File snapshots use revision-based sync and cannot skip a SuperSync prefix.
    const canDeferRepair =
      options.providerMode === 'fileSnapshotOps' ||
      options.coveredRepairIds?.has(fullStateOp.id);
    if (isRepairCatchUp && canDeferRepair) {
      OpLog.normal(
        `SyncImportConflictGateService: Deferring incoming causal REPAIR ` +
          `${fullStateOp.id} from client ${fullStateOp.clientId}; ` +
          `${pendingOps.length} pending local op(s) stay put.`,
      );
      return { ...result, deferredRepairOpId: fullStateOp.id };
    }

    return {
      ...result,
      dialogData: {
        filteredOpCount: pendingOps.length,
        localImportTimestamp: fullStateOp.timestamp ?? Date.now(),
        syncImportReason: fullStateOp.syncImportReason,
        scenario: 'INCOMING_IMPORT',
        isNeverSynced,
        ...(isRepairCatchUp ? { isRepairCatchUp: true } : {}),
        // The last full-state op is the state that gets applied. 0 counts as
        // unknown: tasks added after an empty snapshot are missed, and 0 would
        // make any device look vastly bigger than the account.
        accountTaskCount:
          countAllTasks(extractFullStateFromPayload(fullStateOps.at(-1)?.payload)) ||
          undefined,
        ...(await this._buildLocalChanges(pendingOps)),
      },
    };
  }

  /**
   * Lists what the user would lose. Update ops usually carry only the changed
   * fields, so a task that was merely ticked off has no title in the op — fill
   * those from the live task state instead of showing a bare id.
   */
  private async _buildLocalChanges(
    pendingOps: OperationLogEntry[],
  ): Promise<Pick<SyncImportConflictData, 'localChanges' | 'automaticChangeCount'>> {
    const summary = summarizePendingOps(pendingOps);
    if (!summary) {
      return {};
    }
    const { changes, automaticOpCount } = summary;
    const withCount = (
      localChanges: SyncImportConflictChange[],
    ): Pick<SyncImportConflictData, 'localChanges' | 'automaticChangeCount'> => ({
      ...(localChanges.length ? { localChanges } : {}),
      ...(automaticOpCount ? { automaticChangeCount: automaticOpCount } : {}),
    });

    if (!changes.some((c) => c.entityType === 'TASK' && c.entityId && !c.label)) {
      return withCount(changes);
    }

    try {
      const tasks = await firstValueFrom(this.store.select(selectTaskEntities));
      return withCount(
        changes.map((change) => {
          const title =
            change.entityType === 'TASK' && change.entityId && !change.label
              ? tasks[change.entityId]?.title
              : undefined;
          return title ? { ...change, label: title } : change;
        }),
      );
    } catch (e) {
      // Titles are cosmetic; failing to read them must never keep the user from
      // resolving the conflict, so fall back to the unlabelled rows.
      OpLog.warn('SyncImportConflictGateService: could not resolve task titles', e);
      return withCount(changes);
    }
  }

  private _mergePendingOps(
    uploadSnapshot: OperationLogEntry[],
    livePendingOps: OperationLogEntry[],
  ): OperationLogEntry[] {
    const merged = [...uploadSnapshot];
    const seenOpIds = new Set(uploadSnapshot.map((entry) => entry.op.id));

    for (const entry of livePendingOps) {
      if (!seenOpIds.has(entry.op.id)) {
        merged.push(entry);
        seenOpIds.add(entry.op.id);
      }
    }

    return merged;
  }
}
