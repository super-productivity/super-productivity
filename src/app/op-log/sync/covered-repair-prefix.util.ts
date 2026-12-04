import { OpType } from '../core/operation.types';
import type { ServerSyncOperation } from '../sync-providers/provider.interface';

/**
 * Record checkpoints whose base is covered by the persisted cursor and a
 * contiguous prefix of the current batch. Call with the wire rows before
 * filtering already-applied operations. A jump (including one caused by
 * excluded own operations) cannot prove coverage, even when gapDetected is false.
 */
export const collectCoveredRepairPrefixes = (
  coveredThrough: number,
  rows: readonly ServerSyncOperation[],
  coveredRepairIds: Set<string>,
): number => {
  for (const { op, serverSeq } of rows) {
    if (
      op.opType === OpType.Repair &&
      op.repairBaseServerSeq !== undefined &&
      op.repairBaseServerSeq <= coveredThrough
    ) {
      coveredRepairIds.add(op.id);
    }
    if (serverSeq === coveredThrough + 1) {
      coveredThrough = serverSeq;
    }
  }
  return coveredThrough;
};
