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
import { VectorClockService } from './vector-clock.service';
import { mergeVectorClocks, VectorClock } from '../../core/util/vector-clock';
import { MAX_VECTOR_CLOCK_SIZE } from '@sp/sync-core';
import { SyncImportConflictData } from './dialog-sync-import-conflict/dialog-sync-import-conflict.component';
import { isExampleTaskCreateOp } from '../validation/is-example-task-op.util';
import { OpLog } from '../../core/log';
import { countAllTasks } from '../../imex/local-backup/backup-ring.util';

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
   * Set only when this device holds meaningful pending work.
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
 * Whether the clocks this device knows cover every count in the REPAIR's clock
 * (the author's own count minus the REPAIR itself). An entry missing locally
 * reads as 0, and a REPAIR clock at the size cap may have lost entries the
 * server pruned, so both err toward asking, never toward skipping.
 *
 * An author count further ahead also asks. It is either edits the author had
 * not uploaded yet, which its upload folds into the snapshot and never sends
 * on their own, or a counter spent on a rejected op such as a stale REPAIR
 * that was rebuilt. The two look the same, and skipping the first would lose
 * those edits, so both ask: a rebuilt REPAIR may ask needlessly (#12203).
 * So may the author's next REPAIR after one this device skipped, as a skipped
 * REPAIR never reaches the local clock.
 */
const clocksCoverRepair = (repair: Operation, knownClocks: VectorClock[]): boolean => {
  if (Object.keys(repair.vectorClock).length >= MAX_VECTOR_CLOCK_SIZE) {
    return false;
  }
  const known = knownClocks.reduce((acc, clock) => mergeVectorClocks(acc, clock), {});
  return Object.entries(repair.vectorClock).every(
    ([clientId, count]) =>
      (known[clientId] ?? 0) >= (clientId === repair.clientId ? count - 1 : count),
  );
};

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
  private vectorClockService = inject(VectorClockService);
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
   * @param options.assumeRepairPrefixHeld - Skip the causal-REPAIR prefix check
   *        (#12203). Only for the pre-apply recheck, which sees the filtered
   *        batch without the prefix and only blocks the apply; the next cycle's
   *        full gate check then runs the prefix check on the whole download.
   */
  async checkIncomingFullStateConflict(
    incomingOps: Operation[],
    options: {
      flushPendingWrites?: boolean;
      isNeverSynced?: boolean;
      preCapturedPendingOps?: OperationLogEntry[];
      assumeRepairPrefixHeld?: boolean;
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

    // An automatic repair must not put the user in front of the import dialog:
    // every answer it offers is wrong here. Force-upload would replace remote
    // state with this device's (destroying the repair and every other device's
    // concurrent work), force-download would discard this device's pending work,
    // and cancel just re-prompts next cycle. Defer the repair instead — this
    // device keeps its work, and its own post-sync repair pass fixes the same
    // shared corruption locally. (#9773) Only if this device holds the ops the
    // repair covers; otherwise skipping it would lose them (#12203).
    if (isCausalRepair(fullStateOp)) {
      if (
        options.assumeRepairPrefixHeld ||
        (await this._holdsRepairPrefix(fullStateOp, incomingOps))
      ) {
        OpLog.normal(
          `SyncImportConflictGateService: Deferring incoming causal REPAIR ` +
            `${fullStateOp.id} from client ${fullStateOp.clientId}; ` +
            `${pendingOps.length} pending local op(s) stay put.`,
        );
        return { ...result, deferredRepairOpId: fullStateOp.id };
      }
      // Skipping it would drop remote ops this device never received, so the
      // user decides instead; the cursor stays put until they do (#12203).
      OpLog.warn(
        `SyncImportConflictGateService: Incoming causal REPAIR ${fullStateOp.id} ` +
          `covers ops this device lacks; asking instead of deferring.`,
      );
    }

    return {
      ...result,
      dialogData: {
        filteredOpCount: pendingOps.length,
        localImportTimestamp: fullStateOp.timestamp ?? Date.now(),
        syncImportReason: fullStateOp.syncImportReason,
        scenario: 'INCOMING_IMPORT',
        isNeverSynced,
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
   * Deferring a causal REPAIR is only safe when this device already holds every
   * op the repair was built from (#9773). The server stops resending that prefix
   * once it is pruned or too long, leaving the REPAIR as its only copy (#12203).
   * Held ops show in this device's clock, in the ops sent ahead of the REPAIR,
   * and in the last full-state op it applied: applying one resets the local
   * clock to a few entries, but its snapshot holds everything its clock counts.
   */
  private async _holdsRepairPrefix(
    repair: Operation,
    incomingOps: Operation[],
  ): Promise<boolean> {
    const opsAhead = incomingOps.slice(0, Math.max(incomingOps.indexOf(repair), 0));
    const lastFullState = (await this.opLogStore.getLatestFullStateOpEntry())?.op;
    return clocksCoverRepair(repair, [
      await this.vectorClockService.getCurrentVectorClock(),
      ...(lastFullState ? [lastFullState.vectorClock] : []),
      ...opsAhead.map((op) => op.vectorClock),
    ]);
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
