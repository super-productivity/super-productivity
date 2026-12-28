import { isDeepStrictEqual } from 'node:util';
import type {
  IssueProviderPluginDefinition,
  PluginFieldMapping,
  PluginHttp,
  PluginIssue,
} from '@super-productivity/plugin-api';
import {
  getSyncDirectionMapping,
  isPushableMapping,
} from '../../../../../src/app/plugins/issue-provider/plugin-sync-direction.util';

export const http = {} as PluginHttp;

/** The part of the app's task that matters here. */
export interface FakeTask {
  id: string;
  title: string;
  isDone: boolean;
  doneOn?: number | null;
  wontDoOn?: number | null;
  timeSpent: number;
  dueDay?: string | null;
  dueWithTime?: number | null;
  deadlineDay?: string | null;
  deadlineWithTime?: number | null;
  tagIds?: string[];
  parentId?: string;
  issueProviderId: string;
  issueId: string;
  issueType: string;
  issueLastUpdated: number;
  issueLastSyncedValues: Record<string, unknown>;
}

type TaskDefaults = Pick<FakeTask, 'issueProviderId' | 'parentId' | 'dueDay'>;

/**
 * How the app creates, refreshes and pushes the task of an issue. Follows
 * `plugin-issue-provider-adapter.service.ts` and `issue-two-way-sync.effects.ts`.
 */
export interface IssueSync {
  createTask: (issue: PluginIssue, defaults: TaskDefaults) => FakeTask;
  refresh: (task: FakeTask, issue: PluginIssue) => void;
  push: (task: FakeTask, changedFields: string[]) => Promise<void>;
}

export const createIssueSync = (
  plugin: IssueProviderPluginDefinition,
  config: Record<string, unknown>,
): IssueSync => {
  const mappings = plugin.fieldMappings ?? [];
  const extract = (issue: PluginIssue): Record<string, unknown> =>
    plugin.extractSyncValues?.(issue) ?? {};

  const isAllowed = (
    mapping: PluginFieldMapping,
    way: 'pullOnly' | 'pushOnly',
  ): boolean => {
    const { taskField, defaultDirection } = getSyncDirectionMapping(mapping, mappings);
    const directions = (config.twoWaySync ?? {}) as Record<string, string>;
    const isPossible = way === 'pullOnly' || isPushableMapping(mapping);
    return (
      isPossible && [way, 'both'].includes(directions[taskField] ?? defaultDirection)
    );
  };

  const pull = (
    task: FakeTask,
    fresh: Record<string, unknown>,
    isWanted: (mapping: PluginFieldMapping) => boolean,
  ): void => {
    for (const mapping of mappings.filter(isWanted)) {
      const value = mapping.toTaskValue(fresh[mapping.issueField], {
        issueId: task.issueId,
      });
      if (value !== undefined) {
        Object.assign(task, { [mapping.taskField]: value });
      }
    }
  };

  const createTask = (issue: PluginIssue, defaults: TaskDefaults): FakeTask => {
    const values = extract(issue);
    const task: FakeTask = {
      id: `task-${Math.random()}`,
      title: issue.title,
      isDone: false,
      timeSpent: 0,
      ...defaults,
      issueId: issue.id,
      issueType: 'plugin:obsidian-issue-provider',
      issueLastUpdated: issue.lastUpdated ?? 0,
      issueLastSyncedValues: values,
    };
    pull(task, values, (m) => !!m.isPullOnly || values[m.issueField] != null);
    return task;
  };

  const refresh = (task: FakeTask, issue: PluginIssue): void => {
    if ((issue.lastUpdated ?? 0) <= task.issueLastUpdated) {
      return;
    }
    const fresh = extract(issue);
    const last = task.issueLastSyncedValues;
    pull(
      task,
      fresh,
      (mapping) =>
        isAllowed(mapping, 'pullOnly') &&
        !isDeepStrictEqual(fresh[mapping.issueField], last[mapping.issueField]),
    );
    task.issueLastUpdated = issue.lastUpdated ?? 0;
    task.issueLastSyncedValues = fresh;
  };

  const push = async (task: FakeTask, changedFields: string[]): Promise<void> => {
    const isWontDo = task.isDone && !!task.wontDoOn && task.wontDoOn === task.doneOn;
    const changed = mappings.filter(
      (mapping) =>
        changedFields.includes(mapping.taskField) &&
        isAllowed(mapping, 'pushOnly') &&
        !(isWontDo && mapping.taskField === 'isDone'),
    );
    if (!changed.length) {
      return;
    }
    const last = task.issueLastSyncedValues;
    const fresh = extract(await plugin.getById(task.issueId, config, http));
    const isPulledFirst = (field: string): boolean =>
      !isDeepStrictEqual(fresh[field], last[field]);
    const changes: Record<string, unknown> = {};
    for (const { issueField } of changed.filter((m) => !isPulledFirst(m.issueField))) {
      const values = mappings
        .filter((mapping) => mapping.issueField === issueField)
        .map((mapping) =>
          mapping.toIssueValue(task[mapping.taskField as keyof FakeTask], {
            issueId: task.issueId,
          }),
        );
      const value = values.find((candidate) => candidate !== undefined);
      if (value !== fresh[issueField]) {
        changes[issueField] = value ?? null;
      }
    }
    const fields = Object.keys(changes);
    if (!fields.length) {
      return;
    }
    await plugin.updateIssue?.(task.issueId, changes, config, http);
    fields.forEach((field) => (last[field] = changes[field] ?? undefined));
    // Something else is new in the note: the next poll has to see it.
    if (
      !mappings.some((m) => !fields.includes(m.issueField) && isPulledFirst(m.issueField))
    ) {
      const written = await plugin.getById(task.issueId, config, http);
      task.issueLastUpdated = written.lastUpdated ?? 0;
    }
  };

  return { createTask, refresh, push };
};
