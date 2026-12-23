import { BatchOperation, Project, Task } from '@super-productivity/plugin-api';
import { ParsedTask, parseMarkdownWithHeader } from './markdown-parser';
import { generateTaskOperations } from './generate-task-operations';
import { runOperations } from './run-operations';
import { getSyncedTasks } from './synced-tasks';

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
const restoreBacklog = async (projectId: string): Promise<boolean> => {
  const projects = await PluginAPI.getAllProjects();
  const project = projects.find((p) => p.id === projectId);
  const backlogIds = new Set(project?.backlogTaskIds ?? []);
  const taskIds = project?.taskIds ?? [];
  if (!taskIds.some((id) => backlogIds.has(id))) {
    return false;
  }
  await PluginAPI.reorderTasks(
    taskIds.filter((id) => !backlogIds.has(id)),
    projectId,
    'project',
  );
  return true;
};

/**
 * - outdated-rows: the file has rows of tasks that are in the backlog, so it needs an export
 * - list-corrected: see `restoreBacklog`; the app reports that like a change by the user
 */
export type ImportResult = 'done' | 'outdated-rows' | 'list-corrected';

/**
 * Replicate markdown content to Super Productivity tasks
 * Uses the new generateTaskOperations function for proper bidirectional sync.
 */
export const mdToSp = async (
  markdownContent: string,
  projectId: string,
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
    let result: ImportResult = allRows.some((row) => backlogTasks.has(row.id))
      ? 'outdated-rows'
      : 'done';

    // Generate operations with validation
    const operations = generateTaskOperations(
      parsedTasks,
      tasksToMatch,
      projectId,
      unparsedRows,
    );

    // Execute batch operations
    if (operations.length > 0 && !isNoChangeWithBacklog(operations, project)) {
      console.log(
        `[sync-md] Executing ${operations.length} sync operations for project ${projectId}`,
        operations,
      );

      await runOperations(projectId, operations, tasksToMatch);

      console.log('[sync-md] Sync operations completed successfully');
      const isListCorrected = await restoreBacklog(projectId);
      if (isListCorrected && result === 'done') {
        result = 'list-corrected';
      }
    }
    return result;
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
