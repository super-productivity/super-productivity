import { SyncProviderId } from '../../op-log/sync-providers/provider.const';

/**
 * Whether anything the user turned on stops working offline, so the offline
 * banner has something to warn about: cloud sync, or an issue provider.
 * Turning sync off keeps the chosen provider in the config (#12307), so the
 * provider alone does not count.
 */
export const isInternetNeeded = (
  syncConfig: { isEnabled: boolean; syncProvider: SyncProviderId | null },
  enabledIssueProviderCount: number,
): boolean => {
  const hasCloudSync =
    syncConfig.isEnabled &&
    syncConfig.syncProvider !== null &&
    syncConfig.syncProvider !== SyncProviderId.LocalFile;
  return hasCloudSync || enabledIssueProviderCount > 0;
};
