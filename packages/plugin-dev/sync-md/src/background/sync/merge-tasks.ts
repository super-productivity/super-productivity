import { Task } from '@super-productivity/plugin-api';
import { groupBy, isSameList } from '../helper/list-utils';
import { parseRows, TaskParseResult } from './markdown-parser';
import {
  assignTaskIds,
  getMentionedIds,
  getRowRef,
  getRowTitle,
  normalizeNotes,
  TaskRow,
} from './match-tasks';

interface MergeOptions {
  content: string;
  /** The note as it was after the last sync, null if that isn't known. */
  lastSynced: string | null;
  /** The tasks that have a row in the note, in the app's order. */
  tasks: Task[];
  /** Archived tasks and those in the backlog. Only matters if the last sync isn't known. */
  hiddenIds: Set<string>;
}

interface MergeResult {
  /** What the tasks should look like, including those that have no row in the note. */
  rows: TaskRow[];
  /** Tasks whose row was removed from the note. */
  removedIds: string[];
  /** Rows of a task that have become unreadable since the last sync. */
  unreadableLines: number[];
}

const insertMissing = (order: string[], source: string[]): string[] => {
  const result = [...order];
  const inserted = new Set(order);
  source.forEach((id, index) => {
    if (inserted.has(id)) {
      return;
    }
    inserted.add(id);
    if (index) {
      // Everything before it has been inserted by now.
      result.splice(result.indexOf(source[index - 1]) + 1, 0, id);
      return;
    }
    const next = source.find((other) => other !== id && inserted.has(other));
    result.splice(next === undefined ? result.length : result.indexOf(next), 0, id);
  });
  return result;
};

const filterCommon = (ids: string[], others: string[]): string[] => {
  const otherIds = new Set(others);
  return ids.filter((id) => otherIds.has(id));
};

/** The app's order, unless the rows were moved in the note since the last sync. */
export const mergeOrder = (
  base: string[] | null,
  file: string[],
  app: string[],
): string[] => {
  const isSameAsBefore =
    !!base && isSameList(filterCommon(base, file), filterCommon(file, base));
  return isSameAsBefore ? insertMissing(app, file) : insertMissing(file, app);
};

const toRow = (task: Task): TaskRow => ({
  line: -1,
  id: task.id,
  title: task.title,
  completed: task.isDone,
  notes: task.notes,
  parentId: task.parentId || null,
});

const hasAllLines = (notes: string, others: string): boolean => {
  const getLines = (text: string): string[] =>
    text.split('\n').map((line) => line.replace(/\s/g, ''));
  const lines = new Set(['', ...getLines(notes)]);
  return getLines(others).every((line) => lines.has(line));
};

interface RowOrigin {
  /** The row as it was after the last sync, if it was there. */
  base?: TaskRow;
  /** The parent before and after the rows got the IDs of their tasks. */
  parentRefs: (string | null | undefined)[];
}

const mergeNotes = (row: TaskRow, task: Task, base?: TaskRow): string | undefined => {
  const inNote = normalizeNotes(row.notes);
  const inApp = normalizeNotes(task.notes);
  const isUnchanged = base
    ? inNote === normalizeNotes(base.notes)
    : hasAllLines(inApp, inNote);
  if (isUnchanged || inNote === inApp) {
    return task.notes;
  }
  // Without a last sync, nobody knows which of the two texts is newer, so keep both.
  const isBothKept = !base && !hasAllLines(inNote, inApp);
  return isBothKept ? `${inNote}\n\n${inApp}` : row.notes;
};

/** Every value comes from the app, unless it was changed in the note since the last sync. */
const mergeRow = (row: TaskRow, task: Task, { base, parentRefs }: RowOrigin): TaskRow => {
  // Without a last sync, an empty checkbox may just never have been ticked.
  const isTickUnchanged = base ? row.completed === base.completed : !row.completed;
  return {
    ...row,
    title:
      row.title === base?.title || row.title === getRowTitle(task)
        ? task.title
        : row.title,
    completed: isTickUnchanged ? task.isDone : row.completed,
    notes: mergeNotes(row, task, base),
    parentId:
      base && parentRefs.includes(base.parentId) ? task.parentId || null : row.parentId,
  };
};

/** Put the rows in order, each main task followed by its subtasks. */
const sortRows = (
  rows: TaskRow[],
  sources: { base: TaskRow[] | null; file: TaskRow[]; app: Task[] },
): TaskRow[] => {
  const getParent = (row: { parentId?: string | null }): string | null =>
    row.parentId || null;
  const rowsByParent = groupBy(rows, getParent);
  const base = sources.base && groupBy(sources.base, getParent);
  const file = groupBy(sources.file, getParent);
  const app = groupBy(sources.app.map(toRow), getParent);

  const sortLevel = (parentRef: string | null): TaskRow[] => {
    const level = rowsByParent.get(parentRef) ?? [];
    const rowByRef = new Map(level.map((row) => [getRowRef(row), row]));
    const getRefs = (source: Map<string | null, TaskRow[]>): string[] =>
      (source.get(parentRef) ?? []).map(getRowRef).filter((ref) => rowByRef.has(ref));
    const order = mergeOrder(base && getRefs(base), getRefs(file), getRefs(app));
    // Rows that moved to this level from another one come last.
    return [...new Set([...order, ...rowByRef.keys()])].flatMap(
      (ref) => rowByRef.get(ref) ?? [],
    );
  };
  return sortLevel(null).flatMap((row) => [row, ...sortLevel(getRowRef(row))]);
};

/** Removing a task also removes its subtasks, so it has to stay as long as one of them does. */
const getRemovedIds = (rows: TaskRow[], goneIds: string[]): string[] => {
  const removableIds = new Set(goneIds);
  for (const row of rows) {
    if (row.parentId && !removableIds.has(getRowRef(row))) {
      removableIds.delete(row.parentId);
    }
  }
  const removedRows = rows.filter((row) => removableIds.has(getRowRef(row)));
  return removedRows
    .filter((row) => !row.parentId || !removableIds.has(row.parentId))
    .map(getRowRef);
};

/** The rows of a note. One that can't be read keeps its task as it is in the app. */
const getRows = (note: TaskParseResult, taskById: Map<string, Task>): TaskRow[] => {
  const unreadableRows = note.unparsedRows.flatMap(({ id, line, parentId }) => {
    const task = id && taskById.get(id);
    return task ? [{ ...toRow(task), line, parentId }] : [];
  });
  return [...note.tasks, ...unreadableRows].sort((a, b) => a.line - b.line);
};

interface MergeSources {
  baseRows: TaskRow[];
  taskById: Map<string, Task>;
  hiddenIds: Set<string>;
}

/** `rows` are the `noteRows` with the IDs of their tasks. */
const mergeRows = (
  noteRows: TaskRow[],
  rows: TaskRow[],
  { baseRows, taskById, hiddenIds }: MergeSources,
): TaskRow[] => {
  const baseById = new Map(baseRows.flatMap((row) => (row.id ? [[row.id, row]] : [])));
  return rows.flatMap((row, index) => {
    const { id, parentId } = noteRows[index];
    const base = baseById.get(id ?? row.id ?? '');
    const task = row.id && taskById.get(row.id);
    if (task) {
      return [mergeRow(row, task, { base, parentRefs: [parentId, row.parentId] })];
    }
    // Its task was deleted, archived or moved in the app; only an edit brings it back.
    const isUntouched = base
      ? base.title === row.title &&
        normalizeNotes(base.notes) === normalizeNotes(row.notes)
      : hiddenIds.has(id ?? '');
    return isUntouched ? [] : [row];
  });
};

/** The parent can be gone or have become a subtask, which can't have subtasks. */
const detachOrphans = (rows: TaskRow[]): TaskRow[] => {
  const mainRefs = new Set(rows.filter((row) => !row.parentId).map(getRowRef));
  return rows.map((row) =>
    row.parentId && !mainRefs.has(row.parentId) ? { ...row, parentId: null } : row,
  );
};

/**
 * Combine the note with the app's tasks. Both can have changed since the last sync, so
 * a difference alone doesn't tell which side is right; the last synced note does.
 */
export const mergeTasks = ({
  content,
  lastSynced,
  tasks,
  hiddenIds,
}: MergeOptions): MergeResult => {
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const note = parseRows(content, taskById);
  const base = parseRows(lastSynced ?? '', taskById);
  const noteRows = getRows(note, taskById);
  // Titles like "Test" are common, so a task must not move just because of its title.
  const isSameParentOnly = lastSynced === null;
  const file = assignTaskIds(noteRows, tasks, { isSameParentOnly });
  const mergedRows = mergeRows(noteRows, file, {
    baseRows: base.tasks,
    taskById,
    hiddenIds,
  });
  const mergedIds = new Set(mergedRows.map((row) => row.id));
  const missingRows = tasks.filter((task) => !mergedIds.has(task.id)).map(toRow);
  const rows = detachOrphans([...mergedRows, ...missingRows]);

  const idsBefore = getMentionedIds(lastSynced ?? '');
  const idsNow = getMentionedIds(content);
  const goneIds = missingRows
    .map(getRowRef)
    .filter((id) => idsBefore.has(id) && !idsNow.has(id));

  return {
    rows: sortRows(rows, {
      base: lastSynced === null ? null : base.tasks,
      file,
      app: tasks,
    }),
    // A note without a single task row was more likely emptied by accident than on purpose.
    removedIds: noteRows.length ? getRemovedIds(rows, goneIds) : [],
    // Rows like `- [-]` can be there on purpose, so mention them only once.
    unreadableLines: note.unparsedRows
      .filter((row) => !base.unparsedRows.some(({ id }) => id === row.id))
      .map((row) => row.line + 1),
  };
};
