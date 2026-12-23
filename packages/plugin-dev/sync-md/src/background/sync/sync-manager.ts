import { PluginHooks } from '@super-productivity/plugin-api';
import {
  NOTE_SETTLE_MS,
  SYNC_DEBOUNCE_MS,
  SYNC_DEBOUNCE_MS_MD_TO_SP,
} from '../config.const';
import { readTasksFile } from '../helper/file-utils';
import { LocalUserCfg } from '../local-config';
import { startFileWatcher, stopFileWatcher } from './file-watcher';
import { loadLastSynced, saveLastSynced } from './last-synced';
import { mdToSp } from './md-to-sp';
import { spToMd } from './sp-to-md';

let activeConfig: LocalUserCfg | null = null;
let isSyncing = false;
let isSyncQueued = false;
let isWindowFocused = document.hasFocus();
let fileChangeTimer: ReturnType<typeof setTimeout> | undefined;
let spChangeTimer: ReturnType<typeof setTimeout> | undefined;
let shownProblem: string | null = null;

export const initSyncManager = (config: LocalUserCfg): void => {
  stopSyncManager();
  activeConfig = config;

  PluginAPI.onWindowFocusChange?.(handleWindowFocusChange);
  PluginAPI.registerHook(PluginHooks.ANY_TASK_UPDATE, handleSpChange);
  PluginAPI.registerHook(PluginHooks.PROJECT_LIST_UPDATE, handleSpChange);
  // The only one for a new subtask.
  PluginAPI.registerHook(PluginHooks.TASK_CREATED, handleSpChange);

  // Before the note is read for the first time, so that no edit goes unnoticed.
  startFileWatcher(config.filePath, handleFileChange);
  void sync();
};

/** Leaves the note and the tasks as they are. */
export const stopSyncManager = (): void => {
  activeConfig = null;
  shownProblem = null;
  clearTimers();
  stopFileWatcher();
};

const handleFileChange = (): void => {
  if (isWindowFocused) {
    void sync();
    return;
  }
  // Editors save while the user is still typing, so wait for a pause.
  clearTimeout(fileChangeTimer);
  fileChangeTimer = setTimeout(() => void sync(), SYNC_DEBOUNCE_MS_MD_TO_SP);
};

const handleSpChange = (): void => {
  clearTimeout(spChangeTimer);
  spChangeTimer = setTimeout(() => void sync(), SYNC_DEBOUNCE_MS);
};

const handleWindowFocusChange = (isFocused: boolean): void => {
  // Not every change is reported, for example no archived task and no change from another
  // device. The note has them at the latest when the user leaves the app to look at it.
  const isLeaving = isWindowFocused && !isFocused;
  isWindowFocused = isFocused;
  if (isLeaving || (isFocused && fileChangeTimer)) {
    void sync();
  }
};

const clearTimers = (): void => {
  clearTimeout(fileChangeTimer);
  clearTimeout(spChangeTimer);
  fileChangeTimer = undefined;
  spChangeTimer = undefined;
};

/** Runs one sync at a time; a request during a sync leads to another one after it. */
const sync = async (): Promise<void> => {
  clearTimers();
  isSyncQueued = true;
  if (isSyncing) {
    return;
  }

  isSyncing = true;
  try {
    while (activeConfig && isSyncQueued) {
      isSyncQueued = false;
      await syncOnce(activeConfig).catch(showError);
    }
  } finally {
    isSyncing = false;
  }
};

/**
 * Both directions, whatever the reason for the sync is: first the changes in the note,
 * then the note gets the changes in the app. The sync's own write triggers another round,
 * which ends the cycle because it finds nothing left to do (#6021).
 */
const syncOnce = async (config: LocalUserCfg): Promise<void> => {
  const lastSynced = loadLastSynced(config);
  const content = await readNote(config, lastSynced);
  if (content === null) {
    return;
  }

  if (content !== lastSynced && content.trim()) {
    await mdToSp(content, config.projectId, lastSynced);
    // Already now: if the note can't be written, a change in the app would otherwise
    // look like an edit in the note next time, and would be undone.
    saveLastSynced(config, content);
    if (config !== activeConfig) {
      return;
    }
  }

  const syncedContent = await spToMd(config, content);
  if (syncedContent === null) {
    isSyncQueued = true;
  } else {
    saveLastSynced(config, syncedContent);
  }
  shownProblem = null;
};

/** @returns null if the note can't be synced now */
const readNote = async (
  config: LocalUserCfg,
  lastSynced: string | null,
): Promise<string | null> => {
  const content = await readTasksFile(config.filePath);
  if (content !== null && content === lastSynced) {
    return content;
  }

  if (await isBeingSaved(config.filePath, content)) {
    isSyncQueued = true;
    return null;
  }
  // The sync can have been stopped, or another note chosen, meanwhile.
  if (config !== activeConfig) {
    return null;
  }
  if (content === null) {
    showProblem(
      'The note is missing. Syncing goes on when it is back. To create it again, save the plugin settings.',
      'WARNING',
    );
  }
  return content;
};

/** While another program is saving the note, rows that aren't there yet look removed. */
const isBeingSaved = async (
  filePath: string,
  content: string | null,
): Promise<boolean> => {
  await new Promise((resolve) => setTimeout(resolve, NOTE_SETTLE_MS));
  return (await readTasksFile(filePath)) !== content;
};

const showError = (error: unknown): void => {
  console.error('[sync-md] Sync failed:', error);
  showProblem(error instanceof Error ? error.message : String(error), 'ERROR');
};

/** Every change leads to a new attempt, but the user needs to hear of a problem only once. */
const showProblem = (problem: string, type: 'WARNING' | 'ERROR'): void => {
  if (problem !== shownProblem) {
    shownProblem = problem;
    PluginAPI.showSnack({ msg: `Sync.md: ${problem}`, type });
  }
};
