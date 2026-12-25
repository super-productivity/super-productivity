import {
  LEGACY_PENDING_ORIGINAL_SEQ_MIGRATION_META_KEY,
  LEGACY_PENDING_ORIGINAL_SEQ_MIGRATION_VERSION,
  LEGACY_TERMINAL_REMOTE_FAILURES_MIGRATION_META_KEY,
  LEGACY_TERMINAL_REMOTE_FAILURES_MIGRATION_VERSION,
  STORE_NAMES,
} from './db-keys.const';
import { OpLogTx } from './op-log-db-adapter';
import {
  decodeStoredEntry,
  LegacyPendingOriginalSeqMigrationEntry,
  LegacyTerminalRemoteFailuresMigrationEntry,
  StoredOperationLogEntry,
} from './operation-log-store-rows';
import { isDownloadReissuable } from '../sync/reorder-conflict.util';

/**
 * One-time boot repair for legacy terminal remote failures that were previously
 * marked rejected without `applicationStatus: 'failed'`.
 */
export const recoverLegacyTerminalRemoteFailuresInTx = async (
  tx: OpLogTx,
): Promise<number> => {
  const migration = await tx.get<LegacyTerminalRemoteFailuresMigrationEntry>(
    STORE_NAMES.META,
    LEGACY_TERMINAL_REMOTE_FAILURES_MIGRATION_META_KEY,
  );
  if ((migration?.version ?? 0) >= LEGACY_TERMINAL_REMOTE_FAILURES_MIGRATION_VERSION) {
    return 0;
  }

  let recoveredCount = 0;
  const entries = await tx.getAll<StoredOperationLogEntry>(STORE_NAMES.OPS);
  for (const entry of entries) {
    if (
      entry.source === 'remote' &&
      entry.rejectedAt !== undefined &&
      entry.applicationStatus === undefined &&
      (entry.retryCount ?? 0) >= 4
    ) {
      entry.rejectedAt = undefined;
      entry.applicationStatus = 'failed';
      await tx.put(STORE_NAMES.OPS, entry);
      recoveredCount++;
    }
  }

  await tx.put(
    STORE_NAMES.META,
    {
      version: LEGACY_TERMINAL_REMOTE_FAILURES_MIGRATION_VERSION,
    } satisfies LegacyTerminalRemoteFailuresMigrationEntry,
    LEGACY_TERMINAL_REMOTE_FAILURES_MIGRATION_META_KEY,
  );
  return recoveredCount;
};

/**
 * One-time boot migration for upgrades from builds (e.g. v20.0.0) that moved
 * kept pending local ops past `snapshotIncludedOps` or restored them after a
 * crash-resumed rebuild without stamping `originalSeq` (#12383).
 *
 * Stamps `originalSeq: 0` on every pre-existing active pending local
 * `isDownloadReissuable` op lacking `originalSeq`, forcing one safe full-log
 * scan on the first post-upgrade `reissueCrossedPendingReorders()` call while
 * leaving unrelated pending ops (e.g. time deltas) untouched and keeping zero
 * write overhead on newly captured local ops.
 */
export const stampLegacyPendingOriginalSeqInTx = async (tx: OpLogTx): Promise<number> => {
  const migration = await tx.get<LegacyPendingOriginalSeqMigrationEntry>(
    STORE_NAMES.META,
    LEGACY_PENDING_ORIGINAL_SEQ_MIGRATION_META_KEY,
  );
  if ((migration?.version ?? 0) >= LEGACY_PENDING_ORIGINAL_SEQ_MIGRATION_VERSION) {
    return 0;
  }

  let stampedCount = 0;
  const entries = await tx.getAll<StoredOperationLogEntry>(STORE_NAMES.OPS);
  for (const entry of entries) {
    if (
      entry.source === 'local' &&
      entry.syncedAt === undefined &&
      entry.rejectedAt === undefined &&
      entry.reducerRejectedAt === undefined &&
      entry.originalSeq === undefined &&
      isDownloadReissuable(decodeStoredEntry(entry).op)
    ) {
      entry.originalSeq = 0;
      await tx.put(STORE_NAMES.OPS, entry);
      stampedCount++;
    }
  }

  await tx.put(
    STORE_NAMES.META,
    {
      version: LEGACY_PENDING_ORIGINAL_SEQ_MIGRATION_VERSION,
    } satisfies LegacyPendingOriginalSeqMigrationEntry,
    LEGACY_PENDING_ORIGINAL_SEQ_MIGRATION_META_KEY,
  );
  return stampedCount;
};
