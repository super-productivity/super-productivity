import { generateTaskOperations } from './generate-task-operations';
import { loadProject } from './load-project';
import { mergeTasks } from './merge-tasks';

interface ImportOptions {
  content: string;
  projectId: string;
  /** The note as it was after the last sync, null if that isn't known. */
  lastSynced: string | null;
  archivedIds: string[];
}

interface ImportResult {
  isUpdated: boolean;
  isRemoved: boolean;
  isMovedToNewParent: boolean;
  unreadableLines: number[];
}

/** Apply what was changed in the note since the last sync to the project's tasks. */
export const mdToSp = async (
  content: string,
  projectId: string,
  lastSynced: string | null = null,
): Promise<void> => {
  // Without the last sync, a row whose task has been archived looks like a new one.
  const archivedTasks = lastSynced === null ? await PluginAPI.getArchivedTasks() : [];
  const archivedIds = archivedTasks.map(({ id }) => id);
  const options = { content, projectId, lastSynced, archivedIds };
  const result = await importNote(options);
  if (result.isMovedToNewParent) {
    // A batch can't put a task below a parent that it creates; now the parent exists.
    await importNote(options);
  }
  showResult(result);
};

const importNote = async ({
  projectId,
  archivedIds,
  ...note
}: ImportOptions): Promise<ImportResult> => {
  const { project, tasks, backlogIds } = await loadProject(projectId);
  const hiddenIds = new Set([...archivedIds, ...backlogIds]);
  const { rows, removedIds, unreadableLines } = mergeTasks({ ...note, tasks, hiddenIds });

  const operations = generateTaskOperations(rows, tasks);
  if (operations.length > 0) {
    const result = await PluginAPI.batchUpdateForProject({ projectId, operations });
    if (!result.success) {
      const summary = (result.errors ?? [])
        .map((e) => `Op ${e.operationIndex}: ${e.message}`)
        .slice(0, 3)
        .join('; ');
      throw new Error(`Batch operations failed: ${summary}`);
    }
    if (project.backlogTaskIds?.length) {
      await removeBacklogFromList(projectId);
    }
  }

  // Deleted one by one, because only these can be restored from "Recently deleted".
  for (const id of removedIds) {
    await PluginAPI.deleteTask(id);
  }

  return {
    isUpdated: operations.length > 0,
    isRemoved: removedIds.length > 0,
    isMovedToNewParent: operations.some(
      (op) => op.type === 'update' && !!op.updates.parentId?.startsWith('temp_'),
    ),
    unreadableLines,
  };
};

// shortcut: a batch adds the backlog to the regular list as well, so take it out again —
// remove this once the app keeps the two apart.
const removeBacklogFromList = async (projectId: string): Promise<void> => {
  const { taskIds, backlogTaskIds } = (await loadProject(projectId)).project;
  await PluginAPI.reorderTasks(
    taskIds.filter((id) => !backlogTaskIds.includes(id)),
    projectId,
    'project',
  );
};

const showResult = ({ isUpdated, isRemoved, unreadableLines }: ImportResult): void => {
  if (isRemoved) {
    // The app offers to undo the deletion, and another message would replace that one.
    return;
  }
  if (unreadableLines.length) {
    const lines = unreadableLines.slice(0, 3).join(', ');
    PluginAPI.showSnack({
      msg: `Sync.md: Can't read the task in line ${lines}${unreadableLines.length > 3 ? ', …' : ''}. It stays as it is in the app.`,
      type: 'WARNING',
    });
  } else if (isUpdated) {
    PluginAPI.showSnack({ msg: 'Sync.md: Synced successfully', type: 'SUCCESS' });
  }
};
