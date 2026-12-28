import { getListItems, ListItem } from './list-items';
import { createId, getId } from './task-id';
import { formatTaskLine, isClosed, parseTaskLine, TaskLine } from './task-line';
import { getTitle, isMarked, Marker } from './task-text';

/** A task of a note that belongs to Super Productivity. */
export interface NoteTask {
  /** The one that is written in the line, or that is planned for it. */
  readonly id: string;
  readonly index: number;
  readonly line: TaskLine;
  /** The outermost task around this one: the app has one level of subtasks. */
  readonly parentId: string | null;
}

export interface Note {
  readonly path: string;
  readonly mtime: number;
  readonly tasks: readonly NoteTask[];
  /** Titles of the lines without an ID that were done before the plugin came. */
  readonly ignored: ReadonlySet<string>;
}

export interface NoteSource {
  path: string;
  content: string;
  mtime: number;
  marker: Marker;
  /** The note at the last look: it tells which line has lost its ID since then. */
  previous?: Note;
}

interface MarkedLine extends ListItem {
  line: TaskLine;
  title: string;
}

export const isIdWritten = (task: NoteTask): boolean => getId(task.line) === task.id;

const getMarkedLines = (lines: readonly string[], marker: Marker): MarkedLine[] =>
  getListItems(lines).flatMap(({ index, around }) => {
    const line = parseTaskLine(lines[index]);
    const title = line && isMarked(line, marker) && getTitle(line, marker);
    return title ? [{ index, line, title, around }] : [];
  });

const groupByTitle = ({ previous, marker }: NoteSource): Map<string, NoteTask[]> => {
  const groups = new Map<string, NoteTask[]>();
  for (const task of previous?.tasks ?? []) {
    const title = getTitle(task.line, marker);
    groups.set(title, [...(groups.get(title) ?? []), task]);
  }
  return groups;
};

/**
 * Plans an ID for a new line. It is made from what the line and the note are now: two
 * computers that read the same note plan the same ID, and a task that is written down
 * again weeks later gets a new one.
 */
const planId = (
  title: string,
  used: ReadonlySet<string>,
  { path, mtime }: NoteSource,
): string => {
  const seed = [path, Math.floor(mtime / 1000), title];
  let count = 0;
  let id = createId([...seed, count].join('\n'));
  while (used.has(id)) {
    count++;
    id = createId([...seed, count].join('\n'));
  }
  return id;
};

type FindId = (item: MarkedLine) => string | null | undefined;

/** Where the ID of a line comes from, the best source first. */
const getIdSources = (source: NoteSource, used: ReadonlySet<string>): FindId[] => {
  const known = groupByTitle(source);
  const wasIgnored = ({ line, title }: MarkedLine): boolean =>
    isClosed(line) && !!source.previous?.ignored.has(title);
  return [
    // The one it had at the last look.
    ({ line, title }) => known.get(title)?.find(({ id }) => id === getId(line))?.id,
    // One that got lost since then, or that is only planned so far. If its task was done,
    // the same title is a new task.
    (item) =>
      wasIgnored(item)
        ? null
        : known
            .get(item.title)
            ?.find((task) => !isClosed(task.line) && !used.has(task.id))?.id,
    // The one that is written there: the title is new, or this is the first look.
    ({ line }) => getId(line),
    // A new one, also instead of one that belongs to another line. A line that was done
    // before the plugin came gets none.
    ({ line, title }) =>
      isClosed(line) && !getId(line) ? null : planId(title, used, source),
  ];
};

/**
 * The ID of each line. What is written there may be wrong: it was copied, the Enter key
 * took it along, or it got lost when Obsidian saved its own version of the note.
 */
const assignIds = (
  marked: readonly MarkedLine[],
  source: NoteSource,
): Map<number, string> => {
  const used = new Set<string>();
  const ids = new Map<number, string>();
  // Someone who copies a done task to do it again unticks the copy: the done one goes first.
  const closedFirst = [
    ...marked.filter(({ line }) => isClosed(line)),
    ...marked.filter(({ line }) => !isClosed(line)),
  ];
  for (const findId of getIdSources(source, used)) {
    for (const item of closedFirst.filter(({ index }) => !ids.has(index))) {
      const id = findId(item);
      if (id && !used.has(id)) {
        used.add(id);
        ids.set(item.index, id);
      }
    }
  }
  return ids;
};

export const parseNote = (source: NoteSource): Note => {
  const marked = getMarkedLines(source.content.split('\n'), source.marker);
  const ids = assignIds(marked, source);
  const tasks = marked.flatMap(({ index, line, around }) => {
    const id = ids.get(index);
    const parentId = around.map((item) => ids.get(item)).find(Boolean) ?? null;
    return id ? [{ id, index, line, parentId }] : [];
  });
  const ignored = marked.filter(({ index }) => !ids.has(index));
  return {
    path: source.path,
    mtime: source.mtime,
    tasks,
    ignored: new Set(ignored.map(({ title }) => title)),
  };
};

/** The content of the note with a new line for each task. */
export const changeNote = (
  content: string,
  note: Note,
  change: (task: NoteTask) => TaskLine,
): string => {
  const lines = content.split('\n');
  for (const task of note.tasks) {
    lines[task.index] = formatTaskLine(change(task));
  }
  return lines.join('\n');
};
