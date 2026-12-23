import { Task } from '@super-productivity/plugin-api';
import { ParsedTask } from './markdown-parser';

/** Parent row of each subtask row; rows missing here are top-level. */
export const findParentRows = (rows: ParsedTask[]): Map<ParsedTask, ParsedTask> => {
  // The parser refers to a parent by its ID or, without one, by its line
  const rootRows = new Map<string, ParsedTask>();
  rows
    .filter((row) => !row.isSubtask)
    .forEach((row) => {
      const key = row.id || `temp_${row.line}`;
      if (!rootRows.has(key)) {
        rootRows.set(key, row);
      }
    });

  const parentRows = new Map<ParsedTask, ParsedTask>();
  rows.forEach((row) => {
    const parentRow = row.parentId ? rootRows.get(row.parentId) : undefined;
    if (parentRow) {
      parentRows.set(row, parentRow);
    } else if (row.parentId) {
      console.warn(
        `[sync-md] Orphaned subtask detected: "${row.title}" (line ${row.line}) ` +
          `references non-existent parent "${row.parentId}". Converting to root task.`,
      );
    }
  });
  return parentRows;
};

/**
 * Find the existing task of each row. A task belongs to one row at most, so rows with
 * the same title never share a task. The surest matches come first: by ID, then by
 * title in the same place, then by title among the tasks that are left. Those would
 * be deleted otherwise, so taking one over for a moved row never costs a task.
 */
export const matchRowsToTasks = (
  rows: ParsedTask[],
  parentRows: Map<ParsedTask, ParsedTask>,
  spTasks: Task[],
): Map<ParsedTask, Task> => {
  const matches = new Map<ParsedTask, Task>();
  const claimedIds = new Set<string>();
  const spById = new Map(spTasks.map((task) => [task.id, task]));
  const spByTitle = new Map<string, Task[]>();
  spTasks.forEach((task) => {
    const sameTitle = spByTitle.get(task.title);
    if (sameTitle) {
      sameTitle.push(task);
    } else {
      spByTitle.set(task.title, [task]);
    }
  });

  const claim = (row: ParsedTask, task: Task | undefined): void => {
    if (task && !claimedIds.has(task.id)) {
      matches.set(row, task);
      claimedIds.add(task.id);
    }
  };
  const claimByTitle = (row: ParsedTask, isMatch: (task: Task) => boolean): void => {
    if (!matches.has(row)) {
      const candidates = spByTitle.get(row.title) ?? [];
      claim(
        row,
        candidates.find((task) => !claimedIds.has(task.id) && isMatch(task)),
      );
    }
  };

  rows.forEach((row) => claim(row, row.id ? spById.get(row.id) : undefined));

  // Also rows with an ID the app doesn't know: an ID left over from another app or
  // device may stay in the file, and must not create its task again on every import
  const titleRows = rows.filter((row) => !matches.has(row));
  titleRows
    .filter((row) => !parentRows.has(row))
    .forEach((row) => claimByTitle(row, (task) => !task.parentId));
  titleRows.forEach((row) => {
    const parentRow = parentRows.get(row);
    const parentTask = parentRow && matches.get(parentRow);
    if (parentTask) {
      claimByTitle(row, (task) => task.parentId === parentTask.id);
    }
  });
  titleRows.forEach((row) => claimByTitle(row, () => true));

  return matches;
};
