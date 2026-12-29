import { appendFileSync, mkdirSync } from 'node:fs';
import { test } from '@playwright/test';
import {
  closeClient,
  createTestUser,
  getSuperSyncConfig,
  startTimeTracking,
  stopTimeTracking,
} from '../../utils/supersync-helpers';
import type { SuperSyncConfig } from '../../pages/supersync.page';
import { SyncPage } from '../../pages/sync.page';
import {
  createSyncFolder,
  generateSyncFolderName,
  WEBDAV_CONFIG_TEMPLATE,
} from '../../utils/sync-helpers';
import { makeAccount, State } from './account';
import { differences } from './compare';
import {
  at,
  Device,
  exportOf,
  importInto,
  isMoved,
  NEW,
  newDevice,
  openWith,
  serveVersions,
  tapSync,
} from './devices';
import { letOldDevicesFade, sql, userOf } from './server';
import {
  Account,
  folderAccount,
  goOffline,
  goOnline,
  rename,
  superSyncAccount,
} from './situation';

/** Ways to lose something around the move. They write down what they see. */
const OUT = process.env.MOVE_OUT ?? '.tmp/move-results';

interface Scene {
  a: Device;
  b: Device;
  user: number;
  config: SuperSyncConfig;
  folder: string;
  more: (name: string, version: string) => Promise<Device>;
  move: (d: Device) => Promise<void>;
}
type Task = { title: string; timeSpent: number };
const tasks = (state: State): Task[] => Object.values(state['task'].entities);
const titles = (state: State): string[] =>
  tasks(state)
    .map(({ title }) => title.replace(/^.*\d{13}-/, ''))
    .filter((title) => /^Scene/.test(title))
    .sort();
const timeOf = (state: State, title: string): number =>
  tasks(state).find((t) => t.title.includes(title))?.timeSpent ?? -1;
const engine = ({ page }: Device): Promise<string> =>
  page
    .evaluate(() => localStorage.getItem('SUP_SYNC_ENGINE') ?? 'today')
    .catch(() => 'reloading');

const scene = (
  name: string,
  play: (s: Scene, out: Record<string, unknown>) => Promise<void>,
  isFolder = false,
): void =>
  test(name, async ({ browser }, info) => {
    mkdirSync(OUT, { recursive: true });
    const run = `Y-${info.testId.slice(-6)}-${Date.now()}`;
    const out: Record<string, unknown> = { scene: name };
    const app = await serveVersions();
    const devices: Device[] = [];
    const more = async (d: string, version: string): Promise<Device> => {
      devices.push(await newDevice(browser, app.url, d, version, run));
      return devices[devices.length - 1];
    };
    try {
      const a = await more('A', 'v20.4.0');
      const b = await more('B', 'v20.4.0');
      const config = getSuperSyncConfig(await createTestUser(run));
      const folder = generateSyncFolderName(run);
      const context = await browser.newContext();
      await createSyncFolder(context.request, folder);
      await context.close();
      const account: Account = isFolder
        ? folderAccount(folder)
        : superSyncAccount(config);
      await importInto(a, makeAccount(20, 20), info.outputPath('account.json'));
      await a.workView.addTask('Scene 1');
      await a.workView.addTask('Scene 2');
      await account.join(a);
      await account.join(b);
      if (!isFolder) letOldDevicesFade(userOf(config));
      const move = async (d: Device): Promise<void> => {
        await openWith(d, NEW);
        for (let i = 0; i < 4 && !(await isMoved(d).catch(() => false)); i++) {
          await tapSync(d);
          const button = d.page.locator('banner button', { hasText: /new sync/i });
          if (isFolder && (await button.count())) {
            await Promise.all([
              d.page.waitForEvent('load', { timeout: 60_000 }),
              button.first().click(),
            ]);
          }
        }
        await d.page.locator('.sync-btn').first().waitFor();
      };
      at('ready');
      await play({ a, b, user: userOf(config), config, folder, more, move }, out);
      at(name);
    } catch (e) {
      out.error = String(e).slice(0, 1500);
    } finally {
      for (const d of devices)
        await d.page
          .screenshot({ path: `${OUT}/Y-${name.slice(0, 20)}-${d.clientName}.png` })
          .catch(() => 0);
      appendFileSync(`${OUT}/scenes.jsonl`, `${JSON.stringify(out)}\n`);
      for (const d of devices) await closeClient(d).catch(() => undefined);
      app.close();
    }
    if (out.error) throw new Error(String(out.error));
  });

scene(
  'an old version sends one change while the account goes back',
  async ({ a, b, user, move }, out) => {
    await goOffline(b);
    await b.workView.addTask('Scene B, waits on the old version');
    await move(a);
    out['A moved'] = await isMoved(a);
    await a.workView.addTask('Scene A, after the move');
    await rename(a, 'Scene 1', 'Scene 1 renamed after the move');
    await tapSync(a);
    const before = await exportOf(a);
    out['A before'] = titles(before);
    sql(`UPDATE user_sync_state SET is_going_back = true WHERE user_id = ${user}`);
    // B never got the update. It syncs by itself, before A asks the next time.
    await goOnline(b);
    out['B says'] = await tapSync(b);
    out.server = sql(
      `SELECT moved_seq, last_seq FROM user_sync_state WHERE user_id = ${user}`,
    );
    await openWith(a, NEW);
    const said: string[] = [];
    for (let i = 0; i < 4 && (await engine(a)) !== 'today'; i++)
      said.push(...(await tapSync(a)));
    out['A says'] = said;
    out['A runs'] = await engine(a);
    for (const d of [a, b, a]) await tapSync(d);
    const after = await exportOf(a);
    out['A after'] = titles(after);
    out['B after'] = titles(await exportOf(b));
    out.lost = differences(before, after);
  },
);

scene(
  'the answer to an upload got lost before the move',
  async ({ a, b, user, move }, out) => {
    // B sends a title and tracked time. They arrive, but B never hears of it.
    await goOffline(b);
    await startTimeTracking(b, 'Scene 2');
    await b.page.waitForTimeout(4000);
    await stopTimeTracking(b, 'Scene 2');
    await rename(b, 'Scene 1', 'Scene 1 by B');
    await goOnline(b);
    let arrived = 0;
    await b.page.route(/\/api\/sync\/ops/, async (route) => {
      if (route.request().method() !== 'POST') return route.continue();
      const answer = await route.fetch();
      if (answer.ok()) arrived++;
      await goOffline(b);
      await route.abort();
    });
    await tapSync(b);
    out.arrived = arrived;
    await b.page.unrouteAll();
    await goOffline(b);
    out['time on B'] = timeOf(await exportOf(b), 'Scene 2');
    // A sees both, and changes the title again. Then the account moves.
    await a.sync.syncAndWait();
    await rename(a, 'Scene 1', 'Scene 1 by B, and later by A');
    await a.sync.syncAndWait();
    const before = await exportOf(a);
    out['A before'] = [titles(before), timeOf(before, 'Scene 2')];
    letOldDevicesFade(user);
    await move(a);
    await goOnline(b);
    await move(b);
    for (const d of [b, a, b]) await tapSync(d);
    const [x, y] = [await exportOf(a), await exportOf(b)];
    out['A after'] = [titles(x), timeOf(x, 'Scene 2'), await isMoved(a)];
    out['B after'] = [titles(y), timeOf(y, 'Scene 2'), await isMoved(b)];
    out.changed = differences(before, x);
  },
);

scene(
  'a device comes back from another provider',
  async ({ a, b, config, folder, move }, out) => {
    const webdav = new SyncPage(b.page);
    await webdav.setupWebdavSync(
      { ...WEBDAV_CONFIG_TEMPLATE, syncFolderPath: `/${folder}` },
      { isReconfigure: true },
    );
    await tapSync(b);
    await b.workView.addTask('Scene B, done with WebDAV');
    await tapSync(b);
    await tapSync(b);
    const before = await exportOf(b);
    out['B before'] = titles(before);
    if (!process.env.ATTACK_CONTROL) await move(a);
    out['A moved'] = await isMoved(a);
    await a.workView.addTask('Scene A, meanwhile');
    await tapSync(a);
    await openWith(b, NEW);
    await b.sync.setupSuperSync({
      ...config,
      enableWebSocket: true,
      waitForInitialSync: false,
    });
    await b.page.waitForTimeout(8000);
    out['B is asked'] = await b.page
      .locator('mat-dialog-container')
      .allInnerTexts()
      .catch(() => []);
    if ((out['B is asked'] as string[]).length) {
      await b.sync
        .resolveConflictDialog('local')
        .catch((e) => (out['B chose its own data'] = String(e).slice(0, 300)));
      await b.page.waitForTimeout(3000);
      out['B says after it kept its own'] = await b.page
        .locator('.mat-mdc-snack-bar-container, mat-dialog-container, banner')
        .allInnerTexts();
      await b.sync.resolveConflictDialog('cancel' as never).catch(() => 0);
      await openWith(b, NEW);
      out['B says after a restart'] = [...(await tapSync(b)), ...(await tapSync(b))];
    }
    {
      for (const d of [b, a, b]) await tapSync(d);
      out['B moved'] = await isMoved(b);
      out['A after'] = titles(await exportOf(a));
      out['B after'] = titles(await exportOf(b));
    }
  },
);

scene(
  'a folder goes back, and then?',
  async ({ a, b, move }, out) => {
    await move(a);
    await move(b);
    await a.workView.addTask('Scene A, new sync');
    for (const d of [a, b]) await tapSync(d);
    out.moved = [await isMoved(a), await isMoved(b)];
    // The first device says so. There is no button yet.
    await a.page.evaluate(() => {
      const { fieldSyncMove } = globalThis as unknown as {
        fieldSyncMove: () => { wantsBack: boolean };
      };
      fieldSyncMove().wantsBack = true;
    });
    await tapSync(a);
    await a.page.waitForTimeout(5000);
    out['A runs'] = await engine(a);
    for (let i = 0; i < 4 && (await engine(b)) !== 'today'; i++) await tapSync(b);
    out['B runs'] = await engine(b);
    await a.workView.addTask('Scene A, back on the old sync');
    await b.workView.addTask('Scene B, back on the old sync');
    const says: Record<string, string[]> = { A: [], B: [] };
    for (const d of [a, b, a, b]) says[d.clientName].push(...(await tapSync(d)));
    // An hour later or after the next start it asks what the folder is like.
    await openWith(a, NEW);
    await openWith(b, NEW);
    await a.workView.addTask('Scene A, the day after');
    for (const d of [a, b, a, b]) says[d.clientName].push(...(await tapSync(d)));
    Object.assign(out, { ['A says']: says.A, ['B says']: says.B });
    out['engines'] = [await engine(a), await engine(b)];
    out['A after'] = titles(await exportOf(a));
    out['B after'] = titles(await exportOf(b));
  },
  true,
);

scene('no network in the middle of the way back', async ({ a, user, move }, out) => {
  await move(a);
  await a.workView.addTask('Scene A, after the move');
  await tapSync(a);
  sql(`UPDATE user_sync_state SET is_going_back = true WHERE user_id = ${user}`);
  // Everything about the new sync worked; the train enters the tunnel at the restart.
  let isTunnel = false;
  await a.page.route(/:1902\/api\//, async (route) => {
    if ((await engine(a)) === 'back') isTunnel = true;
    return isTunnel ? route.abort() : route.continue();
  });
  let loads = 0;
  a.page.on('load', () => loads++);
  await a.page.reload();
  await a.page.waitForTimeout(8000);
  await tapSync(a);
  await a.page.waitForTimeout(10_000);
  const first = loads;
  await a.page.waitForTimeout(20_000);
  out['restarts in 20 s without a network'] = loads - first;
  await a.page.unrouteAll();
  const second = loads;
  await a.page.waitForTimeout(30_000);
  out['restarts in 30 s with the network again'] = loads - second;
  out['A runs'] = await engine(a);
  out['the app is there'] = await a.page
    .locator('.sync-btn')
    .count()
    .catch(() => 0);
});

scene('typing and tracking while the rows go up', async ({ a }, out) => {
  // A large account, or a slow line.
  await a.page.route(/\/api\/field-sync(\?|$)/, async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 25_000));
    await route.continue();
  });
  const sent = a.page.waitForRequest(/\/api\/field-sync(\?|$)/, { timeout: 60_000 });
  await openWith(a, NEW);
  await a.page.locator('button.sync-btn').first().click({ noWaitAfter: true });
  await sent;
  const load = a.page.waitForEvent('load', { timeout: 90_000 });
  await startTimeTracking(a, 'Scene 2');
  await a.page.locator('body').press('Shift+A');
  const input = a.page.locator('add-task-bar.global .main-input').first();
  await input.fill('Scene half written while it moves');
  await a.page.waitForTimeout(12_000);
  const time = (): Promise<number> =>
    a.page.evaluate(() => {
      let ms = -1;
      (
        window as unknown as {
          __e2eTestHelpers: {
            store: { subscribe(fn: (s: { tasks: State }) => void): void };
          };
        }
      ).__e2eTestHelpers.store.subscribe(
        (s) =>
          (ms =
            (Object.values(s.tasks['entities']) as Task[]).find((t) =>
              t.title.includes('Scene 2'),
            )?.timeSpent ?? -1),
      );
      return ms;
    });
  out['time just before'] = await time();
  out['text just before'] = await input.inputValue();
  // The restart waits until nobody is typing any more.
  await input.press('Escape');
  await input.press('Escape').catch(() => 0);
  await load;
  await a.page.locator('.sync-btn').first().waitFor();
  await a.page.waitForTimeout(1000);
  out['moved'] = await isMoved(a);
  out['time after'] = await time();
  out['input after'] = await input.inputValue({ timeout: 2000 }).catch(() => 'closed');
  await a.page.locator('body').press('Shift+A');
  out['input opened again'] = await input
    .inputValue({ timeout: 3000 })
    .catch(() => 'closed');
});

scene('the answer to the way back gets lost', async ({ a, user, move }, out) => {
  await move(a);
  await goOffline(a);
  await startTimeTracking(a, 'Scene 2');
  await a.page.waitForTimeout(4000);
  await stopTimeTracking(a, 'Scene 2');
  out['time before'] = timeOf(await exportOf(a), 'Scene 2');
  sql(`UPDATE user_sync_state SET is_going_back = true WHERE user_id = ${user}`);
  await a.page.unrouteAll();
  // Beside the point here: without this it restarts for ever after the first fault.
  await a.page.addInitScript(() =>
    localStorage.removeItem('SUP_FIELD_SYNC_MOVE_FAILED_AT'),
  );
  let lost = 0;
  await a.page.route(/\/api\/sync\/(snapshot|ops)/, async (route) => {
    if (route.request().method() !== 'POST' || lost) return route.continue();
    const answer = await route.fetch();
    if (answer.ok()) lost++;
    await route.abort();
  });
  await openWith(a, NEW).catch(() => 0);
  for (let i = 0; i < 6 && (await engine(a)) !== 'today'; i++) {
    await tapSync(a).catch(() => 0);
    await a.page.waitForTimeout(3000);
  }
  out['answers lost'] = lost;
  out['A runs'] = await engine(a);
  await tapSync(a);
  out['time after'] = timeOf(await exportOf(a), 'Scene 2');
});
