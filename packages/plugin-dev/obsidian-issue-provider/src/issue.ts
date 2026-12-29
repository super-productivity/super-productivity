import type { PluginIssue } from '@super-productivity/plugin-api';
import { getHash } from './hash';
import { getDay } from './task-fields';
import { isClosed, TaskLine } from './task-line';
import { getTags, getTitle, Marker } from './task-text';
import { VaultTask } from './vault';

/** A task of the vault as the app gets it. */
export interface VaultIssue extends PluginIssue {
  url: string;
  /** Name of the note. */
  note: string;
  parentId?: string;
  completed: boolean;
  /** Days; without a date there is no value. */
  scheduled?: string;
  due?: string;
  labels: string[];
  lastUpdated: number;
}

export interface IssueContext {
  marker: Marker;
  vaultName: string;
  /** What the app has as `lastUpdated` of the task. */
  lastSeen?: number;
}

const HASH_SIZE = 2 ** 20;

/** Changes with everything that the app takes from a line. */
const getLineHash = (line: TaskLine, marker: Marker): number => {
  const values = [
    isClosed(line),
    getTitle(line, marker),
    getDay(line, 'scheduled'),
    getDay(line, 'due'),
    getTags(line, marker),
  ];
  return getHash(JSON.stringify(values)) % HASH_SIZE;
};

/** Whether the app got this `lastUpdated` for the line as it is now. */
export const isSeen = (line: TaskLine, marker: Marker, lastUpdated: number): boolean =>
  lastUpdated % HASH_SIZE === getLineHash(line, marker);

/** Opens the note in Obsidian, at the task if its line has a block ID. */
export const getUrl = ({ path, line }: VaultTask, vaultName: string): string => {
  const block = line.blockId ? `#^${line.blockId}` : '';
  const file = path.replace(/\.md$/i, '') + block;
  return `obsidian://open?vault=${encodeURIComponent(vaultName)}&file=${encodeURIComponent(file)}`;
};

/**
 * The app only takes over an issue with a higher `lastUpdated` than it has: the time of
 * the note comes first, so an older copy of the vault changes nothing. But a note changes
 * for many reasons, so the value stays the same until the line has something new.
 */
export const toIssue = (
  task: VaultTask,
  { marker, vaultName, lastSeen = 0 }: IssueContext,
): VaultIssue => {
  const { id, line, path, mtime, parentId } = task;
  return {
    id,
    title: getTitle(line, marker),
    url: getUrl(task, vaultName),
    note: path.replace(/^.*\//, '').replace(/\.md$/i, ''),
    parentId: parentId ?? undefined,
    completed: isClosed(line),
    scheduled: getDay(line, 'scheduled') ?? undefined,
    due: getDay(line, 'due') ?? undefined,
    labels: getTags(line, marker),
    lastUpdated: isSeen(line, marker, lastSeen)
      ? lastSeen
      : Math.floor(mtime / 1000) * HASH_SIZE + getLineHash(line, marker),
  };
};
