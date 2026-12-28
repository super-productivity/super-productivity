/**
 * Encryption facade — Argon2id KDF + AES-GCM, WebCrypto with @noble fallback.
 *
 * Layout:
 *   encryption/web-crypto.ts    — crypto.subtle + @noble glue, base64, constants
 *   encryption/argon2.ts        — Argon2id params, deriveKeyFromPassword, DerivedKey
 *   encryption/legacy.ts        — backward-compat PBKDF2 decryption + warning handler
 *   encryption/session-cache.ts — key caches, kept across restarts if the host
 *                                 registers a store
 *   encryption/transport-shape.ts — dependency-free ciphertext-shape classifier
 *                                   (exported directly via the package barrel)
 *   encryption.ts (this file)   — public API: encrypt/decrypt/encryptBatch/decryptBatch
 *
 * ## Wire format (public contract — do not change without a version-byte migration)
 *
 *   Argon2id ciphertext  : [SALT (16)][IV (12)][AES-GCM ciphertext + auth tag]
 *   Legacy PBKDF2        : [IV (12)][AES-GCM ciphertext + auth tag]
 *
 * Ciphertext is base64-encoded for transport. `detectFormat()` discriminates
 * by length: < 28 bytes is invalid, < 44 bytes is unambiguously legacy,
 * >= 44 bytes is treated as Argon2id with a legacy fallback on auth failure.
 * When both paths fail, `DecryptFailedError` reports the Argon2id step (KDF or
 * AES) and both error names, so a KDF crash cannot pass for a wrong password
 * (a fallback `WebCryptoNotAvailableError` is rethrown unchanged).
 * The Android background sync reads the Argon2id format independently
 * (android `crypto/OpPayloadDecryptor.kt`) — changes here must be mirrored
 * there and its fixtures regenerated (see the note in encryption/argon2.ts).
 * CI verifies the round-trip live: tools/generate-android-crypto-fixtures.mjs
 * feeds fresh encrypt() output to the Kotlin tests on every Android CI run.
 *
 * ## Salt and IV semantics
 *
 *   - **IV** is freshly random per call (12 bytes from CSPRNG). AES-GCM
 *     confidentiality and integrity depend on IV uniqueness under a given key,
 *     which this guarantees.
 *   - **Salt** is made once per (device, password) and reused across every
 *     `encrypt()` / `encryptBatch()` call, also after a restart if the host
 *     registered a SessionKeyStore (else once per process session). This is
 *     intentional: every reader pays one ~500ms-2s Argon2id derivation per
 *     salt, so a new salt per start slows down all other devices (#12730).
 *     A stable salt is safe because AES-GCM security under a fixed key
 *     reduces to IV uniqueness; random 96-bit IVs are good for about 2^32
 *     encryptions per key, far more than one device writes. Two encryptions of
 *     the same plaintext therefore share the salt prefix and differ only in
 *     IV + ciphertext — do not assert otherwise in tests.
 *
 * ## Legacy-decrypt diagnostics
 *
 * `setLegacyKdfWarningHandler(h)` registers a host callback fired on every
 * successful legacy decrypt. Callers use it to surface a deprecation UI / log
 * line on code paths that go through `decrypt()` without threading a result
 * type.
 */

import {
  IV_LENGTH,
  SALT_LENGTH,
  TEXT_ENCODER,
  TEXT_DECODER,
  aesDecrypt,
  aesEncrypt,
  decodeBase64,
  detectFormat,
  encodeBase64,
  getRandomBytes,
} from './encryption/web-crypto';
import type { DerivedKey } from './encryption/argon2';
import {
  getOrDeriveDecryptKey,
  getOrDeriveEncryptKey,
  hasOwnMark,
} from './encryption/session-cache';
import { decryptLegacy } from './encryption/legacy';
import { type Argon2FailureStage, toDecryptFailure } from './encryption/decrypt-failure';
import { toSyncLogError } from './sync-logger';

// Re-export the test-and-host-facing pieces from submodules.
export {
  setArgon2ParamsForTesting,
  getArgon2Params,
  deriveKeyFromPassword,
} from './encryption/argon2';
export type { DerivedKey } from './encryption/argon2';
export {
  clearSessionKeyCache,
  getSessionKeyCacheStats,
  setSessionKeyStore,
} from './encryption/session-cache';
export type { SessionKeyStore, StoredSessionKeys } from './encryption/session-cache';
export { isCryptoSubtleAvailable } from './encryption/web-crypto';
export { setLegacyKdfWarningHandler } from './encryption/legacy';
export { DecryptFailedError } from './encryption/decrypt-failure';

// ============================================================================
// MAIN ENCRYPTION/DECRYPTION FUNCTIONS
// ============================================================================

/**
 * Encrypts data using a pre-derived key. Much faster than encrypt() when
 * encrypting multiple items since Argon2id key derivation is skipped.
 *
 * @returns Base64-encoded ciphertext with embedded salt and IV
 *          (format: `[SALT (16)][IV (12)][AES-GCM ciphertext + auth tag]`)
 */
const encryptWithDerivedKey = async (data: string, key: DerivedKey): Promise<string> => {
  const dataBuffer = TEXT_ENCODER.encode(data);
  const iv = getRandomBytes(IV_LENGTH);
  const encryptedContent = await aesEncrypt(key.keyBytes, iv, dataBuffer);

  const buffer = new Uint8Array(SALT_LENGTH + IV_LENGTH + encryptedContent.byteLength);
  buffer.set(key.salt, 0);
  buffer.set(iv, SALT_LENGTH);
  buffer.set(encryptedContent, SALT_LENGTH + IV_LENGTH);

  return encodeBase64(buffer);
};

/**
 * Decrypts data using a pre-derived key.
 *
 * @param data Base64-encoded ciphertext (or an already-decoded buffer to skip
 *   re-decoding)
 * @param key Pre-derived key whose salt matches the ciphertext
 */
const decryptWithDerivedKey = async (
  data: string | ArrayBuffer,
  key: DerivedKey,
): Promise<string> => {
  const dataBuffer = typeof data === 'string' ? decodeBase64(data) : data;
  // Skip salt (first 16 bytes) since we already have the key
  const iv = new Uint8Array(dataBuffer, SALT_LENGTH, IV_LENGTH);
  const encryptedData = new Uint8Array(dataBuffer, SALT_LENGTH + IV_LENGTH);

  const decryptedContent = await aesDecrypt(key.keyBytes, iv, encryptedData);
  return TEXT_DECODER.decode(decryptedContent);
};

export const encrypt = async (data: string, password: string): Promise<string> => {
  const key = await getOrDeriveEncryptKey(password);
  return encryptWithDerivedKey(data, key);
};

export const decrypt = async (data: string, password: string): Promise<string> => {
  const buffer = decodeBase64(data);
  const format = detectFormat(buffer);

  if (format === 'invalid') {
    throw new Error('Encrypted data is too short to be valid');
  }
  if (format === 'legacy') {
    return decryptLegacy(data, password);
  }

  let stage: Argon2FailureStage = 'kdf';
  try {
    const key = await getOrDeriveDecryptKey(
      password,
      new Uint8Array(buffer, 0, SALT_LENGTH),
    );
    stage = 'aes';
    return await decryptWithDerivedKey(buffer, key);
  } catch (primaryError) {
    // Argon2 failed — fall back to legacy in case the data is a long legacy
    // ciphertext that happens to be >= 44 bytes (the length heuristic can't
    // disambiguate). Mobile clients without WebCrypto get a clear error.
    try {
      return await decryptLegacy(data, password);
    } catch (fallbackError) {
      // Keep the Argon2 failure visible (#4514): a key-derivation crash must
      // not be reported as the legacy path's wrong-key error.
      throw toDecryptFailure(primaryError, stage, fallbackError);
    }
  }
};

// ============================================================================
// BATCH ENCRYPTION OPTIMIZATION
// ============================================================================
// Derives the Argon2id key once instead of per-operation.
// Critical for mobile where Argon2id (64MB, 3 iterations) can take 500ms-2000ms
// per derivation. Session caches survive across sync cycles.

/**
 * Encrypts multiple strings efficiently by deriving the key only once.
 * All encrypted strings share the same salt but have unique IVs.
 *
 * @param salt (base64) Used instead of the device's own one, so that whoever got the finished
 *   key for this salt (`deriveKeyForSalt`) can open these texts and no others.
 */
export const encryptBatch = async (
  dataItems: string[],
  password: string,
  salt?: string,
): Promise<string[]> => {
  if (dataItems.length === 0) {
    return [];
  }
  const key = salt
    ? await getOrDeriveDecryptKey(password, new Uint8Array(decodeBase64(salt)))
    : await getOrDeriveEncryptKey(password);
  return Promise.all(dataItems.map((data) => encryptWithDerivedKey(data, key)));
};

/**
 * Decrypts multiple strings efficiently by caching derived keys by salt.
 * Operations with the same salt (e.g., encrypted in the same batch) share
 * the cached key, avoiding redundant Argon2id derivations.
 *
 * Format handling mirrors single-item `decrypt()`: ciphertexts in the
 * legacy-length range (28..43 bytes) take the PBKDF2 path; >= 44 bytes are
 * attempted as Argon2id first, with a legacy fallback on auth failure (a
 * long legacy ciphertext can be misclassified as Argon2 by the length
 * heuristic); < 28 bytes throws as invalid. The fallback is part of the
 * public wire-format contract; see the module-level JSDoc.
 */
export const decryptBatch = async (
  dataItems: string[],
  password: string,
): Promise<string[]> => {
  if (dataItems.length === 0) {
    return [];
  }

  interface ArgonItem {
    index: number;
    format: 'argon2';
    saltBase64: string;
    buffer: ArrayBuffer;
  }
  interface LegacyItem {
    index: number;
    format: 'legacy';
    data: string;
  }

  // Phase 1: analyze items, decode once, collect every unique salt.
  const itemAnalysis: Array<ArgonItem | LegacyItem> = [];
  const uniqueSalts = new Map<string, Uint8Array>();

  for (let i = 0; i < dataItems.length; i++) {
    const data = dataItems[i];
    const buffer = decodeBase64(data);
    const format = detectFormat(buffer);

    if (format === 'invalid') {
      throw new Error('Encrypted data is too short to be valid');
    }

    if (format === 'legacy') {
      itemAnalysis.push({ index: i, format: 'legacy', data });
      continue;
    }

    const salt = new Uint8Array(buffer, 0, SALT_LENGTH);
    const saltBase64 = encodeBase64(salt);

    itemAnalysis.push({ index: i, format: 'argon2', saltBase64, buffer });

    if (!uniqueSalts.has(saltBase64)) {
      uniqueSalts.set(saltBase64, salt);
    }
  }

  // Phase 2: derive keys for unique salts SERIALLY and keep them in a
  // batch-local map. Argon2id is single-threaded and allocates 64MB per
  // derivation; parallel derivations via Promise.all only interleave microtasks
  // (no real parallelism) and risk OOM on mobile. Holding keys locally also
  // ensures Phase 3 cannot see an entry evicted by the LRU session cache
  // (capped at SESSION_DECRYPT_CACHE_MAX_SIZE) when a batch contains more
  // unique salts than the cache can hold.
  const batchKeys = new Map<string, DerivedKey>();
  for (const [saltBase64, salt] of uniqueSalts) {
    batchKeys.set(saltBase64, await getOrDeriveDecryptKey(password, salt));
  }

  // Phase 3: decrypt all items in parallel using batch-local keys, reusing
  // the buffer decoded in phase 1 to avoid a second base64 decode.
  const decryptionPromises = itemAnalysis.map(async (item) => {
    if (item.format === 'legacy') {
      return { index: item.index, result: await decryptLegacy(item.data, password) };
    }

    const key = batchKeys.get(item.saltBase64)!;
    try {
      return {
        index: item.index,
        result: await decryptWithDerivedKey(item.buffer, key),
      };
    } catch (primaryError) {
      // Argon2 failed — fall back to legacy in case the data is a long legacy
      // ciphertext that happens to be >= 44 bytes. (Key derivation ran in
      // Phase 2, outside this fallback, so only the AES step can land here.)
      const data = dataItems[item.index];
      try {
        return { index: item.index, result: await decryptLegacy(data, password) };
      } catch (fallbackError) {
        throw toDecryptFailure(primaryError, 'aes', fallbackError);
      }
    }
  });

  const decryptedItems = await Promise.all(decryptionPromises);

  const results: string[] = new Array(dataItems.length);
  for (const { index, result } of decryptedItems) {
    results[index] = result;
  }
  return results;
};

/** The salt in front of a text, base64. Undefined for the old format, which has none. */
export const saltOfCiphertext = (data: string): string | undefined => {
  const buffer = decodeBase64(data);
  return detectFormat(buffer) === 'argon2'
    ? encodeBase64(new Uint8Array(buffer, 0, SALT_LENGTH))
    : undefined;
};

/** The finished key for one salt, both base64. It opens every text with it, and nothing else. */
export const deriveKeyForSalt = async (
  password: string,
  salt: string,
): Promise<string> => {
  const key = await getOrDeriveDecryptKey(password, new Uint8Array(decodeBase64(salt)));
  return encodeBase64(key.keyBytes);
};

/** Is it the salt that a device puts in front of what isn't for an assistant's server? */
export const isOwnSalt = (salt: string): boolean =>
  hasOwnMark(new Uint8Array(decodeBase64(salt)));

export type DecryptSettledItem =
  | { ok: true; plaintext: string }
  | { ok: false; errorName: string };

/**
 * Per-item settled variant of `decryptBatch` for failure diagnosis. Individual
 * items never reject the whole call: each settles as plaintext or a sanitized
 * error NAME (`toSyncLogError` — never the error object; crypto/JSON messages
 * can embed data). Names need case-by-case reading: `OperationError` is the
 * WebCrypto AES-GCM auth-failure signature (wrong key or corrupt ciphertext),
 * but the @noble no-WebCrypto fallback reports the same auth failure as a
 * bare `Error`; `InvalidCiphertextError` means too-short/mangled data;
 * `WebCryptoNotAvailableError` is an environment failure.
 *
 * Shares `decryptBatch`'s batch-local key map, so a batch spanning more unique
 * salts than the session cache holds cannot thrash Argon2id re-derivations
 * (the FIFO cache caps at SESSION_DECRYPT_CACHE_MAX_SIZE; per-item `decrypt()`
 * in a loop would re-derive per salt beyond it). Format handling mirrors
 * `decryptBatch`, including the legacy fallback for >= 44-byte ciphertexts;
 * when both paths fail, the PRIMARY (Argon2) error name is reported.
 */
export const decryptBatchSettled = async (
  dataItems: string[],
  password: string,
): Promise<DecryptSettledItem[]> => {
  const results: DecryptSettledItem[] = new Array(dataItems.length);

  interface SettledArgonItem {
    index: number;
    saltBase64: string;
    buffer: ArrayBuffer;
  }
  const argonItems: SettledArgonItem[] = [];
  const legacyItems: { index: number; data: string }[] = [];
  const uniqueSalts = new Map<string, Uint8Array>();

  for (let i = 0; i < dataItems.length; i++) {
    try {
      const buffer = decodeBase64(dataItems[i]);
      const format = detectFormat(buffer);
      if (format === 'invalid') {
        results[i] = { ok: false, errorName: 'InvalidCiphertextError' };
        continue;
      }
      if (format === 'legacy') {
        legacyItems.push({ index: i, data: dataItems[i] });
        continue;
      }
      const salt = new Uint8Array(buffer, 0, SALT_LENGTH);
      const saltBase64 = encodeBase64(salt);
      argonItems.push({ index: i, saltBase64, buffer });
      if (!uniqueSalts.has(saltBase64)) {
        uniqueSalts.set(saltBase64, salt);
      }
    } catch (e) {
      results[i] = { ok: false, errorName: toSyncLogError(e).name };
    }
  }

  // Serial derivation into a batch-local map — same OOM and cache-eviction
  // reasoning as decryptBatch Phase 2.
  const batchKeys = new Map<string, DerivedKey>();
  const saltErrorNames = new Map<string, string>();
  for (const [saltBase64, salt] of uniqueSalts) {
    try {
      batchKeys.set(saltBase64, await getOrDeriveDecryptKey(password, salt));
    } catch (e) {
      saltErrorNames.set(saltBase64, toSyncLogError(e).name);
    }
  }

  await Promise.all([
    ...argonItems.map(async (item) => {
      const key = batchKeys.get(item.saltBase64);
      if (!key) {
        results[item.index] = {
          ok: false,
          errorName: saltErrorNames.get(item.saltBase64) ?? 'KeyDerivationError',
        };
        return;
      }
      try {
        results[item.index] = {
          ok: true,
          plaintext: await decryptWithDerivedKey(item.buffer, key),
        };
      } catch (e) {
        try {
          results[item.index] = {
            ok: true,
            plaintext: await decryptLegacy(dataItems[item.index], password),
          };
        } catch {
          results[item.index] = { ok: false, errorName: toSyncLogError(e).name };
        }
      }
    }),
    ...legacyItems.map(async (item) => {
      try {
        results[item.index] = {
          ok: true,
          plaintext: await decryptLegacy(item.data, password),
        };
      } catch (e) {
        results[item.index] = { ok: false, errorName: toSyncLogError(e).name };
      }
    }),
  ]);

  return results;
};
