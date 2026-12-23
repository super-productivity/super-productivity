import { Task } from '@super-productivity/plugin-api';
import { groupBy, isSameList } from '../helper/list-utils';
import { getIndentColumns } from './indentation';
import {
  DocItem,
  isTaskBlock,
  MIN_NESTED_COLUMNS,
  parseDocument,
  readNotes,
  TaskBlock,
  TextLine,
} from './markdown-parser';
import {
  assignTaskIds,
  getMentionedIds,
  getRowTitle,
  normalizeNotes,
} from './match-tasks';

interface WriteContext {
  taskByBlock: Map<TaskBlock, Task>;
  /** Main tasks have the key null. */
  tasksByParent: Map<string | null, Task[]>;
  indentUnit: string;
}

const DEFAULT_INDENT_UNIT = '  ';
const MAX_PASSES = 4;

const getText = (item: DocItem): string =>
  isTaskBlock(item) ? item.row.originalLine : item.text;

/** Without other white space, such as a non-breaking space, which nests nothing. */
const getIndent = (item: DocItem): string => getText(item).match(/^[ \t]*/)![0];

const getNestedIndent = (block: TaskBlock, unit: string): string => {
  const indent = getIndent(block);
  const columns = getIndentColumns(indent) + MIN_NESTED_COLUMNS;
  // A tab after spaces can be narrower than the nesting needs.
  return getIndentColumns(indent + unit) < columns
    ? indent + DEFAULT_INDENT_UNIT
    : indent + unit;
};

/** The indentation that the note already uses for whatever is below a task. */
const getIndentUnit = (items: DocItem[]): string => {
  for (const block of items.filter(isTaskBlock)) {
    const nested = block.items.find((item) => item.type !== 'text');
    if (nested && getIndent(nested).startsWith(getIndent(block))) {
      return getIndent(nested).slice(getIndent(block).length);
    }
  }
  return DEFAULT_INDENT_UNIT;
};

const getTextLines = (items: DocItem[]): string[] =>
  items.flatMap((item) => (isTaskBlock(item) ? getTextLines(item.items) : [item.text]));

const toLines = (items: DocItem[]): string[] =>
  items.flatMap((item) =>
    isTaskBlock(item) ? [getText(item), ...toLines(item.items)] : [item.text],
  );

const createBlock = (indent: string, isSubtask: boolean): TaskBlock => ({
  type: 'task',
  row: {
    line: -1,
    indent: indent.length,
    completed: false,
    id: null,
    title: '',
    originalLine: indent,
    isSubtask,
  },
  items: [],
});

const updateRow = (block: TaskBlock, task: Task): TaskBlock['row'] => {
  const { row } = block;
  const title = getRowTitle(task);
  if (row.id === task.id && row.completed === task.isDone && row.title === title) {
    return row;
  }
  const [start] = row.originalLine.match(/^\s*/)!;
  const checkbox = task.isDone ? '[x]' : '[ ]';
  return { ...row, originalLine: `${start}- ${checkbox} <!--${task.id}--> ${title}` };
};

const updateNotes = (block: TaskBlock, task: Task, indentUnit: string): DocItem[] => {
  const { items, row } = block;
  const notes = normalizeNotes(task.notes);
  if (notes === normalizeNotes(readNotes(block))) {
    return items;
  }
  const oldPosition = items.findIndex((item) => item.type === 'note');
  // Notes go below the subtasks. With more indentation they would belong to the last one.
  const [neighbor] =
    oldPosition < 0
      ? items
          .filter(isTaskBlock)
          .sort((a, b) => getIndentColumns(getText(a)) - getIndentColumns(getText(b)))
      : [items[oldPosition]];
  const indent = neighbor ? getIndent(neighbor) : getNestedIndent(block, indentUnit);
  // As `- [ ]` a checklist below a main task would turn into subtasks.
  const text = row.isSubtask ? notes : notes.replace(/^(\s*)- \[/gm, '$1* [');
  const newItems: TextLine[] = (notes ? text.split('\n') : []).map((line) => ({
    type: 'note',
    text: line && indent + line,
  }));
  const position = oldPosition < 0 ? items.length : oldPosition;
  return [
    ...items.slice(0, position),
    ...newItems,
    ...items.slice(position).filter((item) => item.type !== 'note'),
  ];
};

/**
 * Put rows into the app's order. They stay below their heading, and only change places
 * with rows of the same indentation, because a deeper one could end up inside another.
 */
const sortBlocks = (
  items: DocItem[],
  tasks: Task[],
  context: WriteContext,
): DocItem[] => {
  const positions = new Map(tasks.map((task, index) => [task, index]));
  const getPosition = (block: TaskBlock): number | undefined =>
    positions.get(context.taskByBlock.get(block)!);
  let section = 0;
  const slots = items.flatMap((item, index) => {
    if (!isTaskBlock(item)) {
      section += item.type === 'text' && item.text.trim() ? 1 : 0;
      return [];
    }
    const position = getPosition(item);
    return position === undefined
      ? []
      : [{ index, item, position, group: `${section}:${getIndent(item)}` }];
  });
  const sorted = [...items];
  for (const group of groupBy(slots, (slot) => slot.group).values()) {
    const inOrder = [...group].sort((a, b) => a.position - b.position);
    group.forEach(({ index }, i) => (sorted[index] = inOrder[i].item));
  }
  return sorted;
};

const insertBlock = (
  items: DocItem[],
  parent: TaskBlock | null,
  { previous, indentUnit }: { previous?: TaskBlock; indentUnit: string },
): TaskBlock => {
  const insert = (index: number, indent: string): TaskBlock => {
    const block = createBlock(indent, !!parent);
    items.splice(index, 0, block);
    return block;
  };
  const next = items.find(isTaskBlock);
  if (previous) {
    return insert(items.indexOf(previous) + 1, getIndent(previous));
  }
  if (next) {
    return insert(items.indexOf(next), getIndent(next));
  }
  if (parent) {
    // With less indentation than the text that follows, it would take that text over.
    const text = items.find((item) => getText(item).trim());
    return insert(0, text ? getIndent(text) : getNestedIndent(parent, indentUnit));
  }
  const end = items.map((item) => !!getText(item).trim()).lastIndexOf(true) + 1;
  if (end) {
    items.splice(end, 0, { type: 'text', text: '' });
  }
  return insert(end && end + 1, '');
};

const updateBlock = (block: TaskBlock, task: Task, indentUnit: string): void => {
  if (block.type === 'task') {
    block.row = updateRow(block, task);
    block.items = updateNotes(block, task, indentUnit);
  }
};

/** The tasks that belong directly below a row, or at the top level of the note. */
const getTasksBelow = (parent: TaskBlock | null, context: WriteContext): Task[] => {
  const parentTask = parent && context.taskByBlock.get(parent);
  return parentTask === undefined
    ? []
    : (context.tasksByParent.get(parentTask?.id ?? null) ?? []);
};

/** Remove the rows of tasks that are gone or belong elsewhere. */
const removeRows = (
  items: DocItem[],
  parent: TaskBlock | null,
  context: WriteContext,
): DocItem[] => {
  const tasks = new Set(getTasksBelow(parent, context));
  const kept = items.filter((item) => {
    if (!isTaskBlock(item)) {
      return true;
    }
    const task = context.taskByBlock.get(item);
    return task ? tasks.has(task) : item.type === 'frozen' || !item.row.id;
  });
  for (const block of kept.filter(isTaskBlock)) {
    block.items = removeRows(block.items, block, context);
  }
  return kept;
};

/** Put the rows into the app's order and add those that are missing. */
const arrangeRows = (
  items: DocItem[],
  parent: TaskBlock | null,
  context: WriteContext & { idsInText: Set<string> },
): DocItem[] => {
  const { taskByBlock, idsInText, indentUnit } = context;
  const tasks = getTasksBelow(parent, context);
  const result = sortBlocks(items, tasks, context);
  const blockByTask = new Map(
    result.filter(isTaskBlock).map((block) => [taskByBlock.get(block), block]),
  );

  let previous: TaskBlock | undefined;
  for (const task of tasks) {
    let block = blockByTask.get(task);
    if (!block && !idsInText.has(task.id)) {
      block = insertBlock(result, parent, { previous, indentUnit });
      taskByBlock.set(block, task);
      updateBlock(block, task, indentUnit);
    }
    previous = block ?? previous;
  }
  for (const block of result.filter(isTaskBlock)) {
    block.items = arrangeRows(block.items, block, context);
  }
  return result;
};

const matchBlocks = (items: DocItem[], tasks: Task[]): Map<TaskBlock, Task> => {
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const blocks = items
    .filter(isTaskBlock)
    .flatMap((main) => [main, ...main.items.filter(isTaskBlock)]);
  const rows = assignTaskIds(
    blocks.map((block) => block.row),
    tasks,
  );
  return new Map(
    blocks.flatMap((block, index) => {
      const task = taskById.get(rows[index].id ?? '');
      return task ? [[block, task] as const] : [];
    }),
  );
};

const updateOnce = (content: string, tasks: Task[]): string => {
  // An app without any task was more likely reset than cleared on purpose, and then the
  // note is all that is left of them.
  if (!tasks.length) {
    return content;
  }
  const taskIds = new Set(tasks.map((task) => task.id));
  const parsed = content.trim() ? parseDocument(content, taskIds) : [];
  const context: WriteContext = {
    taskByBlock: matchBlocks(parsed, tasks),
    tasksByParent: groupBy(tasks, ({ parentId }) =>
      parentId && taskIds.has(parentId) ? parentId : null,
    ),
    indentUnit: getIndentUnit(parsed),
  };

  const items = removeRows(parsed, null, context);
  context.taskByBlock.forEach((task, block) =>
    updateBlock(block, task, context.indentUnit),
  );
  // A row that was moved into a task's notes must not come back as a second one.
  const idsInText = getMentionedIds(getTextLines(items).join('\n'));
  context.taskByBlock.forEach((task) => idsInText.delete(task.id));

  const lines = toLines(arrangeRows(items, null, { ...context, idsInText }));
  return isSameList(lines, content.split(/\r?\n/))
    ? content
    : lines.join(content.includes('\r\n') ? '\r\n' : '\n');
};

/**
 * Bring the task rows of a note up to date with the given tasks. Everything else in the
 * note stays the way it is.
 */
export const updateMarkdown = (content: string, tasks: Task[]): string => {
  let result = content;
  // With uneven indentation, a row can end up inside another one when the line between
  // them goes. Reading the result again shows that, and the next pass puts it right.
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const updated = updateOnce(result, tasks);
    if (updated === result) {
      return result;
    }
    result = updated;
  }
  // The next syncs would go on with it, and could fill the note with copies.
  throw new Error(
    'The note could not be updated and stays as it is. Check the indentation of its tasks.',
  );
};
