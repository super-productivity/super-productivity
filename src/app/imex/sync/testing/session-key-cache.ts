import {
  clearSessionKeyCache,
  decrypt,
  encrypt,
  getSessionKeyCacheStats,
  setArgon2ParamsForTesting,
} from '@sp/sync-core';

/**
 * Spec-only helper: derives and caches real session keys for the old password,
 * so a test can prove the service drops them rather than reusing them for the
 * new password. Callers must `clearSessionKeyCache()` in a `finally` or `afterEach`.
 */
export const seedSessionKeyCacheForOldPassword = async (): Promise<void> => {
  // Start empty so a key leaked by another spec can't satisfy the precondition.
  clearSessionKeyCache();
  setArgon2ParamsForTesting({ parallelism: 1, memorySize: 8, iterations: 1 });
  try {
    const cipher = await encrypt('seed', 'old-password');
    await decrypt(cipher, 'old-password');
  } finally {
    setArgon2ParamsForTesting();
  }
  expect(getSessionKeyCacheStats()).toEqual({ hasEncryptKey: true, decryptKeyCount: 1 });
};

export const EMPTY_SESSION_KEY_CACHE = { hasEncryptKey: false, decryptKeyCount: 0 };
