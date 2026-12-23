import { Task } from '@super-productivity/plugin-api';
import { addKeptRows } from './generate-task-operations';
import { ID_COMMENT, ParsedTask, parseMarkdownWithHeader } from './markdown-parser';
import { findParentRows } from './match-rows';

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
 */
export const addMissingIds = (
  content: string,
  projectTasks: Task[],
  rootIds: string[],
): string => {
  const taskById = new Map(projectTasks.map((task) => [task.id, task]));
  const taskParents = new Map(
    projectTasks.map(({ id, parentId }) => [id, parentId ?? null]),
  );
  const readRows = (text: string): ParsedTask[] => {
    const { tasks, unparsedRows } = parseMarkdownWithHeader(text, taskParents);
    return addKeptRows(tasks, unparsedRows, projectTasks);
  };
  const rows = readRows(content);
  const parentRows = findParentRows(rows);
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
    rootIds.filter((id) => taskById.has(id)),
  );
  const newContent = lines.join('\n');
  // Rows with an ID decide how unclear indentation is read. If the IDs would turn
  // tasks into notes or move them, the next import would delete or move the tasks.
  return getStructure(readRows(newContent)) === getStructure(rows) ? newContent : content;
};
