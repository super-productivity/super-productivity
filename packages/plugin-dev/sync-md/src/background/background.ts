import { initSyncManager } from './sync/sync-manager';
import { initUiBridge } from './ui-bridge';
import { loadLocalConfig } from './local-config';

initUiBridge();

PluginAPI.onReady?.(() => {
  const config = loadLocalConfig();
  if (config?.filePath && config.enabled !== false) {
    initSyncManager(config);
  }
});
