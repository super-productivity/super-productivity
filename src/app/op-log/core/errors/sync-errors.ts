import {
  AdditionalLogErrorBase as PackageAdditionalLogErrorBase,
  extractErrorMessage as packageExtractErrorMessage,
} from '@sp/sync-providers/errors';

// Re-export provider-shared error classes from @sp/sync-providers.
// Single class definition per error is critical for `instanceof` checks
// across the codebase (one definition, re-exported — never re-declared).
// Identity is covered by sync-errors.identity.spec.ts.
export {
  AuthFailSPError,
  ClientUpdateRequiredSPError,
  EmptyRemoteBodySPError,
  FileHashCreationAPIError,
  HttpNotOkAPIError,
  InvalidDataSPError,
  MissingCredentialsSPError,
  MissingRefreshTokenAPIError,
  NetworkUnavailableSPError,
  NoRevAPIError,
  PotentialCorsError,
  RemoteFileChangedUnexpectedly,
  RemoteFileNotFoundAPIError,
  TooManyRequestsAPIError,
  UploadRevToMatchMismatchAPIError,
  WebDavNativeRequestError,
  WebPageResponseSPError,
} from '@sp/sync-providers/errors';

export const extractErrorMessage = packageExtractErrorMessage;

// AdditionalLogErrorBase is provided by @sp/sync-providers (without the
// previous constructor-time logging side effect). The remaining app-only
// errors below extend it; they MUST log at the catch site via
// OP_LOG_SYNC_LOGGER rather than relying on the constructor.
type AdditionalLogErrorBase<T = unknown[]> = PackageAdditionalLogErrorBase<T>;
// Local alias so existing `extends AdditionalLogErrorBase` syntax keeps
// working unchanged below.
const AdditionalLogErrorBase = PackageAdditionalLogErrorBase;

export class ImpossibleError extends Error {
  override name = ' ImpossibleError';
}

// --------------OTHER SYNC ERRORS--------------
/**
 * Thrown when file-based sync detects local unsynced changes that would be
 * lost if remote snapshot is applied. Caught by SyncWrapperService to show
 * conflict resolution dialog.
 */
export class LocalDataConflictError extends Error {
  override name = 'LocalDataConflictError';

  constructor(unsentCount: number) {
    super(`Local data conflict: ${unsentCount} changes that were never sent`);
  }
}

export class LockAcquisitionTimeoutError extends Error {
  override name = 'LockAcquisitionTimeoutError';

  constructor(
    public readonly lockName: string,
    public readonly timeoutMs: number,
  ) {
    super(
      `Timed out waiting ${timeoutMs}ms to acquire lock "${lockName}". ` +
        `A previous lock holder may have crashed or stalled.`,
    );
  }
}

/**
 * The global sync epoch changed (provider switch, account/target move, or a
 * destructive config operation such as an encryption change) while a sync
 * cycle was in flight — detected by comparing the epoch captured at cycle
 * start against `SyncProviderManager.syncEpoch` before a write. The stale
 * cycle's remaining applies/acks/cursor writes are abandoned so they cannot
 * land against the new epoch/target; the next sync runs against the current
 * config from scratch. Transient by design; not a corruption. (#9074 — the
 * cross-provider generalization of {@link FileSyncTargetChangedError}.)
 */
export class SyncEpochChangedError extends Error {
  override name = 'SyncEpochChangedError';

  constructor(capturedEpoch: number, currentEpoch: number, context: string) {
    super(
      `Sync epoch changed mid-cycle (${capturedEpoch} → ${currentEpoch}) at ${context}; write abandoned.`,
    );
  }
}

// -----ENCRYPTION & COMPRESSION----
export class DecryptNoPasswordError extends AdditionalLogErrorBase {
  override name = 'DecryptNoPasswordError';
}

/**
 * Encryption is expected (isEncrypt=true) but no key is available at upload
 * time — the dropped-credential signature (GHSA-9544-hjjr-fg8h). Uploading
 * plaintext instead would silently break the E2EE promise, so the upload path
 * throws this to trigger the enter-password recovery dialog.
 * NEVER attach the payload that was about to be encrypted (user content).
 */
export class EncryptNoPasswordError extends AdditionalLogErrorBase {
  override name = 'EncryptNoPasswordError';
}

export class DecryptError extends AdditionalLogErrorBase {
  override name = 'DecryptError';
}

export class CompressError extends AdditionalLogErrorBase {
  override name = 'CompressError';
}

export class DecompressError extends AdditionalLogErrorBase {
  override name = 'DecompressError';

  constructor(...additional: unknown[]) {
    super(...additional);
    this.message = buildDecompressErrorMessage(this.message);
  }
}

/**
 * Translates opaque browser DecompressionStream errors (e.g. WHATWG's
 * "compressed Input was truncated") into actionable recovery guidance.
 * Truncation of the remote sync file is unrecoverable from the client — the
 * user must delete the corrupt file on the remote before sync can recover.
 *
 * NOTE: rawMessage here has already passed through extractErrorMessage, which
 * rewrites zlib Z_* codes to "compression error: <code>" (spaces, not
 * underscores), so this heuristic matches the post-normalization form.
 */
const buildDecompressErrorMessage = (rawMessage: string): string => {
  const lower = rawMessage.toLowerCase();
  const looksTruncated =
    lower.includes('truncat') ||
    lower.includes('unexpected end') ||
    lower.includes('buf error');
  if (looksTruncated) {
    return (
      `Remote sync file appears corrupted (compressed data is truncated). ` +
      `To recover, delete the sync-data.json file on ` +
      `your sync server, then trigger a sync from the device with your latest data.`
    );
  }
  return `Failed to decompress sync data: ${rawMessage}`;
};

// --------------MODEL AND DB ERRORS--------------
/**
 * A backup import refused because its data is invalid and repair cannot fix it,
 * so importing would persist and broadcast state every client rejects (#8279).
 * UI paths map it to a translated "use an older backup" message.
 */
export class BackupRepairFailedError extends Error {
  override name = 'BackupRepairFailedError';

  constructor() {
    super('Data validation failed and repair not possible');
  }
}

// --------------OTHER--------------

// Re-export from @sp/sync-core (the canonical definition). Must remain a
// re-export — never redefine locally — so `instanceof WebCryptoNotAvailableError`
// works across all import paths. See the comment at the top of this file.
export { WebCryptoNotAvailableError } from '@sp/sync-core';
