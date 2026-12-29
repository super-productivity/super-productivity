import type {
  PluginAPI as PluginAPIType,
  PluginSyncDirection,
  Task,
} from '@super-productivity/plugin-api';
import {
  asConfig,
  pickSyncValues,
  registerIssueProvider,
  t,
} from '../../issue-provider-kit';
import { getLinkedTasks, LinkedTask } from './app-task';
import { runOnDesktop } from './desktop';
import { createFieldMappings } from './field-mappings';
import { getUrl, toIssue, VaultIssue } from './issue';
import { isClosed } from './task-line';
import { toMarker } from './task-text';
import { createVault, Vault, VaultTask } from './vault';
import {
  catchUp,
  catchUpForGood,
  Connection,
  expectedSkip,
  importNew,
  notFound,
  release,
  takeOver,
  update,
} from './vault-sync';

declare const PluginAPI: Pick<PluginAPIType, 'registerHook' | 'Hooks'>;

type Config = Record<string, unknown>;

interface ObsidianConfig {
  vaultPath?: string;
  tag?: string;
  twoWaySync?: Record<string, PluginSyncDirection>;
}

const README_URL =
  'https://github.com/super-productivity/super-productivity/blob/master/packages/plugin-dev/obsidian-issue-provider/README.md';
const MAX_RESULTS = 50;
/** The app polls each minute while the provider is switched on, but not offline. */
const IN_USE_MS = 3 * 60_000;
/** Part of the app's synced data, so it can't just change its name. */
const ARCHIVE_ACTION = '[Task Shared] moveToArchive';
/** One tag, with or without `#`, or `*`. */
const TAG_PATTERN = '^\\s*(\\*|#?[^\\s#,*]+)?\\s*$';

const connections = new Map<string, Connection>();
/** The app asks for these by their ID, because it has a task for them. */
const linkedIds = new Set<string>();

const getKey = (config: Config): string => {
  const { vaultPath, tag } = asConfig<ObsidianConfig>(config);
  return JSON.stringify([vaultPath, toMarker(tag)]);
};

const createConfiguredVault = (config: Config): Vault => {
  const { vaultPath = '', tag } = asConfig<ObsidianConfig>(config);
  return createVault({
    folder: vaultPath,
    marker: toMarker(tag),
    run: runOnDesktop,
    hasFocus: () => document.hasFocus(),
  });
};

/** Connects to the vault and reads what is new. Throws an error for the user. */
const connect = async (config: Config): Promise<Connection> => {
  const { tag, twoWaySync } = asConfig<ObsidianConfig>(config);
  const tickDirection = twoWaySync?.isDone ?? 'both';
  const key = getKey(config);
  const connection = connections.get(key) ?? {
    vault: createConfiguredVault(config),
    marker: toMarker(tag),
    deletedIds: new Set<string>(),
    tickDirection,
    usedAt: 0,
  };
  connection.tickDirection = tickDirection;
  connection.usedAt = performance.now();
  connections.set(key, connection);
  await connection.vault.refresh();
  return connection;
};

/**
 * The settings also reach devices without the vault, such as the phone. Nobody should see
 * an error for each task they tick there.
 */
const connectOrSkip = async (config: Config): Promise<Connection> => {
  try {
    return await connect(config);
  } catch (error) {
    throw expectedSkip(String(error));
  }
};

/** The same for what the app asks for by itself, or with each letter of a search. */
const orNothing = async <T>(work: () => Promise<T[]>): Promise<T[]> => {
  try {
    return await work();
  } catch (error) {
    console.warn('[obsidian-issue-provider]', error);
    return [];
  }
};

const toVaultIssue = (
  { vault, marker }: Connection,
  task: VaultTask,
  linkedTask?: LinkedTask,
): VaultIssue =>
  toIssue(task, {
    marker,
    vaultName: vault.getSettings().name,
    lastSeen: linkedTask?.issueLastUpdated ?? undefined,
  });

registerIssueProvider({
  configFields: [
    {
      key: 'vaultPath',
      type: 'input',
      label: t('CFG.VAULT'),
      description: t('CFG.VAULT_HINT'),
      required: true,
    },
    {
      key: 'tag',
      type: 'input',
      label: t('CFG.TAG'),
      description: t('CFG.TAG_HINT'),
      pattern: TAG_PATTERN,
    },
    { key: 'setupHelp', type: 'link', label: t('CFG.HOW_TO_SET_UP'), url: README_URL },
  ],
  getHeaders: () => ({}),
  issueDisplay: [
    { field: 'note', label: t('DISPLAY.NOTE'), type: 'link', linkField: 'url' },
    { field: 'scheduled', label: t('DISPLAY.PLANNED'), type: 'text', hideEmpty: true },
    { field: 'due', label: t('DISPLAY.DUE'), type: 'text', hideEmpty: true },
    { field: 'labels', label: t('DISPLAY.TAGS'), type: 'list', hideEmpty: true },
  ],
  fieldMappings: createFieldMappings((id) => linkedIds.has(id)),
  extractSyncValues: pickSyncValues('completed', 'title', 'scheduled', 'due', 'labels'),

  testConnection: async (config) => {
    // Finish Day writes to cached connections. A draft may never be saved.
    await createConfiguredVault(config).refresh();
    return true;
  },

  searchIssues: (term, config) =>
    orNothing(async () => {
      const connection = await connect(config);
      return connection.vault
        .getTasks()
        .filter(({ line }) => !isClosed(line))
        .sort((a, b) => b.mtime - a.mtime)
        .map((task) => toVaultIssue(connection, task))
        .filter(({ title }) => title.toLowerCase().includes(term.trim().toLowerCase()))
        .slice(0, MAX_RESULTS);
    }),

  getById: async (id, config) => {
    linkedIds.add(id);
    const connection = await connectOrSkip(config);
    const task = connection.vault.getTask(id);
    if (!task) {
      throw notFound();
    }
    return toVaultIssue(connection, task, (await getLinkedTasks()).get(id));
  },

  getByIds: (ids, config) =>
    orNothing(async () => {
      ids.forEach((id) => linkedIds.add(id));
      const connection = await connect(config);
      const linked = await getLinkedTasks();
      await catchUp(connection, linked);
      return ids.flatMap((id) => {
        const task = connection.vault.getTask(id);
        return task ? [toVaultIssue(connection, task, linked.get(id))] : [];
      });
    }),

  getNewIssuesForBacklog: (config, _http, ctx) =>
    orNothing(async () => {
      const connection = await connect(config);
      const tasks = await importNew(connection, ctx?.existingIssueIds ?? []);
      return tasks.map((task) => toVaultIssue(connection, task));
    }),

  getSubTasks: (id, config) =>
    orNothing(async () => {
      const connection = await connect(config);
      const tasks = await takeOver(connection, id);
      return tasks.map((task) => toVaultIssue(connection, task));
    }),

  updateIssue: async (id, { completed }, config) =>
    update(await connectOrSkip(config), id, !!completed),

  deleteIssue: async (id, config) => release(await connectOrSkip(config), id),

  // Empty until the vault was read once: then the app takes the `url` of the issue.
  getIssueLink: (id, config) => {
    const vault = connections.get(getKey(config))?.vault;
    const task = vault?.getTask(id);
    return vault && task ? getUrl(task, vault.getSettings().name) : '';
  },
});

/** The last chance to write the time of tasks: polls leave out what is archived. */
const writeForGood = async (archived?: Task[]): Promise<void> => {
  const linked = await getLinkedTasks(archived);
  const inUse = [...connections.values()].filter(
    ({ usedAt }) => !navigator.onLine || performance.now() - usedAt < IN_USE_MS,
  );
  await Promise.all(inUse.map((connection) => catchUpForGood(connection, linked)));
};

// The app waits for this one, and may quit right after it has archived the tasks.
PluginAPI.registerHook(PluginAPI.Hooks.FINISH_DAY, () => writeForGood());

// Finishing the day is optional: done tasks can be archived without it.
PluginAPI.registerHook(PluginAPI.Hooks.ACTION, async ({ action }) => {
  if (action.type === ARCHIVE_ACTION) {
    const tasks = action.tasks as (Task & { subTasks: Task[] })[];
    await writeForGood(tasks.flatMap((task) => [task, ...task.subTasks]));
  }
});
