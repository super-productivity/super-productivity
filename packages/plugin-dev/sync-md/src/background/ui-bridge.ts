import { writeTasksFile } from './helper/file-utils';
import { loadLocalConfig, LocalUserCfg, saveLocalConfig } from './local-config';
import { initSyncManager, stopSyncManager } from './sync/sync-manager';

type UiMessage =
  | { type: 'getConfig' }
  | { type: 'saveConfig'; config: LocalUserCfg }
  | { type: 'stopSync' };

// Anything else would be looked up, and created, in the folder of the app.
const FULL_PATH = /^([\\/]|[a-z]:[\\/])/i;

const saveConfig = async (config: LocalUserCfg): Promise<void> => {
  if (!FULL_PATH.test(config.filePath)) {
    throw new Error('Enter the full path of the file, without ~ or quotation marks');
  }
  // Creates the note if it is missing. A sync doesn't, because the note may only be out of
  // reach, for example on a drive that isn't connected yet.
  await writeTasksFile(config.filePath, '', null);
  saveLocalConfig(config);
  initSyncManager(config);
};

/** The last synced note is still remembered, so that starting again picks up both sides. */
const stopSync = (): void => {
  stopSyncManager();
  const config = loadLocalConfig();
  if (config) {
    saveLocalConfig({ ...config, enabled: false });
  }
};

/** The app passes errors on to the form, which shows them. */
const handleMessage = async (message: unknown): Promise<LocalUserCfg | null | void> => {
  const uiMessage = message as UiMessage;
  switch (uiMessage.type) {
    case 'getConfig':
      return loadLocalConfig();
    case 'saveConfig':
      return saveConfig(uiMessage.config);
    case 'stopSync':
      return stopSync();
    default:
      throw new Error('Unknown message type');
  }
};

export const initUiBridge = (): void => {
  PluginAPI.onMessage?.(handleMessage);
};
