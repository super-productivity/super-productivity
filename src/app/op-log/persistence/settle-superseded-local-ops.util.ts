import { OPS_INDEXES, STORE_NAMES, FULL_STATE_OPS_META_KEY } from './db-keys.const';
import { OpLogTx } from './op-log-db-adapter';
import {
  StoredOperationLogEntry,
  getOpId,
  getStoredOpType,
} from './operation-log-store-rows';
import { Operation, isFullStateOpType } from '../core/operation.types';
import { buildFullStateOpsMeta, FullStateOpRef } from './full-state-ops-meta';

/**
 * Settles the pending local ops a file-snapshot baseline replaces, inside the
 * baseline transaction so their fate commits with the state replacement.
 *
 * - `rejectOpIds` are marked rejected: they belong to the superseded state.
 * - `keepOpIds` (#10972) are deleted and returned without their seq, in seq
 *   order, for the caller to re-append past the snapshot ops with ids and
 *   clocks unchanged (the caller owns the append so it can report the seqs to
 *   the tab frontier, #9438). The new state cache stops before them, so a
 *   restart replays them on top of the snapshot and they still upload.
 * - `snapshotBaselineOps` (when given) names the adopted snapshot's own ops.
 *   Every OTHER tracked full-state op that is a *superseded* baseline — a synced
 *   local import or a remote import — is retired here, in the same transaction.
 *   A pending unsynced-local overwrite (Keep local / Force) and any rejected or
 *   quarantined op are left untouched. A device that adopts a peer's snapshot
 *   would otherwise keep its own earlier SYNC_IMPORT/FORCE_UPLOAD, whose minimal
 *   locally-built vector clock then makes the peer's later ops look CONCURRENT
 *   and get clean-slate filtered — a silent, permanent drop. The op-path does
 *   the same after storing a remote full-state op (`clearFullStateOpsExcept`); a
 *   file snapshot arrives as replacement state, not an applied op, so it is
 *   retired here. Doing it in-transaction (not a follow-up commit) keeps
 *   adoption and retirement atomic: a crash cannot leave the new baseline
 *   committed with the stale import still filtering.
 *
 * Call after the snapshot's included ops are appended.
 */
export const settleSupersededLocalOpsInTx = async (
  tx: OpLogTx,
  args: {
    rejectOpIds?: readonly string[];
    keepOpIds?: readonly string[];
    rejectedAt: number;
    snapshotBaselineOps?: readonly Operation[];
  },
): Promise<Omit<StoredOperationLogEntry, 'seq'>[]> => {
  for (const opId of args.rejectOpIds ?? []) {
    const rejectEntry = await getEntryById(tx, opId);
    if (rejectEntry) {
      rejectEntry.rejectedAt = args.rejectedAt;
      await tx.put(STORE_NAMES.OPS, rejectEntry);
    }
  }

  const kept: StoredOperationLogEntry[] = [];
  for (const opId of args.keepOpIds ?? []) {
    const entry = await getEntryById(tx, opId);
    if (entry) kept.push(entry);
  }
  const toReappend: Omit<StoredOperationLogEntry, 'seq'>[] = [];
  for (const { seq, ...entry } of kept.sort((a, b) => a.seq - b.seq)) {
    // The id index is unique, so the old row must go before its copy lands.
    await tx.delete(STORE_NAMES.OPS, seq);
    toReappend.push(entry);
  }

  if (args.snapshotBaselineOps) {
    await retireSupersededFullStateOpsInTx(tx, args.snapshotBaselineOps);
  }
  return toReappend;
};

/**
 * Retires full-state ops this adoption supersedes, keeping the adopted
 * snapshot's own full-state ops and never touching a still-pending
 * unsynced-local overwrite or a rejected/quarantined op. Reads the derived meta
 * pointer the store maintains; a ref whose row is gone or is no longer a
 * full-state op is skipped and dropped from the rewritten meta.
 */
const retireSupersededFullStateOpsInTx = async (
  tx: OpLogTx,
  snapshotBaselineOps: readonly Operation[],
): Promise<void> => {
  const keepIds = new Set(
    snapshotBaselineOps.filter((op) => isFullStateOpType(op.opType)).map((op) => op.id),
  );
  const meta = await tx.get<{ refs?: FullStateOpRef[] }>(
    STORE_NAMES.META,
    FULL_STATE_OPS_META_KEY,
  );
  const refs = Array.isArray(meta?.refs) ? meta.refs : [];
  if (refs.length === 0) {
    return;
  }

  const removed = new Set<string>();
  for (const ref of refs) {
    if (keepIds.has(ref.opId)) {
      continue;
    }
    const stored = await tx.get<StoredOperationLogEntry>(STORE_NAMES.OPS, ref.seq);
    if (
      !stored ||
      getOpId(stored.op) !== ref.opId ||
      !isFullStateOpType(getStoredOpType(stored.op))
    ) {
      continue;
    }
    // Keep a still-pending unsynced-local overwrite (Keep local / Force) and any
    // rejected or quarantined op; retire only a superseded synced/remote baseline.
    if (
      stored.rejectedAt !== undefined ||
      stored.reducerRejectedAt !== undefined ||
      (stored.source === 'local' && stored.syncedAt === undefined)
    ) {
      continue;
    }
    await tx.delete(STORE_NAMES.OPS, ref.seq);
    removed.add(ref.opId);
  }
  if (removed.size > 0) {
    await tx.put(
      STORE_NAMES.META,
      buildFullStateOpsMeta(refs.filter((ref) => !removed.has(ref.opId))),
      FULL_STATE_OPS_META_KEY,
    );
  }
};

const getEntryById = (
  tx: OpLogTx,
  opId: string,
): Promise<StoredOperationLogEntry | undefined> =>
  tx.getFromIndex<StoredOperationLogEntry>(STORE_NAMES.OPS, OPS_INDEXES.BY_ID, opId);
