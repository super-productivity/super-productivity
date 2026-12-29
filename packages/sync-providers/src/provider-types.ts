import type { SyncCredentialStorePort } from './credential-store-port';

export type ProviderId = string;

export interface SyncProviderAuthHelper {
  authUrl?: string;
  codeVerifier?: string;

  verifyCodeChallenge?(codeChallenge: string): Promise<{
    accessToken: string;
    refreshToken: string;
    expiresAt: number;
    accountId?: string;
  }>;
}

export interface SyncProviderBase<
  PID extends ProviderId = ProviderId,
  TPrivateCfg = unknown,
> {
  id: PID;
  isUploadForcePossible?: boolean;
  maxConcurrentRequests: number;
  privateCfg: SyncCredentialStorePort<PID, TPrivateCfg>;

  isReady(): Promise<boolean>;
  getAuthHelper?(): Promise<SyncProviderAuthHelper>;
  setPrivateCfg(privateCfg: TPrivateCfg): Promise<void>;
  /**
   * Implement ONLY when the provider's credential is a machine-refreshable
   * token (OAuth access/refresh token) that is SAFE to destroy on a 401 to
   * force a re-auth flow (Dropbox, SuperSync). Do NOT implement for
   * user-typed secrets (WebDAV/Nextcloud passwords) — clearing them is
   * irreversible data loss. Absence is a deliberate, supported no-op:
   * `ProviderManager.clearAuthCredentials` skips providers without this
   * hook. See issue #7616.
   */
  clearAuthCredentials?(): Promise<void>;
  /**
   * Drops caches derived from the stored credentials so the next read hits
   * the persistent store. Implement when the provider caches credential
   * state that another context sharing the store (a second browser tab)
   * can change underneath it — e.g. SuperSync's token-derived cursor key.
   */
  invalidateCredentialCache?(): void;
  /**
   * Whether the configured account was synced on this device before, but another
   * account of the same provider since. Implement when switching accounts keeps
   * the provider id, so that the host can't see the switch itself (#12709).
   */
  isReturnToEarlierAccount?(): Promise<boolean>;
  /**
   * Whether this device last synced with another account of the same provider,
   * known here or not. Unlike `isReturnToEarlierAccount`, it also holds for a
   * first visit and after a backup import, which clears the stored cursors.
   */
  isOtherAccountThanLastSynced?(): Promise<boolean>;
}

export interface FileRevResponse {
  rev: string;
}

export interface FileDownloadResponse extends FileRevResponse {
  dataStr: string;
}

export interface FileSyncProvider<
  PID extends ProviderId = ProviderId,
  TPrivateCfg = unknown,
> extends SyncProviderBase<PID, TPrivateCfg> {
  isLimitedToSingleFileSync?: boolean;

  getFileRev(targetPath: string, localRev: string | null): Promise<FileRevResponse>;
  downloadFile(targetPath: string): Promise<FileDownloadResponse>;
  /**
   * Conditionally replaces a file when `revToMatch` is a revision returned by a
   * prior read. A `null` revision means "create only if absent"; force overwrite
   * bypasses the condition. Network providers should enforce the comparison in
   * the storage service itself. Providers backed by an API without atomic CAS
   * may only offer a documented best-effort check and must not be presented as
   * safe for concurrent multi-device writers.
   */
  uploadFile(
    targetPath: string,
    dataStr: string,
    revToMatch: string | null,
    isForceOverwrite?: boolean,
  ): Promise<FileRevResponse>;
  removeFile(targetPath: string): Promise<void>;
  /**
   * Throws unless the storage itself answers. Implement it when something in front
   * of the storage can report a file as missing while the storage is down, e.g. a
   * reverse proxy (#12876). It may create the sync folder to find out. Called only
   * before this device replaces a remote that looks empty or forgets its place there,
   * so ordinary syncs do not pay for it.
   */
  assertStorageAnswers?(): Promise<void>;
}

/** A server that keeps rows, see `docs/plans/2026-12-26-field-sync-trial.md`. */
export interface OperationSyncCapable {
  supportsOperationSync: boolean;
  exchangeFieldRows(body: object): Promise<unknown>;
  isOtherAccount?(): Promise<boolean>;
  getLastServerSeq(): Promise<number>;
  setLastServerSeq(seq: number): Promise<void>;
  deleteAllData(): Promise<{ success: boolean }>;
  getEncryptKey(): Promise<string | undefined>;
}
