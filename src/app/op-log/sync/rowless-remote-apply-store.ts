import type { RemoteOperationApplyStorePort } from '@sp/sync-core';
import { Operation } from '../core/operation.types';

export interface RowlessRemoteApplyStore {
  store: RemoteOperationApplyStorePort<Operation>;
  /** Ops handed to the reducers without an op-log row, in apply order. */
  getRowlessOps: () => Operation[];
}

// Real seqs are positive (autoincrement), so a negative placeholder can never
// address a stored row.
const hasRow = (seq: number): boolean => seq > 0;

/**
 * Wraps the op-log store for one large remote batch so that only full-state
 * ops get a row. The remote-apply coordinator still sees one seq per op and
 * keeps its ordering checks; the per-op row writes (append, reducer
 * checkpoint, mark applied) are what the wrapper drops for incremental ops.
 *
 * The caller owns durability for `getRowlessOps()`: it must save a state
 * baseline covering them or persist the rows afterwards, and merge their
 * clocks with that write.
 */
export const createRowlessRemoteApplyStore = (
  store: RemoteOperationApplyStorePort<Operation>,
  isFullStateOperation: (op: Operation) => boolean,
  // Ids that already have a row. The store's own duplicate check never sees
  // the rowless ops, so they are skipped here instead (raw rebuilds re-download
  // ops the device already holds).
  knownOpIds: ReadonlySet<string>,
): RowlessRemoteApplyStore => {
  let rowlessOps: Operation[] = [];

  return {
    getRowlessOps: () => rowlessOps,
    store: {
      appendBatchSkipDuplicates: async (ops, source, options) => {
        const stored = await store.appendBatchSkipDuplicates(
          ops.filter(isFullStateOperation),
          source,
          options,
        );
        const storedSeqById = new Map(
          stored.writtenOps.map((op, i) => [op.id, stored.seqs[i]]),
        );
        // A full-state op the store skipped as a duplicate stays skipped.
        const writtenOps = ops.filter((op) =>
          isFullStateOperation(op) ? storedSeqById.has(op.id) : !knownOpIds.has(op.id),
        );
        rowlessOps = writtenOps.filter((op) => !storedSeqById.has(op.id));
        return {
          seqs: writtenOps.map((op, i) => storedSeqById.get(op.id) ?? -(i + 1)),
          writtenOps,
          skippedCount: ops.length - writtenOps.length,
        };
      },
      // Pending rows make the pre-apply merge crash-safe; without a row, a crash
      // after it would leave the clock ahead of the state with nothing to replay.
      mergeRemoteOpClocks: (ops) =>
        store.mergeRemoteOpClocks(ops.filter(isFullStateOperation)),
      // Only stored rows have a status to checkpoint. Rowless reducer failures
      // are reported to the caller through the apply result instead of a
      // rejected row.
      markReducersCommittedAndMergeClocks: (seqs, ops, rejectedOpIds = []) => {
        const rowlessIds = new Set(rowlessOps.map((op) => op.id));
        return store.markReducersCommittedAndMergeClocks(
          seqs.filter(hasRow),
          ops.filter((_, i) => hasRow(seqs[i])),
          rejectedOpIds.filter((id) => !rowlessIds.has(id)),
        );
      },
      markApplied: (seqs) => store.markApplied(seqs.filter(hasRow)),
      markFailed: (opIds) => store.markFailed(opIds),
      clearFullStateOpsExcept: (excludeIds) => store.clearFullStateOpsExcept(excludeIds),
    },
  };
};
