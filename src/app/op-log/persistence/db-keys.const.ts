import { DB_SUFFIX } from '../../field-sync/is-field-sync.const';

/**
 * IndexedDB object store and key constants for SUP_OPS database.
 *
 * Single source of truth for database structure.
 * Used by OperationLogStoreService and ArchiveStoreService.
 */

import { ArchiveModel } from '../../features/time-tracking/time-tracking.model';

/** Database name */
export const DB_NAME = `SUP_OPS${DB_SUFFIX}`;

/**
 * Current database schema version.
 *
 * Versions 8–10 are deliberate downgrade barriers. Version 8 protects the
 * `archive_pending` reducer checkpoint, version 9 protects the
 * `reducerRejectedAt` replay quarantine, and version 10 protects schema-v3
 * replacement LWW operations from readers that would treat them as patches.
 * Version 11 removes the obsolete User Profiles data store and therefore also
 * prevents older builds from opening the migrated database.
 */
export const DB_VERSION = 11;

/** Object store names */
export const STORE_NAMES = {
  /** Import backup - stores pre-import state for recovery */
  IMPORT_BACKUP: 'import_backup' as const,
  /** Archive young - recently archived tasks (< 21 days) */
  ARCHIVE_YOUNG: 'archive_young' as const,
  /** Archive old - older archived tasks (>= 21 days) */
  ARCHIVE_OLD: 'archive_old' as const,
  /** Client ID - sync device identity (singleton, key = SINGLETON_KEY) */
  CLIENT_ID: 'client_id' as const,
} as const;

/** Common key used for singleton entries */
export const SINGLETON_KEY = 'current' as const;

/**
 * Entry stored in archive_young or archive_old object stores.
 */
export interface ArchiveStoreEntry {
  id: typeof SINGLETON_KEY;
  data: ArchiveModel;
  lastModified: number;
}
