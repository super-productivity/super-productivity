import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
// Spec imports only from the barrel so the public-API contract is the
// single tested surface.
import {
  DecryptFailedError,
  WebCryptoNotAvailableError,
  clearSessionKeyCache,
  decrypt,
  decryptBatch,
  decryptBatchSettled,
  deriveKeyFromPassword,
  encrypt,
  encryptBatch,
  getArgon2Params,
  getSessionKeyCacheStats,
  setSessionKeyStore,
  type SessionKeyStore,
  type StoredSessionKeys,
  isCryptoSubtleAvailable,
  setArgon2ParamsForTesting,
  setLegacyKdfWarningHandler,
} from '../src';

const PASSWORD = 'super_secret_password';
const DATA = 'some very secret data';

// Helper: simulate legacy PBKDF2 ciphertext (password-as-salt, 1000 iter SHA-256)
const encryptLegacy = async (data: string, password: string): Promise<string> => {
  const ALGO = 'AES-GCM';
  const IV_LEN = 12;
  const enc = new TextEncoder();
  const passwordBuffer = enc.encode(password);
  const subtle = globalThis.crypto.subtle;
  const keyMaterial = await subtle.importKey(
    'raw',
    passwordBuffer,
    { name: 'PBKDF2' },
    false,
    ['deriveBits', 'deriveKey'],
  );
  const key = await subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: enc.encode(password),
      iterations: 1000,
      hash: 'SHA-256',
    },
    keyMaterial,
    { name: ALGO, length: 256 },
    true,
    ['encrypt', 'decrypt'],
  );
  const dataBuffer = enc.encode(data);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_LEN));
  const encryptedContent = await subtle.encrypt({ name: ALGO, iv }, key, dataBuffer);

  const buffer = new Uint8Array(IV_LEN + encryptedContent.byteLength);
  buffer.set(iv, 0);
  buffer.set(new Uint8Array(encryptedContent), IV_LEN);

  let binary = '';
  for (let i = 0; i < buffer.length; i++) {
    binary += String.fromCharCode(buffer[i]);
  }
  return btoa(binary);
};

const extractSaltHex = (base64: string): string => {
  const binary = atob(base64);
  let hex = '';
  for (let i = 0; i < 16; i++) {
    hex += binary.charCodeAt(i).toString(16).padStart(2, '0');
  }
  return hex;
};

describe('encryption', () => {
  beforeAll(() => {
    setArgon2ParamsForTesting({ parallelism: 1, memorySize: 8, iterations: 1 });
  });

  afterAll(() => {
    setArgon2ParamsForTesting();
  });

  beforeEach(() => {
    clearSessionKeyCache();
  });

  afterEach(() => {
    clearSessionKeyCache();
    setLegacyKdfWarningHandler(null);
  });

  it('exposes Web Crypto availability check', () => {
    expect(typeof isCryptoSubtleAvailable()).toBe('boolean');
  });

  it('round-trips encrypt → decrypt with the same password', async () => {
    const encrypted = await encrypt(DATA, PASSWORD);
    expect(encrypted).not.toBe(DATA);
    await expect(decrypt(encrypted, PASSWORD)).resolves.toBe(DATA);
  });

  it('fails to decrypt with the wrong password', async () => {
    const encrypted = await encrypt(DATA, PASSWORD);
    await expect(decrypt(encrypted, 'wrong_password')).rejects.toBeDefined();
  });

  describe('Argon2 failure diagnostics when the legacy fallback also fails (#4514)', () => {
    afterEach(() => {
      setArgon2ParamsForTesting({ parallelism: 1, memorySize: 8, iterations: 1 });
    });

    it('reports the AES step and both error names for a wrong password', async () => {
      const encrypted = await encrypt(DATA, PASSWORD);
      const err = await decrypt(encrypted, 'wrong_password').catch((e: unknown) => e);

      expect(err).toBeInstanceOf(DecryptFailedError);
      const failure = err as DecryptFailedError;
      expect(failure.primaryStage).toBe('aes');
      expect(failure.primaryError.name).toBe('OperationError');
      expect(failure.fallbackError.name).toBe('OperationError');
      expect(failure.message).not.toContain('wrong_password');
      expect(failure.message).not.toContain(PASSWORD);
    });

    it('reports a key-derivation failure instead of hiding it behind the legacy error', async () => {
      const encrypted = await encrypt(DATA, PASSWORD);
      clearSessionKeyCache();
      // hash-wasm rejects memorySize < 8 * parallelism before deriving.
      setArgon2ParamsForTesting({ parallelism: 2, memorySize: 8, iterations: 1 });

      const err = await decrypt(encrypted, PASSWORD).catch((e: unknown) => e);

      expect(err).toBeInstanceOf(DecryptFailedError);
      const failure = err as DecryptFailedError;
      expect(failure.primaryStage).toBe('kdf');
      expect(failure.primaryError.name).toBe('Error');
      expect(failure.fallbackError.name).toBe('OperationError');
      expect(failure.message).toContain('argon2id kdf step');
      expect(failure.message).toMatch(/memory/i);
      expect(failure.message).not.toContain(PASSWORD);
    });

    it('reports the AES step from decryptBatch for a wrong password', async () => {
      const encrypted = await encryptBatch([DATA], PASSWORD);
      const err = await decryptBatch(encrypted, 'wrong_password').catch(
        (e: unknown) => e,
      );

      expect(err).toBeInstanceOf(DecryptFailedError);
      expect((err as DecryptFailedError).primaryStage).toBe('aes');
    });
  });

  describe('Legacy PBKDF2 compatibility', () => {
    it('decrypts data encrypted with legacy PBKDF2', async () => {
      const legacy = await encryptLegacy(DATA, PASSWORD);
      await expect(decrypt(legacy, PASSWORD)).resolves.toBe(DATA);
    });

    it('invokes the legacy-KDF warning handler on legacy decrypt', async () => {
      let calls = 0;
      setLegacyKdfWarningHandler(() => {
        calls += 1;
      });

      const legacy = await encryptLegacy(DATA, PASSWORD);
      await decrypt(legacy, PASSWORD);

      expect(calls).toBeGreaterThan(0);
    });

    it('does not invoke the handler for Argon2id decrypts', async () => {
      let calls = 0;
      setLegacyKdfWarningHandler(() => {
        calls += 1;
      });

      const encrypted = await encrypt(DATA, PASSWORD);
      await decrypt(encrypted, PASSWORD);

      expect(calls).toBe(0);
    });
  });

  describe('Argon2 params', () => {
    it('getArgon2Params returns the active params snapshot', () => {
      const params = getArgon2Params();
      expect(params).toMatchObject({
        parallelism: 1,
        memorySize: 8,
        iterations: 1,
      });
    });

    it('getArgon2Params returns a copy, not the live object', () => {
      const a = getArgon2Params();
      const b = getArgon2Params();
      expect(a).not.toBe(b);
    });
  });

  describe('Batch encryption', () => {
    const ITEMS = ['item1', 'item2', 'item3', 'item with special chars: 日本語 🎉'];

    it('round-trips a batch', async () => {
      const encrypted = await encryptBatch(ITEMS, PASSWORD);
      expect(encrypted.length).toBe(ITEMS.length);
      const decrypted = await decryptBatch(encrypted, PASSWORD);
      expect(decrypted).toEqual(ITEMS);
    });

    it('returns empty array for empty input', async () => {
      await expect(encryptBatch([], PASSWORD)).resolves.toEqual([]);
      await expect(decryptBatch([], PASSWORD)).resolves.toEqual([]);
    });

    it('produces ciphertext compatible with single-item decrypt', async () => {
      const [ct] = await encryptBatch([DATA], PASSWORD);
      await expect(decrypt(ct, PASSWORD)).resolves.toBe(DATA);
    });

    it('uses the same salt for all items in a batch', async () => {
      const encrypted = await encryptBatch(['a', 'b', 'c'], PASSWORD);
      const s0 = extractSaltHex(encrypted[0]);
      expect(extractSaltHex(encrypted[1])).toBe(s0);
      expect(extractSaltHex(encrypted[2])).toBe(s0);
    });

    it('reuses cached salt across separate batch calls with same password', async () => {
      const a = await encryptBatch(['a'], PASSWORD);
      const b = await encryptBatch(['b'], PASSWORD);
      expect(extractSaltHex(a[0])).toBe(extractSaltHex(b[0]));
    });

    it('uses different salts for different passwords', async () => {
      const a = await encryptBatch(['a'], PASSWORD);
      clearSessionKeyCache();
      const b = await encryptBatch(['b'], 'different_password');
      expect(extractSaltHex(a[0])).not.toBe(extractSaltHex(b[0]));
    });

    it('decrypts mixed batches with different salts', async () => {
      const b1 = await encryptBatch(['a', 'b'], PASSWORD);
      clearSessionKeyCache();
      const b2 = await encryptBatch(['c'], PASSWORD);
      const individual = await encrypt('d', PASSWORD);

      const decrypted = await decryptBatch([...b1, ...b2, individual], PASSWORD);
      expect(decrypted).toEqual(['a', 'b', 'c', 'd']);
    });

    it('fails with wrong password', async () => {
      const encrypted = await encryptBatch(ITEMS, PASSWORD);
      await expect(decryptBatch(encrypted, 'wrong_password')).rejects.toBeDefined();
    });

    it('throws on corrupted data instead of falling back to legacy', async () => {
      const [encrypted] = await encryptBatch(['test data'], PASSWORD);
      const corrupted = encrypted.slice(0, 30) + 'XXXX' + encrypted.slice(34);
      await expect(decryptBatch([corrupted], PASSWORD)).rejects.toBeDefined();
    });

    it('decrypts legacy PBKDF2 entries in batch', async () => {
      const legacy = await encryptLegacy(DATA, PASSWORD);
      await expect(decryptBatch([legacy], PASSWORD)).resolves.toEqual([DATA]);
    });

    it('decrypts mixed legacy + Argon2 in same batch and preserves order', async () => {
      const legacy1 = await encryptLegacy('legacy item 1', PASSWORD);
      const legacy2 = await encryptLegacy('legacy item 2', PASSWORD);
      const argon2 = await encryptBatch(['argon2 item 1', 'argon2 item 2'], PASSWORD);

      const mixed = [legacy1, argon2[0], legacy2, argon2[1]];
      const decrypted = await decryptBatch(mixed, PASSWORD);

      expect(decrypted).toEqual([
        'legacy item 1',
        'argon2 item 1',
        'legacy item 2',
        'argon2 item 2',
      ]);
    });

    it('handles large batches and preserves order', async () => {
      const items = Array.from({ length: 50 }, (_, i) => `item-${i}`);
      const encrypted = await encryptBatch(items, PASSWORD);
      const decrypted = await decryptBatch(encrypted, PASSWORD);
      expect(decrypted.length).toBe(50);
      expect(decrypted[0]).toBe('item-0');
      expect(decrypted[49]).toBe('item-49');
    });

    // SESSION_DECRYPT_CACHE_MAX_SIZE is 100; if a batch contains more unique
    // salts than the LRU cache can hold, early derivations get evicted before
    // Phase 3 reads them. The implementation keeps derived keys in a
    // batch-local map to keep this safe.
    it('decrypts batches with more unique salts than the LRU cache holds', async () => {
      clearSessionKeyCache();
      const COUNT = 120;
      const items = Array.from({ length: COUNT }, (_, i) => `item-${i}`);
      const encrypted: string[] = [];
      for (let i = 0; i < COUNT; i++) {
        // Fresh cache per item → fresh salt → unique salt per ciphertext
        clearSessionKeyCache();
        encrypted.push(await encrypt(items[i], PASSWORD));
      }
      const decrypted = await decryptBatch(encrypted, PASSWORD);
      expect(decrypted).toEqual(items);
    });
  });

  describe('decryptBatchSettled', () => {
    it('returns an empty result for an empty batch', async () => {
      await expect(decryptBatchSettled([], PASSWORD)).resolves.toEqual([]);
    });

    it('settles ok and corrupt items independently, preserving order', async () => {
      const encrypted = await encryptBatch(['item-0', 'item-1', 'item-2'], PASSWORD);
      const corrupted = encrypted[1].slice(0, 30) + 'XXXX' + encrypted[1].slice(34);

      const settled = await decryptBatchSettled(
        [encrypted[0], corrupted, encrypted[2]],
        PASSWORD,
      );

      expect(settled).toEqual([
        { ok: true, plaintext: 'item-0' },
        { ok: false, errorName: 'OperationError' },
        { ok: true, plaintext: 'item-2' },
      ]);
    });

    it('settles every item as failed for a wrong password', async () => {
      const encrypted = await encryptBatch(['a', 'b'], PASSWORD);

      const settled = await decryptBatchSettled(encrypted, 'wrong_password');

      expect(settled).toEqual([
        { ok: false, errorName: 'OperationError' },
        { ok: false, errorName: 'OperationError' },
      ]);
    });

    it('settles legacy PBKDF2 ciphertexts through the legacy path', async () => {
      // < 16 bytes of plaintext → 28-43 byte ciphertext → unambiguous
      // 'legacy' format. Longer legacy data is length-misclassified as
      // Argon2 and covered by the fallback test below instead.
      const legacy = await encryptLegacy('short', PASSWORD);

      const settled = await decryptBatchSettled([legacy], PASSWORD);

      expect(settled).toEqual([{ ok: true, plaintext: 'short' }]);
    });

    it('settles a long legacy ciphertext via the argon2-to-legacy fallback', async () => {
      // >= 44 bytes decoded → misclassified as Argon2 by the length
      // heuristic; the settled path must keep decryptBatch's fallback.
      const longLegacy = await encryptLegacy(
        'long legacy plaintext that pushes the ciphertext past 44 bytes',
        PASSWORD,
      );

      const settled = await decryptBatchSettled([longLegacy], PASSWORD);

      expect(settled).toEqual([
        {
          ok: true,
          plaintext: 'long legacy plaintext that pushes the ciphertext past 44 bytes',
        },
      ]);
    });

    it('settles too-short and undecodable inputs without failing the batch', async () => {
      const encrypted = await encrypt(DATA, PASSWORD);

      const settled = await decryptBatchSettled(
        [btoa('tiny'), '!!!not-base64!!!', encrypted],
        PASSWORD,
      );

      expect(settled[0]).toEqual({ ok: false, errorName: 'InvalidCiphertextError' });
      // The decode error name is environment-specific; only its safety matters.
      expect(settled[1].ok).toBe(false);
      expect(typeof (settled[1] as { errorName: string }).errorName).toBe('string');
      expect(settled[2]).toEqual({ ok: true, plaintext: DATA });
    });

    it('settles batches with more unique salts than the session cache holds', async () => {
      const COUNT = 120;
      const CORRUPT_INDEX = 7;
      const items = Array.from({ length: COUNT }, (_, i) => `item-${i}`);
      const encrypted: string[] = [];
      for (let i = 0; i < COUNT; i++) {
        clearSessionKeyCache();
        encrypted.push(await encrypt(items[i], PASSWORD));
      }
      encrypted[CORRUPT_INDEX] =
        encrypted[CORRUPT_INDEX].slice(0, 30) +
        'XXXX' +
        encrypted[CORRUPT_INDEX].slice(34);

      const settled = await decryptBatchSettled(encrypted, PASSWORD);

      expect(settled.filter((item) => item.ok)).toHaveLength(COUNT - 1);
      expect(settled[CORRUPT_INDEX]).toEqual({
        ok: false,
        errorName: 'OperationError',
      });
      expect(settled[COUNT - 1]).toEqual({
        ok: true,
        plaintext: `item-${COUNT - 1}`,
      });
    });
  });

  describe('Session key caching', () => {
    it('reports populated encrypt cache after first encryptBatch', async () => {
      expect(getSessionKeyCacheStats()).toEqual({
        hasEncryptKey: false,
        decryptKeyCount: 0,
      });
      await encryptBatch(['test'], PASSWORD);
      expect(getSessionKeyCacheStats().hasEncryptKey).toBe(true);
    });

    it('populates encrypt cache after a single-item encrypt', async () => {
      await encrypt(DATA, PASSWORD);
      expect(getSessionKeyCacheStats().hasEncryptKey).toBe(true);
    });

    it('populates decrypt cache after decryptBatch', async () => {
      const encrypted = await encryptBatch(['test'], PASSWORD);
      clearSessionKeyCache();
      await decryptBatch(encrypted, PASSWORD);
      expect(getSessionKeyCacheStats().decryptKeyCount).toBeGreaterThan(0);
    });

    it('populates decrypt cache after a single-item decrypt', async () => {
      const encrypted = await encrypt(DATA, PASSWORD);
      clearSessionKeyCache();
      await decrypt(encrypted, PASSWORD);
      expect(getSessionKeyCacheStats().decryptKeyCount).toBeGreaterThan(0);
    });

    it('clearSessionKeyCache clears all caches', async () => {
      const encrypted = await encryptBatch(['test'], PASSWORD);
      await decryptBatch(encrypted, PASSWORD);
      clearSessionKeyCache();
      expect(getSessionKeyCacheStats()).toEqual({
        hasEncryptKey: false,
        decryptKeyCount: 0,
      });
    });

    it('reuses cached encrypt key across encryptBatch and single-item encrypt', async () => {
      const batch = await encryptBatch(['a'], PASSWORD);
      const single = await encrypt('b', PASSWORD);
      // Both should share the same cached salt
      expect(extractSaltHex(batch[0])).toBe(extractSaltHex(single));
    });

    it('invalidates encrypt cache when password changes', async () => {
      const a = await encryptBatch(['x'], PASSWORD);
      const b = await encryptBatch(['x'], 'different_password');
      expect(a[0]).not.toBe(b[0]);
      await expect(decryptBatch(a, PASSWORD)).resolves.toEqual(['x']);
      await expect(decryptBatch(b, 'different_password')).resolves.toEqual(['x']);
    });
  });

  describe('Session key store', () => {
    class FakeKeyStore implements SessionKeyStore {
      stored: StoredSessionKeys | undefined;
      saveCount = 0;
      errors: unknown[] = [];

      async load(): Promise<StoredSessionKeys | undefined> {
        return structuredClone(this.stored);
      }
      async save(keys: StoredSessionKeys): Promise<void> {
        this.saveCount++;
        this.stored = structuredClone(keys);
      }
      async clear(): Promise<void> {
        this.stored = undefined;
      }
      onError(error: unknown): void {
        this.errors.push(error);
      }
    }

    let store: FakeKeyStore;

    const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 30));

    /** Drops the keys in memory, but not the stored ones, as an app start does. */
    const restart = async (): Promise<void> => {
      await settle();
      setSessionKeyStore(null);
      clearSessionKeyCache();
      setSessionKeyStore(store);
    };

    /** Ciphertext of another device, which has its own salt. */
    const encryptElsewhere = async (data: string, password: string): Promise<string> => {
      setSessionKeyStore(null);
      clearSessionKeyCache();
      const encrypted = await encrypt(data, password);
      clearSessionKeyCache();
      setSessionKeyStore(store);
      return encrypted;
    };

    beforeEach(() => {
      store = new FakeKeyStore();
      setSessionKeyStore(store);
    });

    afterEach(async () => {
      await settle();
      setSessionKeyStore(null);
    });

    it('encrypts with the same salt after a restart', async () => {
      const before = await encrypt('before', PASSWORD);
      await restart();
      const after = await encrypt('after', PASSWORD);

      expect(extractSaltHex(after)).toBe(extractSaltHex(before));
      await restart();
      setSessionKeyStore(null);
      clearSessionKeyCache();
      // Derived from the password alone, as on another device.
      await expect(decryptBatch([before, after], PASSWORD)).resolves.toEqual([
        'before',
        'after',
      ]);
    });

    it('uses the stored key of another device instead of deriving it', async () => {
      const other = await encryptElsewhere('other', PASSWORD);
      await decrypt(other, PASSWORD);
      await restart();
      // Only a stored key can be wrong here; a derived one would still decrypt.
      store.stored!.keys[0].keyBytes.fill(0);

      await expect(decrypt(other, PASSWORD)).rejects.toThrow();
    });

    it('needs no derivation to read back what it encrypted', async () => {
      const own = await encrypt('own', PASSWORD);
      await restart();
      await decrypt(own, PASSWORD);
      await settle();

      expect(store.saveCount).toBe(1);
    });

    it('ignores stored keys of another password', async () => {
      const old = await encrypt('old', PASSWORD);
      await restart();
      const encrypted = await encrypt('new', 'different_password');

      expect(extractSaltHex(encrypted)).not.toBe(extractSaltHex(old));
      await restart();
      await expect(decrypt(encrypted, 'different_password')).resolves.toBe('new');
      await expect(decrypt(old, 'different_password')).rejects.toThrow();
    });

    it('ignores stored keys of other Argon2id parameters', async () => {
      const old = await encrypt('old', PASSWORD);
      await restart();
      store.stored!.paramsId = '1:3:65536';

      expect(extractSaltHex(await encrypt('new', PASSWORD))).not.toBe(
        extractSaltHex(old),
      );
    });

    it('clearSessionKeyCache clears the store', async () => {
      await encrypt('x', PASSWORD);
      await settle();
      expect(store.stored).toBeDefined();
      clearSessionKeyCache();
      await settle();

      expect(store.stored).toBeUndefined();
    });

    it('does not store a key that was being derived when the cache was cleared', async () => {
      const pending = encrypt('x', PASSWORD);
      await Promise.resolve();
      clearSessionKeyCache();
      await pending;
      await settle();

      expect(store.stored).toBeUndefined();
    });

    it('does not restore keys when the cache is cleared before they are loaded', async () => {
      const old = await encrypt('old', PASSWORD);
      await restart();
      const pending = encrypt('new', PASSWORD);
      clearSessionKeyCache();

      expect(extractSaltHex(await pending)).not.toBe(extractSaltHex(old));
    });

    it('stores the keys derived right after a clear', async () => {
      await encrypt('x', PASSWORD);
      clearSessionKeyCache();
      const encrypted = await encrypt('y', 'different_password');
      await restart();

      expect(extractSaltHex(await encrypt('z', 'different_password'))).toBe(
        extractSaltHex(encrypted),
      );
    });

    it('stores neither the password nor a ciphertext', async () => {
      const other = await encryptElsewhere('other', PASSWORD);
      await decrypt(other, PASSWORD);
      await settle();
      const { keys, paramsId } = store.stored!;

      expect(paramsId).not.toContain(PASSWORD);
      expect(Object.keys(store.stored!).sort()).toEqual([
        'keys',
        'paramsId',
        'passwordCheck',
        'passwordCheckSalt',
      ]);
      // A view on the ciphertext would store all of it.
      expect(keys[0].salt.buffer.byteLength).toBe(16);
    });

    it('does not wait for a stuck store call after a clear', async () => {
      let release: () => void = () => {};
      store.save = () => new Promise((resolve) => (release = resolve));
      await encrypt('x', PASSWORD);
      await settle();
      clearSessionKeyCache();

      await expect(encrypt('y', 'different_password')).resolves.toBeTruthy();
      release();
      await settle();
      release();
    });

    it('works without the store when it fails', async () => {
      store.load = () => Promise.reject(new Error('load failed'));
      store.save = () => Promise.reject(new Error('save failed'));
      const encrypted = await encrypt(DATA, PASSWORD);

      await expect(decrypt(encrypted, PASSWORD)).resolves.toBe(DATA);
      await settle();
      expect(store.errors).toHaveLength(2);
    });
  });

  describe('Fallback strategy (no WebCrypto)', () => {
    let originalDescriptor: PropertyDescriptor | undefined;
    let originalSubtle: SubtleCrypto;

    beforeEach(() => {
      originalSubtle = globalThis.crypto.subtle;
      originalDescriptor = Object.getOwnPropertyDescriptor(globalThis.crypto, 'subtle');
      Object.defineProperty(globalThis.crypto, 'subtle', {
        value: undefined,
        writable: true,
        configurable: true,
      });
    });

    afterEach(() => {
      if (originalDescriptor) {
        Object.defineProperty(globalThis.crypto, 'subtle', originalDescriptor);
      } else {
        Object.defineProperty(globalThis.crypto, 'subtle', {
          value: originalSubtle,
          writable: true,
          configurable: true,
        });
      }
    });

    it('reports WebCrypto unavailable', () => {
      expect(isCryptoSubtleAvailable()).toBe(false);
    });

    it('encrypts and decrypts via @noble/ciphers fallback', async () => {
      const encrypted = await encrypt(DATA, PASSWORD);
      await expect(decrypt(encrypted, PASSWORD)).resolves.toBe(DATA);
    });

    it('still produces 32-byte AES key material under fallback', async () => {
      const key = await deriveKeyFromPassword(PASSWORD);
      expect(key.keyBytes.length).toBe(32);
      expect(key.salt.length).toBe(16);
    });

    it('round-trips a batch via fallback', async () => {
      const items = ['item1', 'item2', 'item3'];
      const encrypted = await encryptBatch(items, PASSWORD);
      await expect(decryptBatch(encrypted, PASSWORD)).resolves.toEqual(items);
    });

    it('uses the session key cache in fallback mode', async () => {
      await encryptBatch(['a'], PASSWORD);
      expect(getSessionKeyCacheStats().hasEncryptKey).toBe(true);

      const encrypted = await encryptBatch(['b'], PASSWORD);
      await expect(decryptBatch(encrypted, PASSWORD)).resolves.toEqual(['b']);
    });

    it('throws on garbage input under fallback', async () => {
      const len = 50;
      const bytes = new Uint8Array(len);
      for (let i = 0; i < len; i++) bytes[i] = Math.floor(Math.random() * 256);
      let binary = '';
      for (let i = 0; i < len; i++) binary += String.fromCharCode(bytes[i]);
      const invalid = btoa(binary);
      await expect(decrypt(invalid, PASSWORD)).rejects.toBeDefined();
    });

    it('keeps rethrowing WebCryptoNotAvailableError when the Argon2 path fails first', async () => {
      const encrypted = await encrypt(DATA, PASSWORD);
      await expect(decrypt(encrypted, 'wrong_password')).rejects.toBeInstanceOf(
        WebCryptoNotAvailableError,
      );
    });

    it('keeps rethrowing WebCryptoNotAvailableError from decryptBatch when the Argon2 path fails first', async () => {
      const encrypted = await encryptBatch([DATA], PASSWORD);
      await expect(decryptBatch(encrypted, 'wrong_password')).rejects.toBeInstanceOf(
        WebCryptoNotAvailableError,
      );
    });

    it('throws WebCryptoNotAvailableError on legacy decrypt in fallback mode', async () => {
      // Re-enable WebCrypto to produce legacy ciphertext, then disable it.
      Object.defineProperty(globalThis.crypto, 'subtle', {
        value: originalSubtle,
        writable: true,
        configurable: true,
      });
      const legacy = await encryptLegacy(DATA, PASSWORD);
      Object.defineProperty(globalThis.crypto, 'subtle', {
        value: undefined,
        writable: true,
        configurable: true,
      });

      await expect(decrypt(legacy, PASSWORD)).rejects.toBeInstanceOf(
        WebCryptoNotAvailableError,
      );
    });
  });

  describe('Cross-compatibility (WebCrypto ↔ Fallback)', () => {
    let originalSubtle: SubtleCrypto;
    let originalDescriptor: PropertyDescriptor | undefined;

    const disableWebCrypto = (): void => {
      Object.defineProperty(globalThis.crypto, 'subtle', {
        value: undefined,
        writable: true,
        configurable: true,
      });
    };

    const enableWebCrypto = (): void => {
      if (originalDescriptor) {
        Object.defineProperty(globalThis.crypto, 'subtle', originalDescriptor);
      } else {
        Object.defineProperty(globalThis.crypto, 'subtle', {
          value: originalSubtle,
          writable: true,
          configurable: true,
        });
      }
    };

    beforeEach(() => {
      originalSubtle = globalThis.crypto.subtle;
      originalDescriptor = Object.getOwnPropertyDescriptor(globalThis.crypto, 'subtle');
    });

    afterEach(() => {
      enableWebCrypto();
    });

    it('decrypts WebCrypto-produced ciphertext with the fallback', async () => {
      enableWebCrypto();
      const encrypted = await encrypt(DATA, PASSWORD);
      clearSessionKeyCache();
      disableWebCrypto();
      await expect(decrypt(encrypted, PASSWORD)).resolves.toBe(DATA);
    });

    it('decrypts fallback-produced ciphertext with WebCrypto', async () => {
      disableWebCrypto();
      const encrypted = await encrypt(DATA, PASSWORD);
      clearSessionKeyCache();
      enableWebCrypto();
      await expect(decrypt(encrypted, PASSWORD)).resolves.toBe(DATA);
    });

    it('handles batch cross-compat WebCrypto → fallback', async () => {
      enableWebCrypto();
      const items = ['a', 'b', 'c'];
      const encrypted = await encryptBatch(items, PASSWORD);
      clearSessionKeyCache();
      disableWebCrypto();
      await expect(decryptBatch(encrypted, PASSWORD)).resolves.toEqual(items);
    });

    it('handles batch cross-compat fallback → WebCrypto', async () => {
      disableWebCrypto();
      const items = ['a', 'b', 'c'];
      const encrypted = await encryptBatch(items, PASSWORD);
      clearSessionKeyCache();
      enableWebCrypto();
      await expect(decryptBatch(encrypted, PASSWORD)).resolves.toEqual(items);
    });

    it('produces consistent on-the-wire format across implementations', async () => {
      enableWebCrypto();
      const a = await encrypt(DATA, PASSWORD);
      clearSessionKeyCache();
      disableWebCrypto();
      const b = await encrypt(DATA, PASSWORD);

      const ab = atob(a);
      const bb = atob(b);
      expect(ab.length).toBeGreaterThanOrEqual(44);
      expect(bb.length).toBeGreaterThanOrEqual(44);
      expect(Math.abs(ab.length - bb.length)).toBeLessThan(32);
    });
  });

  it('exports WebCryptoNotAvailableError', () => {
    expect(new WebCryptoNotAvailableError()).toBeInstanceOf(Error);
  });
});
