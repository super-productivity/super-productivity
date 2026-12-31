import { Task } from '@super-productivity/plugin-api';

export interface ParsedTask {
  line: number;
  /** In characters. A tab can count as more than one, see `expandTabs`. */
  indent: number;
  completed: boolean;
  id: string | null;
  title: string;
  originalLine: string;
  parentId?: string | null;
  isSubtask: boolean;
  depth: number;
  notes?: string;
  preserveNotes?: boolean;
}

export interface TaskParseResult {
  tasks: ParsedTask[];
  // Rows that keep a task ID but can't be parsed; they only hold that task's place.
  unparsedRows: ParsedTask[];
  errors: string[];
  header?: string;
  footer?: string;
  /** All lines of each task, by the line of its row. That one comes first. */
  linesOfRow: Map<number, number[]>;
  /** One level of indentation, in characters. */
  indentSize: number;
}

/** A task that is in the file; its notes and parent tell how its lines are to be read. */
export type KnownTask = Pick<Task, 'id' | 'title' | 'notes' | 'parentId'> & {
  /** Indentation of its row at the last sync. If it has another one now, the user moved it. */
  lastIndent?: string;
};

/** An ID has no spaces inside. Any other comment before a title is the user's own text. */
export const ID_COMMENT = String.raw`<!--\s*([^\s>]+)\s*-->`;
const TASK_LINE = new RegExp(
  String.raw`^(\s*)- \[([ xX])\]\s*(?:${ID_COMMENT}\s*)?(.*)$`,
);
// A row that keeps its ID but isn't a valid task, e.g. `- [-]`, `* [x]` or `- [ x]`.
const UNPARSED_ROW = new RegExp(String.raw`^(\s*)[-*+]\s*\[[^\]]*\]\s*${ID_COMMENT}`);

export const NOTE_CHECKBOX = /^\s*- \[[ xX]\]/;
/** The app writes the checkboxes in a task's notes at least this deep in the file. */
const CHECKLIST_LINE = /^(?:\s{4}|\t\t)\s*- \[[ xX]\]/;
/** Indentation of subtasks and of the notes of a parent in files the app writes. */
const DEFAULT_INDENT = 2;
/**
 * Ends the task above it, as in Markdown; other text needs a blank line for that. A
 * mistyped checkbox (`- []`) becomes a note, so that it is at least seen in the app.
 */
const BLOCK_START =
  /^\s*(?:#{1,6}(?:\s|$)|[-*+]\s(?!\[\])|\d+[.)]\s|>|```|~~~|<(?:[a-z][\w-]*[\s/>]|[/!])|(?:[-*_]\s*){3,}$)/i;
const LIST_ITEM = /^(?:[-*+]|\d+[.)])\s/;

/** An untitled checkbox starts nothing, so that the notes below it stay with their task. */
const isBlockStart = (line: string, previousLine = ''): boolean =>
  line.match(TASK_LINE)?.[4].trim() !== '' &&
  (!previousLine.trim() || BLOCK_START.test(line));

/**
 * Only the lines from an unindented task to the next unindented block. The rows in the
 * user's own text below that don't show how deep the subtasks of the file are.
 */
const hideText = (lines: string[]): string[] => {
  let isTaskBlock = false;
  return lines.map((line, i) => {
    if (/^\S/.test(line) && isBlockStart(line, lines[i - 1])) {
      isTaskBlock = TASK_LINE.test(line) || UNPARSED_ROW.test(line);
    }
    return isTaskBlock ? line : '';
  });
};

/** Remove the blank lines before and after a text, but no indentation. */
export const trimBlankLines = (text: string): string =>
  text.replace(/^(?:[^\S\n]*\n)+/, '').replace(/\s+$/, '');

export const normalizeNotes = (notes?: string | null): string =>
  trimBlankLines((notes ?? '').replace(/\r\n/g, '\n'));

export const indentNotes = (
  notes: string,
  indent: string,
  checkboxIndent: string,
): string[] =>
  (notes ? notes.split('\n') : []).map((line) =>
    line ? (NOTE_CHECKBOX.test(line) ? checkboxIndent : indent) + line : '',
  );

/**
 * Whether these lines of the file are the notes that the app has. How deep they are
 * doesn't matter: one row more or less can change how the rest of the file is read.
 */
const isSameNotes = (lines: string[], notes: string, isSubtask: boolean): boolean => {
  const [firstLine = ''] = lines;
  const indent = firstLine.slice(0, firstLine.search(/\S/) - notes.search(/\S/));
  // The app writes the checkboxes of a parent one level deeper than its other notes
  const isCheckbox = !isSubtask && NOTE_CHECKBOX.test(notes);
  const textIndent = isCheckbox ? indent.slice(indent.length / 2) : indent;
  const checkboxIndent = isSubtask ? textIndent : textIndent + textIndent;
  const appLines = indentNotes(notes, textIndent, checkboxIndent);
  return lines.join('\n') === appLines.join('\n');
};

/**
 * Lines with a checkbox that belongs to the notes of a task. The file alone doesn't
 * tell such a checkbox from a new subtask with the same indent, so this looks for
 * tasks that already have a checklist in their notes. Only needed as long as no
 * subtask has an ID: after that, the IDs show how deep subtasks are.
 */
const findChecklistLines = (
  lines: string[],
  knownTasks: KnownTask[],
  isKnownSubtask: (line: string) => boolean,
): Set<number> => {
  const checklistLines = new Set<number>();
  if (lines.some(isKnownSubtask)) {
    return checklistLines;
  }
  const tasksWithChecklist = knownTasks.filter((task) =>
    task.notes?.split('\n').some((line) => NOTE_CHECKBOX.test(line)),
  );
  const ids = new Set(tasksWithChecklist.map((task) => task.id));
  // A row that lost its ID is found by title, but only if there are no subtasks yet:
  // in a file without IDs, those could be mistaken for notes and then be deleted
  const titles = new Set(
    knownTasks.some((task) => task.parentId)
      ? []
      : tasksWithChecklist.map((task) => task.title.trim()),
  );
  const knownIds = new Set(knownTasks.map((task) => task.id));
  let hasChecklist = false;
  lines.forEach((line, index) => {
    const id = line.match(UNPARSED_ROW)?.[2] ?? '';
    if (/^- \[/.test(line)) {
      hasChecklist = knownIds.has(id)
        ? ids.has(id)
        : titles.has(line.match(TASK_LINE)?.[4].trim() ?? '');
    } else if (hasChecklist && CHECKLIST_LINE.test(line) && !knownIds.has(id)) {
      checklistLines.add(index);
    }
  });
  return checklistLines;
};

/** Whether the line is the row of a task. A checkbox without a title or an ID never is. */
const isRow = (line: string): boolean =>
  !!line.match(TASK_LINE)?.[4].trim() || UNPARSED_ROW.test(line);

/**
 * Index of the first line below the task list, including the blank lines before it.
 * The app always indents the notes it writes, so unindented text after the last
 * task row is the user's own and must not become task notes.
 */
const findFooterStart = (lines: string[]): number => {
  let lastTaskRow = lines.length - 1;
  while (
    lastTaskRow >= 0 &&
    // An empty checkbox is never imported as a task, so it doesn't extend the task list
    !isRow(lines[lastTaskRow])
  ) {
    lastTaskRow--;
  }
  if (lastTaskRow < 0) {
    return lines.length;
  }
  let start = lines.findIndex((line, i) => i > lastTaskRow && /^\S/.test(line));
  if (start < 0) {
    return lines.length;
  }
  while (!lines[start - 1].trim()) {
    start--;
  }
  return start;
};

interface TabOptions {
  indentSize: number;
  checklistLines: ReadonlySet<number>;
  knownTasks: KnownTask[];
}

/**
 * Some editors indent with a tab, whatever the file uses. In a file indented with spaces,
 * a tab fills up one level, before a new row as well as in the notes below it. All tabs
 * before a linked subtask are one level together.
 */
const expandTabs = (
  lines: string[],
  { indentSize, checklistLines, knownTasks }: TabOptions,
): string[] => {
  const rootIds = new Set(
    knownTasks
      .filter((task) => !task.parentId && task.lastIndent !== '')
      .map((task) => task.id),
  );
  const unit = ' '.repeat(indentSize);
  /** What stands for one level in the row above and in its notes. */
  let level = '';
  return lines.map((line, i) => {
    const depth = Math.floor(line.search(/\S|$/) / indentSize);
    if (isRow(line) && depth < 2 && !checklistLines.has(i)) {
      const id = line.match(UNPARSED_ROW)?.[2];
      if (!id) {
        level = line.startsWith(unit) ? unit : (line.match(/^ *\t/)?.[0] ?? '');
      } else {
        // A linked row stays a task and as deep as it was, or the next sync would delete
        // or move the task
        level = depth > 0 || rootIds.has(id) ? '' : line.match(/^(?: *\t)*/)![0];
      }
    }
    return level && line.startsWith(level)
      ? unit + line.slice(level.length).replace(/^\t/, unit)
      : line;
  });
};

/** Remove up to `size` leading whitespace characters, never any text. */
const removeIndent = (line: string, size: number): string =>
  line.slice(Math.min(size, line.search(/\S|$/)));

/**
 * Detect the base indentation size used in the markdown
 * Uses most common indent size among subtasks, not minimum
 */
const detectIndentation = (
  lines: string[],
  checklistLines: ReadonlySet<number>,
  isKnownSubtask: (line: string) => boolean,
): {
  size: number;
  hasSpaces: boolean;
  hasValidSample: boolean;
  identifiedRootNoteIndent: number;
} => {
  const allIndents: string[] = [];
  const identifiedIndents: string[] = [];
  const hasKnownSubtask = lines.some(isKnownSubtask);
  let hasValidSample = false;
  let hasIdentifiedRoot = false;

  for (const [index, line] of lines.entries()) {
    if (checklistLines.has(index)) {
      continue;
    }
    const isTask = !!line.match(TASK_LINE)?.[4].trim();
    const isIdentified = UNPARSED_ROW.test(line);
    const indentSize = line.search(/\S|$/);
    hasIdentifiedRoot ||= isIdentified && indentSize === 0;
    // Rows that never get an ID must not count, or the size changes once the others have one
    if (indentSize > 0 && /^\s+- \[/.test(line) && (isTask || isIdentified)) {
      hasValidSample ||= isTask;
      allIndents.push(line.slice(0, indentSize));
      // Other IDs may be comments in notes, so they only count if there is nothing better
      if (hasKnownSubtask ? isKnownSubtask(line) : isIdentified) {
        identifiedIndents.push(line.slice(0, indentSize));
      }
    }
  }
  // Checkboxes in notes have no ID and must not pass for subtasks
  const hasIdentified = identifiedIndents.length > 0;
  const indents = hasIdentified ? identifiedIndents : allIndents;
  // Next to rows with spaces only, those with a tab don't tell the size
  const spaceIndents = indents.filter((indent) => !indent.includes('\t'));
  const hasSpaces = spaceIndents.length > 0;
  const indentCounts = new Map<number, number>();
  for (const { length } of hasSpaces ? spaceIndents : indents) {
    indentCounts.set(length, (indentCounts.get(length) || 0) + 1);
  }

  // The app wrote this file and no subtask has an ID: the deeper rows are checkboxes
  // in notes, however many there are, and the others are new subtasks
  if (hasIdentifiedRoot && !hasIdentified && indentCounts.size > 0) {
    return {
      size: Math.min(...indentCounts.keys()),
      hasSpaces,
      hasValidSample,
      // As without these new rows, or they would change the notes of other tasks
      identifiedRootNoteIndent: DEFAULT_INDENT,
    };
  }

  // Find the most common indent size
  let mostCommonIndent = DEFAULT_INDENT;
  let maxCount = 0;

  for (const [indent, count] of indentCounts) {
    if (count > maxCount) {
      maxCount = count;
      mostCommonIndent = indent;
    }
  }

  return {
    size: mostCommonIndent,
    hasSpaces,
    hasValidSample,
    identifiedRootNoteIndent: mostCommonIndent,
  };
};

/**
 * Parse markdown content into task objects
 * Handles tasks and subtasks (first two levels) and converts deeper levels to notes
 */
export const parseMarkdown = (content: string): ParsedTask[] => {
  const result = parseMarkdownWithErrors(content);
  return result.tasks;
};

/**
 * Parse markdown content and return the text around the task list
 * (header: before the first task, footer: unindented text after the last one).
 * Notes that the app has already stay as they are there, however the file indents them.
 */
export const parseMarkdownWithHeader = (
  content: string,
  knownTasks?: KnownTask[],
): TaskParseResult => {
  const result = parseMarkdownWithErrors(content, knownTasks);
  const lines = content.split(/\r?\n/);
  const knownNotes = new Map<string | null, string>(
    knownTasks?.map(({ id, notes }) => [id, normalizeNotes(notes)]),
  );
  const tasks = result.tasks.map((task) => {
    const notes = knownNotes.get(task.id);
    const [, ...noteLines] = result.linesOfRow.get(task.line) ?? [];
    const isKnown =
      notes &&
      isSameNotes(
        noteLines.map((line) => lines[line]),
        notes,
        task.isSubtask,
      );
    return isKnown ? { ...task, notes } : task;
  });
  return { ...result, tasks };
};

/**
 * Parse markdown content into task objects with error collection
 * Handles tasks and subtasks (first two levels) and converts deeper levels to notes.
 * The project's current tasks help to read rows that are unclear on their own.
 */
export const parseMarkdownWithErrors = (
  content: string,
  knownTasks?: KnownTask[],
): TaskParseResult => {
  const knownTaskParents =
    knownTasks && new Map(knownTasks.map(({ id, parentId }) => [id, parentId ?? null]));
  const allLines = content.split(/\r?\n/);
  const footerStart = findFooterStart(allLines);
  const lines = allLines.slice(0, footerStart);
  const footer =
    footerStart < allLines.length ? allLines.slice(footerStart).join('\n') : undefined;
  const tasks: ParsedTask[] = [];
  const unparsedRows: ParsedTask[] = [];
  const errors: string[] = [];
  const parentStack: Array<{
    line: number;
    indent: number;
    id: string | null;
    taskIndex: number;
  }> = [];
  const linesOfRow = new Map<number, number[]>();
  const seenIds = new Set<string>();

  const subtasks = new Map(
    (knownTasks ?? []).filter((task) => task.parentId).map((task) => [task.id, task]),
  );
  const isKnownSubtask = (line: string): boolean =>
    /^\s/.test(line) && subtasks.has(line.match(UNPARSED_ROW)?.[2] ?? '');
  const taskLines = hideText(lines);
  const checklistLines = findChecklistLines(taskLines, knownTasks ?? [], isKnownSubtask);
  const hasIndentedRow = taskLines.some(
    (line, i) => /^\s+- \[/.test(line) && !checklistLines.has(i),
  );
  const {
    size: indentSize,
    hasSpaces,
    hasValidSample,
    identifiedRootNoteIndent,
  } = detectIndentation(
    // Without one, the rows in the user's own text set the size. Those with a tab have to
    // count as well, or a deeper checkbox in their notes would set it
    hasIndentedRow ? taskLines : lines.map((line) => line.replace(/\t/g, ' ')),
    checklistLines,
    // Those in the user's own text are deeper than one level
    (line) => hasIndentedRow && isKnownSubtask(line),
  );
  console.log(`[sync-md] Detected indent size: ${indentSize} spaces`);
  const tabOptions = { indentSize, checklistLines, knownTasks: knownTasks ?? [] };
  const expandedLines = hasSpaces
    ? expandTabs(taskLines, tabOptions).map((line, i) => line || lines[i])
    : lines;

  let currentTaskIndex = -1;
  let firstTaskLineIndex = -1;
  let blockStart = 0;
  let header: string | undefined;

  const getDepth = (indentLevel: number): number =>
    indentLevel === 0 ? 0 : Math.floor(indentLevel / indentSize);

  // Blank lines count as notes only between two lines of the same notes
  let noteTail: { row: number; blankLines: number[] } | undefined;
  /** Returns the line with the blank lines above it that belong to the same task. */
  const claimLine = (row: number, line: number): number[] => {
    const claimed = [...(noteTail?.row === row ? noteTail.blankLines : []), line];
    linesOfRow.get(row)?.push(...claimed);
    noteTail = { row, blankLines: [] };
    return claimed;
  };
  const addNoteLine = (lineIndex: number, checkboxIndent?: number): void => {
    const task = tasks[currentTaskIndex];
    const rootNoteIndent = task.id ? identifiedRootNoteIndent : indentSize;
    const textIndent = task.isSubtask ? task.indent + indentSize : rootNoteIndent;
    task.notes = [
      ...(task.notes ? [task.notes] : []),
      ...claimLine(task.line, lineIndex).map((index) =>
        removeIndent(
          expandedLines[index],
          (index === lineIndex ? checkboxIndent : undefined) ?? textIndent,
        ),
      ),
    ].join('\n');
  };

  // A valid task row takes precedence over a comment with the same ID in a note.
  const validTaskIds = new Set<string>();
  if (knownTaskParents) {
    for (const line of lines) {
      const match = line.match(TASK_LINE);
      const id = match?.[3]?.trim();
      if (match && id && match[4].trim() && getDepth(match[1].length) <= 1) {
        validTaskIds.add(id);
      }
    }
  }

  // When an unparsed subtask swallows a more-indented line, it could belong to
  // either the subtask or its parsed parent (e.g. a two-space-indented parent
  // note serialized at four spaces), so preserve the parent's existing notes.
  const addToUnparsedRow = (lineIndex: number): void => {
    if (parentStack.length > 0) {
      claimLine(parentStack[parentStack.length - 1].line, lineIndex);
    }
    for (let j = parentStack.length - 1; j >= 0; j--) {
      if (parentStack[j].taskIndex >= 0) {
        tasks[parentStack[j].taskIndex].preserveNotes = true;
        return;
      }
    }
  };

  // Keep the place of a task whose identified row can't be parsed, so it isn't deleted.
  const addUnparsedRow = (
    lineIndex: number,
    indentLevel: number,
    depth: number,
    id: string,
    knownRootParent?: string,
  ): void => {
    if (seenIds.has(id)) {
      errors.push(`Duplicate task ID found: ${id} at line ${lineIndex + 1}`);
      return;
    }
    seenIds.add(id);
    while (
      parentStack.length > 0 &&
      parentStack[parentStack.length - 1].indent >= (knownRootParent ? 1 : indentLevel)
    ) {
      parentStack.pop();
    }
    const isSubtask = depth === 1;
    linesOfRow.set(lineIndex, [lineIndex]);
    unparsedRows.push({
      line: lineIndex,
      indent: indentLevel,
      completed: false,
      id,
      title: '',
      originalLine: lines[lineIndex],
      parentId: isSubtask ? (parentStack[parentStack.length - 1]?.id ?? null) : null,
      isSubtask,
      depth,
    });
    parentStack.push({ line: lineIndex, indent: indentLevel, id, taskIndex: -1 });
    noteTail = undefined;
    // Lines below the row belong to its task, not to the task above it.
    currentTaskIndex = -1;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = expandedLines[i];
    if (!line.trim()) {
      noteTail?.blankLines.push(i);
      continue;
    }

    // Match task line: - [ ], - [x] or - [X] (GFM) with optional ID comment at the beginning
    const taskMatch = line.match(TASK_LINE);
    const unparsedMatch = taskMatch ? null : line.match(UNPARSED_ROW);
    const isBlankTitle = taskMatch && !taskMatch[4].trim();
    const unparsedWhitespace = isBlankTitle ? taskMatch[1] : unparsedMatch?.[1];
    const unparsedId = isBlankTitle ? taskMatch[3]?.trim() : unparsedMatch?.[2];
    const root = parentStack[0];
    const indentLevel = line.search(/\S/);
    const isNewBlock = isBlockStart(line, lines[i - 1]);
    if (isNewBlock && indentLevel === 0) {
      blockStart = i;
    }
    const rowsOfBlock = parentStack.filter((row) => row.line >= blockStart);
    const isBelowRow = rowsOfBlock.some((row) => row.indent < indentLevel);
    const isBesideRow = rowsOfBlock.some((row) => row.indent === indentLevel);
    // In the user's own text below a task
    const isInText = !!root && root.line < blockStart;
    const rowId = line.match(UNPARSED_ROW)?.[2] ?? '';
    let rawDepth = getDepth(indentLevel);
    if (indentLevel > 0 && (isInText || root?.indent !== 0)) {
      if (isBelowRow && !isBesideRow && !rowId) {
        rawDepth = 2;
      } else if (rowId || firstTaskLineIndex >= 0 || LIST_ITEM.test(lines[blockStart])) {
        // Not a note, as it was a task before or there is no row that it could belong to
        rawDepth = 1;
      }
    }
    // Changes to other rows, such as removing the last one with spaces, can change how tabs
    // are read. A linked subtask stays one if its row is indented as at the last sync.
    const lastIndent = subtasks.get(rowId)?.lastIndent;
    const isUnmoved =
      !!lastIndent?.includes('\t') &&
      lines[i].startsWith(`${lastIndent}-`) &&
      (rawDepth < 2 || !validTaskIds.has(rowId));
    if (isUnmoved) {
      rawDepth = 1;
    }
    // A four-space malformed subtask can look like a note under the two-space
    // default. Recover it only under its known root and without a valid sample.
    const knownRootParent =
      !hasValidSample &&
      rawDepth > 1 &&
      unparsedWhitespace === '    ' &&
      unparsedId &&
      root?.indent === 0 &&
      root.id &&
      knownTaskParents?.get(unparsedId) === root.id
        ? root.id
        : undefined;
    // A task-shaped note may refer to another visible task or an unknown ID.
    const isNoteCandidate =
      !!knownTaskParents &&
      !!unparsedId &&
      (validTaskIds.has(unparsedId) ||
        (indentLevel > 0 && !knownTaskParents.has(unparsedId)));
    const unparsedDepth = knownRootParent ? 1 : rawDepth;
    const isUnparsedRow = !!unparsedId && unparsedDepth <= 1 && !isNoteCandidate;
    const depth = checklistLines.has(i) ? 2 : rawDepth;
    const isTaskRow = !!taskMatch && !isBlankTitle && depth <= 1;

    // The user's own text
    if (
      !isTaskRow &&
      !isUnparsedRow &&
      !isBelowRow &&
      (isNewBlock || !rowsOfBlock.length)
    ) {
      // Nothing below this line belongs to the rows above that are indented as deep
      while ((parentStack[parentStack.length - 1]?.indent ?? 0) >= (indentLevel || 1)) {
        parentStack.pop();
      }
      if (isBlankTitle) {
        errors.push(`Skipping task with empty title at line ${i + 1}`);
      }
      continue;
    }

    // Next to spaces, a row with a tab can look deeper than the subtask above
    const isBesideSubtasks =
      isInText || isUnmoved || (hasSpaces && /^ *\t/.test(lines[i]));
    if (isBesideSubtasks && (isTaskRow || isUnparsedRow)) {
      // They all belong to the top-level task above
      parentStack.splice(1);
    }

    if ((taskMatch && !isNoteCandidate) || isUnparsedRow) {
      // Mark the first task line if not already marked. An empty or too deeply indented
      // checkbox is not imported, so above the first task it is part of the header.
      if (firstTaskLineIndex === -1 && (isTaskRow || isUnparsedRow)) {
        firstTaskLineIndex = i;
        // Extract header content (everything before the first task)
        if (i > 0) {
          header = lines.slice(0, i).join('\n');
        }
      }

      if (!taskMatch) {
        errors.push(`Could not parse task at line ${i + 1}, keeping it unchanged`);
        addUnparsedRow(i, indentLevel, unparsedDepth, unparsedId!, knownRootParent);
        continue;
      }

      const [, , completed, id, title] = taskMatch;

      // Check for empty task title
      if (!title.trim() && (depth <= 1 || unparsedId || currentTaskIndex < 0)) {
        errors.push(`Skipping task with empty title at line ${i + 1}`);
        if (unparsedId && unparsedDepth <= 1) {
          addUnparsedRow(i, indentLevel, unparsedDepth, unparsedId, knownRootParent);
        } else if (currentTaskIndex >= 0 && indentLevel > 0) {
          linesOfRow.get(tasks[currentTaskIndex].line)?.push(i);
        } else if (depth > 1) {
          addToUnparsedRow(i);
        }
        continue;
      }

      // Only process tasks at depth 0 (parent) and 1 (subtask)
      if (depth <= 1) {
        const isSubtask = depth === 1;
        let parentId: string | null = null;

        if (isSubtask) {
          // Find parent from stack
          for (let j = parentStack.length - 1; j >= 0; j--) {
            if (parentStack[j].indent < indentLevel) {
              const parentStackEntry = parentStack[j];
              // If the parent has a real ID, use it. Otherwise, use the temp ID.
              // This allows subtasks to reference their parent even when parsing
              // markdown without IDs for the first time.
              parentId = parentStackEntry.id;
              break;
            }
          }
        }

        // Even if it's slightly indented, a task takes the place of the one above
        const stackIndent = isSubtask || root?.indent !== 0 ? indentLevel : 0;
        // Clean up stack for current level
        while (
          parentStack.length > 0 &&
          parentStack[parentStack.length - 1].indent >= stackIndent
        ) {
          parentStack.pop();
        }

        // Check for duplicate IDs
        let taskId = id?.trim() || null;
        if (taskId && seenIds.has(taskId)) {
          errors.push(`Duplicate task ID found: ${taskId} at line ${i + 1}`);
          console.warn(
            `[sync-md] Found duplicate task ID: ${taskId} at line ${i + 1}, setting to null`,
          );
          // Set ID to null instead of skipping the task
          taskId = null;
        }
        if (taskId) {
          seenIds.add(taskId);
        }

        // Create task
        const task: ParsedTask = {
          line: i,
          indent: indentLevel,
          completed: completed !== ' ',
          id: taskId,
          title: title.trim(),
          originalLine: lines[i],
          parentId,
          isSubtask,
          depth,
        };

        tasks.push(task);
        linesOfRow.set(i, [i]);
        noteTail = undefined;
        currentTaskIndex = tasks.length - 1;

        // Add to parent stack
        // Use the task ID if available, otherwise use a temporary ID based on line number
        // This ensures subtasks can find their parent even when IDs haven't been assigned yet
        const stackId = task.id || `temp_${i}`;
        parentStack.push({
          line: i,
          indent: stackIndent,
          id: stackId,
          taskIndex: currentTaskIndex,
        });
      } else {
        // Depth 2+ - convert to notes content for the current task
        if (currentTaskIndex >= 0) {
          const { isSubtask } = tasks[currentTaskIndex];
          // Checkboxes in the notes of a parent are as deep as those of a subtask
          const parentCheckboxIndent = indentSize * 2;
          addNoteLine(i, isSubtask ? undefined : parentCheckboxIndent);
        } else {
          addToUnparsedRow(i);
        }
      }
    } else {
      const noteIndent = line.match(/^\s*/)?.[0].length ?? 0;
      const subtaskIndent = tasks[currentTaskIndex]?.isSubtask
        ? tasks[currentTaskIndex].indent
        : -1;
      const parentIndex = rowsOfBlock.findIndex((entry) => entry.indent < noteIndent);
      if (noteIndent <= subtaskIndent && parentIndex >= 0) {
        // Indented no deeper than the subtask above: the note belongs to its parent,
        // like the ones older versions wrote below the subtasks.
        parentStack.length = parentIndex + 1;
        currentTaskIndex = parentStack[parentIndex].taskIndex;
      } else if (currentTaskIndex < 0 && !isInText) {
        // Notes below a malformed child belong to it, but dedented notes can
        // still belong to its parsed parent.
        while (
          parentStack.length > 0 &&
          parentStack[parentStack.length - 1].taskIndex < 0 &&
          parentStack[parentStack.length - 1].indent >= noteIndent
        ) {
          parentStack.pop();
        }
        currentTaskIndex = parentStack[parentStack.length - 1]?.taskIndex ?? -1;
      }
      if (currentTaskIndex < 0) {
        addToUnparsedRow(i);
        continue;
      }
      // Non-task line - add to current task's notes
      addNoteLine(i);
    }
  }

  // If no tasks were found, the entire content is considered header
  if (firstTaskLineIndex === -1 && lines.length > 0) {
    header = lines.join('\n');
  }

  return { tasks, unparsedRows, errors, header, footer, linesOfRow, indentSize };
};

/**
 * Generate a unique task ID
 */
export const generateTaskId = (): string => {
  return 'sp-' + Date.now().toString(36) + Math.random().toString(36).substr(2, 9);
};

/**
 * Convert markdown parsed tasks to SP format for comparison
 */
export const convertParsedTasksToSP = (
  parsedTasks: ParsedTask[],
  projectId: string,
): Partial<Task>[] => {
  return parsedTasks.map((task) => ({
    id: task.id || generateTaskId(),
    title: task.title,
    isDone: task.completed,
    notes: task.notes || '',
    projectId,
    parentId: task.parentId || null,
  }));
};
