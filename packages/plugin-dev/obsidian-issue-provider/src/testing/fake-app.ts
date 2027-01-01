import type { PluginSearchResult } from '@super-productivity/plugin-api';
import { vi } from 'vitest';
import { Clock, MINUTE } from './clock';
import { createHost, HostOptions, loadPlugin } from './fake-host';
import { createIssueSync, FakeTask, http } from './fake-tasks';

/**
 * Does with the plugin what the app does: how it polls, adds and deletes follows
 * `issue.service.ts` and `issue-two-way-sync.effects.ts`. After each step a minute passes.
 */
export interface FakeApp {
  config: Record<string, unknown>;
  /** What the user gets to see. */
  messages: string[];
  /** The tasks as `[x] Title`, subtasks indented below their parent. */
  list: () => string[];
  task: (title: string) => FakeTask;
  poll: () => Promise<void>;
  /** The user asks for news of one task. */
  refresh: (title: string) => Promise<void>;
  search: (term: string) => Promise<PluginSearchResult[]>;
  /** The user picks the first task found. */
  add: (term: string) => Promise<void>;
  /** The user changes a task in this app. */
  change: (title: string, changes: Partial<FakeTask>) => Promise<void>;
  remove: (title: string) => Promise<void>;
  /** With the app closed at the end: only what was written before that counts. */
  finishDay: () => Promise<void>;
  /** "Move completed tasks to archive", which many use without ever finishing the day. */
  archive: () => Promise<void>;
  testConnection: (draft?: Record<string, unknown>) => Promise<boolean | undefined>;
  getLink: (title: string) => string;
  /** The app's own sync: the other device then has the same tasks. */
  syncTo: (other: FakeApp) => void;
  setTasks: (tasks: FakeTask[], archivedIds: string[]) => void;
}

export interface FakeAppOptions extends Partial<
  Pick<HostOptions, 'isDesktop' | 'onScript'>
> {
  clock: Clock;
  config: Record<string, unknown>;
  /** Whether the user is in the app. */
  hasFocus?: () => boolean;
  /** For a second provider of the same app: `syncTo` then hands over from one to the other. */
  issueProviderId?: string;
}

/** What the app takes for today. */
export const TODAY = '2026-12-23';

export const createFakeApp = async ({
  clock,
  config,
  issueProviderId = 'provider',
  isDesktop = true,
  hasFocus = () => true,
  onScript,
}: FakeAppOptions): Promise<FakeApp> => {
  const messages: string[] = [];
  let tasks: FakeTask[] = [];
  let archivedIds: string[] = [];

  const { api, hooks } = createHost({ isDesktop, onScript, getTasks: () => tasks });
  vi.stubGlobal('document', { hasFocus });
  vi.stubGlobal('navigator', { onLine: true });
  const plugin = await loadPlugin(api);
  const { createTask, refresh, push } = createIssueSync(plugin, config);

  /** One step of the user or the app. With two apps, each one needs its own API. */
  const step = async <T>(work: () => Promise<T>): Promise<T> => {
    vi.stubGlobal('PluginAPI', api);
    try {
      return await work();
    } finally {
      clock.advance(MINUTE);
    }
  };

  const getTask = (title: string): FakeTask => {
    const found = tasks.find((task) => task.title === title);
    if (!found) {
      throw new Error(`No task "${title}"`);
    }
    return found;
  };

  const getOwnIds = (): string[] =>
    tasks
      .filter((task) => task.issueProviderId === issueProviderId)
      .map(({ issueId }) => issueId);

  const addIssue = async (issue: PluginSearchResult, dueDay?: string): Promise<void> => {
    const parent = tasks.find(({ issueId }) => issueId === issue.parentId);
    const parentId = parent?.parentId ?? parent?.id;
    const task = createTask(issue, { issueProviderId, parentId, dueDay });
    tasks.push(task);
    const children = await plugin.getSubTasks?.(issue.id, config, http);
    const defaults = { issueProviderId, parentId: parentId ?? task.id };
    tasks.push(...(children ?? []).map((child) => createTask(child, defaults)));
  };

  const showError = (error: unknown): void => {
    if (!(error as { isExpectedSyncSkip?: boolean }).isExpectedSyncSkip) {
      messages.push((error as Error).message);
    }
  };

  const importNew = async (): Promise<void> => {
    const existingIssueIds = [...getOwnIds(), ...archivedIds];
    const found = await plugin.getNewIssuesForBacklog?.(config, http, {
      existingIssueIds,
    });
    for (const issue of found ?? []) {
      if (!existingIssueIds.includes(issue.id)) {
        await addIssue(issue);
      }
    }
  };

  /** Archives what is done, with all subtasks, and says what that was. */
  const archiveDone = (): object[] => {
    const done = tasks.filter(({ isDone, parentId }) => isDone && !parentId);
    const archived = done.map((task) => ({
      ...task,
      subTasks: tasks.filter(({ parentId }) => parentId === task.id),
    }));
    const gone = new Set<unknown>(
      archived.flatMap(({ id, subTasks }) => [id, ...subTasks.map((task) => task.id)]),
    );
    archivedIds.push(
      ...tasks.filter(({ id }) => gone.has(id)).map(({ issueId }) => issueId),
    );
    tasks = tasks.filter(({ id }) => !gone.has(id));
    return archived;
  };

  /** The app tells plugins about each action, right after it. */
  const tell = async (type: string, payload: object): Promise<void> => {
    await hooks.get('action')?.({
      action: { type: `[Task Shared] ${type}`, ...payload },
    });
  };

  const app: FakeApp = {
    config,
    messages,
    list: () => {
      const toLine = ({ isDone, title }: FakeTask): string =>
        `[${isDone ? 'x' : ' '}] ${title}`;
      return tasks
        .filter(({ parentId }) => !parentId)
        .flatMap((task) => [
          toLine(task),
          ...tasks
            .filter(({ parentId }) => parentId === task.id)
            .map((child) => `  ${toLine(child)}`),
        ]);
    },
    task: getTask,
    poll: () =>
      step(async () => {
        const ids = getOwnIds();
        const issues = ids.length ? await plugin.getByIds?.(ids, config, http) : [];
        for (const task of tasks) {
          const issue = issues?.find(({ id }) => id === task.issueId);
          if (issue) {
            refresh(task, issue);
          }
        }
        await importNew();
      }),
    refresh: (title) =>
      step(async () => {
        const task = getTask(title);
        refresh(task, await plugin.getById(task.issueId, config, http));
      }),
    search: (term) => step(() => plugin.searchIssues(term, config, http)),
    add: (term) =>
      step(async () => {
        const [found] = await plugin.searchIssues(term, config, http);
        // Unlike what is imported by itself, it is planned for today unless it has a day.
        await addIssue(found, TODAY);
      }),
    change: (title, changes) =>
      step(async () => {
        const task = getTask(title);
        Object.assign(task, changes);
        await tell('updateTask', { task: { id: task.id, changes } });
        await push(task, Object.keys(changes)).catch(showError);
      }),
    remove: (title) =>
      step(async () => {
        const { id, issueId } = getTask(title);
        tasks = tasks.filter((task) => task.id !== id && task.parentId !== id);
        await plugin.deleteIssue?.(issueId, config, http).catch(showError);
      }),
    finishDay: () =>
      step(async () => {
        await hooks.get('finishDay')?.({ date: TODAY });
        archiveDone();
      }),
    archive: () => step(() => tell('moveToArchive', { tasks: archiveDone() })),
    testConnection: async (draft = config) => {
      vi.stubGlobal('PluginAPI', api);
      return plugin.testConnection?.(draft, http);
    },
    getLink: (title) => plugin.getIssueLink(getTask(title).issueId, config),
    syncTo: (other) => other.setTasks(structuredClone(tasks), [...archivedIds]),
    setTasks: (newTasks, newArchivedIds) => {
      tasks = newTasks;
      archivedIds = newArchivedIds;
    },
  };
  return app;
};
