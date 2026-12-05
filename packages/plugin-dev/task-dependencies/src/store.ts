import {
  DEPS_KEY_PREFIX,
  DepsMap,
  depsKey,
  getDeleteCleanup,
  parseBlockers,
  serializeBlockers,
  taskIdFromKey,
  wouldCreateCycle,
} from './graph';

/** The subset of PluginAPI the store needs — works from plugin.js and the iframe. */
export interface StorageApi {
  persistDataSynced(dataStr: string, key?: string): Promise<void>;
  loadSyncedData(key?: string): Promise<string | null>;
  listSyncedDataKeys(prefix?: string): Promise<string[]>;
}

/**
 * Load every task's blocker list. Records with no blockers are omitted.
 * `alsoLoad` task ids are read even if not listed yet: a freshly written key
 * only shows up in `listSyncedDataKeys` once the write reached app state.
 */
export const loadAllDeps = async (
  api: StorageApi,
  alsoLoad: readonly string[] = [],
): Promise<Record<string, string[]>> => {
  const listed = await api.listSyncedDataKeys(DEPS_KEY_PREFIX);
  const keys = [...new Set([...listed, ...alsoLoad.map(depsKey)])];
  const entries = await Promise.all(
    keys.map(async (key) => {
      const taskId = taskIdFromKey(key);
      return taskId
        ? ([taskId, parseBlockers(await api.loadSyncedData(key))] as const)
        : null;
    }),
  );
  const deps: Record<string, string[]> = {};
  for (const entry of entries) {
    if (entry && entry[1].length) deps[entry[0]] = entry[1];
  }
  return deps;
};

/**
 * Overwrite one task's blocker list. There is no delete API for synced keys,
 * so an empty list is stored rather than removing the key.
 */
export const saveBlockers = (
  api: StorageApi,
  taskId: string,
  blockedBy: readonly string[],
): Promise<void> => api.persistDataSynced(serializeBlockers(blockedBy), depsKey(taskId));

export type AddResult = 'added' | 'exists' | 'cycle';

/**
 * Add "`taskId` is blocked by `blockerId`". Re-reads the graph right before
 * writing so a stale UI snapshot cannot overwrite a newer list or sneak in a cycle.
 */
export const addBlocker = async (
  api: StorageApi,
  taskId: string,
  blockerId: string,
): Promise<AddResult> => {
  const deps: DepsMap = await loadAllDeps(api, [taskId, blockerId]);
  const current = deps[taskId] ?? [];
  if (current.includes(blockerId)) return 'exists';
  if (wouldCreateCycle(deps, taskId, blockerId)) return 'cycle';
  await saveBlockers(api, taskId, [...current, blockerId]);
  return 'added';
};

/** Remove one blocker from a task, re-reading the stored list first. */
export const removeBlocker = async (
  api: StorageApi,
  taskId: string,
  blockerId: string,
): Promise<void> => {
  const current = parseBlockers(await api.loadSyncedData(depsKey(taskId)));
  if (!current.includes(blockerId)) return;
  await saveBlockers(
    api,
    taskId,
    current.filter((id) => id !== blockerId),
  );
};

/**
 * Drop links to and from deleted tasks. Ids in `existingIds` were restored
 * (e.g. by undo) and keep their links, since a restored task gets its old id back.
 */
export const cleanupDeletedTasks = async (
  api: StorageApi,
  deletedIds: readonly string[],
  existingIds: ReadonlySet<string>,
): Promise<void> => {
  const goneIds = deletedIds.filter((id) => !existingIds.has(id));
  if (!goneIds.length) return;
  const writes = getDeleteCleanup(await loadAllDeps(api, goneIds), goneIds);
  for (const [taskId, blockedBy] of Object.entries(writes)) {
    await saveBlockers(api, taskId, blockedBy);
  }
};
