import { Task } from '@super-productivity/plugin-api';
import { LocalUserCfg } from '../local-config';
import { parseMarkdownWithHeader } from './markdown-parser';
import { addKeptRows, findParentRows, matchRowsToTasks } from './match-rows';

/** The parts of a task that the file shows. */
export type TaskState = Pick<Task, 'id' | 'title' | 'isDone' | 'subTaskIds'> & {
  notes: string;
  parentId: string | null;
};

/**
 * The file and the tasks when they last had the same content. A difference to it shows
 * which side changed; without it, a task from another device looks like a deleted row.
 */
export interface LastSync extends LocalUserCfg {
  content: string;
  tasks: TaskState[];
}

// Local, because the file and its path differ between devices
const LOCAL_STORAGE_KEY = 'sync-md-last-sync';
// Used while the storage fails: without any record, the file would undo app changes
let unstoredLastSync: LastSync | null = null;

export const toTaskStates = (tasks: (Task | TaskState)[]): TaskState[] =>
  tasks.map(({ id, title, isDone, notes, parentId, subTaskIds }) => ({
    id,
    title,
    isDone,
    notes: notes ?? '',
    parentId: parentId || null,
    subTaskIds: subTaskIds ?? [],
  }));

export const isSameState = (lastSync: LastSync, tasks: Task[]): boolean =>
  JSON.stringify(lastSync.tasks) === JSON.stringify(toTaskStates(tasks));

export const loadLastSync = ({ filePath, projectId }: LocalUserCfg): LastSync | null => {
  try {
    const lastSync =
      unstoredLastSync ??
      (JSON.parse(localStorage.getItem(LOCAL_STORAGE_KEY) ?? 'null') as LastSync | null);
    return lastSync?.filePath === filePath && lastSync.projectId === projectId
      ? lastSync
      : null;
  } catch (error) {
    console.error('[sync-md] Failed to load the last sync:', error);
    return null;
  }
};

export const saveLastSync = (
  { filePath, projectId }: LocalUserCfg,
  content: string,
  tasks: (Task | TaskState)[],
): void => {
  const lastSync: LastSync = { filePath, projectId, content, tasks: toTaskStates(tasks) };
  try {
    localStorage.setItem(LOCAL_STORAGE_KEY, JSON.stringify(lastSync));
    unstoredLastSync = null;
  } catch (error) {
    // Too large, for example. After a restart, no task is deleted without a record;
    // with an old one, the wrong ones could be.
    console.error('[sync-md] Failed to save the last sync:', error);
    localStorage.removeItem(LOCAL_STORAGE_KEY);
    unstoredLastSync = lastSync;
  }
};

/**
 * Record an import whose result isn't in the file yet, in case the file can't be written
 * or was edited meanwhile. Tasks without a row must stay out: they would count as
 * deleted. Rows without a task keep the old state, which tells that the app removed them.
 */
export const saveImport = (
  config: LocalUserCfg,
  content: string,
  tasks: Task[],
): void => {
  const { tasks: parsedTasks, unparsedRows } = parseMarkdownWithHeader(content, tasks);
  const rows = addKeptRows(parsedTasks, unparsedRows, tasks);
  const matches = matchRowsToTasks(rows, findParentRows(rows), tasks);
  const taskIds = new Set(tasks.map((task) => task.id));
  const rowIds = new Set(rows.map((row) => row.id));
  const removedTasks = (loadLastSync(config)?.tasks ?? []).filter(
    ({ id }) => !taskIds.has(id) && rowIds.has(id),
  );
  saveLastSync(config, content, [...new Set(matches.values()), ...removedTasks]);
};
