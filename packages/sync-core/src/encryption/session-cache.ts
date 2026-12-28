import {
  DerivedKey,
  derivePasswordCheck,
  deriveKeyFromPassword,
  getArgon2ParamsId,
} from './argon2';
import {
  KEY_LENGTH,
  SALT_LENGTH,
  encodeBase64,
  getRandomBytes,
  hashPasswordForCache,
} from './web-crypto';
import { clearLegacyKeyCache } from './legacy';

// ============================================================================
// SESSION-LEVEL KEY CACHING
// ============================================================================
// Avoids repeated Argon2id derivations (500ms-2000ms per call on mobile).
// Keys live in memory for the app session. A host that registers a
// SessionKeyStore keeps them across restarts as well, including the salt of the
// encrypt key: without that, every start adds a salt that each other device has
// to derive a key for (#12730).
// Call clearSessionKeyCache() on password change.

/**
 * A device's own salt starts with this. It tells every device of the account that logins can be
 * behind it, so that nobody hands its key to an assistant's server. The other 12 bytes are random.
 * Salts of versions before that have no mark (see deriveKeyForSalt).
 */
const OWN_SALT_MARK = [0x53, 0x50, 0x63, 0x31];

export const hasOwnMark = (salt: Uint8Array): boolean =>
  OWN_SALT_MARK.every((byte, i) => salt[i] === byte);

const newOwnSalt = (): Uint8Array => {
  const salt = getRandomBytes(SALT_LENGTH);
  salt.set(OWN_SALT_MARK);
  return salt;
};

interface SessionCacheEntry {
  key: DerivedKey;
  passwordHash: string;
}

/** The keys derived from one password, as a SessionKeyStore keeps them. */
export interface StoredSessionKeys {
  /** Argon2id parameters the keys were derived with. */
  paramsId: string;
  /** Tells whether the keys belong to a password, without containing it. */
  passwordCheck: Uint8Array;
  passwordCheckSalt: Uint8Array;
  /** Salt of the key this device encrypts with; that key is one of `keys`. */
  encryptSalt?: Uint8Array;
  keys: DerivedKey[];
}

/**
 * Device-local storage for derived keys. They decrypt everything the password
 * decrypts, so keep them only where the password itself is stored, never in
 * synced or exported data.
 */
export interface SessionKeyStore {
  load(): Promise<StoredSessionKeys | undefined>;
  save(keys: StoredSessionKeys): Promise<void>;
  clear(): Promise<void>;
  /** The store failed; keys are then derived again after the next start. */
  onError(error: unknown): void;
}

// Encrypt cache: most-recently-used key for new encryptions
let sessionEncryptKeyCache: SessionCacheEntry | null = null;

// Decrypt cache: "passwordHash:saltBase64" -> derived key (LRU-ish)
const sessionDecryptKeyCache = new Map<string, DerivedKey>();

const SESSION_DECRYPT_CACHE_MAX_SIZE = 100;

// ============================================================================
// KEY STORE
// ============================================================================

let keyStore: SessionKeyStore | null = null;

// Store calls run one after another, so a load never overtakes a pending clear.
let storeQueue: Promise<unknown> = Promise.resolve();

// Raised by clearSessionKeyCache(), so that a load or derivation that was
// already running can't bring the dropped keys back. A batch that goes on deriving
// afterwards can still store keys of the old password; they are never used for
// another one, and the next save replaces them.
let cacheGeneration = 0;

// The password whose stored keys were looked up last, and that lookup.
let restored: { passwordHash: string; done: Promise<void> } | null = null;

// After a clear, everything worth restoring is in memory already. Not loading
// then also keeps encryption from waiting for store calls queued before it.
let isRestoreNeeded = false;

// A save writes all keys, so one waiting save covers every key derived meanwhile.
let queuedSave: string | null = null;

/** Registers where derived keys are kept across restarts; `null` for nowhere. */
export const setSessionKeyStore = (store: SessionKeyStore | null): void => {
  keyStore = store;
  restored = null;
  isRestoreNeeded = store !== null;
};

const enqueueStoreCall = (call: (store: SessionKeyStore) => Promise<void>): void => {
  const store = keyStore;
  if (!store) {
    return;
  }
  storeQueue = storeQueue
    .then(() => call(store))
    .catch((error: unknown) => store.onError(error));
};

const isEqualBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  encodeBase64(a) === encodeBase64(b);

const isUsableKey = ({ keyBytes, salt }: DerivedKey): boolean =>
  keyBytes.length === KEY_LENGTH && salt.length === SALT_LENGTH;

const restoreStoredKeys = async (
  store: SessionKeyStore,
  password: string,
  passwordHash: string,
  generation: number,
): Promise<void> => {
  const stored = await store.load();
  if (!stored || stored.paramsId !== getArgon2ParamsId()) {
    return;
  }
  const check = await derivePasswordCheck(password, stored.passwordCheckSalt);
  if (
    !isEqualBytes(check, stored.passwordCheck) ||
    !stored.keys.every(isUsableKey) ||
    generation !== cacheGeneration
  ) {
    return;
  }
  const { encryptSalt } = stored;
  for (const key of stored.keys) {
    setDecryptCache(`${passwordHash}:${encodeBase64(key.salt)}`, key);
    if (encryptSalt && hasOwnMark(encryptSalt) && isEqualBytes(key.salt, encryptSalt)) {
      sessionEncryptKeyCache = { key, passwordHash };
    }
  }
};

/** Loads the stored keys of a password into the caches, once per password. */
const ensureStoredKeysRestored = (
  password: string,
  passwordHash: string,
): Promise<void> => {
  if (!isRestoreNeeded) {
    return Promise.resolve();
  }
  if (restored?.passwordHash !== passwordHash) {
    const generation = cacheGeneration;
    enqueueStoreCall((store) =>
      restoreStoredKeys(store, password, passwordHash, generation),
    );
    restored = { passwordHash, done: storeQueue.then(() => undefined) };
  }
  return restored.done;
};

/** Not awaited by callers: a lost save only costs one more derivation. */
const saveKeys = (password: string, passwordHash: string, generation: number): void => {
  const saveId = `${generation}:${passwordHash}`;
  if (!keyStore || queuedSave === saveId || generation !== cacheGeneration) {
    return;
  }
  queuedSave = saveId;
  enqueueStoreCall(async (store) => {
    queuedSave = null;
    const passwordCheckSalt = getRandomBytes(SALT_LENGTH);
    const passwordCheck = await derivePasswordCheck(password, passwordCheckSalt);
    if (generation !== cacheGeneration) {
      return;
    }
    const keys = new Map<string, DerivedKey>();
    for (const [cacheKey, key] of sessionDecryptKeyCache) {
      if (cacheKey.startsWith(`${passwordHash}:`)) {
        keys.set(cacheKey, key);
      }
    }
    const encryptKey =
      sessionEncryptKeyCache?.passwordHash === passwordHash
        ? sessionEncryptKeyCache.key
        : undefined;
    if (encryptKey) {
      // The decrypt cache may have evicted it.
      keys.set(`${passwordHash}:${encodeBase64(encryptKey.salt)}`, encryptKey);
    }
    await store.save({
      paramsId: getArgon2ParamsId(),
      passwordCheck,
      passwordCheckSalt,
      ...(encryptKey ? { encryptSalt: encryptKey.salt } : {}),
      keys: [...keys.values()],
    });
  });
};

// ============================================================================
// CACHES
// ============================================================================

/**
 * Clears all session key caches (encrypt + decrypt + legacy PBKDF2) and the
 * stored keys.
 * Call when:
 * - User changes their encryption password
 * - User logs out or disables encryption
 * - For security-sensitive operations
 */
export const clearSessionKeyCache = (): void => {
  cacheGeneration++;
  isRestoreNeeded = false;
  sessionEncryptKeyCache = null;
  sessionDecryptKeyCache.clear();
  clearLegacyKeyCache();
  enqueueStoreCall((store) => store.clear());
};

/**
 * Gets statistics about the session key cache (for debugging/monitoring).
 */
export const getSessionKeyCacheStats = (): {
  hasEncryptKey: boolean;
  decryptKeyCount: number;
} => ({
  hasEncryptKey: sessionEncryptKeyCache !== null,
  decryptKeyCount: sessionDecryptKeyCache.size,
});

const setDecryptCache = (cacheKey: string, key: DerivedKey): void => {
  if (sessionDecryptKeyCache.size >= SESSION_DECRYPT_CACHE_MAX_SIZE) {
    const firstKey = sessionDecryptKeyCache.keys().next().value;
    if (firstKey) {
      sessionDecryptKeyCache.delete(firstKey);
    }
  }
  sessionDecryptKeyCache.set(cacheKey, key);
};

/**
 * Returns the cached or stored encrypt key for the given password, deriving
 * and keeping a fresh one on miss.
 */
export const getOrDeriveEncryptKey = async (password: string): Promise<DerivedKey> => {
  const passwordHash = hashPasswordForCache(password);
  const generation = cacheGeneration;
  await ensureStoredKeysRestored(password, passwordHash);
  if (sessionEncryptKeyCache && sessionEncryptKeyCache.passwordHash === passwordHash) {
    return sessionEncryptKeyCache.key;
  }
  const key = await deriveKeyFromPassword(password, newOwnSalt());
  sessionEncryptKeyCache = { key, passwordHash };
  // A device also reads its own data back, e.g. the sync file it wrote last.
  setDecryptCache(`${passwordHash}:${encodeBase64(key.salt)}`, key);
  saveKeys(password, passwordHash, generation);
  return key;
};

/** Returns the cached or stored key for a ciphertext's salt, deriving it on miss. */
export const getOrDeriveDecryptKey = async (
  password: string,
  salt: Uint8Array,
): Promise<DerivedKey> => {
  const passwordHash = hashPasswordForCache(password);
  const generation = cacheGeneration;
  await ensureStoredKeysRestored(password, passwordHash);
  const cacheKey = `${passwordHash}:${encodeBase64(salt)}`;
  const cached = sessionDecryptKeyCache.get(cacheKey);
  if (cached) {
    return cached;
  }
  // Copied: `salt` is usually a view that would keep its whole ciphertext alive.
  const key = await deriveKeyFromPassword(password, salt.slice());
  setDecryptCache(cacheKey, key);
  saveKeys(password, passwordHash, generation);
  return key;
};
