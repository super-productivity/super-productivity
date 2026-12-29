import { appendFileSync, mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import legacy from '../../fixtures/legacy-migration-client-a.json';
import type { SuperSyncConfig } from '../../pages/supersync.page';
import { SyncPage } from '../../pages/sync.page';
import { seedLegacyDatabase } from '../../utils/legacy-migration-helpers';
import {
  closeClient,
  createTestUser,
  getSuperSyncConfig,
  startTimeTracking,
  stopTimeTracking,
} from '../../utils/supersync-helpers';
import {
  createSyncFolder,
  generateSyncFolderName,
  WEBDAV_CONFIG_TEMPLATE,
} from '../../utils/sync-helpers';
import { makeAccount, State } from './account';
import { differences } from './compare';
import {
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
import { letOldDevicesFade, movedAt, sql, userOf } from './server';
import { folderAccount, goOffline, rename, superSyncAccount } from './situation';

/**
 * What happens around the move in the weeks and months after its start: the last day, other
 * places to sync, servers that nobody updates, accounts without a password, very old data.
 * Needs tools/field-sync/move/more-servers.sh.
 */
const OUT = process.env.MOVE_OUT ?? '.tmp/move-results';
const LAST_DAY = '1903';
const KNOWS_NOTHING = '1904';

/** From now on this device talks to another server, with the same accounts. */
const talkTo = async ({ page }: Device, port: string): Promise<void> => {
  await page.unrouteAll();
  await page.route(
    (url) => /^190[12]$/.test(url.port),
    (route) =>
      route.continue({
        url: route
          .request()
          .url()
          .replace(/:190[12]\//, `:${port}/`),
      }),
  );
};
const titlesIn = (state: State): string[] =>
  (Object.values(state['task'].entities) as { title: string }[])
    .map(({ title }) => title.replace(/^.*\d{13}-/, ''))
    .filter((title) => /^(Scene|Task A)/.test(title))
    .sort();
const timeOn = (state: State, title: string): number =>
  (Object.values(state['task'].entities) as { title: string; timeSpent: number }[]).find(
    (t) => t.title.includes(title),
  )?.timeSpent ?? -1;
const move = async (d: Device, more = 4): Promise<string[]> => {
  const said: string[] = [];
  await openWith(d, NEW);
  for (let i = 0; i < more && !(await isMoved(d).catch(() => false)); i++)
    said.push(...(await tapSync(d)));
  await d.page.locator('.sync-btn').first().waitFor();
  return [...said, ...(await tapSync(d))];
};

interface Scene {
  a: Device;
  b: Device;
  user: number;
  config: SuperSyncConfig;
  add: (
    name: string,
    version: string,
    before?: Parameters<typeof newDevice>[5],
  ) => Promise<Device>;
}
const scene = (
  name: string,
  play: (s: Scene, out: Record<string, unknown>) => Promise<void>,
): void =>
  test(name, async ({ browser }, info) => {
    test.setTimeout(480_000);
    mkdirSync(OUT, { recursive: true });
    const run = `L-${info.testId.slice(-6)}-${Date.now()}`;
    const out: Record<string, unknown> = { scene: name };
    const app = await serveVersions();
    const devices: Device[] = [];
    const add: Scene['add'] = async (d, version, before) => {
      devices.push(await newDevice(browser, app.url, d, version, run, before));
      return devices[devices.length - 1];
    };
    try {
      const [a, b] = [await add('A', 'v20.4.0'), await add('B', 'v20.4.0')];
      const config = getSuperSyncConfig(await createTestUser(run));
      const account = superSyncAccount(config);
      await importInto(a, makeAccount(), info.outputPath('account.json'));
      await a.workView.addTask('Scene 1');
      await account.join(a);
      await account.join(b);
      await play({ a, b, user: userOf(config), config, add }, out);
    } catch (e) {
      out.error = String(e).slice(0, 1500);
    } finally {
      for (const d of devices)
        await d.page
          .screenshot({ path: `${OUT}/L-${name.slice(0, 24)}-${d.clientName}.png` })
          .catch(() => 0);
      appendFileSync(`${OUT}/later.jsonl`, `${JSON.stringify(out)}\n`);
      for (const d of devices) await closeClient(d).catch(() => undefined);
      app.close();
    }
    expect(out.error).toBeUndefined();
  });

scene('the last day: an old device is still in use', async ({ a, b, user }, out) => {
  await a.workView.addTask('Scene 2, seen by nobody yet');
  await goOffline(b);
  await b.workView.addTask('Scene 3, never sent by the old device');
  await rename(b, 'Scene 1', 'Scene 1, renamed on the old device');
  out['before the last day'] = await move(a, 2);
  out['moved before it'] = movedAt(user) || 'no';
  await talkTo(a, LAST_DAY);
  await move(a);
  out['moved on it'] = movedAt(user) ? 'yes' : 'no';
  await talkTo(b, LAST_DAY);
  await openWith(b, 'v20.4.0');
  out['the old device says'] = await tapSync(b);
  // The person goes on with it for some days.
  await b.workView.addTask('Scene 4, on the old device after the last day');
  await tapSync(b);
  await a.workView.addTask('Scene 5, with the new sync');
  await tapSync(a);
  out['after the update it says'] = await move(b);
  for (const d of [a, b]) await tapSync(d);
  const ends = await Promise.all([a, b].map(exportOf));
  out.titles = titlesIn(ends[0]);
  out.differ = differences(ends[0], ends[1]);
  expect(out).toMatchObject({ ['moved before it']: 'no', ['moved on it']: 'yes' });
  expect(out.titles).toHaveLength(5);
  expect((out.titles as string[])[0]).toContain('renamed on the old device');
  expect(out.differ).toEqual([]);
});

scene('a server that knows nothing of the new sync', async ({ a, b, user }, out) => {
  for (const d of [a, b]) await talkTo(d, KNOWS_NOTHING);
  letOldDevicesFade(user);
  out['A says'] = await move(a, 2);
  await a.workView.addTask('Scene 2, with the new app');
  await tapSync(a);
  await openWith(b, NEW);
  for (const d of [b, a]) await tapSync(d);
  out.moved = [await isMoved(a), await isMoved(b), movedAt(user) || 'no'];
  out.titles = titlesIn(await exportOf(b));
  expect(out.moved).toEqual([false, false, 'no']);
  expect(out.titles).toHaveLength(2);
});

scene('an older server version comes back after the move', async (s, out) => {
  const { a, b, user } = s;
  letOldDevicesFade(user);
  await move(a);
  await move(b);
  for (const d of [a, b]) await talkTo(d, KNOWS_NOTHING);
  await openWith(a, NEW);
  await a.workView.addTask('Scene 2, while the old server runs');
  out['A says'] = await tapSync(a);
  out['A is still on the new sync'] = await isMoved(a);
  for (const d of [a, b]) await d.page.unrouteAll();
  for (const d of [a, b]) await tapSync(d);
  const ends = await Promise.all([a, b].map(exportOf));
  out.titles = titlesIn(ends[1]);
  out.differ = differences(ends[0], ends[1]);
  expect(out).toMatchObject({ ['A is still on the new sync']: true, differ: [] });
  expect(out.titles).toHaveLength(2);
});

scene('a device that has moved changes to a folder, and back', async (s, out) => {
  const { a, b, user, config, add } = s;
  letOldDevicesFade(user);
  await move(a);
  await move(b);
  await a.workView.addTask('Scene 2, never sent to the server');
  const before = await exportOf(a);
  const folder = generateSyncFolderName(`L-${Date.now()}`);
  await createSyncFolder(a.page.context().request, folder);
  await new SyncPage(a.page).setupWebdavSync(
    { ...WEBDAV_CONFIG_TEMPLATE, syncFolderPath: `/${folder}` },
    { isReconfigure: true },
  );
  for (let i = 0; i < 4 && (await isMoved(a).catch(() => true)); i++) await tapSync(a);
  await a.page.locator('.sync-btn').first().waitFor();
  out['A says with the folder'] = [...(await tapSync(a)), ...(await tapSync(a))];
  out['A runs today’s sync'] = !(await isMoved(a));
  out['A lost'] = differences(before, await exportOf(a));
  await a.workView.addTask('Scene 3, with the folder');
  await tapSync(a);
  // A released version in the same folder sees all of it.
  const c = await add('C', 'v20.4.0');
  await folderAccount(folder).join(c);
  out['the released version has'] = titlesIn(await exportOf(c));
  await b.workView.addTask('Scene 4, meanwhile on the server');
  await tapSync(b);

  await a.sync.setupSuperSync({
    ...config,
    enableWebSocket: true,
    waitForInitialSync: false,
  });
  await a.page.waitForTimeout(8000);
  out['back on the server, A is asked'] = await a.page
    .locator('mat-dialog-container')
    .allInnerTexts();
  // Today's question, in one of its two forms. The person keeps what this device has.
  if (await a.page.locator('dialog-sync-import-conflict').isVisible())
    await a.sync.chooseSyncImportUseLocal();
  else if (await a.page.locator('dialog-sync-conflict').isVisible())
    await a.sync.resolveConflictDialog('local');
  for (let i = 0; i < 4 && !(await isMoved(a).catch(() => false)); i++) await tapSync(a);
  for (const d of [a, b, a]) await tapSync(d);
  out['A is on the new sync again'] = await isMoved(a);
  const ends = await Promise.all([a, b].map(exportOf));
  out.titles = titlesIn(ends[0]);
  out.differ = differences(ends[0], ends[1]);
  expect(out).toMatchObject({
    ['A runs today’s sync']: true,
    ['A lost']: [],
    ['A is on the new sync again']: true,
    differ: [],
  });
  expect(out['the released version has']).toHaveLength(3);
  expect(out.titles).toEqual(
    expect.arrayContaining(out['the released version has'] as string[]),
  );
});

scene('a device goes back to the older version, twice', async (s, out) => {
  const { a, b, user } = s;
  letOldDevicesFade(user);
  await move(a);
  await move(b);
  await b.workView.addTask('Scene 2, with the new sync');
  await tapSync(b);
  const inTheOldVersion = async (n: number): Promise<void> => {
    await openWith(a, 'v20.4.0');
    await a.workView.addTask(`Scene ${n}, in the older version`);
    await startTimeTracking(a, 'Scene 1');
    await a.page.waitForTimeout(3000);
    await stopTimeTracking(a, 'Scene 1');
    await a.page.waitForTimeout(1000);
    out[`the older version says, ${n}`] = await tapSync(a);
    out[`its time on Scene 1, ${n}`] = timeOn(await exportOf(a), 'Scene 1');
    await openWith(a, NEW);
    await tapSync(a);
  };
  await inTheOldVersion(3);
  const once = timeOn(await exportOf(a), 'Scene 1');
  await inTheOldVersion(4);
  const twice = timeOn(await exportOf(a), 'Scene 1');
  // Nothing of it is done again at the next starts.
  for (let i = 0; i < 2; i++) await openWith(a, NEW);
  for (const d of [a, b]) await tapSync(d);
  const ends = await Promise.all([a, b].map(exportOf));
  out.titles = titlesIn(ends[1]);
  out.differ = differences(ends[0], ends[1]);
  out['time on Scene 1: once, twice, at the end'] = [
    once,
    twice,
    timeOn(ends[1], 'Scene 1'),
  ];
  expect(out.titles).toHaveLength(4);
  expect(out.differ).toEqual([]);
  expect(once).toBeGreaterThan(0);
  expect(twice).toBeGreaterThan(once);
  expect(timeOn(ends[1], 'Scene 1')).toBe(twice);
});

scene('an account without a password', async ({ a, b, user }, out) => {
  // As such an account is on a device: signed in, and no password. Nothing can be planted
  // on the server, because it takes nothing unencrypted any more.
  sql(`DELETE FROM operations WHERE user_id = ${user}`);
  const forget = (d: Device): Promise<void> =>
    d.page.evaluate(
      () =>
        new Promise<void>((done, fail) => {
          const open = indexedDB.open('sup-sync');
          open.onerror = () => fail(open.error);
          open.onsuccess = () => {
            const tx = open.result.transaction('credentials', 'readwrite');
            const store = tx.objectStore('credentials');
            const cfg = store.get('__sp_cred_SuperSync');
            cfg.onsuccess = () => {
              store.put(
                { ...cfg.result, encryptKey: undefined, isEncryptionEnabled: false },
                '__sp_cred_SuperSync',
              );
            };
            tx.oncomplete = () => (open.result.close(), done());
          };
        }),
    );
  for (const d of [a, b]) {
    await forget(d);
    await openWith(d, 'v20.4.0');
  }
  await a.workView.addTask('Scene 2, without a password');
  out['today, v20.4.0 says'] = await tapSync(a);
  out['it sent'] = sql(`SELECT count(*) FROM operations WHERE user_id = ${user}`);
  for (const d of [a, b]) await talkTo(d, LAST_DAY);
  await openWith(a, NEW);
  out['on the last day, the new version says'] = await tapSync(a);
  out['moved without a password'] = movedAt(user) || 'no';
  await a.page.getByText('Set Password').first().click();
  const dialog = a.page.locator('dialog-enable-encryption');
  for (const i of [0, 1])
    await dialog.locator('input[type="password"]').nth(i).fill('a-new-password');
  await dialog.locator('button[mat-flat-button]').click();
  await dialog.waitFor({ state: 'hidden', timeout: 30_000 });
  out['with a password, A says'] = await move(a);
  out['moved with one'] = movedAt(user) ? 'yes' : 'no';
  await openWith(b, NEW);
  out['B says'] = await tapSync(b);
  const field = b.page.locator('mat-dialog-container input[type="password"]').first();
  if (await field.isVisible()) {
    await field.fill('a-new-password');
    await b.page.locator('mat-dialog-container button[mat-flat-button]').last().click();
    await b.page.waitForTimeout(4000);
  }
  // Setting a password replaces the account, with today's sync: so today's question comes.
  out['B is asked'] = await b.page.locator('mat-dialog-container').allInnerTexts();
  if ((out['B is asked'] as string[]).length) {
    await b.sync.chooseSyncImportUseRemote();
    // It takes the account and starts again, without anybody's help.
    for (let i = 0; i < 30 && !(await isMoved(b).catch(() => false)); i++)
      await b.page.waitForTimeout(1000).catch(() => undefined);
    out['B is through after one answer'] = await isMoved(b);
  }
  out['B says later'] = await move(b);
  for (const d of [a, b]) await tapSync(d);
  out.moved = [await isMoved(a), await isMoved(b)];
  const ends = await Promise.all([a, b].map(exportOf));
  out.titles = titlesIn(ends[1]);
  out.differ = differences(ends[0], ends[1]);
  expect(out).toMatchObject({ ['moved without a password']: 'no', differ: [] });
  expect(out.moved).toEqual([true, true]);
  expect(out.titles).toHaveLength(2);
});

scene('data of version 16 meets the new app', async ({ add }, out) => {
  // The new version is the first one that opens it: today's change of the data runs first.
  const old = await add('Old', NEW, (page) =>
    seedLegacyDatabase(page, legacy.data as unknown as Record<string, unknown>),
  );
  out['after the start'] = titlesIn(await exportOf(old));
  const own = getSuperSyncConfig(await createTestUser(`L-old-${Date.now()}`));
  await old.sync.setupSuperSync(own);
  await old.sync.syncAndWait().catch(() => undefined);
  const before = await exportOf(old);
  out['A says'] = await move(old);
  out.moved = await isMoved(old);
  const after = await exportOf(old);
  out.lost = differences(before, after);
  const next = await add('Next', NEW);
  await next.sync.setupSuperSync(own);
  await move(next);
  out['a second device has'] = titlesIn(await exportOf(next));
  expect(out).toMatchObject({ moved: true, lost: [] });
  expect(out['after the start']).not.toEqual([]);
  expect(out['a second device has']).toEqual(out['after the start']);
});
