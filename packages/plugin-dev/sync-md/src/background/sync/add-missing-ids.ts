import { Task } from '@super-productivity/plugin-api';
import { addKeptRows } from './generate-task-operations';
import { ParsedTask, parseMarkdownWithHeader } from './markdown-parser';
import { findParentRows } from './match-rows';

const CHECKBOX_AND_ID = /^(\s*- \[[^\]]*\]\s*)(?:<!--.*?-->\s*)?/;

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
  const { tasks, unparsedRows } = parseMarkdownWithHeader(
    content,
    new Map(projectTasks.map(({ id, parentId }) => [id, parentId ?? null])),
  );
  const rows = addKeptRows(tasks, unparsedRows, projectTasks);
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
  return lines.join('\n');
};
