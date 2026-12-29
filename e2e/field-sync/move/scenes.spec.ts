import { appendFileSync, mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  closeClient,
  createTestUser,
  getSuperSyncConfig,
  startTimeTracking,
} from '../../utils/supersync-helpers';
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
import { letOldDevicesFade, movedAt, sql, userOf } from './server';
import { createSyncFolder, generateSyncFolderName } from '../../utils/sync-helpers';
import { folderAccount, goOffline, goOnline, superSyncAccount } from './situation';

/** Single scenes around the move, each with one or two devices and a small account. */
const OUT = process.env.MOVE_OUT ?? '.tmp/move-results';

interface Scene {
  a: Device;
  b: Device;
  user: number;
  move: (d: Device) => Promise<void>;
  addDevice: (name: string, version: string) => Promise<Device>;
}
const titlesIn = (state: State): string[] =>
  (Object.values(state['task'].entities) as { title: string }[])
    .map(({ title }) => title.replace(/^.*\d{13}-/, ''))
    .filter((title) => /^Scene/.test(title))
    .sort();
const current = ({ page }: Device): Promise<string | null> =>
  page.evaluate(() => {
    let id: string | null = null;
    (
      window as unknown as {
        __e2eTestHelpers: {
          store: {
            subscribe(fn: (s: { tasks: { currentTaskId: string } }) => void): void;
          };
        };
      }
    ).__e2eTestHelpers.store.subscribe((s) => (id = s.tasks.currentTaskId));
    return id;
  });

const scene = (
  name: string,
  play: (s: Scene, out: Record<string, unknown>) => Promise<void>,
  isFolder = false,
): void =>
  test(name, async ({ browser }, info) => {
    mkdirSync(OUT, { recursive: true });
    const run = `Z-${info.testId.slice(-6)}-${Date.now()}`;
    const out: Record<string, unknown> = { scene: name };
    const app = await serveVersions();
    const devices: Device[] = [];
    try {
      for (const d of ['A', 'B'])
        devices.push(await newDevice(browser, app.url, d, 'v20.4.0', run));
      const [a, b] = devices;
      const config = getSuperSyncConfig(await createTestUser(run));
      const folder = generateSyncFolderName(run);
      if (isFolder) {
        const context = await browser.newContext();
        await createSyncFolder(context.request, folder);
        await context.close();
      }
      const account = isFolder ? folderAccount(folder) : superSyncAccount(config);
      await importInto(a, makeAccount(), info.outputPath('account.json'));
      await a.workView.addTask('Scene 1');
      await account.join(a);
      await account.join(b);
      letOldDevicesFade(userOf(config));
      const move = async (d: Device): Promise<void> => {
        await openWith(d, NEW);
        for (let i = 0; i < 4 && !(await isMoved(d).catch(() => false)); i++)
          await tapSync(d);
        await d.page.locator('.sync-btn').first().waitFor();
      };
      const addDevice = async (name2: string, version: string): Promise<Device> => {
        const d = await newDevice(browser, app.url, name2, version, run);
        devices.push(d);
        await account.join(d);
        return d;
      };
      await play({ a, b, user: userOf(config), move, addDevice }, out);
      at(name);
    } catch (e) {
      out.error = String(e).slice(0, 1500);
      for (const d of devices)
        await d.page
          .screenshot({ path: `${OUT}/Z-${name.slice(0, 20)}-${d.clientName}.png` })
          .catch(() => 0);
    } finally {
      appendFileSync(`${OUT}/scenes.jsonl`, `${JSON.stringify(out)}\n`);
      for (const d of devices) await closeClient(d).catch(() => undefined);
      app.close();
    }
    expect(out.error).toBeUndefined();
  });

scene('the note which engine runs is lost', async ({ a, b, move }, out) => {
  await move(a);
  await move(b);
  await a.workView.addTask('Scene 2, after the move');
  await tapSync(a);
  const before = await exportOf(a);
  await a.page.evaluate(() => localStorage.removeItem('SUP_SYNC_ENGINE'));
  await openWith(a, NEW);
  await a.page.waitForTimeout(3000);
  out['is on the new sync again'] = await isMoved(a);
  await tapSync(a);
  await tapSync(b);
  const after = await exportOf(a);
  out.differ = [...differences(before, after), ...differences(after, await exportOf(b))];
  expect(out['is on the new sync again']).toBe(true);
  expect(out.differ).toEqual([]);
});

scene(
  'the new database is gone, the note is still there',
  async ({ a, b, move }, out) => {
    await move(a);
    await move(b);
    await a.workView.addTask('Scene 2, after the move');
    await tapSync(a);
    const before = await exportOf(a);
    await a.page.goto('about:blank');
    await a.page.goto(`${a.url}/assets/icons/sp.svg`);
    out.deleted = await a.page.evaluate(
      () =>
        new Promise((done) => {
          const request = indexedDB.deleteDatabase('SUP_FIELD_2');
          request.onsuccess = () => done('yes');
          request.onblocked = () => done('blocked');
        }),
    );
    await a.page.goto(a.url);
    // The app notices by itself and starts again.
    await a.page.waitForTimeout(4000);
    await move(a);
    await tapSync(a);
    out.differ = differences(before, await exportOf(a));
    expect(out.differ).toEqual([]);
  },
);

scene('somebody is typing, and then tracks time', async ({ a, move }, out) => {
  // Otherwise it moves with the sync at the start, before there is anything to type.
  await goOffline(a);
  await openWith(a, NEW);
  await a.page.locator('body').press('Shift+A');
  const input = a.page.locator('add-task-bar.global .main-input').first();
  await input.fill('Scene half wri');
  await goOnline(a);
  // The timer syncs once a minute; a click on the button would close the field.
  await a.page.waitForResponse(/\/api\/field-sync\/move/, { timeout: 90_000 });
  await a.page.waitForTimeout(5000);
  out['moved while typing'] = await isMoved(a);
  out['the text'] = await input.inputValue();
  await input.press('Escape');
  await input.press('Escape').catch(() => 0);
  await startTimeTracking(a, 'Scene 1');
  const tracked = await current(a);
  for (let i = 0; i < 4 && !(await isMoved(a).catch(() => false)); i++) await tapSync(a);
  await a.page.locator('.sync-btn').first().waitFor();
  await a.page.waitForTimeout(1500);
  out['tracks on'] = tracked !== null && tracked === (await current(a));
  expect(out).toMatchObject({
    ['moved while typing']: false,
    ['the text']: 'Scene half wri',
    ['tracks on']: true,
  });
});

scene(
  'a backup restored without a network comes along',
  async ({ a, b, user, move }, out) => {
    const backup = await exportOf(b);
    await a.workView.addTask('Scene 2, after the backup');
    await a.sync.syncAndWait();
    await b.sync.syncAndWait();
    await goOffline(b);
    await importInto(b, backup, test.info().outputPath('backup.json'));
    await b.workView.addTask('Scene 3, on top of the backup');
    letOldDevicesFade(user);
    await move(a);
    expect(await isMoved(a)).toBe(true);
    await a.workView.addTask('Scene 4, later than the backup');
    await tapSync(a);
    await goOnline(b);
    await openWith(b, NEW);
    out['B says'] = await tapSync(b);
    await b.page.screenshot({ path: `${OUT}/backup-B.png` });
    const useMine = b.page.locator('mat-dialog-container button');
    out.buttons = await useMine.allInnerTexts();
    await move(b);
    for (const d of [b, a, b]) await tapSync(d);
    out.rows = await Promise.all(
      [a, b].map(({ page }) =>
        page.evaluate(async () => {
          const engine = (
            window as unknown as {
              fieldSync: {
                check(): Promise<string[]>;
                unsentCount: number;
                allRows(): Promise<Map<string, Record<string, unknown>>>;
              };
            }
          ).fieldSync;
          const { unsentCount } = engine;
          const rows = await engine.allRows();
          return {
            unsentCount,
            rows: rows.size,
            one: JSON.stringify(rows.get('task:done-12'))?.slice(0, 300),
            replaced: rows.get('app:replaced'),
            differ: (await engine.check()).slice(0, 4),
          };
        }),
      ),
    );
    const ends = await Promise.all([a, b].map(exportOf));
    out.titles = titlesIn(ends[0]);
    out['open tasks: backup, end'] = [
      backup['task'].ids.length,
      ends[0]['task'].ids.length,
    ];
    out.differ = differences(ends[0], ends[1]);
    const lost = differences(backup, ends[1]);
    out['old work sessions lost'] = lost.filter((x) => /^workS.* -> undefined/.test(x));
    expect(out.differ).toEqual([]);
    expect(out['old work sessions lost']).toEqual([]);
    expect(await isMoved(b)).toBe(true);
  },
);

scene('the server stops the move, and lets it go on', async ({ a, user, move }, out) => {
  // A device with an old version that was there a moment ago.
  sql(
    `INSERT INTO sync_devices (client_id, user_id, app_version, last_seen_at, created_at)
     VALUES ('B_old', ${user}, '20.4.0', ${Date.now()}, 0)`,
  );
  await openWith(a, NEW);
  await tapSync(a);
  await tapSync(a);
  out['moved with an old device'] = movedAt(user) || 'no';
  sql(`DELETE FROM sync_devices WHERE user_id = ${user} AND client_id = 'B_old'`);
  await move(a);
  out['moved without it'] = movedAt(user) ? 'yes' : 'no';
  expect(out).toMatchObject({
    ['moved with an old device']: 'no',
    ['moved without it']: 'yes',
  });
});

// Such an account has to be planted: every one that is known can move.
if (process.env.MOVE_PLANT === 'cannotMove')
  scene('an account that cannot move stays, and says so once', async (s, out) => {
    const { a, b, user } = s;
    await openWith(a, NEW);
    out['A says'] = [...(await tapSync(a)), ...(await tapSync(a))];
    out['A says after the next start'] = [];
    await a.page.evaluate(
      () => (window.open = (url) => ((window.name = `${url}`), null)),
    );
    await a.page.locator('banner button', { hasText: 'Report a problem' }).click();
    out['the report'] = await a.page.evaluate(() => window.name);
    await a.workView.addTask('Scene 2, still with the old sync');
    await openWith(a, NEW);
    out['A says after the next start'] = [...(await tapSync(a)), ...(await tapSync(a))];
    await tapSync(b);
    out.moved = [await isMoved(a), movedAt(user) || 'no'];
    out.titles = titlesIn(await exportOf(b));
    expect(out.moved).toEqual([false, 'no']);
    expect(String(out['A says'])).toContain('stays on the one it has');
    expect(String(out['A says after the next start'])).not.toContain('stays on the one');
    expect(String(out['the report'])).toContain('title=Can');
    expect(out.titles).toHaveLength(2);
  });

scene('a new device signs in to an account that has moved', async (s, out) => {
  const { a, b, move, addDevice } = s;
  await move(a);
  await move(b);
  await a.workView.addTask('Scene 2, after the move');
  await tapSync(a);
  const d = await addDevice('D', NEW);
  for (let i = 0; i < 4 && !(await isMoved(d).catch(() => false)); i++) await tapSync(d);
  await d.page.locator('.sync-btn').first().waitFor();
  await tapSync(d);
  await d.workView.addTask('Scene 3, from the new device');
  for (const x of [d, a, b]) await tapSync(x);
  const ends = await Promise.all([a, b, d].map(exportOf));
  out.moved = await isMoved(d);
  out.titles = titlesIn(ends[0]);
  out.differ = [...differences(ends[0], ends[1]), ...differences(ends[0], ends[2])];
  expect(out).toMatchObject({ moved: true, differ: [] });
  expect(out.titles).toHaveLength(3);
});

scene(
  'a folder goes back, too',
  async ({ a, b }, out) => {
    for (const d of [a, b]) {
      await openWith(d, NEW);
      await tapSync(d);
      await Promise.all([
        d.page.waitForEvent('load', { timeout: 60_000 }),
        d.page.locator('banner button', { hasText: 'new sync' }).last().click(),
      ]);
      await d.page.locator('.sync-btn').first().waitFor();
      await tapSync(d);
    }
    out.moved = await Promise.all([a, b].map(isMoved));
    await a.workView.addTask('Scene 2, with the new sync');
    await tapSync(a);
    await tapSync(b);
    await goOffline(b);
    await b.workView.addTask('Scene 3, never sent');
    const before = await exportOf(a);
    await Promise.all([
      a.page.waitForEvent('load', { timeout: 60_000 }),
      a.page.evaluate(() => {
        const { fieldSyncMove } = window as unknown as {
          fieldSyncMove: () => { wantsBack: boolean };
        };
        fieldSyncMove().wantsBack = true;
        document.querySelector<HTMLElement>('.sync-btn')?.click();
      }),
    ]);
    await a.page.locator('.sync-btn').first().waitFor();
    await tapSync(a);
    out['A lost'] = differences(before, await exportOf(a));
    await a.workView.addTask('Scene 4, back on the old sync');
    await tapSync(a);
    await goOnline(b);
    for (let i = 0; i < 4 && (await isMoved(b).catch(() => true)); i++) await tapSync(b);
    await b.page.locator('.sync-btn').first().waitFor();
    for (const d of [b, a, b, a]) await tapSync(d);
    const ends = await Promise.all([a, b].map(exportOf));
    out.back = (await Promise.all([a, b].map(isMoved))).map((x) => !x);
    out.titles = titlesIn(ends[0]);
    out.differ = differences(ends[0], ends[1]);
    expect(out).toMatchObject({ ['A lost']: [], differ: [], back: [true, true] });
    expect(out.titles).toHaveLength(4);
  },
  true,
);
