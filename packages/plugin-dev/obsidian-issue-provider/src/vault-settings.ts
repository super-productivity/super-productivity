import { DateFormat } from './task-fields';

/** Content of settings files of the vault; null for a file that isn't there. */
export interface VaultFiles {
  app: unknown;
  plugins: unknown;
  tasks: unknown;
  templates: unknown;
  dailyNotes: unknown;
  templater: unknown;
}

export interface VaultSettings {
  /** What `obsidian:` links call the vault. */
  readonly name: string;
  /** How a new date is written. */
  readonly dateFormat: DateFormat;
  /** Whether a ticked task gets the day it was done. */
  readonly hasDoneDate: boolean;
  /** Excluded files, copies from a sync conflict, and templates: a task in one is none. */
  readonly isSkipped: (path: string) => boolean;
}

const OBSIDIAN_TASKS = 'obsidian-tasks-plugin';
/** What Syncthing, Dropbox, Nextcloud and Obsidian Sync call the second version of a note. */
const CONFLICT_COPY = /\.sync-conflict-|conflicted copy/i;

const getValue = (file: unknown, key: string): unknown =>
  typeof file === 'object' && file !== null
    ? (file as Record<string, unknown>)[key]
    : undefined;

/** A path from the settings; undefined for one that would mean the whole vault. */
const getPath = (file: unknown, key: string): string | undefined => {
  const value = getValue(file, key);
  const path = typeof value === 'string' ? value.replace(/^\/+|\/+$/g, '') : '';
  return path || undefined;
};

/** A line of "Excluded files": `/…/` is a pattern, everything else the start of a path. */
const toFilter = (excluded: unknown): ((path: string) => boolean) => {
  if (typeof excluded !== 'string' || !excluded.replace(/\//g, '')) {
    return () => false;
  }
  if (!/^\/.+\/$/.test(excluded)) {
    return (path) => path.startsWith(excluded);
  }
  try {
    const pattern = new RegExp(excluded.slice(1, -1), 'i');
    return (path) => pattern.test(path);
  } catch {
    // Obsidian ignores a broken pattern as well.
    return () => false;
  }
};

const getFilters = (files: Partial<VaultFiles>): ((path: string) => boolean)[] => {
  const excluded = getValue(files.app, 'userIgnoreFilters');
  const folders = [
    getPath(files.templates, 'folder'),
    getPath(files.templater, 'templates_folder'),
  ];
  const dailyNote = getPath(files.dailyNotes, 'template')?.replace(/\.md$/, '');
  return [
    ...(Array.isArray(excluded) ? excluded.map(toFilter) : []),
    ...folders.map((folder) => toFilter(folder && `${folder}/`)),
    (path) => path.replace(/\.md$/, '') === dailyNote,
    (path) => CONFLICT_COPY.test(path),
  ];
};

export const toVaultSettings = (
  name: string,
  files: Partial<VaultFiles>,
): VaultSettings => {
  const filters = getFilters(files);
  const hasTasks = Array.isArray(files.plugins) && files.plugins.includes(OBSIDIAN_TASKS);
  return {
    name,
    dateFormat:
      hasTasks && getValue(files.tasks, 'taskFormat') === 'dataview'
        ? 'dataview'
        : 'emoji',
    hasDoneDate: hasTasks && getValue(files.tasks, 'setDoneDate') !== false,
    isSkipped: (path) => filters.some((filter) => filter(path)),
  };
};
