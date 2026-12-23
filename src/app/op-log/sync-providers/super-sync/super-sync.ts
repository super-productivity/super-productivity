import {
  PROVIDER_ID_SUPER_SYNC,
  SUPER_SYNC_DEFAULT_BASE_URL,
  SuperSyncProvider as PackageSuperSyncProvider,
  type SuperSyncDeps,
} from '@sp/sync-providers/super-sync';
import type { SuperSyncImportReason, SuperSyncOpType } from '@sp/shared-schema';
import { OpType, type SyncImportReason } from '../../core/operation.types';
import { OP_LOG_SYNC_LOGGER } from '../../core/sync-logger.adapter';
import { SyncCredentialStore } from '../credential-store.service';
import { APP_PROVIDER_PLATFORM_INFO } from '../platform/app-provider-platform-info';
import { APP_WEB_FETCH } from '../platform/app-web-fetch';
import { APP_NATIVE_HTTP_EXECUTOR } from '../platform/capacitor-http-options';
import { SyncProviderId } from '../provider.const';
import { getAppSemver } from '../../../util/get-app-version-str';
import { BUNDLED_SYNC_SERVER_BASE_URL } from '../../../features/config/bundled-sync-server.util';
import {
  validateCaptureClaimResponse,
  validateCaptureGrantsResponse,
  validateCaptureTokenResponse,
  validateCaptureConnectCodeResponse,
  validateDeleteAllDataResponse,
  validateDevicesResponse,
  validateOpDownloadResponse,
  validateOpUploadResponse,
  validateReplaceTokenResponse,
  validateRestorePointsResponse,
  validateRestoreSnapshotResponse,
  validateSnapshotUploadResponse,
} from './response-validators';

// Type-level bridge — fails to compile if the enum's runtime value drifts
// away from the package's string literal, or if either side is renamed.
type AssertSuperSyncId = SyncProviderId.SuperSync extends typeof PROVIDER_ID_SUPER_SYNC
  ? true
  : never;
const _idCheck: AssertSuperSyncId = true;
void _idCheck;

// Type-level parity between the two op vocabularies. `@sp/sync-core` may not
// import shared-schema (lint-enforced), so its `OpType` enum duplicates
// `SUPER_SYNC_OP_TYPES` by hand; the app imports both, so it is the one place
// that can fail the BUILD when they drift instead of surfacing the drift as a
// runtime "unknown opType" block on every other device (#8764). Both
// directions are checked: a value added to one side only breaks compilation.
type MutuallyAssignable<A, B> = [A] extends [B]
  ? [B] extends [A]
    ? true
    : never
  : never;
const _opTypeParity: MutuallyAssignable<`${OpType}`, SuperSyncOpType> = true;
void _opTypeParity;
const _importReasonParity: MutuallyAssignable<SyncImportReason, SuperSyncImportReason> =
  true;
void _importReasonParity;

const LAST_SYNCED_ACCOUNT_KEY = 'super_sync_last_synced_account';

export type { SuperSyncPrivateCfg } from '@sp/sync-providers/super-sync';
/**
 * App-side factory wiring concrete adapters into the package's SuperSync
 * provider. Returns the package class directly — no shim subclass.
 *
 * Takes no arguments: SuperSync has no `basePath` concept (operation-
 * based sync, not file-based).
 */
export const createSuperSyncProvider = (): PackageSuperSyncProvider => {
  const localStoragePort: SuperSyncDeps['storage'] = {
    getLastServerSeq: (key) => {
      const v = localStorage.getItem(key);
      if (v == null || v === '') return null;
      // `parseInt` returns NaN for non-numeric strings (e.g. a future
      // regression that writes ""). Bridge to `null` so the package's
      // `stored ?? 0` fallback fires correctly.
      const n = Number.parseInt(v, 10);
      return Number.isFinite(n) ? n : null;
    },
    setLastServerSeq: (key, value) => localStorage.setItem(key, String(value)),
    removeLastServerSeq: (key) => localStorage.removeItem(key),
    getLastSyncedAccount: () => {
      // Without a token id if stored by an unreleased build after v20.4.
      const [account, tokenId = ''] = (
        localStorage.getItem(LAST_SYNCED_ACCOUNT_KEY) ?? ''
      ).split('|');
      return account ? { account, tokenId } : null;
    },
    setLastSyncedAccount: ({ account, tokenId }) =>
      localStorage.setItem(LAST_SYNCED_ACCOUNT_KEY, `${account}|${tokenId}`),
  };

  const responseValidators: SuperSyncDeps['responseValidators'] = {
    validateOpUpload: validateOpUploadResponse,
    validateOpDownload: validateOpDownloadResponse,
    validateSnapshotUpload: validateSnapshotUploadResponse,
    validateRestorePoints: validateRestorePointsResponse,
    validateRestoreSnapshot: validateRestoreSnapshotResponse,
    validateDeleteAllData: validateDeleteAllDataResponse,
    validateDevices: validateDevicesResponse,
    validateReplaceToken: validateReplaceTokenResponse,
    validateCaptureClaim: validateCaptureClaimResponse,
    validateCaptureGrants: validateCaptureGrantsResponse,
    validateCaptureConnectCode: validateCaptureConnectCodeResponse,
    validateCaptureToken: validateCaptureTokenResponse,
  };

  const deps: SuperSyncDeps = {
    logger: OP_LOG_SYNC_LOGGER,
    platformInfo: APP_PROVIDER_PLATFORM_INFO,
    webFetch: APP_WEB_FETCH,
    credentialStore: new SyncCredentialStore(
      SyncProviderId.SuperSync,
    ) as SuperSyncDeps['credentialStore'],
    nativeHttpExecutor: APP_NATIVE_HTTP_EXECUTOR,
    storage: localStoragePort,
    responseValidators,
    // Host owns the SP-specific fallback. The package itself is
    // framework-agnostic and never implicitly assumes the SP-hosted
    // server URL. The web app bundled into a SuperSync server falls back to
    // that server instead (#9400).
    defaultBaseUrl: BUNDLED_SYNC_SERVER_BASE_URL ?? SUPER_SYNC_DEFAULT_BASE_URL,
    appVersion: getAppSemver(),
  };
  return new PackageSuperSyncProvider(deps);
};
