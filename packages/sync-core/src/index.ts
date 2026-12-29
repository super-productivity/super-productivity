// Gzip compression helpers.
export {
  compressWithGzip,
  compressWithGzipToString,
  decompressGzipFromString,
} from './compression';

// Argon2id and AES-GCM, Web Crypto with a @noble fallback. See encryption.ts.
export {
  encrypt,
  decrypt,
  encryptBatch,
  decryptBatch,
  deriveKeyFromPassword,
  clearSessionKeyCache,
  DecryptFailedError,
  getSessionKeyCacheStats,
  setSessionKeyStore,
  getArgon2Params,
  isCryptoSubtleAvailable,
  setArgon2ParamsForTesting,
  setLegacyKdfWarningHandler,
} from './encryption';
export type { DerivedKey, SessionKeyStore, StoredSessionKeys } from './encryption';

// Captures that the server sealed to the user's key.
export {
  captureKeyFingerprint,
  CaptureOpenError,
  generateCaptureKeyPair,
  openCapture,
} from './encryption/capture-open';
export type { CaptureKeyPair, CaptureOpenErrorCode } from './encryption/capture-open';

export { extractErrorMessage } from './error.util';
export { WebCryptoNotAvailableError } from './web-crypto-error';
export { deepEqual } from './deep-equal';
export { NOOP_SYNC_LOGGER, toSyncLogError } from './sync-logger';
export type { SyncLogError, SyncLogMeta, SyncLogger } from './sync-logger';
