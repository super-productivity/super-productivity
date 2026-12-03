import type { Operation, VectorClock } from '../core/operation.types';
import type { CheckpointRebaseState } from '../core/checkpoint-rebase.types';
import {
  STORE_NAMES,
  SINGLETON_KEY,
  CATCH_UP_LEDGER_META_KEY,
  FULL_STATE_OPS_META_KEY,
  RAW_REBUILD_INCOMPLETE_META_KEY,
  RAW_REBUILD_RECOVERY_META_KEY,
  type ArchiveStoreEntry,
} from './db-keys.const';
import type { ImportBackupRef } from './import-backup-ring.util';
import type { OpLogTx } from './op-log-db-adapter';
import type { RawRebuildIncompleteEntry } from './operation-log-store-rows';
import { buildFullStateOpsMeta } from './full-state-ops-meta';

export interface RemoteStateReplacement {
  baselineState: unknown;
  vectorClock: VectorClock;
  schemaVersion: number;
  snapshotEntityKeys: string[];
  archiveYoung: ArchiveStoreEntry['data'];
  archiveOld: ArchiveStoreEntry['data'];
  preservedLocalOps?: Operation[];
  backupRef?: ImportBackupRef;
  checkpointRebase?: CheckpointRebaseState;
}

export const writeRemoteStateReplacement = async (
  tx: OpLogTx,
  opts: RemoteStateReplacement,
  now: number,
): Promise<void> => {
  if (opts.backupRef) {
    const currentBackup = await tx.get<{ backupId?: string }>(
      STORE_NAMES.IMPORT_BACKUP,
      SINGLETON_KEY,
    );
    if (currentBackup?.backupId !== opts.backupRef.backupId) {
      throw new Error('Pre-replace backup was superseded before remote replacement.');
    }
  }
  await tx.clear(STORE_NAMES.OPS);
  // The ledger stands in for rows, so it goes with them.
  await tx.delete(STORE_NAMES.META, CATCH_UP_LEDGER_META_KEY);
  await tx.put(STORE_NAMES.META, buildFullStateOpsMeta([]), FULL_STATE_OPS_META_KEY);
  // Set atomically with the replacement; the caller clears it after
  // the post-replacement replay commits. A crash in between leaves the
  // marker set so the next sync redoes the raw rebuild instead of a
  // normal download (which excludes this client's own ops).
  await tx.put(
    STORE_NAMES.META,
    {
      incomplete: true,
      startedAt: now,
      preservedLocalOps: opts.preservedLocalOps ?? [],
      backupRef: opts.backupRef,
      ...(opts.checkpointRebase ? { checkpointRebase: opts.checkpointRebase } : {}),
    } satisfies RawRebuildIncompleteEntry,
    RAW_REBUILD_INCOMPLETE_META_KEY,
  );
  // A new replacement supersedes any earlier completed-rebuild Undo.
  // The new backup token becomes authoritative only on completion.
  await tx.delete(STORE_NAMES.META, RAW_REBUILD_RECOVERY_META_KEY);
  await tx.put(STORE_NAMES.STATE_CACHE, {
    id: SINGLETON_KEY,
    state: opts.baselineState,
    lastAppliedOpSeq: 0,
    vectorClock: opts.vectorClock,
    compactedAt: now,
    schemaVersion: opts.schemaVersion,
    snapshotEntityKeys: opts.snapshotEntityKeys,
  });
  await tx.put(
    STORE_NAMES.VECTOR_CLOCK,
    { clock: opts.vectorClock, lastUpdate: now },
    SINGLETON_KEY,
  );
  await tx.put(STORE_NAMES.ARCHIVE_YOUNG, {
    id: SINGLETON_KEY,
    data: opts.archiveYoung,
    lastModified: now,
  });
  await tx.put(STORE_NAMES.ARCHIVE_OLD, {
    id: SINGLETON_KEY,
    data: opts.archiveOld,
    lastModified: now,
  });
};
