import { t } from '../../issue-provider-kit';
import { changeNote, Note, NoteTask, parseNote } from './note';
import { isClosed, TaskLine } from './task-line';
import { EVERY_TASK, Marker } from './task-text';
import { LIST_NOTES, OPEN_VAULT, READ_NOTES, WRITE_NOTE } from './vault-scripts';
import { toVaultSettings, VaultFiles, VaultSettings } from './vault-settings';

export type RunScript = (script: string, args: unknown[]) => Promise<unknown>;

export interface VaultTask extends NoteTask {
  /** The note, from the root of the vault. */
  readonly path: string;
  readonly mtime: number;
}

export interface Vault {
  /** Reads what has changed. Throws an error for the user if the folder can't be used. */
  refresh: () => Promise<void>;
  getSettings: () => VaultSettings;
  /** Each task once, even if its line was copied to another note. */
  getTasks: () => VaultTask[];
  getTask: (id: string) => VaultTask | undefined;
  /** All notes with a line that has one of these IDs. */
  getPaths: (ids: ReadonlySet<string>) => string[];
  /** Changes tasks of a note; false if someone may be typing in it at the moment. */
  edit: (path: string, change: (task: NoteTask) => TaskLine) => Promise<boolean>;
}

interface OpenedVault {
  problem: null;
  root: string;
  name: string;
  folder: string;
  files: VaultFiles;
}

interface NoVault {
  problem: keyof typeof PROBLEMS;
}

interface FoundNotes {
  notes: [path: string, mtime: number][];
  folders: string[];
}

interface ReadNote {
  mtime: number;
  content: string | null;
}

/** How long one script may keep the app from reacting. */
const STEP_MS = 50;
/** Several questions in a row, as for each poll, are answered from one look at the vault. */
const FRESH_MS = 5000;
/** Obsidian saves an open note within two seconds after a key was pressed. */
export const QUIET_MS = 5000;
/** Someone who isn't in the app may be in the note, and go on typing after a pause. */
const QUIET_WHILE_AWAY_MS = 60_000;

const PROBLEMS = {
  missing: 'ERROR.FOLDER_MISSING',
  readOnly: 'ERROR.FOLDER_READ_ONLY',
  noVault: 'ERROR.NO_VAULT',
};

/** The folder as entered: maybe in quotes (copied on Windows) or below `~`. */
const cleanFolder = (folder: string): string =>
  folder
    .trim()
    .replace(/^"(.*)"$/, '$1')
    .replace(/^~(?:[\\/]|$)/, '');

/** Of two lines with the same ID, the one that counts. */
const isNewer = (task: VaultTask, other: VaultTask): boolean =>
  isClosed(task.line) === isClosed(other.line)
    ? task.mtime > other.mtime
    : isClosed(task.line);

const toIndex = (notes: Iterable<Note>): Map<string, VaultTask> => {
  const index = new Map<string, VaultTask>();
  for (const { path, mtime, tasks } of notes) {
    for (const noteTask of tasks) {
      const task = { ...noteTask, path, mtime };
      const other = index.get(task.id);
      if (!other || isNewer(task, other)) {
        index.set(task.id, task);
      }
    }
  }
  return index;
};

const createQueue = (): (<T>(work: () => Promise<T>) => Promise<T>) => {
  let last: Promise<unknown> = Promise.resolve();
  return (work) => {
    const result = last.then(work);
    // Whoever asked for the work gets its error; the next one starts anyway.
    last = result.catch(() => undefined);
    return result;
  };
};

export const createVault = ({
  folder,
  marker,
  run,
  hasFocus,
}: {
  folder: string;
  marker: Marker;
  run: RunScript;
  /** Whether the user is in the app. */
  hasFocus: () => boolean;
}): Vault => {
  const inOrder = createQueue();
  const ownChanges = new Map<string, number>();
  let notes = new Map<string, Note>();
  let index: Map<string, VaultTask> | null = null;
  let root = '';
  let settings: VaultSettings = toVaultSettings('', {});
  let refreshedAt = 0;

  const getIndex = (): Map<string, VaultTask> => (index ??= toIndex(notes.values()));

  const setNote = (path: string, source: ReadNote | null): void => {
    index = null;
    if (!source) {
      notes.delete(path);
      return;
    }
    const { mtime, content } = source;
    const previous = notes.get(path);
    notes.set(path, parseNote({ path, mtime, content: content ?? '', marker, previous }));
  };

  const open = async (): Promise<string> => {
    const result = await run(OPEN_VAULT, [cleanFolder(folder)]);
    const opened = result as OpenedVault | NoVault;
    if (opened.problem) {
      throw new Error(t(PROBLEMS[opened.problem]));
    }
    root = opened.root;
    settings = toVaultSettings(opened.name, opened.files);
    return opened.folder;
  };

  const list = async (start: string): Promise<FoundNotes['notes']> => {
    const found: FoundNotes['notes'] = [];
    let folders = [start];
    while (folders.length) {
      const step = (await run(LIST_NOTES, [root, folders, STEP_MS])) as FoundNotes;
      found.push(...step.notes);
      folders = step.folders;
    }
    return found.filter(([path]) => !settings.isSkipped(path));
  };

  const read = async (paths: string[]): Promise<(ReadNote | null)[]> => {
    const tag = marker === EVERY_TASK ? '' : `#${marker}`;
    const results: (ReadNote | null)[] = [];
    while (results.length < paths.length) {
      const rest = paths.slice(results.length);
      const step = await run(READ_NOTES, [root, rest, tag, STEP_MS]);
      results.push(...(step as (ReadNote | null)[]));
    }
    return results;
  };

  const refresh = async (): Promise<void> => {
    if (Date.now() - refreshedAt < FRESH_MS) {
      return;
    }
    const found = await list(await open());
    const isThere = new Set(found.map(([path]) => path));
    notes = new Map([...notes].filter(([path]) => isThere.has(path)));
    index = null;
    const changed = found
      .filter(([path, mtime]) => notes.get(path)?.mtime !== mtime)
      .map(([path]) => path);
    const sources = await read(changed);
    changed.forEach((path, i) => setNote(path, sources[i]));
    refreshedAt = Date.now();
  };

  const edit = async (
    path: string,
    change: (task: NoteTask) => TaskLine,
  ): Promise<boolean> => {
    const [source] = await read([path]);
    setNote(path, source);
    const note = notes.get(path);
    const before = source?.content ?? '';
    const after = note ? changeNote(before, note, change) : before;
    if (after === before) {
      return true;
    }
    const ownMtime = ownChanges.get(path) ?? null;
    const quietMs = hasFocus() ? QUIET_MS : QUIET_WHILE_AWAY_MS;
    const args = { root, note: path, before, after, ownMtime, quietMs };
    const mtime = await run(WRITE_NOTE, [args]);
    if (typeof mtime !== 'number') {
      return false;
    }
    ownChanges.set(path, mtime);
    setNote(path, { mtime, content: after });
    return true;
  };

  return {
    refresh: () => inOrder(refresh),
    getSettings: () => settings,
    getTasks: () => [...getIndex().values()],
    getTask: (id) => getIndex().get(id),
    getPaths: (ids) =>
      [...notes.values()]
        .filter(({ tasks }) => tasks.some(({ id }) => ids.has(id)))
        .map(({ path }) => path),
    edit: (path, change) => inOrder(() => edit(path, change)),
  };
};
