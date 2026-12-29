import { deleteDB, openDB } from 'idb';
import { runDbUpgrade } from './db-upgrade';
import { STORE_NAMES } from './db-keys.const';

describe('runDbUpgrade', () => {
  const NAME = 'TEST_DB_UPGRADE';
  afterEach(() => deleteDB(NAME));

  it('creates the stores that are still used', async () => {
    const db = await openDB(NAME, 1, { upgrade: (d) => runDbUpgrade(d) });
    expect([...db.objectStoreNames].sort()).toEqual(
      [
        STORE_NAMES.ARCHIVE_OLD,
        STORE_NAMES.ARCHIVE_YOUNG,
        STORE_NAMES.CLIENT_ID,
        STORE_NAMES.IMPORT_BACKUP,
      ].sort(),
    );
    db.close();
  });

  it('keeps what is there already', async () => {
    const old = await openDB(NAME, 1, { upgrade: (d) => runDbUpgrade(d) });
    await old.put(STORE_NAMES.CLIENT_ID, 'B_abcdef', 'current');
    old.close();
    const db = await openDB(NAME, 2, { upgrade: (d) => runDbUpgrade(d) });
    expect(await db.get(STORE_NAMES.CLIENT_ID, 'current')).toBe('B_abcdef');
    db.close();
  });
});
