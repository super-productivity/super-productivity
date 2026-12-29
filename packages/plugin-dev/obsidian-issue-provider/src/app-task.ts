import type { PluginAPI as PluginAPIType, Task } from '@super-productivity/plugin-api';
import { isRepeating, withSpent, withStatus } from './task-fields';
import { isClosed, TaskLine } from './task-line';
import { VaultSettings } from './vault-settings';

declare const PluginAPI: Pick<PluginAPIType, 'getTasks'>;

/** What a note gets from a task of the app. */
export interface AppTask extends Pick<Task, 'isDone' | 'timeSpent' | 'doneOn'> {
  /** Not in the types of the plugin API. */
  wontDoOn?: number | null;
}

/** A task of the app that belongs to a line of a note. */
export interface LinkedTask extends AppTask {
  issueLastUpdated?: number | null;
}

const ISSUE_TYPE = 'plugin:obsidian-issue-provider';

/** Like `isWontDoTask` of the app: a reopened task keeps its old `wontDoOn`. */
const isWontDo = ({ isDone, doneOn, wontDoOn }: AppTask): boolean =>
  isDone && wontDoOn != null && wontDoOn === doneOn;

export const toLocalDay = (time: number): string => {
  const date = new Date(time);
  const parts = [date.getFullYear(), date.getMonth() + 1, date.getDate()];
  return parts.map((part) => String(part).padStart(2, '0')).join('-');
};

/** The line with the tick and the time spent of the app's task. */
export const toSyncedLine = (
  line: TaskLine,
  task: AppTask,
  { dateFormat, hasDoneDate }: Pick<VaultSettings, 'dateFormat' | 'hasDoneDate'>,
): TaskLine => {
  // Obsidian Tasks adds the next one when it ticks a repeating task. Only a line that is
  // ticked there already gets the time.
  const isTickLeftToObsidian = isRepeating(line) && isClosed(line) !== task.isDone;
  if (isWontDo(task) || isTickLeftToObsidian) {
    return line;
  }
  const doneDay = hasDoneDate ? toLocalDay(task.doneOn ?? Date.now()) : null;
  const ticked = withStatus(line, task.isDone, { doneDay, format: dateFormat });
  return task.isDone ? withSpent(ticked, task.timeSpent) : ticked;
};

/** The tasks in the app by the ID of their line, plus those it has just archived. */
export const getLinkedTasks = async (
  archived: Task[] = [],
): Promise<Map<string, LinkedTask>> => {
  const tasks = [...(await PluginAPI.getTasks()), ...archived];
  const linked = tasks.filter(({ issueType }) => issueType === ISSUE_TYPE);
  return new Map(linked.map((task) => [task.issueId ?? '', task]));
};
