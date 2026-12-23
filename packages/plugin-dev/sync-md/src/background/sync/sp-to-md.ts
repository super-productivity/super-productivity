import { Task } from '@super-productivity/plugin-api';
import {
  writeTasksFile,
  ensureDirectoryExists,
  readTasksFile,
} from '../helper/file-utils';
import { LocalUserCfg } from '../local-config';
import {
  NOTE_CHECKBOX,
  NOTE_CHECKBOX_INDENT,
  parseMarkdownWithHeader,
  trimBlankLines,
} from './markdown-parser';
import { getSyncedTasks } from './synced-tasks';

/**
 * Replicate Super Productivity tasks to markdown file
 * Gets tasks for the specific project and writes them to the configured file
 */
export const spToMd = async (config: LocalUserCfg): Promise<void> => {
  // Ensure directory exists
  await ensureDirectoryExists(config.filePath);

  // Get tasks and project info
  const allTasks = await PluginAPI.getTasks();
  const projects = await PluginAPI.getAllProjects();
  const project = projects.find((p) => p.id === config.projectId);

  const projectTasks = getSyncedTasks(allTasks, project ?? { id: config.projectId });

  // If project has taskIds, use them to order the tasks
  let orderedTasks = projectTasks;
  if (project && project.taskIds && project.taskIds.length > 0) {
    // Create a map for quick lookup
    const taskMap = new Map<string, Task>();
    projectTasks.forEach((task) => {
      taskMap.set(task.id, task);
    });

    // Order tasks according to project.taskIds
    const orderedParentTasks: Task[] = [];
    project.taskIds.forEach((taskId) => {
      const task = taskMap.get(taskId);
      if (task && !task.parentId) {
        orderedParentTasks.push(task);
      }
    });

    // Keep subtasks, and tasks missing from the project's list (possible after changes
    // on two devices): the next import would delete a task without a row
    const listedTasks = new Set(orderedParentTasks);
    const otherTasks = projectTasks.filter((task) => !listedTasks.has(task));
    orderedTasks = [...orderedParentTasks, ...otherTasks];
  }

  // Convert project tasks to markdown
  const markdown = convertTasksToMarkdown(orderedTasks);

  // Keep the user's text around the task list. A failed read must abort the
  // export: writing without that text would delete it. A missing file reads as null.
  const existingContent = await readTasksFile(config.filePath);
  const { header, footer } = parseMarkdownWithHeader(existingContent ?? '');
  const content = [header, markdown, footer].filter(Boolean).join('\n');
  const finalContent = /^[^\n]*\r\n/.test(existingContent ?? '')
    ? content.replace(/\r?\n/g, '\r\n')
    : content;

  // Write to file
  await writeTasksFile(config.filePath, finalContent);
};

/**
 * Convert SP tasks to markdown format with proper hierarchy
 * Implements the user requirements:
 * - Tasks and subtasks as markdown checklists
 * - Task notes shown directly below their task
 * - Proper indentation for subtasks
 */
export const convertTasksToMarkdown = (tasks: Task[]): string => {
  const lines: string[] = [];

  // Separate parent tasks and subtasks
  const parentTasks = tasks.filter((task) => !task.parentId);
  const subtasksByParent = new Map<string, Task[]>();

  // Group subtasks by parent
  tasks
    .filter((task) => task.parentId)
    .forEach((subtask) => {
      if (!subtasksByParent.has(subtask.parentId!)) {
        subtasksByParent.set(subtask.parentId!, []);
      }
      subtasksByParent.get(subtask.parentId!)!.push(subtask);
    });

  // Process parent tasks and their subtasks
  for (const parentTask of parentTasks) {
    // Add parent task
    lines.push(formatTask(parentTask));

    // Below the subtasks, the notes could be read back as those of the last subtask
    lines.push(...formatNotes(parentTask, 2));

    // Subtasks in the parent's order, then those it doesn't list: the next import
    // would delete a task without a row
    const subtasks = subtasksByParent.get(parentTask.id) ?? [];
    const listedSubtasks = (parentTask.subTaskIds ?? []).flatMap(
      (id) => subtasks.find((subtask) => subtask.id === id) ?? [],
    );
    for (const subtask of new Set([...listedSubtasks, ...subtasks])) {
      lines.push(formatTask(subtask, 2)); // 2 spaces indent
      lines.push(...formatNotes(subtask, 4));
    }
  }

  // Also process orphaned subtasks (subtasks whose parent is not in the current task list)
  const allSubtasks = tasks.filter((task) => task.parentId);
  const parentIds = new Set(parentTasks.map((t) => t.id));
  const orphanedSubtasks = allSubtasks.filter(
    (subtask) => subtask.parentId && !parentIds.has(subtask.parentId),
  );

  for (const orphan of orphanedSubtasks) {
    lines.push(formatTask(orphan)); // No indentation for orphaned subtasks
    lines.push(...formatNotes(orphan, 2));
  }

  return lines.join('\n').trim();
};

// Checkboxes in notes are always at the depth of subtask notes, so that those of a
// parent aren't read back as subtasks.
const formatNotes = (task: Task, indent: number): string[] => {
  const notes = trimBlankLines(task.notes ?? '');
  return notes
    ? notes
        .split(/\r?\n/)
        .map((line) =>
          line
            ? ' '.repeat(NOTE_CHECKBOX.test(line) ? NOTE_CHECKBOX_INDENT : indent) + line
            : '',
        )
    : [];
};

/**
 * Format a single task as a markdown checkbox
 */
export const formatTask = (task: Task, indent: number = 0): string => {
  const indentStr = ' '.repeat(indent);
  const checkbox = task.isDone ? '[x]' : '[ ]';
  // A second title line would be read back as text outside the task
  const title = task.title.replace(/[\r\n]+/g, ' ');
  const id = task.id ? `<!--${task.id}--> ` : '';

  return `${indentStr}- ${checkbox} ${id}${title}`;
};
