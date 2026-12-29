import {
  type FileSyncProvider as GenericFileSyncProvider,
  type SyncProviderBase as GenericSyncProviderBase,
} from '@sp/sync-providers/provider-types';
import type { SyncProviderId } from './provider.const';
import type { PrivateCfgByProviderId } from '../core/types/sync.types';

export type {
  OperationSyncCapable,
  SyncProviderAuthHelper,
} from '@sp/sync-providers/provider-types';

export type SyncProviderBase<PID extends SyncProviderId> = GenericSyncProviderBase<
  PID,
  PrivateCfgByProviderId<PID>
>;
export type FileSyncProvider<PID extends SyncProviderId> = GenericFileSyncProvider<
  PID,
  PrivateCfgByProviderId<PID>
>;
