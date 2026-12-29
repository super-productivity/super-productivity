import type { Browser } from '@playwright/test';
import { TaskPage } from '../../pages/task.page';
import {
  createTestUser,
  deleteTask,
  getSuperSyncConfig,
  getTaskElement,
  markTaskDone,
  SUPERSYNC_BASE_URL,
} from '../../utils/supersync-helpers';
import type { SuperSyncConfig } from '../../pages/supersync.page';
import { makeAccount, State } from './account';
import { at, Device, exportOf, importInto, newDevice } from './devices';

export const API = `${SUPERSYNC_BASE_URL}/api/**`;

export const goOffline = ({ page }: Device): Promise<void> =>
  page.route(API, (route) => route.abort());
export const goOnline = ({ page }: Device): Promise<void> => page.unroute(API);

export const rename = async (d: Device, title: string, next: string): Promise<void> =>
  new TaskPage(d.page).editTaskTitle(getTaskElement(d, title).first(), next);

export interface Situation {
  config: SuperSyncConfig;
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
  size: [open: number, archived: number] = [40, 60],
): Promise<Situation> => {
  const config = getSuperSyncConfig(await createTestUser(run));
  const [a, b, c] = await Promise.all(
    ['A', 'B', 'C'].map((name) => newDevice(browser, url, name, version, run)),
  );
  await importInto(a, makeAccount(...size), file);
  for (let i = 1; i <= 6; i++) await a.workView.addTask(`Shared ${i}`);
  await a.sync.setupSuperSync(config);
  await a.sync.syncAndWait();
  await Promise.all(
    [b, c].map(async (d) => {
      await d.sync.setupSuperSync(config);
      await d.sync.syncAndWait();
    }),
  );
  at('three devices are in sync');
  await Promise.all([b, c].map(goOffline));
  const doA = async (): Promise<void> => {
    await a.workView.addTask('Sent by A');
    await rename(a, 'Shared 5', 'Shared 5, renamed by A');
    await deleteTask(a, 'Shared 6');
    await a.sync.syncAndWait();
  };
  const doB = async (): Promise<void> => {
    await b.workView.addTask('Never sent by B');
    await rename(b, 'Shared 1', 'Shared 1, renamed by B');
    await markTaskDone(b, 'Shared 2');
  };
  const doC = async (): Promise<void> => {
    await c.workView.addTask('Never sent by C');
    await deleteTask(c, 'Shared 3');
    await rename(c, 'Shared 4', 'Shared 4, renamed by C');
  };
  await Promise.all([doA(), doB(), doC()]);
  at('all have changed something');
  const states = await Promise.all([a, b, c].map(exportOf));
  at('exported');
  return { config, a, b, c, has: { A: states[0], B: states[1], C: states[2] } };
};
