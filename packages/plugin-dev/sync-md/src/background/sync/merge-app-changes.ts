import { Task } from '@super-productivity/plugin-api';
import { TaskState } from './last-sync';
import { ParsedTask, trimBlankLines } from './markdown-parser';
import { findParentRows, matchRowsToTasks } from './match-rows';

type Parents = Map<ParsedTask, ParsedTask>;

interface Rows {
  rows: ParsedTask[];
  parents: Parents;
}

interface MergeInput {
  rows: ParsedTask[];
  /** The app's tasks, in the app's order. */
  tasks: Task[];
  /** Rows of the file at the last sync. */
  lastRows: ParsedTask[];
  /** The app's tasks at the last sync. */
  lastTasks: TaskState[];
  /** Whether there was a last sync. */
  hasRecord: boolean;
}

const getNotes = (item: { notes?: string | null }): string =>
  trimBlankLines(item.notes ?? '');

const isSameRow = (a: ParsedTask, b: ParsedTask): boolean =>
  a.title === b.title && a.completed === b.completed && getNotes(a) === getNotes(b);

const isSameTask = (task: Task, last: TaskState): boolean =>
  task.title === last.title &&
  task.isDone === last.isDone &&
  (task.notes ?? '') === last.notes &&
  (task.parentId || null) === last.parentId;

/** An unedited field takes the app's value, an edited one keeps that of the file. */
const mergeFields = (
  row: ParsedTask,
  task: Task,
  lastRow: ParsedTask | undefined,
  isKnown: boolean,
): ParsedTask => {
  const squash = (text: string): string => text.replace(/\s+/g, '');
  const rowNotes = getNotes(row);
  const appNotes = getNotes(task);
  const isAppNotes = lastRow
    ? rowNotes === getNotes(lastRow)
    : // Nothing tells which side is newer, so keep the notes, or blank lines in them,
      // that only the app has
      !isKnown &&
      (!rowNotes ||
        (squash(rowNotes) === squash(appNotes) && appNotes.length > rowNotes.length));
  return {
    ...row,
    title: lastRow?.title === row.title ? task.title : row.title,
    completed: lastRow?.completed === row.completed ? task.isDone : row.completed,
    notes: isAppNotes ? (task.notes ?? '') : row.notes,
  };
};

const toRow = (task: Task, line: number): ParsedTask => ({
  line,
  indent: 0,
  depth: 0,
  completed: task.isDone,
  id: task.id,
  title: task.title,
  originalLine: '',
  isSubtask: false,
  notes: task.notes ?? '',
});

/** Order of siblings in the app; subtasks that their parent doesn't list come last. */
const getRanks = (tasks: Task[]): Map<string, number> => {
  const listedIds = tasks.flatMap((task) => task.subTaskIds ?? []);
  const ids = new Set([...listedIds, ...tasks.map((task) => task.id)]);
  return new Map([...ids].map((id, index) => [id, index]));
};

/** Add the rows that only `other` has, each behind the same row as there. */
const insertMissing = (rows: ParsedTask[], other: ParsedTask[]): ParsedTask[] => {
  const present = new Set(rows);
  const result = [...rows];
  other.forEach((row, index) => {
    if (!present.has(row)) {
      const position = index ? result.indexOf(other[index - 1]) + 1 : 0;
      result.splice(position, 0, row);
    }
  });
  return result;
};

const describe = ({ rows, parents }: Rows): string =>
  JSON.stringify(
    rows.map((row) => [
      row.line,
      row.title,
      row.completed,
      getNotes(row),
      parents.get(row)?.line,
    ]),
  );

const replaceRows = (
  { rows, parents }: Rows,
  replace: (row: ParsedTask) => ParsedTask,
): Rows => {
  const newRows = new Map(rows.map((row) => [row, replace(row)]));
  return {
    rows: [...newRows.values()],
    parents: new Map(
      [...parents].map(([row, parent]) => [newRows.get(row)!, newRows.get(parent)!]),
    ),
  };
};

/**
 * A row without an ID is only linked to its task by the title both had at the last sync.
 * Give it the ID, as the title in the app may have changed since.
 */
const addIds = ({
  rows: fileRows,
  tasks,
  lastRows,
  lastTasks,
}: MergeInput): { file: Rows; last: Rows; fileMatches: Map<ParsedTask, TaskState> } => {
  const file = { rows: fileRows, parents: findParentRows(fileRows) };
  const last = { rows: lastRows, parents: findParentRows(lastRows) };
  const appIds = new Set<string | null>(tasks.map((task) => task.id));
  const lastMatches = matchRowsToTasks(last.rows, last.parents, lastTasks);
  const fileMatches = matchRowsToTasks(file.rows, file.parents, lastTasks);
  const idsWithoutRow = new Set(
    [...lastMatches].filter(([row, { id }]) => row.id !== id).map(([, { id }]) => id),
  );
  return {
    fileMatches,
    last: replaceRows(last, (row) => ({
      ...row,
      id: lastMatches.get(row)?.id ?? row.id,
    })),
    file: replaceRows(file, (row) => {
      const id = fileMatches.get(row)?.id;
      return id && idsWithoutRow.has(id) && !appIds.has(row.id) ? { ...row, id } : row;
    }),
  };
};

/** Everything the steps of the merge need to know about its rows. */
interface MergeContext {
  /** Rows with their parents in the file; rows that only the app has are not in it. */
  file: Rows;
  rows: ParsedTask[];
  taskOf: Map<ParsedTask, Task>;
  rowByTaskId: Map<string, ParsedTask>;
  last: Rows;
  lastRowById: Map<string | null, ParsedTask>;
  hasKeptLinked: boolean;
}

/**
 * When a task is deleted, these providers delete its calendar event or issue as well, for
 * everyone. Any plugin could.
 */
const deletesIssue = (task: Task): boolean =>
  /^(CALDAV$|PLAINSPACE$|plugin:)/.test(task.issueType ?? '');

/** Tasks without a row are new in the app, or were deleted in the file. */
const checkTasksWithoutRow = (
  tasks: Task[],
  lastTaskById: Map<string, TaskState>,
): { tasksToAdd: Task[]; hasKeptLinked: boolean } => {
  const removed = new Map(
    tasks
      .filter((task) => {
        const lastTask = lastTaskById.get(task.id);
        return !!lastTask && isSameTask(task, lastTask);
      })
      .map((task) => [task.id, task]),
  );
  // The issues of subtasks stay if they are deleted with their parent
  const isKept = (task: Task): boolean =>
    deletesIssue(removed.get(task.parentId ?? '') ?? task);
  return {
    tasksToAdd: tasks.filter((task) => !removed.has(task.id) || isKept(task)),
    hasKeptLinked: [...removed.values()].some(isKept),
  };
};

/** Merge the fields, drop the rows of removed tasks and add rows for new ones. */
const mergeRows = (input: MergeInput): MergeContext => {
  const { tasks, lastTasks } = input;
  const { file, last, fileMatches } = addIds(input);
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  const lastTaskById = new Map(lastTasks.map((task) => [task.id, task]));
  const lastRowById = new Map(
    [...last.rows].reverse().map((row): [string | null, ParsedTask] => [row.id, row]),
  );

  // Rows of tasks that are gone from the app: deleted, archived or moved away
  const isRemoved = (row: ParsedTask): boolean => {
    const lastRow = lastRowById.get(row.id);
    const isGone = !!row.id && !taskById.has(row.id) && lastTaskById.has(row.id);
    if (!isGone || !lastRow || !isSameRow(row, lastRow)) return false;
    const parent = file.parents.get(row);
    const lastParent = last.parents.get(lastRow);
    if (!parent || !lastParent) return parent === lastParent;
    // Missing or foreign ID comments leave the parent linked by title.
    const parentId =
      parent.id && taskById.has(parent.id)
        ? parent.id
        : (fileMatches.get(parent)?.id ?? parent.id);
    return parentId === lastParent.id;
  };
  const keptRows = file.rows.filter((row) => !isRemoved(row));
  const matches = matchRowsToTasks(keptRows, file.parents, tasks);
  // Two new tasks that only share the title: as one task, the notes of one would be lost
  matches.forEach((task, row) => {
    const isNewOnBothSides =
      input.hasRecord && row.id !== task.id && !lastTaskById.has(task.id);
    const notes = [getNotes(row), getNotes(task)];
    if (isNewOnBothSides && notes.every(Boolean) && notes[0] !== notes[1]) {
      matches.delete(row);
    }
  });

  const matchedIds = new Set([...matches.values()].map((task) => task.id));
  const { tasksToAdd, hasKeptLinked } = checkTasksWithoutRow(
    tasks.filter((task) => !matchedIds.has(task.id)),
    lastTaskById,
  );
  // Negative, as no row of the file has such a line
  const appRows = tasksToAdd.map((task, index) => toRow(task, -1 - index));

  const taskOf = new Map(appRows.map((row) => [row, taskById.get(row.id!)!]));
  const kept = new Set(keptRows);
  const mergedFile = replaceRows(
    {
      rows: keptRows,
      parents: new Map(
        [...file.parents].filter((pair) => pair.every((r) => kept.has(r))),
      ),
    },
    (row) => {
      const task = matches.get(row);
      if (!task) return { ...row };
      const isKnown = lastTaskById.has(task.id);
      const merged = mergeFields(row, task, lastRowById.get(task.id), isKnown);
      taskOf.set(merged, task);
      return merged;
    },
  );
  return {
    file: mergedFile,
    rows: [...mergedFile.rows, ...appRows],
    taskOf,
    rowByTaskId: new Map([...taskOf].map(([row, task]) => [task.id, row])),
    last,
    lastRowById,
    hasKeptLinked,
  };
};

const getAppParent = (
  { taskOf, rowByTaskId }: MergeContext,
  row: ParsedTask,
): ParsedTask | undefined => rowByTaskId.get(taskOf.get(row)?.parentId ?? '');

/** The parents of the file, but those of the app for rows not moved in the file. */
const mergeParents = (context: MergeContext): Parents => {
  const { file, rows, taskOf, last, lastRowById } = context;
  const parents: Parents = new Map(file.parents);
  const fileRows = new Set(file.rows);
  const isUnmoved = (row: ParsedTask, task: Task): boolean => {
    const lastRow = lastRowById.get(task.id);
    if (!lastRow) return false;
    const fileParent = file.parents.get(row);
    const lastParent = last.parents.get(lastRow);
    // A new parent has no ID, which must not look like having no parent
    if (!fileParent || !lastParent) return fileParent === lastParent;
    return (taskOf.get(fileParent)?.id ?? fileParent.id) === lastParent.id;
  };
  const followsApp = rows.filter((row) => {
    const task = taskOf.get(row);
    return !!task && (!fileRows.has(row) || isUnmoved(row, task));
  });
  followsApp
    .filter((row) => !taskOf.get(row)?.parentId)
    .forEach((row) => parents.delete(row));

  // Subtasks first: a task can only become a subtask once its own ones have left it
  const toSubtasks = followsApp.filter((row) => getAppParent(context, row));
  [
    ...toSubtasks.filter((row) => parents.has(row)),
    ...toSubtasks.filter((row) => !parents.has(row)),
  ].forEach((row) => {
    const appParent = getAppParent(context, row)!;
    // Both sides together could nest three levels, which the app doesn't have
    const parent = parents.get(appParent) ?? appParent;
    if (parent !== row && ![...parents.values()].includes(row)) {
      parents.set(row, parent);
    }
  });
  return parents;
};

/** The order of the app, or that of the file if it was changed there. */
const orderRows = (context: MergeContext, parents: Parents, tasks: Task[]): Rows => {
  const { file, rows, taskOf, last } = context;
  const ranks = getRanks(tasks);
  const getRank = (row: ParsedTask): number => ranks.get(taskOf.get(row)!.id)!;
  const lastIndex = new Map(last.rows.map((row, index) => [row.id, index]));
  const fileRows = new Set(file.rows);
  const siblings = new Map<ParsedTask | undefined, ParsedTask[]>();
  rows.forEach((row) => {
    const parent = parents.get(row);
    siblings.set(parent, [...(siblings.get(parent) ?? []), row]);
  });

  const orderSiblings = (parent?: ParsedTask): ParsedTask[] => {
    const group = siblings.get(parent) ?? [];
    const inFile = group.filter(
      (row) => fileRows.has(row) && file.parents.get(row) === parent,
    );
    const inApp = group
      .filter((row) => taskOf.has(row) && getAppParent(context, row) === parent)
      // Without a row for its parent, a subtask has no place among the top-level tasks
      .filter((row) => parent || !taskOf.get(row)!.parentId)
      .sort((a, b) => getRank(a) - getRank(b));
    const appRows = new Set(inApp);
    const isFileOrderUnedited = inFile
      .filter((row) => appRows.has(row))
      .map((row) => lastIndex.get(taskOf.get(row)!.id) ?? -1)
      .every((index, i, indexes) => index >= 0 && (!i || index > indexes[i - 1]));
    const ordered = isFileOrderUnedited
      ? insertMissing(inApp, inFile)
      : insertMissing(inFile, inApp);
    return [...new Set([...ordered, ...group])];
  };
  return {
    rows: orderSiblings().flatMap((row) => [row, ...orderSiblings(row)]),
    parents,
  };
};

/** Let the parser's fields for ID and parent match the merged rows. */
const linkRows = (
  { rows, parents }: Rows,
  taskOf: Map<ParsedTask, Task>,
): ParsedTask[] => {
  // An ID the app doesn't know stays, but not a copy of the ID of another row
  const usedIds = new Set<string | null>();
  const idOf = new Map(
    [...rows.filter((row) => taskOf.has(row)), ...rows].map((row) => {
      const id = taskOf.get(row)?.id ?? row.id;
      const isCopy = usedIds.has(id) && !taskOf.has(row);
      usedIds.add(id);
      return [row, isCopy ? null : id];
    }),
  );
  return rows.map((row) => {
    const parent = parents.get(row);
    return {
      ...row,
      id: idOf.get(row) ?? null,
      parentId: parent ? (idOf.get(parent) ?? `temp_${parent.line}`) : null,
      isSubtask: !!parent,
    };
  });
};

/** With unclear indentation, a top-level row can stand between another's subtasks. */
const groupByParent = (rows: ParsedTask[]): Rows => {
  const parents = findParentRows(rows);
  return {
    rows: rows
      .filter((row) => !parents.has(row))
      .flatMap((row) => [row, ...rows.filter((child) => parents.get(child) === row)]),
    parents,
  };
};

/**
 * Bring the changes made in the app since the last sync into the rows of the file, so
 * that importing the rows doesn't undo them. The file wins where both sides changed the
 * same thing, except that a changed task is not deleted.
 * `isChanged` tells whether the result differs from the file, `hasKeptLinked` whether a
 * task was only kept because it is linked to an issue or calendar event.
 */
export const mergeAppChanges = (
  input: MergeInput,
): { rows: ParsedTask[]; isChanged: boolean; hasKeptLinked: boolean } => {
  const context = mergeRows(input);
  const merged = orderRows(context, mergeParents(context), input.tasks);
  return {
    rows: linkRows(merged, context.taskOf),
    isChanged: describe(merged) !== describe(groupByParent(input.rows)),
    hasKeptLinked: context.hasKeptLinked,
  };
};
