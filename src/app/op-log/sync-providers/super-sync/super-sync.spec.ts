import { SyncCredentialStore } from '../credential-store.service';
import { createSuperSyncProvider } from './super-sync';

const LAST_SYNCED_ACCOUNT_KEY = 'super_sync_last_synced_account';

const tokenOf = (userId: number, iat = 1): string =>
  `h.${btoa(JSON.stringify({ userId, iat }))}.s`;

describe('createSuperSyncProvider', () => {
  let loadSpy: jasmine.Spy;

  // A new provider each time, as after a restart: only localStorage carries over.
  const signedInAs = (
    accessToken: string,
  ): ReturnType<typeof createSuperSyncProvider> => {
    loadSpy.and.resolveTo({ baseUrl: 'https://sync.example.com', accessToken });
    return createSuperSyncProvider();
  };

  const clearStoredSeqs = (): void =>
    Object.keys(localStorage)
      .filter((key) => key.startsWith('super_sync_last_'))
      .forEach((key) => localStorage.removeItem(key));

  beforeEach(() => {
    clearStoredSeqs();
    loadSpy = spyOn(SyncCredentialStore.prototype, 'load');
  });

  afterEach(clearStoredSeqs);

  it('recognises a return to an earlier account after a restart (#12709)', async () => {
    await signedInAs(tokenOf(1)).setLastServerSeq(5);
    await signedInAs(tokenOf(2)).setLastServerSeq(9);

    expect(await signedInAs(tokenOf(2, 2)).isReturnToEarlierAccount()).toBe(false);
    expect(await signedInAs(tokenOf(1, 2)).isReturnToEarlierAccount()).toBe(true);
  });

  it('reads the last synced account that an unreleased build stored', async () => {
    await signedInAs(tokenOf(1)).setLastServerSeq(5);
    await signedInAs(tokenOf(2)).setLastServerSeq(9);
    const [accountOnly] = localStorage.getItem(LAST_SYNCED_ACCOUNT_KEY)!.split('|');
    localStorage.setItem(LAST_SYNCED_ACCOUNT_KEY, accountOnly);

    expect(await signedInAs(tokenOf(2)).isReturnToEarlierAccount()).toBe(false);
    expect(await signedInAs(tokenOf(1)).isReturnToEarlierAccount()).toBe(true);
  });
});
