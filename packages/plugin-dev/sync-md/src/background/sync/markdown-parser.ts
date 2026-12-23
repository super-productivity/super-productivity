import { blankFencedCode } from './fenced-code';
import { dedent, getIndentColumns } from './indentation';

export interface ParsedTask {
  line: number;
  indent: number;
  completed: boolean;
  id: string | null;
  title: string;
  originalLine: string;
  parentId?: string | null;
  isSubtask: boolean;
  notes?: string;
}

export interface TaskParseResult {
  tasks: ParsedTask[];
  // Rows that keep a task ID but can't be parsed; they only hold that task's place.
  unparsedRows: ParsedTask[];
}

/** A line that isn't a task row: a task's note, or text that is none of our business. */
export interface TextLine {
  type: 'note' | 'text';
  text: string;
}

/** A task row with everything indented below it. The content of a frozen block is ignored. */
export interface TaskBlock {
  type: 'task' | 'frozen';
  row: ParsedTask;
  items: DocItem[];
}

export type DocItem = TextLine | TaskBlock;

interface TaskLookup {
  has(id: string): boolean;
}

// An ID has no white space, unlike most comments of the user's own.
const TASK_LINE = /^(\s*)- \[([ xX])\]\s*(?:<!--\s*([^\s>]*)\s*-->\s*)?(.*)$/;
// A row that keeps its ID but isn't a valid task, e.g. `- [-]`, `* [x]` or `- [ x]`.
const MALFORMED_ROW = /^(\s*)[-*+]\s*\[[^\]]*\]\s*<!--\s*([^\s>]+)\s*-->/;
// Markdown nests a line below a `- ` item once it is indented by the width of that marker.
export const MIN_NESTED_COLUMNS = 2;

export const isTaskBlock = (item: DocItem): item is TaskBlock => 'items' in item;

const isInside = (block: TaskBlock | null, text: string): block is TaskBlock =>
  !!block &&
  getIndentColumns(text) >= getIndentColumns(block.row.originalLine) + MIN_NESTED_COLUMNS;

type Row = Pick<ParsedTask, 'indent' | 'completed' | 'id' | 'title'>;

const readRow = (text: string): Row | null => {
  const task = text.match(TASK_LINE);
  if (task) {
    return {
      indent: task[1].length,
      completed: task[2] !== ' ',
      id: task[3] || null,
      title: task[4].trim(),
    };
  }
  const malformed = text.match(MALFORMED_ROW);
  return (
    malformed && {
      indent: malformed[1].length,
      completed: false,
      id: malformed[2],
      title: '',
    }
  );
};

/**
 * A note can contain a line that looks like a task row without a usable title. It is
 * only a row if its ID belongs to a task that has no other, valid row.
 */
const createNoteCheck = (
  lines: string[],
  knownTasks?: TaskLookup,
): ((row: Row) => boolean) => {
  let validIds: Set<string | null> | undefined;
  return (row) => {
    if (!knownTasks || !row.id || row.title) {
      return false;
    }
    validIds ??= new Set(
      lines.flatMap((line) => {
        const other = readRow(line);
        return other?.title ? [other.id] : [];
      }),
    );
    return validIds.has(row.id) || (row.indent > 0 && !knownTasks.has(row.id));
  };
};

/** Reads the task rows of a note from top to bottom. A copy of a row doesn't get its ID. */
const createRowReader = (
  lines: string[],
  knownTasks?: TaskLookup,
): ((line: number) => Row | null) => {
  const isNoteLine = createNoteCheck(lines, knownTasks);
  const seenIds = new Set<string>();
  // Kept apart, because such a row must not take the ID away from a valid one further down.
  const seenUnparsedIds = new Set<string>();

  return (line) => {
    const row = readRow(lines[line]);
    if (!row || isNoteLine(row)) {
      return null;
    }
    if (row.id && (seenIds.has(row.id) || (!row.title && seenUnparsedIds.has(row.id)))) {
      return { ...row, id: null };
    }
    if (row.id) {
      (row.title ? seenIds : seenUnparsedIds).add(row.id);
    }
    return row;
  };
};

const createBlock = (
  row: Row,
  { line, text, main }: { line: number; text: string; main: TaskBlock | null },
): TaskBlock => ({
  type: row.title ? 'task' : 'frozen',
  row: {
    ...row,
    line,
    originalLine: text,
    // Rows that have no ID yet are referred to by their line.
    parentId: main && (main.row.id ?? `temp_${main.row.line}`),
    isSubtask: !!main,
  },
  items: [],
});

const toTextLines = (lines: string[], type: TextLine['type']): TextLine[] =>
  lines.map((text) => ({ type, text }));

/**
 * Read the structure of a note: which lines are tasks, which belong to them and which
 * are other text. Nesting follows the indentation relative to the row above, the way
 * markdown does it, so tabs and any number of spaces work.
 */
export const parseDocument = (content: string, knownTasks?: TaskLookup): DocItem[] => {
  const root: DocItem[] = [];
  const lines = content.split(/\r?\n/);
  const readRowAt = createRowReader(blankFencedCode(lines), knownTasks);
  let main: TaskBlock | null = null;
  let sub: TaskBlock | null = null;
  let blankLines: string[] = [];

  for (const [line, text] of lines.entries()) {
    if (!text.trim()) {
      blankLines.push(text);
      continue;
    }
    main = isInside(main, text) ? main : null;
    sub = main && isInside(sub, text) ? sub : null;
    const parent: TaskBlock | null = sub ?? main;
    const items = parent ? parent.items : root;

    // SP has two levels, so everything below a subtask is part of its notes.
    const row: Row | null = sub ? null : readRowAt(line);
    const block: TaskBlock | null =
      row && (row.title || row.id || main)
        ? createBlock(row, { line, text, main })
        : null;
    const type = block || parent?.type !== 'task' ? 'text' : 'note';
    const isWithinNotes = type === 'note' && items[items.length - 1]?.type === 'note';
    items.push(...toTextLines(blankLines, isWithinNotes ? 'note' : 'text'));
    blankLines = [];

    items.push(block ?? { type, text });
    if (block && main) {
      sub = block;
    } else if (block) {
      main = block;
    }
  }
  root.push(...toTextLines(blankLines, 'text'));
  return root;
};

/** The text of a task's notes, or undefined if it has none. */
export const readNotes = ({ row, items }: TaskBlock): string | undefined => {
  const lines = items.flatMap((item) => (item.type === 'note' ? [item.text] : []));
  if (!lines.length) {
    return undefined;
  }
  const notes = dedent(lines).join('\n');
  return row.isSubtask ? notes : notes.replace(/^(\s*)\* \[/gm, '$1- [');
};

/**
 * Parse markdown content into task objects
 * Handles tasks and subtasks (first two levels) and converts deeper levels to notes
 */
export const parseRows = (content: string, knownTasks?: TaskLookup): TaskParseResult => {
  const blocks = parseDocument(content, knownTasks)
    .filter(isTaskBlock)
    .flatMap((main) => [main, ...main.items.filter(isTaskBlock)]);

  return {
    tasks: blocks
      .filter((block) => block.type === 'task')
      .map((block) => ({ ...block.row, notes: readNotes(block) })),
    unparsedRows: blocks
      .filter((block) => block.type === 'frozen' && block.row.id)
      .map((block) => block.row),
  };
};
