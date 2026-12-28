import { beforeAll, describe, expect, it } from 'vitest';
import {
  clearSessionKeyCache,
  decryptBatch,
  deriveKeyForSalt,
  encryptBatch,
  isOwnSalt,
  lockForLink,
  newLinkSecret,
  newTaskSalt,
  saltOfCiphertext,
  setArgon2ParamsForTesting,
  setSessionKeyStore,
  unlockForLink,
  type StoredSessionKeys,
} from '../src';

const PASSWORD = 'invented';

describe('finished keys for an assistant', () => {
  beforeAll(() => setArgon2ParamsForTesting({ memorySize: 8, iterations: 1 }));

  it('puts the given salt in front, and the own one otherwise', async () => {
    const salt = newTaskSalt();
    const [task] = await encryptBatch(['task'], PASSWORD, salt);
    const [login] = await encryptBatch(['login'], PASSWORD);
    expect(saltOfCiphertext(task)).toBe(salt);
    expect(isOwnSalt(saltOfCiphertext(login)!)).toBe(true);
    expect(await decryptBatch([task, login], PASSWORD)).toEqual(['task', 'login']);
    expect(await deriveKeyForSalt(PASSWORD, salt)).not.toBe(
      await deriveKeyForSalt(PASSWORD, saltOfCiphertext(login)!),
    );
  });

  it('gives up a stored salt without the mark, as its key may be handed over', async () => {
    let kept: StoredSessionKeys | undefined;
    const store = {
      load: async () => kept,
      save: async (keys: StoredSessionKeys) => void (kept = keys),
      clear: async () => undefined,
      onError: (e: unknown) => {
        throw e;
      },
    };
    clearSessionKeyCache();
    setSessionKeyStore(store);
    const [before] = await encryptBatch(['a'], PASSWORD);
    await new Promise((r) => setTimeout(r, 50));
    const old = Uint8Array.from({ length: 16 }, (_, i) => i);
    kept = { ...kept!, encryptSalt: old, keys: [{ ...kept!.keys[0], salt: old }] };
    setSessionKeyStore(null);
    clearSessionKeyCache();
    setSessionKeyStore(store);
    const [after] = await encryptBatch(['a'], PASSWORD);
    expect(isOwnSalt(saltOfCiphertext(after)!)).toBe(true);
    expect(saltOfCiphertext(after)).not.toBe(saltOfCiphertext(before));
    setSessionKeyStore(null);
  });

  it('locks for one connection and one purpose', async () => {
    const secret = newLinkSecret();
    const locked = await lockForLink(secret, 'link', 'key a', 'text');
    expect(await unlockForLink(secret, 'link', 'key a', locked)).toBe('text');
    await expect(unlockForLink(secret, 'link', 'key b', locked)).rejects.toThrow();
    await expect(unlockForLink(secret, 'other', 'key a', locked)).rejects.toThrow();
    await expect(
      unlockForLink(newLinkSecret(), 'link', 'key a', locked),
    ).rejects.toThrow();
  });
});
