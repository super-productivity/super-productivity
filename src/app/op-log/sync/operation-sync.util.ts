import {
  SyncProviderBase,
  OperationSyncCapable,
} from '../sync-providers/provider.interface';
import { SyncProviderId } from '../sync-providers/provider.const';

/** Provider IDs that use file-based operation sync (WebDAV, Dropbox, OneDrive, LocalFile, Nextcloud) */
const FILE_BASED_PROVIDER_IDS: Set<SyncProviderId> = new Set([
  SyncProviderId.WebDAV,
  SyncProviderId.Dropbox,
  SyncProviderId.OneDrive,
  SyncProviderId.LocalFile,
  SyncProviderId.Nextcloud,
]);

export const isOperationSyncCapable = (
  provider: SyncProviderBase<SyncProviderId>,
): provider is SyncProviderBase<SyncProviderId> & OperationSyncCapable =>
  (provider as Partial<OperationSyncCapable>).supportsOperationSync === true;

/**
 * Type guard to check if a provider uses file-based operation sync.
 * File-based providers (WebDAV, Dropbox, OneDrive, LocalFile, Nextcloud) use file storage for sync.
 */
export const isFileBasedProvider = (
  provider: SyncProviderBase<SyncProviderId>,
): boolean => {
  return isFileBasedProviderId(provider.id);
};

/**
 * Id-based sibling of `isFileBasedProvider` for callers that only have the
 * provider id, not a resolved provider instance (e.g. the sync-config dialog
 * deciding whether to offer pre-upload encryption during first-time setup).
 */
export const isFileBasedProviderId = (id: SyncProviderId): boolean => {
  return FILE_BASED_PROVIDER_IDS.has(id);
};
