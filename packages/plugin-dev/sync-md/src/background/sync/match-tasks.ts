import { Project, Task } from '@super-productivity/plugin-api';
import { groupBy } from '../helper/list-utils';
import { dedent } from './indentation';
import { ParsedTask } from './markdown-parser';

export type TaskRow = Pick<
  ParsedTask,
  'line' | 'id' | 'title' | 'completed' | 'notes' | 'parentId'
>;

/** What a row is called in `parentId` and in operations; it has no ID before its task exists. */
export const getRowRef = (row: Pick<TaskRow, 'id' | 'line'>): string =>
  row.id ?? `temp_${row.line}`;

/** The IDs that are anywhere in the text, not only those of valid rows. */
export const getMentionedIds = (content: string): Set<string> =>
  new Set([...content.matchAll(/<!--\s*([^\s>]+)\s*-->/g)].map((match) => match[1]));

/** A title the way it fits into a single row. */
export const getRowTitle = (task: Pick<Task, 'title'>): string =>
  (task.title ?? '').replace(/\s*[\r\n\u2028\u2029]\s*/g, ' ').trim();

/** Notes without the differences that writing them to the file and reading them back makes. */
export const normalizeNotes = (notes: string | null | undefined): string =>
  notes
    ? dedent(notes.split(/\r?\n/).map((line) => line.trimEnd()))
        .join('\n')
        .replace(/^(\s*)\* \[/gm, '$1- [')
        .trim()
    : '';

const sortByIds = (tasks: Task[], ids: string[] = []): Task[] => {
  const positions = new Map(ids.map((id, index) => [id, index]));
  const getPosition = (task: Task): number => positions.get(task.id) ?? ids.length;
  return [...tasks].sort((a, b) => getPosition(a) - getPosition(b));
};

/**
 * The tasks that have a row in the note, in the app's order with subtasks below their
 * parent. Tasks in the backlog and tasks without a title have none.
 */
export const getVisibleTasks = (project: Project, tasks: Task[]): Task[] => {
  const backlogIds = new Set(project.backlogTaskIds);
  const tasksByParent = groupBy(
    tasks.filter(getRowTitle),
    (task) => task.parentId || null,
  );
  const mainTasks = (tasksByParent.get(null) ?? []).filter(
    (task) => task.projectId === project.id && !backlogIds.has(task.id),
  );
  return sortByIds(mainTasks, project.taskIds).flatMap((task) => [
    task,
    ...sortByIds(tasksByParent.get(task.id) ?? [], task.subTaskIds),
  ]);
};

interface MatchOptions {
  /** Whether a row can only have a task that is below the same parent as the row. */
  isSameParentOnly?: boolean;
}

/** Rows and tasks while they are being matched. */
interface Matching {
  unclaimed: Map<string, Task>;
  idByRow: Map<TaskRow, string>;
  rowByRef: Map<string, TaskRow>;
}

const claim = ({ unclaimed, idByRow }: Matching, row: TaskRow, id: string): void => {
  idByRow.set(row, id);
  unclaimed.delete(id);
};

const getParentId = ({ rowByRef, idByRow }: Matching, row: TaskRow): string | null => {
  const parent = row.parentId ? rowByRef.get(row.parentId) : undefined;
  return parent
    ? getRowRef({ line: parent.line, id: idByRow.get(parent) ?? null })
    : null;
};

const claimByTitle = (
  matching: Matching,
  rows: TaskRow[],
  { isSameParentOnly }: MatchOptions,
): void => {
  const { unclaimed, idByRow } = matching;
  const tasksByTitle = groupBy([...unclaimed.values()], getRowTitle);
  const findTask = (row: TaskRow, isOtherParentAllowed: boolean): Task | undefined =>
    tasksByTitle
      .get(row.title)
      ?.find(
        (task) =>
          unclaimed.has(task.id) &&
          (isOtherParentAllowed ||
            (task.parentId || null) === getParentId(matching, row)),
      );
  // New rows first, so that the old row of a removed task doesn't take the task of a new one.
  for (const isNew of [true, false]) {
    // Titles like "Test" can occur below several parents, so look below the same one first.
    for (const isOtherParentAllowed of isSameParentOnly ? [false] : [false, true]) {
      for (const row of rows.filter((r) => !idByRow.has(r) && !r.id === isNew)) {
        const task = findTask(row, isOtherParentAllowed);
        if (task) {
          claim(matching, row, task.id);
        }
      }
    }
  }
};

/**
 * Find the task of each row: by its ID, otherwise by its title. Rows that have no task
 * yet end up without an ID.
 */
export const assignTaskIds = <T extends TaskRow>(
  rows: T[],
  tasks: Task[],
  options: MatchOptions = {},
): T[] => {
  const matching: Matching = {
    unclaimed: new Map(tasks.map((task) => [task.id, task])),
    idByRow: new Map(),
    rowByRef: new Map(rows.map((row) => [getRowRef(row), row])),
  };
  for (const row of rows) {
    if (row.id && matching.unclaimed.has(row.id)) {
      claim(matching, row, row.id);
    }
  }
  claimByTitle(matching, rows, options);
  return rows.map((row) => ({
    ...row,
    id: matching.idByRow.get(row) ?? null,
    parentId: getParentId(matching, row),
  }));
};
