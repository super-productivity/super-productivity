// Barrel export for sync module - providers and related types

// Types from sync.types.ts
export {
  ValidationResult,
  EncryptAndCompressCfg,
  ModelBase,
  ModelCfg,
  ModelCfgs,
  AllModelData,
  LocalFileSyncPrivateCfg,
  SyncProviderPrivateCfg,
  PrivateCfgByProviderId,
  CompleteBackup,
  CurrentProviderPrivateCfg,
} from './core/types/sync.types';

// Enums and constants from provider.const.ts
export {
  SyncProviderId,
  SyncStatus,
  PRIVATE_CFG_PREFIX,
  toSyncProviderId,
} from './sync-providers/provider.const';

// Error classes
export {
  ImpossibleError,
  DecryptError,
  DecryptNoPasswordError,
  EncryptNoPasswordError,
  WebCryptoNotAvailableError,
  RemoteFileNotFoundAPIError,
  MissingCredentialsSPError,
  NetworkUnavailableSPError,
  AuthFailSPError,
  LockAcquisitionTimeoutError,
  PotentialCorsError,
} from './core/errors/sync-errors';

// Provider interfaces
export { SyncProviderBase, FileSyncProvider } from './sync-providers/provider.interface';

// Provider types
export type { DropboxPrivateCfg } from '@sp/sync-providers/dropbox';
export type { OneDrivePrivateCfg } from '@sp/sync-providers/onedrive';
