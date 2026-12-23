import { FILE_WATCH_POLL_INTERVAL_MS } from '../config.const';
import { getFileStats } from '../helper/file-utils';
import { lazySetInterval } from '../helper/lazy-set-interval';

let stopPolling: (() => void) | null = null;

/** Calls `onChange` when the file is saved, and when it is back after it was missing. */
export const startFileWatcher = (filePath: string, onChange: () => void): void => {
  stopFileWatcher();

  if (!PluginAPI.executeNodeScript) {
    console.warn('File watching is only available in the desktop version');
    return;
  }

  // undefined: not known yet, null: there is no file, or it can't be read right now
  let lastMtime: number | null | undefined;

  const checkFile = async (): Promise<void> => {
    let mtime: number | null = null;
    try {
      mtime = (await getFileStats(filePath))?.mtime.getTime() ?? null;
    } catch (error) {
      console.warn('[sync-md] Failed to check the note for changes:', error);
    }
    const isChanged = lastMtime !== undefined && mtime !== null && mtime !== lastMtime;
    lastMtime = mtime;
    if (isChanged) {
      onChange();
    }
  };

  void checkFile();
  stopPolling = lazySetInterval(checkFile, FILE_WATCH_POLL_INTERVAL_MS);
};

export const stopFileWatcher = (): void => {
  stopPolling?.();
  stopPolling = null;
};
