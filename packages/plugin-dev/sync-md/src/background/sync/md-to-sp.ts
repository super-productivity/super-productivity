import { BatchOperation, Project, Task } from '@super-productivity/plugin-api';
import { ParsedTask, parseMarkdownWithHeader } from './markdown-parser';
import { generateTaskOperations } from './generate-task-operations';
import { deleteTasks, planDeletions, withoutTasks } from './delete-tasks';
import { isSameState, LastSync } from './last-sync';
import { addKeptRows } from './match-rows';
import { mergeAppChanges } from './merge-app-changes';
import { runOperations } from './run-operations';
import { getSyncedTasks, orderTasks } from './synced-tasks';

/** The operations always include the order, even if it is the same. */
const isNoChange = (operations: BatchOperation[], taskIds: string[]): boolean =>
  operations.every((op) => op.type === 'reorder' && op.taskIds.join() === taskIds.join());

/**
 * After a batch the app adds all top-level tasks to the project's regular list, also
 * those in the backlog, which would then show up twice.
 */
const restoreBacklog = async (projectId: string): Promise<void> => {
  const projects = await PluginAPI.getAllProjects();
  const project = projects.find((p) => p.id === projectId);
  const backlogIds = new Set(project?.backlogTaskIds ?? []);
  const taskIds = project?.taskIds ?? [];
  if (!taskIds.some((id) => backlogIds.has(id))) {
    return;
  }
  await PluginAPI.reorderTasks(
    taskIds.filter((id) => !backlogIds.has(id)),
    projectId,
    'project',
  );
};

/** Returns the number of deleted tasks, without the subtasks deleted with them. */
const importRows = async (
  rows: ParsedTask[],
  tasks: Task[],
  project: Project,
): Promise<number> => {
  const { first, last, ids } = planDeletions(
    generateTaskOperations(rows, tasks, project.id),
    tasks,
  );
  await deleteTasks(first);

  const tasksLeft = withoutTasks(tasks, ids);
  const operations = generateTaskOperations(rows, tasksLeft, project.id);
  const orderLeft = (project.taskIds ?? []).filter((id) => !ids.has(id));
  // Without a change, the batch would only cost another synced change. With a backlog
  // even two: the batch and the correction after it.
  const isSkippable = ids.size > 0 || !!project.backlogTaskIds?.length;
  if (operations.length > 0 && !(isSkippable && isNoChange(operations, orderLeft))) {
    console.log(
      `[sync-md] Executing ${operations.length} sync operations for project ${project.id}`,
      operations,
    );

    await runOperations(project.id, operations, tasksLeft);

    console.log('[sync-md] Sync operations completed successfully');
    await restoreBacklog(project.id);
  }

  await deleteTasks(last);
  return first.length + last.length;
};

/** Returns whether there is a message, which another one would hide. */
const showMessage = (deletedCount: number, hasKeptLinked: boolean): boolean => {
  const sentences = [
    // For a single task, the app's own message is better: it has an Undo button
    ...(deletedCount > 1
      ? [
          `Deleted ${deletedCount} tasks. You can restore them from History → Recently deleted.`,
        ]
      : []),
    ...(hasKeptLinked
      ? [
          'Rows were added again: deleting their tasks could also delete the linked issue or event. You can do that in the app.',
        ]
      : []),
  ];
  if (sentences.length) {
    PluginAPI.showSnack({
      msg: `Sync.md: ${sentences.join(' ')}`,
      // Without a button, the message would be gone after three seconds
      action: { label: 'OK', onClick: () => undefined },
    });
  }
  return deletedCount > 0 || hasKeptLinked;
};

export interface ImportResult {
  /** The file lacks changes of the app, or has rows of backlog tasks. */
  needsExport: boolean;
  /** Another message would hide the one about deleted or kept tasks. */
  hasMessage: boolean;
}

/**
 * Replicate markdown content to Super Productivity tasks. Changes made in the app since
 * `lastSync` are kept; without it, no task is deleted.
 */
export const mdToSp = async (
  markdownContent: string,
  projectId: string,
  lastSync: LastSync | null,
): Promise<ImportResult> => {
  try {
    // Get current state
    const currentTasks = await PluginAPI.getTasks();
    const currentProjects = await PluginAPI.getAllProjects();

    const project = currentProjects.find((p) => p.id === projectId);
    if (!project) {
      throw new Error(`Project ${projectId} not found`);
    }

    // Filter tasks for the specific project
    const projectTasks = currentTasks.filter((task) => task.projectId === projectId);

    // Parse markdown with error tracking
    const parseResult = parseMarkdownWithHeader(markdownContent, projectTasks);

    // Report parse errors to user if any
    if (parseResult.errors && parseResult.errors.length > 0) {
      const errorMsg = `Found ${parseResult.errors.length} issue(s) in markdown:\n${parseResult.errors.slice(0, 3).join('\n')}`;
      console.warn('[sync-md]', errorMsg);

      PluginAPI.showSnack({
        msg: `Sync.md: ${parseResult.errors.length} parsing issue(s). Check console for details.`,
        type: 'WARNING',
      });
    }

    // A backlog task isn't in the file, so a missing row doesn't mean it was deleted.
    // One that was moved there since the last export still has its row.
    const syncedTasks = new Set(getSyncedTasks(projectTasks, project));
    const backlogTasks = new Map(
      projectTasks
        .filter((task) => !syncedTasks.has(task))
        .map((task): [string | null, Task] => [task.id, task]),
    );
    const allRows = [...parseResult.tasks, ...parseResult.unparsedRows];
    const rowIds = new Set(allRows.map((row) => row.id));
    // Released versions wrote the subtasks of backlog tasks as top-level rows
    const isMisplaced = (row: ParsedTask): boolean => {
      const parentId = backlogTasks.get(row.id)?.parentId;
      return !!parentId && !row.isSubtask && !rowIds.has(parentId);
    };
    const parsedTasks = parseResult.tasks.filter((row) => !isMisplaced(row));
    const unparsedRows = parseResult.unparsedRows.filter((row) => !isMisplaced(row));
    const matchableIds = new Set([...parsedTasks, ...unparsedRows].map((row) => row.id));
    const tasksToMatch = projectTasks.filter(
      (task) => syncedTasks.has(task) || matchableIds.has(task.id),
    );
    const readRows = (content: string): ParsedTask[] => {
      const { tasks, unparsedRows: unread } = parseMarkdownWithHeader(
        content,
        projectTasks,
      );
      return addKeptRows(tasks, unread, tasksToMatch);
    };
    const fileRows = addKeptRows(parsedTasks, unparsedRows, tasksToMatch);
    // Without any row, the text of the file was replaced: keep all tasks
    const base = fileRows.length ? lastSync : null;
    const { rows, isChanged, hasKeptLinked } = mergeAppChanges({
      rows: fileRows,
      tasks: orderTasks(tasksToMatch, project.taskIds),
      lastRows: base?.content ? readRows(base.content) : [],
      lastTasks: base?.tasks ?? [],
      hasRecord: !!base,
    });
    const isAppChanged =
      !base || !isSameState(base, orderTasks([...syncedTasks], project.taskIds));
    const hasOutdatedRows = allRows.some((row) => backlogTasks.has(row.id));

    const deletedCount = await importRows(rows, tasksToMatch, project);
    return {
      needsExport: hasOutdatedRows || (isAppChanged && isChanged),
      hasMessage: showMessage(deletedCount, hasKeptLinked),
    };
  } catch (error) {
    console.error('[sync-md] Error in mdToSp:', error);

    // Show user-friendly error notification
    PluginAPI.showSnack({
      msg: `Sync.md: Failed to sync markdown to SP. ${error instanceof Error ? error.message : 'Unknown error'}`,
      type: 'ERROR',
    });

    // Re-throw to allow caller to handle if needed
    throw error;
  }
};
