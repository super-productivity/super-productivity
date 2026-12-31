import type { PluginSyncDirection } from '@super-productivity/plugin-api';
import { t } from '../../issue-provider-kit';
import { getLinkedTasks, LinkedTask, toSyncedLine } from './app-task';
import { isSeen } from './issue';
import { isIdWritten, NoteTask } from './note';
import { isRepeating } from './task-fields';
import { withId } from './task-id';
import { formatTaskLine, isClosed, TaskLine } from './task-line';
import { Marker, withoutMarker } from './task-text';
import { QUIET_MS, Vault, VaultTask } from './vault';

/** A vault in use. */
export interface Connection {
  readonly vault: Vault;
  readonly marker: Marker;
  /** Tasks deleted in the app; their lines may still have the tag and the ID. */
  readonly deletedIds: Set<string>;
  /** What the user has chosen for the tick. */
  tickDirection: PluginSyncDirection;
  /** By `performance.now()`: like the polls, it stands still while the computer sleeps. */
  usedAt: number;
}

type Change = (task: NoteTask) => TaskLine;

/** An error that the app keeps to itself. */
export const expectedSkip = (reason: string): Error =>
  Object.assign(new Error(`[Obsidian] ${reason}`), { isExpectedSyncSkip: true, reason });

export const notFound = (): Error =>
  Object.assign(expectedSkip('No such task'), { status: 404 });

const toPaths = (tasks: VaultTask[]): Set<string> =>
  new Set(tasks.map(({ path }) => path));

const toIds = (tasks: VaultTask[]): Set<string> => new Set(tasks.map(({ id }) => id));

/** For a poll: what can't be written now waits for the next one. */
const tryEdit = async (vault: Vault, path: string, change: Change): Promise<boolean> => {
  try {
    return await vault.edit(path, change);
  } catch (error) {
    console.warn('[obsidian-issue-provider]', error);
    return false;
  }
};

const waitUntilQuiet = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, QUIET_MS));

/** For something the user has just done: if the note is in use, a second try is worth it. */
const editPatiently = async (
  vault: Vault,
  path: string,
  change: Change,
): Promise<boolean> => {
  if (await vault.edit(path, change)) {
    return true;
  }
  await waitUntilQuiet();
  return vault.edit(path, change);
};

/** Takes the tag and the ID off the lines of deleted tasks. */
const releaseLines = async (
  { vault, marker, deletedIds }: Connection,
  linked: ReadonlyMap<string, LinkedTask>,
  edit: typeof tryEdit,
): Promise<void> => {
  // The app may still have a task for a line: a subtask that is a task of its own by now,
  // or one that another computer has made.
  for (const id of linked.keys()) {
    deletedIds.delete(id);
  }
  for (const path of vault.getPaths(deletedIds)) {
    await edit(vault, path, ({ id, line }) =>
      deletedIds.has(id) ? withId(withoutMarker(line, marker), null) : line,
    );
  }
};

/**
 * Gives new lines their ID and returns them, without the subtasks of a new task: the app
 * asks for these when it has the task.
 */
export const importNew = async (
  connection: Connection,
  existingIds: string[],
): Promise<VaultTask[]> => {
  const { vault, deletedIds } = connection;
  const linked = await getLinkedTasks();
  await releaseLines(connection, linked, tryEdit);
  // The note may have moved here from the folder of another provider, with its task.
  const existing = new Set([...existingIds, ...linked.keys(), ...deletedIds]);
  // A line with an ID had a task: if the app doesn't have that any more, the user has
  // deleted it. A provider without any task is a new one instead.
  const isDeleted = (task: NoteTask): boolean =>
    existingIds.length > 0 && isIdWritten(task);
  const found = vault
    .getTasks()
    .filter((task) => !isClosed(task.line) && !existing.has(task.id) && !isDeleted(task));
  const newIds = toIds(found);
  for (const path of toPaths(found.filter((task) => !isIdWritten(task)))) {
    await tryEdit(vault, path, (task) =>
      newIds.has(task.id) ? withId(task.line, task.id) : task.line,
    );
  }
  const ready = vault
    .getTasks()
    .filter((task) => newIds.has(task.id) && isIdWritten(task));
  const readyIds = toIds(ready);
  return ready.filter(({ parentId }) => !parentId || !readyIds.has(parentId));
};

/** The app has just added a task: writes its ID and returns the subtasks it doesn't have. */
export const takeOver = async (
  { vault }: Connection,
  id: string,
): Promise<VaultTask[]> => {
  const isSubtask = (task: NoteTask): boolean =>
    task.parentId === id && !isClosed(task.line);
  const path = vault.getTask(id)?.path;
  if (path) {
    await editPatiently(vault, path, (task) =>
      task.id === id || isSubtask(task) ? withId(task.line, task.id) : task.line,
    );
  }
  const linked = await getLinkedTasks();
  return vault
    .getTasks()
    .filter((task) => isSubtask(task) && isIdWritten(task) && !linked.has(task.id));
};

/** The line as the app's task wants it, unless it has news that the app doesn't know yet. */
const getWanted = (
  { vault, marker, tickDirection }: Connection,
  { id, line }: NoteTask,
  appTask: LinkedTask,
): TaskLine => {
  const ownLine = withId(line, id);
  const isUpToDate = isSeen(line, marker, appTask.issueLastUpdated ?? 0);
  return tickDirection === 'both' && isUpToDate
    ? toSyncedLine(ownLine, appTask, vault.getSettings())
    : ownLine;
};

/**
 * Writes what is still missing in the notes, such as a tick made on the phone. Returns
 * whether that worked for all of them.
 */
export const catchUp = async (
  connection: Connection,
  linked: ReadonlyMap<string, LinkedTask>,
): Promise<boolean> => {
  const { vault } = connection;
  await releaseLines(connection, linked, tryEdit);
  const change: Change = (task) => {
    const appTask = linked.get(task.id);
    if (appTask) {
      return getWanted(connection, task, appTask);
    }
    // The ID of another task has come here with a copy or with the Enter key.
    return isIdWritten(task) ? task.line : withId(task.line, null);
  };
  const behind = vault
    .getTasks()
    .filter((task) => formatTaskLine(change(task)) !== formatTaskLine(task.line));
  let isComplete = true;
  for (const path of toPaths(behind)) {
    isComplete = (await tryEdit(vault, path, change)) && isComplete;
  }
  return isComplete;
};

/** The tasks go to the archive now, so a note in use gets a second try. */
export const catchUpForGood = async (
  connection: Connection,
  linked: ReadonlyMap<string, LinkedTask>,
): Promise<void> => {
  try {
    await connection.vault.refresh();
    if (!(await catchUp(connection, linked))) {
      await waitUntilQuiet();
      await catchUp(connection, linked);
    }
  } catch (error) {
    // Not thrown, or the app would stop waiting for the other vaults.
    console.warn('[obsidian-issue-provider]', error);
  }
};

/** Writes the tick that the user has just set or removed in the app. */
export const update = async (
  { vault, tickDirection }: Connection,
  id: string,
  isDone: boolean,
): Promise<void> => {
  const task = vault.getTask(id);
  if (!task) {
    throw notFound();
  }
  if (isRepeating(task.line) && isDone !== isClosed(task.line)) {
    throw new Error(t('ERROR.REPEATING'));
  }
  const appTask = { timeSpent: 0, ...(await getLinkedTasks()).get(id), isDone };
  const isWritten = await editPatiently(vault, task.path, ({ id: otherId, line }) =>
    otherId === id ? toSyncedLine(withId(line, id), appTask, vault.getSettings()) : line,
  );
  if (!isWritten) {
    // The next poll writes it, but only if ticks go in both directions.
    throw tickDirection === 'both'
      ? expectedSkip('Note in use')
      : new Error(t('ERROR.IN_USE'));
  }
};

/**
 * The user has deleted a task in the app: its line stays, but no longer belongs to the
 * app. The same goes for its subtasks. What can't be written now waits for the next poll.
 */
export const release = async (connection: Connection, id: string): Promise<void> => {
  const { vault, deletedIds } = connection;
  const subtasks = vault.getTasks().filter(({ parentId }) => parentId === id);
  for (const deletedId of [id, ...toIds(subtasks)]) {
    deletedIds.add(deletedId);
  }
  await releaseLines(connection, await getLinkedTasks(), editPatiently);
};
