import { Task } from '@super-productivity/plugin-api';
import {
  writeTasksFile,
  ensureDirectoryExists,
  readTasksFile,
} from '../helper/file-utils';
import { LocalUserCfg } from '../local-config';
import {
  indentNotes,
  KnownTask,
  normalizeNotes,
  ParsedTask,
  parseMarkdownWithHeader,
  TaskParseResult,
} from './markdown-parser';
import {
  addKeptRows,
  findKeptRows,
  findParentRows,
  matchRowsToTasks,
  TaskRow,
} from './match-rows';
import { loadLastSync, saveLastSync } from './last-sync';
import { readSyncedTasks } from './synced-tasks';

const DEFAULT_INDENT = '  ';

/**
 * Replicate Super Productivity tasks to markdown file
 * Gets tasks for the specific project and writes them to the configured file.
 * Writes nothing if the file is no longer `expectedContent` (null: missing), as the
 * user edited it since.
 * Returns the content that the user's file had after this, without such an edit.
 */
export const spToMd = async (
  config: LocalUserCfg,
  expectedContent?: string | null,
): Promise<string> => {
  // Ensure directory exists
  await ensureDirectoryExists(config.filePath);

  const tasks = await readSyncedTasks(config.projectId);

  // Keep the user's text around the tasks. A failed read must abort the export:
  // writing without that text would delete it. A missing file reads as null.
  const existingContent = await readTasksFile(config.filePath);
  if (expectedContent !== undefined && existingContent !== expectedContent) {
    return expectedContent ?? '';
  }
  const lastSync = loadLastSync(config);
  const content = updateContent(
    existingContent ?? '',
    tasks,
    // By its new notes, a task's old ones could be mistaken for subtasks
    lastSync && lastSync.content === existingContent ? lastSync.tasks : tasks,
  );
  const finalContent = /^[^\n]*\r\n/.test(existingContent ?? '')
    ? content.replace(/\r?\n/g, '\r\n')
    : content;

  // Writing the same again could make a file sync service report a conflict
  if (finalContent !== existingContent) {
    await writeTasksFile(config.filePath, finalContent);
  }
  saveLastSync(config, finalContent, tasks);
  return finalContent;
};

interface FileUpdate {
  content: string;
  tasks: Task[];
  parsed: TaskParseResult;
}

interface RowUpdate {
  task: Task;
  /** The task's row and notes as the app has them. */
  newText: string[];
  linesOfRow: Map<number, number[]>;
  isReformat: boolean;
}

/** Bring the rows in line with the app and leave all other text where it is. */
const updateContent = (
  content: string,
  appTasks: Task[],
  knownTasks: KnownTask[],
): string => {
  const parsed = parseMarkdownWithHeader(content, knownTasks);
  const tasks = skipNotesInText(appTasks, content, parsed);
  const updated = updateRows({ content, tasks, parsed });
  if (isReadAs(updated, tasks)) {
    return updated;
  }
  // In a file with mixed indentation, a new subtask could be read back as a note
  const reformatted = updateRows({ content, tasks, parsed }, true);
  return isReadAs(reformatted, tasks) ? reformatted : updated;
};

/**
 * Older versions take text between the tasks for notes of the task above it, up to 20.4
 * without its first characters. If another device still uses one, writing these notes
 * would add them to that text, which would become longer notes, and so on without end.
 */
const skipNotesInText = (
  tasks: Task[],
  content: string,
  { tasks: rows, indentSize }: TaskParseResult,
): Task[] => {
  const lines = content.split('\n');
  const matches = matchRowsToTasks(rows, findParentRows(rows), tasks);
  const skipped = new Map<string, Task>();
  rows.forEach((row, i) => {
    const task = matches.get(row);
    const text = toTextLines(lines.slice(row.line + 1, rows[i + 1]?.line));
    const notes = toTextLines(task?.notes?.split('\n'));
    const cutLength = (row.indent >= indentSize ? row.indent : 0) + indentSize;
    const isInText = notes.every((line, index) =>
      [text[index]?.trim(), text[index]?.slice(cutLength)].includes(line),
    );
    if (task && isInText && notes.length > toTextLines(row.notes?.split('\n')).length) {
      skipped.set(task.id, { ...task, notes: row.notes });
    }
  });
  return tasks.map((task) => skipped.get(task.id) ?? task);
};

const toTextLines = (lines: string[] = []): string[] =>
  lines.map((line) => line.trimEnd()).filter(Boolean);

const isReadAs = (content: string, tasks: Task[]): boolean => {
  const parsed = parseMarkdownWithHeader(content, tasks);
  const rows = addKeptRows(parsed.tasks, parsed.unparsedRows, tasks);
  const parentRows = findParentRows(rows);
  const readTasks = rows.map((row) => [
    row.id,
    normalizeNotes(row.notes),
    parentRows.get(row)?.id,
  ]);
  const wantedTasks = listRows(tasks).map(({ task, parent }) => [
    task.id,
    normalizeNotes(task.notes),
    parent?.id,
  ]);
  return JSON.stringify(readTasks) === JSON.stringify(wantedTasks);
};

/** Change only the rows and notes that differ from the app, or all if `isReformat`. */
const updateRows = (
  { content, tasks, parsed }: FileUpdate,
  isReformat = false,
): string => {
  const { linesOfRow, indentSize } = parsed;
  const rows = [...parsed.tasks, ...parsed.unparsedRows].sort((a, b) => a.line - b.line);
  if (!rows.length) {
    return [content, convertTasksToMarkdown(tasks)].filter(Boolean).join('\n');
  }
  const unit = findUnit(rows, indentSize, isReformat);
  const plannedRows = planRows(rows, tasks, { unit, isReformat });
  const keptRows = plannedRows.flatMap(({ row }) => row ?? []);
  const lines = content.split(/\r?\n/);
  const removedLines = findRemovedLines(lines, linesOfRow, keptRows);
  // newLines[i + 1] is line i with what is added below it, newLines[0] is above all
  const newLines = [[], ...lines.map((line, i) => (removedLines.has(i) ? [] : [line]))];

  let rowEnd = rows[0].line;
  plannedRows.forEach(({ task, row, indent }) => {
    const newText = formatRow(task, unit, indent);
    if (row) {
      rowEnd = replaceRow(newLines, row, { task, newText, linesOfRow, isReformat });
      return;
    }
    // Directly below the task before it, so that it gets below the same heading
    const nextRow = keptRows.find(({ line }) => line >= rowEnd);
    rowEnd = skipDeeperLines(lines.slice(0, nextRow?.line), rowEnd, indent);
    newLines[rowEnd].push(...newText);
  });
  // Lines added at the end of the file take the place of the blank ones there
  const textEnd = content.trimEnd().split('\n').length;
  if (newLines[textEnd].length > 1) {
    newLines.length = textEnd + 1;
  }
  return newLines.flat().join('\n');
};

/** One level of indentation in the file. */
const findUnit = (
  rows: ParsedTask[],
  indentSize: number,
  isReformat: boolean,
): string => {
  // Any other row can be a checkbox from notes that were replaced in the app
  const subtaskRow = rows.find((row) => getIndent(row).length === indentSize);
  const unit = subtaskRow ? getIndent(subtaskRow) : DEFAULT_INDENT;
  // With a single space, checkboxes in notes can be read back as subtasks
  return isReformat && unit === ' ' ? DEFAULT_INDENT : unit;
};

/** The tasks in the order of the app, with their rows if those stay in place. */
const planRows = (
  rows: ParsedTask[],
  tasks: Task[],
  { unit, isReformat }: { unit: string; isReformat: boolean },
): Array<{ task: Task; row?: ParsedTask; indent: string }> => {
  const taskRows = listRows(tasks);
  const keptRows = findKeptRows(rows, taskRows);
  // All tasks can be indented, below list items without a checkbox
  let rootIndent = isReformat ? '' : getIndent(rows[0]);
  let subtaskIndent = rootIndent + unit;
  return taskRows.map(({ task, parent }) => {
    const row = keptRows.get(task);
    const newIndent = parent ? subtaskIndent : rootIndent;
    const indent = row && !isReformat ? getIndent(row) : newIndent;
    rootIndent = parent ? rootIndent : indent;
    subtaskIndent = parent ? indent : indent + unit;
    return { task, row, indent };
  });
};

/** Text that is indented deeper than a new row must not follow it as its notes. */
const skipDeeperLines = (lines: string[], start: number, indent: string): number => {
  let end = start;
  for (let i = start; i < lines.length; i++) {
    const lineIndent = lines[i].search(/\S/);
    if (lineIndent > indent.length) {
      end = i + 1;
    } else if (lineIndent >= 0) {
      break;
    }
  }
  return end;
};

/** Replace a task's row and notes where they differ from the app. Returns their end. */
const replaceRow = (
  newLines: string[][],
  row: ParsedTask,
  { task, newText, linesOfRow, isReformat }: RowUpdate,
): number => {
  const [newRow, ...newNotes] = newText;
  const noteLines = (linesOfRow.get(row.line) ?? []).slice(1);
  // Older versions wrote the notes of a parent below its subtasks
  const nextRow = [...linesOfRow.keys()].find((line) => line > row.line) ?? Infinity;
  const nearNoteLines = noteLines.filter((line) => line < nextRow);
  // A row that can't be parsed has no title here, and its notes are unknown
  const isRewrite = isReformat || !row.title;
  const isSameRow =
    row.id === task.id && row.completed === task.isDone && row.title === task.title;
  if (isRewrite || !isSameRow) {
    newLines[row.line + 1] = [newRow];
  }
  if (isRewrite || normalizeNotes(row.notes) !== normalizeNotes(task.notes)) {
    noteLines.forEach((line) => (newLines[line + 1] = []));
    newLines[nearNoteLines[0] ?? row.line + 1].push(...newNotes);
  }
  return Math.max(row.line, ...nearNoteLines) + 1;
};

/**
 * Lines of the rows that don't stay, with the blank lines up to a task next to them, as
 * those would pile up in a list with blank lines between the tasks.
 */
const findRemovedLines = (
  lines: string[],
  linesOfRow: Map<number, number[]>,
  keptRows: ParsedTask[],
): Set<number> => {
  const keptLines = new Set(keptRows.flatMap((row) => linesOfRow.get(row.line) ?? []));
  const removedRows = [...linesOfRow.keys()].filter((line) => !keptLines.has(line));
  const removed = new Set(removedRows.flatMap((line) => linesOfRow.get(line) ?? []));
  const isGap = (line: number): boolean =>
    removed.has(line) || lines[line]?.trim() === '';

  removedRows.forEach((line) => {
    let start = line;
    let end = line;
    while (isGap(end)) end++;
    while (isGap(start - 1)) start--;
    if (linesOfRow.has(end)) {
      start = line;
    } else if (keptLines.has(start - 1)) {
      end = line;
    } else {
      return;
    }
    for (let i = start; i < end; i++) removed.add(i);
  });
  return removed;
};

const getIndent = (row: ParsedTask): string => row.originalLine.match(/^\s*/)?.[0] ?? '';

/** The tasks in the order of their rows, subtasks below their parent. */
const listRows = (tasks: Task[]): TaskRow[] => {
  const rows: TaskRow[] = [];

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
    rows.push({ task: parentTask });

    // Subtasks in the parent's order, then those it doesn't list: the next import
    // would delete a task without a row
    const subtasks = subtasksByParent.get(parentTask.id) ?? [];
    const listedSubtasks = (parentTask.subTaskIds ?? []).flatMap(
      (id) => subtasks.find((subtask) => subtask.id === id) ?? [],
    );
    for (const subtask of new Set([...listedSubtasks, ...subtasks])) {
      rows.push({ task: subtask, parent: parentTask });
    }
  }

  // Also process orphaned subtasks (subtasks whose parent is not in the current task list)
  const allSubtasks = tasks.filter((task) => task.parentId);
  const parentIds = new Set(parentTasks.map((t) => t.id));
  const orphanedSubtasks = allSubtasks.filter(
    (subtask) => subtask.parentId && !parentIds.has(subtask.parentId),
  );

  for (const orphan of orphanedSubtasks) {
    rows.push({ task: orphan }); // No indentation for orphaned subtasks
  }

  return rows;
};

/**
 * Convert SP tasks to markdown format with proper hierarchy
 * Implements the user requirements:
 * - Tasks and subtasks as markdown checklists
 * - Task notes shown directly below their task
 * - Proper indentation for subtasks
 */
export const convertTasksToMarkdown = (tasks: Task[]): string =>
  listRows(tasks)
    .flatMap(({ task, parent }) =>
      formatRow(task, DEFAULT_INDENT, parent ? DEFAULT_INDENT : ''),
    )
    .join('\n')
    .trim();

/** A task's row and notes. `unit` is one level of indentation. */
const formatRow = (task: Task, unit: string, indent: string): string[] => {
  // In the user's own text, a subtask can be indented less than one level
  const isIndented = indent.length >= unit.length || !!(indent && task.parentId);
  const noteIndent = isIndented ? indent + unit : unit;
  // Checkboxes in notes are always at the depth of subtask notes, so that those of a
  // parent aren't read back as subtasks.
  const checkboxIndent = isIndented ? noteIndent : unit + unit;
  return [
    indent + formatTask(task),
    // Below the subtasks, the notes could be read back as those of the last subtask
    ...indentNotes(normalizeNotes(task.notes), noteIndent, checkboxIndent),
  ];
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
