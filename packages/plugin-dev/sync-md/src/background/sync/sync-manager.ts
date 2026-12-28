import { startFileWatcher, stopFileWatcher } from './file-watcher';
import { spToMd } from './sp-to-md';
import { ImportResult, mdToSp } from './md-to-sp';
import { addMissingIds } from './add-missing-ids';
import { getFileStats, readTasksFile, writeTasksFile } from '../helper/file-utils';
import { SYNC_DEBOUNCE_MS, SYNC_DEBOUNCE_MS_MD_TO_SP } from '../config.const';
import { PluginHooks } from '@super-productivity/plugin-api';
import { LocalUserCfg } from '../local-config';
import {
  isSameState,
  loadLastSync,
  saveImport,
  saveLastSync,
  toTaskStates,
} from './last-sync';
import { logSyncVerification, verifySyncState } from './verify-sync';
import { readSyncedTasks } from './synced-tasks';
import { log } from '../../shared/logger';

/** Returns the content that is now in sync with the app, or null if nothing was synced. */
type Sync = () => Promise<string | null>;

let syncInProgress = false;
let lastRun: Promise<void> = Promise.resolve();
let mdToSpDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let spToMdDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let isWindowFocused = document.hasFocus();
let pendingMdToSpSync: LocalUserCfg | null = null;
let activeConfig: LocalUserCfg | null = null;
// The app's tasks when a sync failed: the app reports changes every second during time
// tracking, which must not repeat the failure and its message each time
let failedAppState: string | null = null;

const clearTimers = (): void => {
  if (mdToSpDebounceTimer) {
    clearTimeout(mdToSpDebounceTimer);
    mdToSpDebounceTimer = null;
  }
  if (spToMdDebounceTimer) {
    clearTimeout(spToMdDebounceTimer);
    spToMdDebounceTimer = null;
  }
  pendingMdToSpSync = null;
};

export const initSyncManager = (config: LocalUserCfg): void => {
  // Reset all internal state for a clean start
  activeConfig = config;
  failedAppState = null;
  clearTimers();

  // Stop any existing file watcher
  stopFileWatcher();

  // Set up window focus tracking
  setupWindowFocusTracking();

  // Perform initial sync; it starts the file watcher when it is done
  performInitialSync(config)
    .then(() => log.debug('SyncMD initial sync completed'))
    .catch((error) => log.error('SyncMD initial sync failed', error));

  // Set up hooks for SP changes
  setupSpHooks(config);
};

/** Run one sync at a time, also when the settings change while one is running. */
const runSync = (config: LocalUserCfg, sync: Sync): Promise<void> => {
  const previousRun = lastRun;
  lastRun = (async () => {
    await previousRun;
    // The settings changed while this sync was waiting
    if (config !== activeConfig) return;

    const syncedContent = await runUnwatched(config, sync);
    if (syncedContent === null || config !== activeConfig) return;

    // Edits during the sync went unnoticed. Look for them only once: a folder that
    // changes or refuses each write must not cause a loop.
    const content = await readTasksFile(config.filePath).catch((error) => {
      console.error('[sync-md] Failed to look for new edits:', error);
      return null;
    });
    if (content && content !== syncedContent) {
      await runUnwatched(config, () => importFile(config));
    }
  })();
  return lastRun;
};

/** Without the file watcher, which would take the plugin's own writes for edits. */
const runUnwatched = async (config: LocalUserCfg, sync: Sync): Promise<string | null> => {
  syncInProgress = true;
  // This sync covers what they wait for
  clearTimers();
  stopFileWatcher();
  try {
    const syncedContent = await sync();
    failedAppState = null;
    return syncedContent;
  } catch (error) {
    console.error('[sync-md] Sync failed:', error);
    failedAppState = await readSyncedTasks(config.projectId)
      .then((tasks) => JSON.stringify(toTaskStates(tasks)))
      .catch(() => null);
    return null;
  } finally {
    watchFile();
    syncInProgress = false;
  }
};

const performInitialSync = (config: LocalUserCfg): Promise<void> =>
  runSync(config, async () => {
    try {
      return await syncOnStart(config);
    } catch (error) {
      PluginAPI.showSnack({
        msg: 'Sync.md: Initial sync failed. Plugin is still active. Check console.',
        type: 'ERROR',
      });
      throw error;
    }
  });

/** Without any task, not even an archived one, the app has probably lost its data. */
const isAppEmpty = async (): Promise<boolean> =>
  !(await PluginAPI.getTasks()).length && !(await PluginAPI.getArchivedTasks()).length;

const syncOnStart = async (config: LocalUserCfg): Promise<string | null> => {
  if (!(await getFileStats(config.filePath))) {
    return spToMd(config, null);
  }
  const content = await readTasksFile(config.filePath);
  if (!content) {
    return null;
  }
  const tasks = await readSyncedTasks(config.projectId);
  // The file can then be the only copy, so it is imported as on the first start
  const isDataLost = !tasks.length && (await isAppEmpty());
  const lastSync = isDataLost ? null : loadLastSync(config);
  if (lastSync?.content === content) {
    const isAppChanged = !isSameState(lastSync, tasks);
    return isAppChanged ? spToMd(config, content) : content;
  }

  const { needsExport } = await mdToSp(content, config.projectId, lastSync);
  logSyncVerification(await verifySyncState(config), 'initial sync');
  if (!needsExport) {
    return addIdsToFile(config, content);
  }
  saveImport(config, content, await readSyncedTasks(config.projectId));
  return spToMd(config, content);
};

/**
 * Without IDs, tasks are found by title only, so a row renamed later would become a
 * new task and lose the time, tags and dates of the old one. So this adds the missing
 * IDs and leaves the rest of the imported file as it is.
 */
const addIdsToFile = async (
  config: LocalUserCfg,
  importedContent: string,
): Promise<string | null> => {
  const tasks = await readSyncedTasks(config.projectId);
  saveImport(config, importedContent, tasks);
  const content = addMissingIds(importedContent, tasks);
  if (content === null) {
    return spToMd(config, importedContent);
  }
  if (content !== importedContent) {
    if ((await readTasksFile(config.filePath)) !== importedContent) {
      return importedContent;
    }
    await writeTasksFile(config.filePath, content);
  }
  saveLastSync(config, content, tasks);
  return content;
};

/**
 * Always watches the file from the current settings: a sync started before the
 * settings changed must not switch back to the old file.
 */
const watchFile = (): void => {
  const config = activeConfig;
  if (!config) return;
  startFileWatcher(config.filePath, () => {
    handleFileChange(config);
  });
};

const handleFileChange = (config: LocalUserCfg): void => {
  if (mdToSpDebounceTimer) {
    console.log('[sync-md] Clearing existing MD to SP debounce timer');
    clearTimeout(mdToSpDebounceTimer);
  }

  // If window is focused, sync immediately without debounce
  if (isWindowFocused) {
    console.log('[sync-md] file change & window:focused => syncing immediately');
    handleMdToSpSync(config);
    return;
  }

  // Mark that we have a pending MD to SP sync
  pendingMdToSpSync = config;

  // Use 10 second debounce for MD to SP sync when window is not focused
  console.log(
    `[sync-md] file change & window:unfocused => debouncing for ${SYNC_DEBOUNCE_MS_MD_TO_SP}ms (10 seconds)`,
  );

  mdToSpDebounceTimer = setTimeout(() => {
    console.log('[sync-md] MD to SP debounce timer fired, executing sync');
    handleMdToSpSync(config);
  }, SYNC_DEBOUNCE_MS_MD_TO_SP);
};

const handleMdToSpSync = async (config: LocalUserCfg): Promise<void> => {
  if (syncInProgress) {
    // The running sync looks for edits at its end
    console.log('[sync-md] MD to SP sync skipped - sync already in progress');
    return;
  }
  await runSync(config, () => importFile(config));
};

const readFile = async (config: LocalUserCfg): Promise<string | null> => {
  try {
    return await readTasksFile(config.filePath);
  } catch (error) {
    PluginAPI.showSnack({
      msg: `Sync.md: Cannot read file ${config.filePath}. Check permissions.`,
      type: 'ERROR',
    });
    throw error;
  }
};

/** Bring the edits of the file into the app, and the app's own changes into the file. */
const importFile = async (config: LocalUserCfg): Promise<string | null> => {
  const content = await readFile(config);
  if (!content) {
    return null;
  }

  let result: ImportResult;
  try {
    result = await mdToSp(content, config.projectId, loadLastSync(config));
  } catch (error) {
    // Error already shown by mdToSp, but add guidance
    PluginAPI.showSnack({
      msg: 'Sync.md: Check markdown file for orphaned subtasks or formatting issues',
      type: 'WARNING',
    });
    throw error;
  }

  // Read before the check, which then notices changes made since
  const tasks = await readSyncedTasks(config.projectId);
  const verificationResult = await verifySyncState(config);
  logSyncVerification(verificationResult, 'MD to SP sync (file change)');
  let syncedContent = content;
  if (!result.needsExport && verificationResult.isInSync) {
    saveLastSync(config, content, tasks);
  } else {
    saveImport(config, content, tasks);
    // Also assigns the missing IDs
    syncedContent = await exportTasks(config, content);
  }
  // Show success notification (optional, can be removed if too noisy)
  if (!result.hasMessage) {
    PluginAPI.showSnack({ msg: 'Sync.md: Synced successfully', type: 'SUCCESS' });
  }
  return syncedContent;
};

const exportTasks = async (
  config: LocalUserCfg,
  expectedContent: string | null,
): Promise<string> => {
  try {
    const content = await spToMd(config, expectedContent);
    logSyncVerification(await verifySyncState(config), 'SP to MD sync');
    return content;
  } catch (error) {
    PluginAPI.showSnack({
      msg: `Sync.md: Could not update ${config.filePath}. Check console.`,
      type: 'ERROR',
    });
    throw error;
  }
};

const setupSpHooks = (config: LocalUserCfg): void => {
  // Also reports changes from other devices, undo and archiving
  PluginAPI.registerHook(PluginHooks.DATA_CHANGED, () => handleSpChange(config));
};

const handleSpChange = (config: LocalUserCfg): void => {
  // The app keeps the hooks registered with earlier settings
  if (config !== activeConfig) return;
  if (spToMdDebounceTimer) {
    clearTimeout(spToMdDebounceTimer);
  }
  // For SP changes, we always use the short debounce since the user is actively using SP
  spToMdDebounceTimer = setTimeout(() => {
    spToMdDebounceTimer = null;
    syncSpChange(config).catch((error) =>
      console.error('[sync-md] Failed to read the tasks:', error),
    );
  }, SYNC_DEBOUNCE_MS);
};

const syncSpChange = async (config: LocalUserCfg): Promise<void> => {
  // An import also triggers the hooks, but leaves nothing to write
  const lastSync = loadLastSync(config);
  const tasks = await readSyncedTasks(config.projectId);
  if (
    (lastSync && isSameState(lastSync, tasks)) ||
    failedAppState === JSON.stringify(toTaskStates(tasks))
  ) {
    return;
  }
  if (syncInProgress) {
    handleSpChange(config);
    return;
  }

  await runSync(config, async () => {
    const content = await readFile(config);
    // An edit still waiting for its import must not be overwritten
    return content && content !== loadLastSync(config)?.content
      ? importFile(config)
      : exportTasks(config, content);
  });
};

const setupWindowFocusTracking = (): void => {
  // Check if the API is available
  if (!PluginAPI.onWindowFocusChange) {
    console.log('[sync-md] Window focus tracking not available');
    return;
  }

  PluginAPI.onWindowFocusChange((isFocused: boolean) => {
    const wasFocused = isWindowFocused;
    isWindowFocused = isFocused;
    console.log(`[sync-md] Window focus changed: ${isFocused ? 'focused' : 'unfocused'}`);

    // If window gains focus and we have a pending MD to SP sync, trigger it immediately
    if (isFocused && !wasFocused && pendingMdToSpSync && mdToSpDebounceTimer) {
      console.log(
        '[sync-md] Window gained focus, triggering pending MD to SP sync immediately',
      );
      clearTimeout(mdToSpDebounceTimer);
      mdToSpDebounceTimer = null;

      // Trigger the sync immediately with the stored config
      const configToSync = pendingMdToSpSync;
      pendingMdToSpSync = null;
      handleMdToSpSync(configToSync);
    } else {
      console.log(
        // eslint-disable-next-line max-len
        `[sync-md] Window focus conditions: focused=${isFocused}, wasFocused=${wasFocused}, pendingSync=${!!pendingMdToSpSync}, timer=${!!mdToSpDebounceTimer}`,
      );
    }
  });
};
