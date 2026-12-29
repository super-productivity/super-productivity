import { IDBPDatabase } from 'idb';
import { STORE_NAMES } from './db-keys.const';

/**
 * Used by everything that opens this database, because only the first one to open it
 * creates the stores. It still has the stores of the old sync where a device had them.
 */
export const runDbUpgrade = (db: IDBPDatabase<any>): void => {
  for (const name of [
    STORE_NAMES.IMPORT_BACKUP,
    STORE_NAMES.ARCHIVE_YOUNG,
    STORE_NAMES.ARCHIVE_OLD,
  ])
    if (!db.objectStoreNames.contains(name))
      db.createObjectStore(name, { keyPath: 'id' });
  if (!db.objectStoreNames.contains(STORE_NAMES.CLIENT_ID))
    db.createObjectStore(STORE_NAMES.CLIENT_ID);
};
