import { Task } from '@super-productivity/plugin-api';
import {
  ID_COMMENT,
  ParsedTask,
  parseMarkdownWithErrors,
  trimBlankLines,
} from './markdown-parser';
import { addKeptRows, findParentRows, matchRowsToTasks } from './match-rows';

const CHECKBOX_AND_ID = new RegExp(
  String.raw`^(\s*- \[[^\]]*\]\s*)(?:${ID_COMMENT}\s*)?`,
);

const getStructure = (rows: ParsedTask[]): string => {
  const parentRows = findParentRows(rows);
  return JSON.stringify(
    rows.map((row) => [row.line, row.title, row.notes, parentRows.get(row)?.line]),
  );
};

/**
 * Add the ID of each task to its row and leave the rest of the text as it is. The file
 * must have just been imported: its rows are in the order of the app's tasks then,
 * which also tells rows with the same title apart.
 * Returns null if the app's tasks changed since the import.
 */
export const addMissingIds = (content: string, projectTasks: Task[]): string | null => {
  const taskById = new Map(projectTasks.map((task) => [task.id, task]));
  // The file must be read right without the app's notes too, as they can change there
  const readRows = (text: string): ParsedTask[] => {
    const { tasks, unparsedRows } = parseMarkdownWithErrors(text, projectTasks);
    return addKeptRows(tasks, unparsedRows, projectTasks);
  };
  const rows = readRows(content);
  const parentRows = findParentRows(rows);
  const matches = matchRowsToTasks(rows, parentRows, projectTasks);
  const isUnchanged = (row: ParsedTask): boolean => {
    const task = matches.get(row);
    const parentRow = parentRows.get(row);
    return (
      task?.title === row.title &&
      (task.parentId || undefined) === (parentRow && matches.get(parentRow)?.id) &&
      task.isDone === row.completed &&
      trimBlankLines(task.notes ?? '') === trimBlankLines(row.notes ?? '')
    );
  };
  if (rows.length !== projectTasks.length || !rows.every(isUnchanged)) {
    return null;
  }
  const lines = content.split('\n');

  const addIds = (siblings: ParsedTask[], ids: string[]): void => {
    // A wrong ID would mix up tasks, a missing one only leaves the file as it was
    const isSameList =
      siblings.length === ids.length &&
      siblings.every((row, index) => row.title === taskById.get(ids[index])?.title);
    if (!isSameList) {
      return;
    }
    siblings.forEach((row, index) => {
      const id = ids[index];
      if (row.id !== id) {
        lines[row.line] = lines[row.line].replace(
          CHECKBOX_AND_ID,
          (_match, checkbox: string) => `${checkbox}<!--${id}--> `,
        );
      }
      addIds(
        rows.filter((child) => parentRows.get(child) === row),
        taskById.get(id)?.subTaskIds ?? [],
      );
    });
  };
  addIds(
    rows.filter((row) => !parentRows.has(row)),
    projectTasks.filter((task) => !task.parentId).map((task) => task.id),
  );
  const newContent = lines.join('\n');
  // Rows with an ID decide how unclear indentation is read. If the IDs would turn
  // tasks into notes or move them, the next import would delete or move the tasks.
  return getStructure(readRows(newContent)) === getStructure(rows) ? newContent : content;
};
