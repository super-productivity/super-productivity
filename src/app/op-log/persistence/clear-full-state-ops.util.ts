import { isFullStateOpType } from '../core/operation.types';
import { FULL_STATE_OPS_META_KEY, STORE_NAMES } from './db-keys.const';
import { buildFullStateOpsMeta, FullStateOpsMetaEntry } from './full-state-ops-meta';
import { OpLogTx } from './op-log-db-adapter';
import {
  getOpId,
  getStoredOpType,
  StoredOperationLogEntry,
} from './operation-log-store-rows';

/**
 * Deletes every tracked full-state op except `keepIds` and returns how many. Used by
 * both ways to take over another device's state: applying its full-state op, and
 * adopting its file snapshot.
 *
 * That includes rejected ones. A rejected full-state op blocks uploads until a newer
 * one supersedes it (`OperationLogUploadService._getRejectedFullStateBarrier`), so
 * keeping it while deleting the newer one would block them again.
 */
export const clearFullStateOpsExceptInTx = async (
  tx: OpLogTx,
  meta: FullStateOpsMetaEntry,
  keepIds: readonly string[],
): Promise<number> => {
  const keepIdSet = new Set(keepIds);
  const refsToDelete = meta.refs.filter((ref) => !keepIdSet.has(ref.opId));
  if (refsToDelete.length === 0) {
    return 0;
  }

  let deletedCount = 0;
  for (const ref of refsToDelete) {
    const stored = await tx.get<StoredOperationLogEntry>(STORE_NAMES.OPS, ref.seq);
    if (
      stored &&
      getOpId(stored.op) === ref.opId &&
      isFullStateOpType(getStoredOpType(stored.op))
    ) {
      await tx.delete(STORE_NAMES.OPS, ref.seq);
      deletedCount++;
    }
  }
  await tx.put(
    STORE_NAMES.META,
    buildFullStateOpsMeta(meta.refs.filter((ref) => keepIdSet.has(ref.opId))),
    FULL_STATE_OPS_META_KEY,
  );
  return deletedCount;
};
