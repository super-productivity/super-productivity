import {
  clearSessionKeyCache,
  encrypt,
  setArgon2ParamsForTesting,
  setSessionKeyStore,
} from '@sp/sync-core';
import { SyncCredentialStore } from '../sync-providers/credential-store.service';
import { SyncProviderId } from '../sync-providers/provider.const';
import { sessionKeyStore } from './session-key-store';

const saltOf = (ciphertext: string): string => atob(ciphertext).slice(0, 16);

describe('sessionKeyStore', () => {
  beforeEach(async () => {
    setArgon2ParamsForTesting({ parallelism: 1, memorySize: 8, iterations: 1 });
    clearSessionKeyCache();
    await sessionKeyStore.clear();
    setSessionKeyStore(sessionKeyStore);
  });

  afterEach(async () => {
    setSessionKeyStore(null);
    clearSessionKeyCache();
    setArgon2ParamsForTesting();
    await sessionKeyStore.clear();
  });

  const waitUntilStored = async (): Promise<void> => {
    while (!(await sessionKeyStore.load())) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  };

  it('keeps the encryption salt across app starts in IndexedDB', async () => {
    const before = await encrypt('a', 'password');
    await waitUntilStored();
    // An app start: memory is empty, the database is not.
    setSessionKeyStore(null);
    clearSessionKeyCache();
    setSessionKeyStore(sessionKeyStore);

    expect(saltOf(await encrypt('b', 'password'))).toBe(saltOf(before));
  });

  it('leaves the provider credentials in the same database alone', async () => {
    const credentials = new SyncCredentialStore(SyncProviderId.WebDAV);
    const cfg = { baseUrl: 'https://example.com', userName: 'u', password: 'p' };
    await credentials.setComplete({ ...cfg, syncFolderPath: '/' });
    await encrypt('a', 'password');
    await waitUntilStored();
    await sessionKeyStore.clear();

    credentials.invalidateInMemoryCache();
    expect(await credentials.load()).toEqual(jasmine.objectContaining(cfg));
    await credentials.clear();
  });
});
