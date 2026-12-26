import type { SessionKeyStore, StoredSessionKeys } from '@sp/sync-core';
import type { IDBPDatabase } from 'idb';
import { SyncLog } from '../../core/log';
import {
  openSyncCredentialsDb,
  SYNC_CREDENTIALS_STORE,
  SyncCredentialsDb,
} from '../sync-providers/credential-store.service';

const SESSION_KEYS_DB_KEY = '__sp_derived_sync_keys';

/**
 * A connection per call: the calls are rare, and an open one would block
 * deleting the database.
 */
const withDb = async <T>(
  fn: (db: IDBPDatabase<SyncCredentialsDb>) => Promise<T>,
): Promise<T> => {
  const db = await openSyncCredentialsDb();
  try {
    return await fn(db);
  } finally {
    db.close();
  }
};

/**
 * Keeps derived encryption keys across app starts (#12730). They lie next to the
 * encryption password they come from, in the device-local credentials database
 * that is never synced, exported or backed up.
 */
export const sessionKeyStore: SessionKeyStore = {
  load: () =>
    withDb(
      async (db) =>
        (await db.get(SYNC_CREDENTIALS_STORE, SESSION_KEYS_DB_KEY)) as
          | StoredSessionKeys
          | undefined,
    ),
  save: (keys) =>
    withDb(async (db) => {
      await db.put(SYNC_CREDENTIALS_STORE, keys, SESSION_KEYS_DB_KEY);
    }),
  clear: () => withDb((db) => db.delete(SYNC_CREDENTIALS_STORE, SESSION_KEYS_DB_KEY)),
  onError: (error) => SyncLog.err('Derived encryption keys are not kept', error),
};
