import { inject, Injectable } from '@angular/core';
import type { RemoteOperationApplyStorePort } from '@sp/sync-core';
import { OpLog } from '../../core/log';
import { isFullStateOpType, Operation } from '../core/operation.types';
import { OperationLogSnapshotService } from '../persistence/operation-log-snapshot.service';
import { OperationLogStoreService } from '../persistence/operation-log-store.service';
import { createRowlessRemoteApplyStore } from './rowless-remote-apply-store';

/**
 * Smaller batches keep their rows: the row cost is negligible there, and the
 * rows feed conflict detection on later syncs.
 */
export const ROWLESS_CATCH_UP_MIN_OPS = 5000;

const isFullStateOp = (op: Operation): boolean => isFullStateOpType(op.opType);

interface RemoteApplyOutcome {
  failedOp?: unknown;
  reducerFailures?: unknown[];
}

/**
 * Speeds up a long catch-up (a new device joining a long history, or one long
 * offline): a large
 * remote batch is replayed without its per-op rows (three IndexedDB writes per
 * op, ~90% of the time) and one state cache is saved instead. The cache save
 * also merges the batch's clocks and records its op ids in the same
 * transaction: a crash before it leaves neither the state nor the clock ahead,
 * a re-download before the provider cursor is durable skips the ops like it
 * skips rows, and the device counts as synced. When the cache cannot be saved,
 * the rows are written after the fact.
 *
 * Accepted limit: after a failed archive side effect, a thrown apply, or a
 * reducer rejection when the cache save was skipped (e.g. the user acted during
 * the apply), the batch is written as pending rows, which blocks sync until the next start
 * (startup replays them on the unchanged cache); ordinary rows retry the
 * archive work in-session. Both are rare storage failures.
 *
 * Accepted limit: the #9140 replay fallback (a build that cannot load the
 * state cache) rebuilds without these ops, as it already does for any synced
 * op once compaction has pruned its row; it persists nothing, so a fixed build
 * loads the intact cache again.
 */
@Injectable({ providedIn: 'root' })
export class RowlessCatchUpService {
  private opLogStore = inject(OperationLogStoreService);
  private snapshotService = inject(OperationLogSnapshotService);

  /**
   * Runs `applyWith` against the store to use for `ops`. The caller must hold
   * the OPERATION_LOG lock, as every remote apply does.
   *
   * @param isAllowed Only the ordinary download allows it; other paths (e.g.
   *   the USE_REMOTE rebuild) have their own crash recovery built on rows.
   */
  async apply<T extends RemoteApplyOutcome>(
    ops: Operation[],
    applyWith: (store: RemoteOperationApplyStorePort<Operation>) => Promise<T>,
    isAllowed: boolean,
  ): Promise<T> {
    if (!isAllowed || !this._isEligible(ops)) {
      return applyWith(this.opLogStore);
    }
    const rowless = createRowlessRemoteApplyStore(
      this.opLogStore,
      isFullStateOp,
      await this.opLogStore.getAppliedOpIds(),
    );
    let result: T;
    try {
      result = await applyWith(rowless.store);
    } catch (applyError) {
      await this._persistRowsKeepingPrimaryError(rowless.getRowlessOps());
      throw applyError;
    }
    await this._makeDurable(rowless.getRowlessOps(), result);
    return result;
  }

  private _isEligible(ops: Operation[]): boolean {
    return (
      ops.length >= ROWLESS_CATCH_UP_MIN_OPS &&
      // Rows written after the fact land behind the batch's full-state row. That
      // only matches the apply order when nothing was applied before that op.
      !ops.some((op, i) => i > 0 && isFullStateOp(op))
    );
  }

  /**
   * A reducer-rejected op stays out of the saved state and in the ledger, the
   * same outcome as its quarantined row on the ordinary path.
   */
  private async _makeDurable(
    ops: Operation[],
    result: RemoteApplyOutcome,
  ): Promise<void> {
    if (ops.length === 0) {
      return;
    }
    if (!result.failedOp && (await this._saveBaseline(ops))) {
      OpLog.normal(
        `RowlessCatchUpService: Saved one state cache instead of ${ops.length} op rows`,
      );
      return;
    }
    await this._writeRows(ops, !result.failedOp && !result.reducerFailures?.length);
  }

  /**
   * Same order as an ordinary remote apply: pending rows, clock merge, then
   * applied. A crash at any point leaves pending rows that startup replays on
   * the unchanged state cache, never a clock ahead of or behind the state. Not
   * fully applied ops stay pending, so that replay quarantines a rejected op.
   */
  private async _writeRows(ops: Operation[], isFullyApplied: boolean): Promise<void> {
    const { seqs } = await this.opLogStore.appendBatchSkipDuplicates(ops, 'remote', {
      pendingApply: true,
    });
    await this.opLogStore.mergeRemoteOpClocks(ops);
    if (isFullyApplied) {
      await this.opLogStore.markApplied(seqs);
    }
  }

  private async _saveBaseline(ops: Operation[]): Promise<boolean> {
    try {
      // Same rule as compaction: a state cache must not advance past remote
      // rows whose reducers have not committed.
      if ((await this.opLogStore.getPendingRemoteOps()).length > 0) {
        return false;
      }
      return await this.snapshotService.saveCurrentStateAsSnapshotInLock(ops);
    } catch (e) {
      OpLog.warn('RowlessCatchUpService: State cache save failed; keeping op rows', {
        name: (e as Error | undefined)?.name,
      });
      return false;
    }
  }

  /**
   * After a thrown apply the reducers may or may not have run. Pending rows
   * cover both: they stop a re-download from applying the ops again in this
   * session and make the next startup replay them.
   */
  private async _persistRowsKeepingPrimaryError(ops: Operation[]): Promise<void> {
    try {
      await this._writeRows(ops, false);
    } catch (e) {
      OpLog.err('RowlessCatchUpService: Could not persist op rows after apply error', {
        name: (e as Error | undefined)?.name,
      });
    }
  }
}
