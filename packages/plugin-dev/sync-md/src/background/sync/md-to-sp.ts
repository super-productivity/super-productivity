import { BatchOperation, Project, Task } from '@super-productivity/plugin-api';
import { ParsedTask, parseMarkdownWithHeader } from './markdown-parser';
import { generateTaskOperations } from './generate-task-operations';
import { isSameState, LastSync } from './last-sync';
import { addKeptRows } from './match-rows';
import { mergeAppChanges } from './merge-app-changes';
import { runOperations } from './run-operations';
import { getSyncedTasks, orderTasks } from './synced-tasks';

/**
 * The operations always include the order, even if it is the same. With a backlog, that
 * alone would cost two synced changes: the batch and the correction after it.
 */
const isNoChangeWithBacklog = (
  operations: BatchOperation[],
  { taskIds, backlogTaskIds }: Partial<Project>,
): boolean =>
  !!backlogTaskIds?.length &&
  operations.every(
    (op) => op.type === 'reorder' && op.taskIds.join() === (taskIds ?? []).join(),
  );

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

/** needs-export: the file lacks changes of the app, or has rows of backlog tasks */
export type ImportResult = 'done' | 'needs-export';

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
    const { rows, isChanged } = mergeAppChanges({
      rows: addKeptRows(parsedTasks, unparsedRows, tasksToMatch),
      tasks: orderTasks(tasksToMatch, project.taskIds),
      lastRows: lastSync?.content ? readRows(lastSync.content) : [],
      lastTasks: lastSync?.tasks ?? [],
      hasRecord: !!lastSync,
    });
    const isAppChanged =
      !lastSync || !isSameState(lastSync, orderTasks([...syncedTasks], project.taskIds));
    const hasOutdatedRows = allRows.some((row) => backlogTasks.has(row.id));

    // Generate operations with validation
    const operations = generateTaskOperations(rows, tasksToMatch, projectId);

    // Execute batch operations
    if (operations.length > 0 && !isNoChangeWithBacklog(operations, project)) {
      console.log(
        `[sync-md] Executing ${operations.length} sync operations for project ${projectId}`,
        operations,
      );

      await runOperations(projectId, operations, tasksToMatch);

      console.log('[sync-md] Sync operations completed successfully');
      await restoreBacklog(projectId);
    }
    return hasOutdatedRows || (isAppChanged && isChanged) ? 'needs-export' : 'done';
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
