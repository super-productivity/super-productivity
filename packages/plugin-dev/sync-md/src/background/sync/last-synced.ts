import { LocalUserCfg } from '../local-config';

interface LastSynced {
  projectId: string;
  content: string;
}

// shortcut: nothing removes the copies of notes that are no longer in use. A list of the
// notes could do that, should they ever take up too much of the storage.
const getStorageKey = (filePath: string): string => `sync-md-last-synced:${filePath}`;

/** Copies the storage has no room for. They last until the app is closed. */
const unstoredCopies = new Map<string, LastSynced>();

/**
 * What the note contained after the last sync. It tells which side was changed since
 * then; without it, nothing is ever deleted.
 * @returns null if this note wasn't synced with this project last time
 */
export const loadLastSynced = ({ filePath, projectId }: LocalUserCfg): string | null => {
  const key = getStorageKey(filePath);
  try {
    const saved =
      unstoredCopies.get(key) ??
      (JSON.parse(localStorage.getItem(key) ?? 'null') as LastSynced | null);
    return saved?.projectId === projectId ? saved.content : null;
  } catch (error) {
    console.error('[sync-md] Failed to load the last synced note:', error);
    return null;
  }
};

export const saveLastSynced = (
  { filePath, projectId }: LocalUserCfg,
  content: string,
): void => {
  const lastSynced: LastSynced = { projectId, content };
  const key = getStorageKey(filePath);
  // With an outdated copy, tasks added since then would look like removed rows.
  unstoredCopies.delete(key);
  localStorage.removeItem(key);
  try {
    localStorage.setItem(key, JSON.stringify(lastSynced));
  } catch (error) {
    console.error('[sync-md] Failed to store the synced note:', error);
    unstoredCopies.set(key, lastSynced);
  }
};
