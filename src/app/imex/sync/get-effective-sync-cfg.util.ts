import { SyncConfig } from '../../features/config/global-config.model';
import { SyncProviderId } from '../../op-log/sync-providers/provider.const';

/**
 * "Only sync manually" is an option of the file providers. SuperSync's settings
 * don't show it, so a value left over from a file provider must not switch off
 * its automatic sync (#12693). The stored value stays for a return to one.
 */
export const getEffectiveSyncCfg = (cfg: SyncConfig): SyncConfig =>
  cfg?.syncProvider === SyncProviderId.SuperSync && cfg.isManualSyncOnly
    ? { ...cfg, isManualSyncOnly: false }
    : cfg;
