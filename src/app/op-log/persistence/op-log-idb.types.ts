import { DBSchema } from 'idb';
import { VectorClock } from '../core/operation.types';
import { ArchiveStoreEntry, OPS_INDEXES, STORE_NAMES } from './db-keys.const';
import type { ImportBackupMeta } from './import-backup-ring.util';
import {
  OpLogMetaEntry,
  StoredOperationLogEntry,
  VectorClockEntry,
} from './operation-log-store-rows';

/** IndexedDB schema of the `SUP_OPS` database, owned by OperationLogStoreService. */
// Note: DBSchema requires literal string keys matching STORE_NAMES values
export interface OpLogDB extends DBSchema {
  [STORE_NAMES.OPS]: {
    key: number; // seq
    value: StoredOperationLogEntry;
    indexes: {
      [OPS_INDEXES.BY_ID]: string;
      [OPS_INDEXES.BY_SYNCED_AT]: number;
      // PERF: Compound index for efficient queries on remote ops by status
      [OPS_INDEXES.BY_SOURCE_AND_STATUS]: [string, string];
    };
  };
  [STORE_NAMES.STATE_CACHE]: {
    key: string;
    value: {
      id: string;
      state: unknown;
      lastAppliedOpSeq: number;
      vectorClock: VectorClock;
      compactedAt: number;
      schemaVersion?: number;
      compactionCounter?: number; // Tracks ops since last compaction (persistent)
      snapshotEntityKeys?: string[]; // Entity keys that existed at compaction time
    };
  };
  /** Undo pointer + metadata ring + full snapshots; see import-backup-ring.util.ts */
  [STORE_NAMES.IMPORT_BACKUP]: {
    key: string;
    value: {
      id: string;
      state?: unknown;
      savedAt?: number;
      backupId?: string;
      entries?: ImportBackupMeta[];
    };
  };
  /**
   * Stores the current vector clock for local changes.
   * This is the single source of truth for the vector clock, updated atomically
   * with operation writes to avoid multiple database transactions per action.
   */
  [STORE_NAMES.VECTOR_CLOCK]: {
    key: string; // SINGLETON_KEY ('current')
    value: VectorClockEntry;
  };
  /**
   * Stores archiveYoung data (recently archived tasks, < 21 days).
   * Migrated from legacy 'pf' database in version 4.
   */
  [STORE_NAMES.ARCHIVE_YOUNG]: {
    key: string; // SINGLETON_KEY ('current')
    value: ArchiveStoreEntry;
  };
  /**
   * Stores archiveOld data (older archived tasks, >= 21 days).
   * Migrated from legacy 'pf' database in version 4.
   */
  [STORE_NAMES.ARCHIVE_OLD]: {
    key: string; // SINGLETON_KEY ('current')
    value: ArchiveStoreEntry;
  };
  /**
   * Stores the sync clientId (device identity). Consolidated from legacy 'pf'
   * in version 6 so destructive-flow rotation joins the atomic transaction in
   * runDestructiveStateReplacement. See issue #7732.
   */
  [STORE_NAMES.CLIENT_ID]: {
    key: string; // SINGLETON_KEY ('current')
    value: string; // the clientId
  };
  /**
   * Stores small derived metadata records. Full-state op refs live here so sync
   * filtering does not need to scan and decode the full ops table every call.
   */
  [STORE_NAMES.META]: {
    key: string;
    value: OpLogMetaEntry;
  };
}
