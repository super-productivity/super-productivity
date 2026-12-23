export interface LocalUserCfg {
  filePath: string;
  projectId: string;
  /** False after the user stopped syncing; older settings don't have it. */
  enabled?: boolean;
}

// Storage key for local config
const LOCAL_STORAGE_KEY = 'sync-md-config';

export const loadLocalConfig = (): LocalUserCfg | null => {
  try {
    const savedData = localStorage.getItem(LOCAL_STORAGE_KEY);
    if (savedData) {
      return JSON.parse(savedData) as LocalUserCfg;
    }
    return null;
  } catch (error) {
    console.error('[sync-md] Failed to load config:', error);
    return null;
  }
};

export const saveLocalConfig = (config: LocalUserCfg): void => {
  localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(config));
};
