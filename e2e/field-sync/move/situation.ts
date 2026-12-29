import { type Browser, expect } from '@playwright/test';
import { TaskPage } from '../../pages/task.page';
import {
  archiveDoneTasks,
  deleteTask,
  getTaskElement,
  markTaskDone,
  startTimeTracking,
  stopTimeTracking,
} from '../../utils/supersync-helpers';
import { SyncPage } from '../../pages/sync.page';
import { WEBDAV_CONFIG_TEMPLATE } from '../../utils/sync-helpers';
import type { SuperSyncConfig } from '../../pages/supersync.page';
import { makeAccount, State } from './account';
import { at, Device, exportOf, importInto, newDevice, tapSync } from './devices';

export const isServer = (url: URL): boolean => /^(190[1-4]|2345)$/.test(url.port);
export const goOffline = async ({ page }: Device): Promise<void> =>
  void (await page.route(isServer, (route) => route.abort()));
export const goOnline = ({ page }: Device): Promise<void> => page.unrouteAll();

/** With many tasks, the app draws the list again now and then and takes the field away. */
export const rename = (d: Device, title: string, next: string): Promise<void> =>
  expect(async () => {
    if (await getTaskElement(d, next).count()) return;
    await new TaskPage(d.page).editTaskTitle(getTaskElement(d, title).first(), next);
  }).toPass({ timeout: 40_000 });

/** A task that was just added takes the focus a moment later, and would go instead. */
export const remove = async (d: Device, title: string): Promise<void> => {
  const task = getTaskElement(d, title).first();
  await expect(async () => {
    await task.focus();
    await d.page.waitForTimeout(300);
    await expect(task).toBeFocused({ timeout: 100 });
  }).toPass({ timeout: 10_000 });
  await deleteTask(d, title);
  await expect(task).toHaveCount(0);
};

/** How a device of a released version gets into the account, and how it syncs. */
export interface Account {
  join(d: Device): Promise<void>;
  sync(d: Device): Promise<void>;
}

export const superSyncAccount = (config: SuperSyncConfig): Account => ({
  join: async (d) => {
    await d.sync.setupSuperSync(config);
    await d.sync.syncAndWait();
  },
  sync: (d) => d.sync.syncAndWait(),
});

export const folderAccount = (folder: string, password?: string): Account => {
  // Development builds put their files into a folder of their own, `DEV`. Then old and new
  // versions never meet, and everything looks fine.
  if (!process.env.MOVE_BUILD?.includes('prod'))
    throw new Error('Files need the production build: MOVE_BUILD=.tmp/move-prod/browser');
  const sync = async (d: Device): Promise<void> => {
    const said = [...(await tapSync(d)), ...(await tapSync(d))].join();
    if (/error|failed|conflict/i.test(said)) throw new Error(`${d.clientName}: ${said}`);
  };
  return {
    join: async (d) => {
      await new SyncPage(d.page).setupWebdavSync({
        ...WEBDAV_CONFIG_TEMPLATE,
        syncFolderPath: `/${folder}`,
        ...(password
          ? {
              isEncryptionEnabled: true,
              encryptionPassword: password,
              encryptAtSetup: true,
            }
          : {}),
      });
      await sync(d);
    },
    sync,
  };
};

export interface Situation {
  a: Device;
  b: Device;
  c: Device;
  /** What each device showed at the end, with today's sync. */
  has: Record<string, State>;
}

/**
 * Three devices of one account with a released version. A is up to date. B and C were away:
 * both changed something that was never sent, and have not seen what A did last.
 */
export const threeDevices = async (
  browser: Browser,
  url: string,
  version: string,
  run: string,
  file: string,
  account: Account,
  size: [open: number, archived: number] = [40, 60],
): Promise<Situation> => {
  const [a, b, c] = await Promise.all(
    ['A', 'B', 'C'].map((name) => newDevice(browser, url, name, version, run)),
  );
  await importInto(a, makeAccount(...size), file);
  for (let i = 1; i <= 6; i++) await a.workView.addTask(`Shared ${i}`);
  await a.workView.addTask('Archive me');
  await account.join(a);
  for (const d of [b, c]) await account.join(d);
  // Otherwise nothing after this would say anything.
  for (const d of [b, c]) await getTaskElement(d, 'Archive me').first().waitFor();
  at('three devices are in sync');
  await Promise.all([b, c].map(goOffline));
  const doB = async (): Promise<void> => {
    await b.workView.addTask('Never sent by B');
    await rename(b, 'Shared 1', 'Shared 1, renamed by B');
    await markTaskDone(b, 'Shared 2');
    await startTimeTracking(b, 'Shared 5');
    await b.page.waitForTimeout(3000);
    await stopTimeTracking(b, 'Shared 5');
  };
  const doC = async (): Promise<void> => {
    await rename(c, 'Shared 5', 'Shared 5, renamed by C before A');
    await c.workView.addTask('Never sent by C');
    await remove(c, 'Shared 3');
    await rename(c, 'Shared 4', 'Shared 4, renamed by C');
    // "Finish day" puts everything that is done into the archive.
    await markTaskDone(c, 'Archive me');
    await archiveDoneTasks(c);
  };
  await Promise.all([doB(), doC()]);
  await a.workView.addTask('Sent by A');
  await rename(a, 'Shared 5', 'Shared 5, renamed by A');
  await remove(a, 'Shared 6');
  await account.sync(a);
  at('all have changed something');
  const states = await Promise.all([a, b, c].map(exportOf));
  at('exported');
  return { a, b, c, has: { A: states[0], B: states[1], C: states[2] } };
};

/**
 * What A has to show differently at the end: what B and C never sent, the day's repeating
 * task, and the settings that a newer version adds. Everything else is a fault.
 */
export const isExplained = (
  has: Record<string, State>,
  end: State,
): ((line: string) => boolean) => {
  type Task = { id: string; title: string; isDone: boolean };
  const tasksOf = (state: State): Task[] => Object.values(state['task'].entities);
  const idOf = (state: State, text: string): string =>
    tasksOf(state).find(({ title }) => title.includes(text))?.id ?? 'nobody';
  const added = [
    idOf(has['B'], 'Never sent by B'),
    idOf(has['C'], 'Never sent by C'),
    ...tasksOf(end).flatMap(({ id }) => (id.startsWith('rpt_') ? [id] : [])),
  ];
  const deleted = idOf(has['A'], 'Shared 3');
  const isLive = new Set(tasksOf(has['C']).map(({ id }) => id));
  const archived = tasksOf(has['A']).flatMap(({ id }) =>
    isLive.has(id) || id === deleted || id === idOf(has['A'], 'Sent by A') ? [] : [id],
  );
  const allowed: [id: string, what: RegExp][] = [
    ...added.map((id): [string, RegExp] => [id, /: undefined -> /]),
    ...archived.map((id): [string, RegExp] => [
      id,
      /\.(isInArchive: undefined -> true|isDone: false -> true|doneOn: undefined -> \d+|(dueDay|dueWithTime|remindAt|reminderId): .* -> undefined)$/,
    ]),
    [deleted, / -> undefined$/],
    [idOf(has['A'], 'Shared 1'), /renamed by B"$/],
    [idOf(has['A'], 'Shared 4'), /renamed by A later"$/],
    [idOf(has['A'], 'Shared 2'), /\.(isDone: .* -> true|doneOn: undefined -> \d+)$/],
    [
      idOf(has['A'], 'Shared 5'),
      /\.timeSpent(OnDay\.[\d-]+)?: \S+ -> (2[5-9]|[345]\d)\d\d$/,
    ],
  ];
  return (line) => {
    if (line.startsWith('task '))
      return allowed.some(
        ([id, what]) => line.startsWith(`task ${id}.`) && what.test(line),
      );
    const list = /lost \[(.*)\] new \[(.*)\]/.exec(line);
    if (
      list &&
      /^((project|tag) [\w-]+\.(taskIds|backlogTaskIds)|planner|section)/.test(line)
    ) {
      const names = (x: string): string[] =>
        x.split(',').flatMap((y) => (y ? [y.replaceAll('"', '')] : []));
      return (
        names(list[1]).every((id) => id === deleted || archived.includes(id)) &&
        names(list[2]).every((id) => added.includes(id))
      );
    }
    // The work sessions of today: tracked by B, or ended by C.
    if (line.startsWith('workSessions.'))
      return line.includes(new Date().toISOString().slice(0, 10));
    // Settings, and the plugins that come with a newer version of the app.
    return /^globalConfig\..*: undefined -> |^pluginMetadata\..*: undefined -> |^taskRepeatCfg .*\.lastTaskCreation/.test(
      line,
    );
  };
};

/** What everybody did has to be there at the end. One line for each thing that is not. */
export const missingIn = (end: State): string[] => {
  type Task = { title: string; isDone: boolean; timeSpent: number };
  const live = Object.values(end['task'].entities) as Task[];
  const archive = ['archiveYoung', 'archiveOld'].flatMap(
    (part) => Object.values(end[part].task.entities) as Task[],
  );
  const find = (list: Task[], text: string): Task | undefined =>
    list.find(({ title }) => title.includes(text));
  const expected: [what: string, isThere: boolean][] = [
    ['A: a task that was sent', !!find(live, 'Sent by A')],
    ['A: a deleted task is gone', !find([...live, ...archive], 'Shared 6')],
    ['A: the later title', !!find(live, 'Shared 5, renamed by A')],
    ['A: a title after the move', !!find(live, 'Shared 4, renamed by A later')],
    ['B: a new task', !!find(live, 'Never sent by B')],
    ['B: a title', !!find(live, 'Shared 1, renamed by B')],
    ['B: done', !!find([...live, ...archive], 'Shared 2')?.isDone],
    ['B: tracked time', (find(live, 'Shared 5')?.timeSpent ?? 0) >= 2500],
    ['C: a new task', !!find(live, 'Never sent by C')],
    ['C: a deleted task is gone', !find([...live, ...archive], 'Shared 3')],
    [
      'C: archived tasks',
      !!find(archive, 'Archive me') &&
        (!!process.env.MOVE_ACCOUNT || !!find(archive, 'open-4')),
    ],
    ['C: they left the list', !find(live, 'Archive me')],
  ];
  return expected.flatMap(([what, isThere]) => (isThere ? [] : [what]));
};
