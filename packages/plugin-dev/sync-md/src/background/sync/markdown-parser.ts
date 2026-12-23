import { Task } from '@super-productivity/plugin-api';

export interface ParsedTask {
  line: number;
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
}

/** An ID has no spaces inside. Any other comment before a title is the user's own text. */
export const ID_COMMENT = String.raw`<!--\s*([^\s>]+)\s*-->`;
const TASK_LINE = new RegExp(
  String.raw`^(\s*)- \[([ xX])\]\s*(?:${ID_COMMENT}\s*)?(.*)$`,
);
// A row that keeps its ID but isn't a valid task, e.g. `- [-]`, `* [x]` or `- [ x]`.
const UNPARSED_ROW = new RegExp(String.raw`^(\s*)[-*+]\s*\[[^\]]*\]\s*${ID_COMMENT}`);

/** A checkbox in a task's notes; the app writes it at least this deep in the file. */
export const NOTE_CHECKBOX = /^\s*- \[[ xX]\]/;
export const NOTE_CHECKBOX_INDENT = 4;
/** Indentation of subtasks and of the notes of a parent in files the app writes. */
const DEFAULT_INDENT = 2;

/** Remove the blank lines before and after a text, but no indentation. */
export const trimBlankLines = (text: string): string =>
  text.replace(/^(?:[^\S\n]*\n)+/, '').replace(/\s+$/, '');

/**
 * Lines with a checkbox that belongs to the notes of a task. The file alone doesn't
 * tell such a checkbox from a new subtask with the same indent, so this looks for
 * tasks that already have a checklist in their notes. Only needed as long as no
 * subtask has an ID: after that, the IDs show how deep subtasks are.
 */
const findChecklistLines = (
  lines: string[],
  knownTasks: Task[],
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
    if (/^- \[/.test(line)) {
      const id = line.match(UNPARSED_ROW)?.[2] ?? '';
      hasChecklist = knownIds.has(id)
        ? ids.has(id)
        : titles.has(line.match(TASK_LINE)?.[4].trim() ?? '');
    } else if (
      hasChecklist &&
      NOTE_CHECKBOX.test(line) &&
      line.search(/\S/) >= NOTE_CHECKBOX_INDENT
    ) {
      checklistLines.add(index);
    }
  });
  return checklistLines;
};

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
    !lines[lastTaskRow].match(TASK_LINE)?.[4].trim() &&
    !UNPARSED_ROW.test(lines[lastTaskRow])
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
): { size: number; hasValidSample: boolean; identifiedRootNoteIndent: number } => {
  const allCounts = new Map<number, number>();
  const identifiedCounts = new Map<number, number>();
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
      allCounts.set(indentSize, (allCounts.get(indentSize) || 0) + 1);
      // Other IDs may be comments in notes, so they only count if there is nothing better
      if (hasKnownSubtask ? isKnownSubtask(line) : isIdentified) {
        identifiedCounts.set(indentSize, (identifiedCounts.get(indentSize) || 0) + 1);
      }
    }
  }
  // The app wrote this file and no subtask has an ID: the deeper rows are checkboxes
  // in notes, however many there are, and the others are new subtasks
  if (hasIdentifiedRoot && identifiedCounts.size === 0 && allCounts.size > 0) {
    return {
      size: Math.min(...allCounts.keys()),
      hasValidSample,
      // As without these new rows, or they would change the notes of other tasks
      identifiedRootNoteIndent: DEFAULT_INDENT,
    };
  }
  // Checkboxes in notes have no ID and must not pass for subtasks
  const indentCounts = identifiedCounts.size > 0 ? identifiedCounts : allCounts;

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
 * (header: before the first task, footer: unindented text after the last one)
 */
export const parseMarkdownWithHeader = (
  content: string,
  knownTasks?: Task[],
): TaskParseResult => {
  return parseMarkdownWithErrors(content, knownTasks);
};

/**
 * Parse markdown content into task objects with error collection
 * Handles tasks and subtasks (first two levels) and converts deeper levels to notes.
 * The project's current tasks help to read rows that are unclear on their own.
 */
export const parseMarkdownWithErrors = (
  content: string,
  knownTasks?: Task[],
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
    indent: number;
    id: string | null;
    taskIndex: number;
  }> = [];
  const seenIds = new Set<string>();

  const subtaskIds = new Set(
    (knownTasks ?? []).filter((task) => task.parentId).map((task) => task.id),
  );
  const isKnownSubtask = (line: string): boolean =>
    /^\s/.test(line) && subtaskIds.has(line.match(UNPARSED_ROW)?.[2] ?? '');
  const checklistLines = findChecklistLines(lines, knownTasks ?? [], isKnownSubtask);
  const {
    size: indentSize,
    hasValidSample,
    identifiedRootNoteIndent,
  } = detectIndentation(lines, checklistLines, isKnownSubtask);
  console.log(`[sync-md] Detected indent size: ${indentSize} spaces`);

  let currentTaskIndex = -1;
  let firstTaskLineIndex = -1;
  let header: string | undefined;

  const getDepth = (indentLevel: number): number =>
    indentLevel === 0 ? 0 : Math.floor(indentLevel / indentSize);

  // Blank lines count as notes only between two lines of the same notes
  let noteTail: { taskIndex: number; blankLines: string[] } | undefined;
  const addNoteLine = (line: string, checkboxIndent?: number): void => {
    const task = tasks[currentTaskIndex];
    const rootNoteIndent = task.id ? identifiedRootNoteIndent : indentSize;
    const textIndent = task.isSubtask ? task.indent + indentSize : rootNoteIndent;
    const blankLines =
      noteTail?.taskIndex === currentTaskIndex ? noteTail.blankLines : [];
    task.notes = [
      ...(task.notes ? [task.notes] : []),
      ...blankLines.map((blankLine) => removeIndent(blankLine, textIndent)),
      removeIndent(line, checkboxIndent ?? textIndent),
    ].join('\n');
    noteTail = { taskIndex: currentTaskIndex, blankLines: [] };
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
  const markAmbiguousParentNotes = (): void => {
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
    parentStack.push({ indent: indentLevel, id, taskIndex: -1 });
    noteTail = undefined;
    // Lines below the row belong to its task, not to the task above it.
    currentTaskIndex = -1;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) {
      noteTail?.blankLines.push(line);
      continue;
    }

    // Match task line: - [ ], - [x] or - [X] (GFM) with optional ID comment at the beginning
    const taskMatch = line.match(TASK_LINE);
    const unparsedMatch = taskMatch ? null : line.match(UNPARSED_ROW);
    const isBlankTitle = taskMatch && !taskMatch[4].trim();
    const unparsedWhitespace = isBlankTitle ? taskMatch[1] : unparsedMatch?.[1];
    const unparsedIndent = unparsedWhitespace?.length ?? 0;
    const unparsedId = isBlankTitle ? taskMatch[3]?.trim() : unparsedMatch?.[2];
    const rawDepth = getDepth(unparsedIndent);
    const root = parentStack[0];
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
        (unparsedIndent > 0 && !knownTaskParents.has(unparsedId)));
    const unparsedDepth = knownRootParent ? 1 : rawDepth;
    const isUnparsedRow = !!unparsedId && unparsedDepth <= 1 && !isNoteCandidate;

    if ((taskMatch && !isNoteCandidate) || isUnparsedRow) {
      // Mark the first task line if not already marked. An empty or too deeply indented
      // checkbox is not imported, so above the first task it is part of the header.
      const isTaskRow =
        !!taskMatch && !isBlankTitle && getDepth(taskMatch[1].length) <= 1;
      if (firstTaskLineIndex === -1 && (isTaskRow || isUnparsedRow)) {
        firstTaskLineIndex = i;
        // Extract header content (everything before the first task)
        if (i > 0) {
          header = lines.slice(0, i).join('\n');
        }
      }

      if (!taskMatch) {
        errors.push(`Could not parse task at line ${i + 1}, keeping it unchanged`);
        addUnparsedRow(i, unparsedIndent, unparsedDepth, unparsedId!, knownRootParent);
        continue;
      }

      const [, indent, completed, id, title] = taskMatch;
      const indentLevel = indent.length;
      const depth = checklistLines.has(i) ? 2 : getDepth(indentLevel);

      // Check for empty task title
      if (!title.trim() && (depth <= 1 || unparsedId || currentTaskIndex < 0)) {
        errors.push(`Skipping task with empty title at line ${i + 1}`);
        if (unparsedId && unparsedDepth <= 1) {
          addUnparsedRow(i, indentLevel, unparsedDepth, unparsedId, knownRootParent);
        } else if (currentTaskIndex < 0 && depth > 1) {
          markAmbiguousParentNotes();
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

        // Clean up stack for current level
        while (
          parentStack.length > 0 &&
          parentStack[parentStack.length - 1].indent >= indentLevel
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
          originalLine: line,
          parentId,
          isSubtask,
          depth,
        };

        tasks.push(task);
        noteTail = undefined;
        currentTaskIndex = tasks.length - 1;

        // Add to parent stack
        // Use the task ID if available, otherwise use a temporary ID based on line number
        // This ensures subtasks can find their parent even when IDs haven't been assigned yet
        const stackId = task.id || `temp_${i}`;
        parentStack.push({
          indent: indentLevel,
          id: stackId,
          taskIndex: currentTaskIndex,
        });
      } else {
        // Depth 2+ - convert to notes content for the current task
        if (currentTaskIndex >= 0) {
          // Checkboxes in the notes of a parent are as deep as those of a subtask
          const parentCheckboxIndent = checklistLines.has(i)
            ? NOTE_CHECKBOX_INDENT
            : indentSize * 2;
          addNoteLine(
            line,
            tasks[currentTaskIndex].isSubtask ? undefined : parentCheckboxIndent,
          );
        } else {
          markAmbiguousParentNotes();
        }
      }
    } else {
      const noteIndent = line.match(/^\s*/)?.[0].length ?? 0;
      const subtaskIndent = tasks[currentTaskIndex]?.isSubtask
        ? tasks[currentTaskIndex].indent
        : -1;
      const parentIndex = parentStack.findIndex((entry) => entry.indent < noteIndent);
      if (noteIndent <= subtaskIndent && parentIndex >= 0) {
        // Indented no deeper than the subtask above: the note belongs to its parent,
        // like the ones older versions wrote below the subtasks.
        parentStack.length = parentIndex + 1;
        currentTaskIndex = parentStack[parentIndex].taskIndex;
      } else if (currentTaskIndex < 0) {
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
        markAmbiguousParentNotes();
        continue;
      }
      // Non-task line - add to current task's notes
      addNoteLine(line);
    }
  }

  // If no tasks were found, the entire content is considered header
  if (firstTaskLineIndex === -1 && lines.length > 0) {
    header = lines.join('\n');
  }

  return { tasks, unparsedRows, errors, header, footer };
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
