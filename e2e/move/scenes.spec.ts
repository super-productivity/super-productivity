/**
 * What the move of an account to field sync has to survive. The move isn't built. `moveTo` is
 * the only place that knows how a device moves:
 *
 *   WAY=backup  a backup out of the old version and into field sync, all there is today
 *   WAY=update  the same address hands out the new version, which finds the old data. This is
 *               how it will be; the scenes only wait for it (until then they are red)
 *
 * Each scene says what must be there afterwards, on every device.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { expect, test, type Browser } from '@playwright/test';
import { serveReleasedClientAssets } from '../utils/released-client-assets';
import { SUPERSYNC_BASE_URL } from '../utils/supersync-helpers';
import { waitForAppReady } from '../utils/waits';
import {
  makeAccount,
  open,
  putIn,
  signIn,
  signInToFieldSync,
  syncNow,
  takeOut,
  type Device,
} from './devices';

const {
  OLD_DIR = '',
  OUT = '',
  FIELD_URL = '',
  FIELD_DIR = '',
  WAY = 'backup',
} = process.env;
const VERSION = process.env.VERSION ?? 'v20.4.0';
const FIVE_WEEKS = 3_024_000_000;

interface World {
  a: Device;
  b: Device;
  config: { baseUrl: string; accessToken: string };
  start: (url: string) => Promise<Device>;
  oldUrl: string;
  dir: string;
}

const titles = async ({ page }: Device): Promise<string[]> => {
  await page.goto('/#/project/INBOX_PROJECT/tasks');
  await waitForAppReady(page);
  await page.waitForTimeout(800);
  return (await page.locator('task .task-title, task task-title').allInnerTexts())
    .map((t) => t.trim())
    .filter((t, i, all) => t && all.indexOf(t) === i)
    .sort();
};

/** One device moves. Returns the device as it is afterwards. */
const moveTo = async (
  w: World,
  d: Device,
  isFirst: boolean,
  name: string,
): Promise<Device> => {
  if (WAY === 'update') {
    await d.context.addCookies([{ name: 'compat-release', value: 'new', url: w.oldUrl }]);
    await d.page.reload();
    await waitForAppReady(d.page);
    await syncNow(d.page);
    return d;
  }
  const file = path.join(w.dir, `${name}-${Date.now()}.json`);
  mark(`${name}: takes a backup`);
  await takeOut(d, file);
  const next = await w.start(FIELD_URL);
  await putIn(next, file);
  mark(`${name}: signs in`);
  // The first one fills the account. Whoever comes later finds it in use, is asked, and a
  // careful person takes what is in the account.
  let wasAsked = false;
  const answer = next.page
    .locator('dialog-sync-conflict button')
    .first()
    .waitFor({ timeout: 20_000 })
    .then(async () => {
      wasAsked = true;
      next.said.push('was asked which data to keep');
      const dialog = next.page.locator('dialog-sync-conflict');
      await dialog
        .locator('mat-radio-button')
        .filter({ hasText: /^\s*Use my account/i })
        .click({ timeout: 10_000 });
      await dialog
        .locator('button')
        .filter({ hasText: /continue|remove/i })
        .click({ timeout: 10_000 });
    })
    .catch(() => undefined);
  // The app syncs by itself as soon as it is signed in, and that one asks. A second sync
  // meanwhile says that it didn't go through. The one after the answer has to.
  await signInToFieldSync(next, w.config, isFirst).catch(async (e: Error) => {
    mark(`${name}: ${e.message.slice(0, 80)}`);
    await answer;
    mark(`${name}: was asked: ${wasAsked}`);
    if (!wasAsked) throw e;
    await next.page.waitForTimeout(4000);
    await syncNow(next.page);
  });
  await next.page.waitForTimeout(500);
  mark(`${name}: moved`);
  return next;
};

const mark = (text: string): void => {
  if (process.env.SHOW) console.log('STEP', new Date().toISOString().slice(14, 19), text);
};

const scene = (
  name: string,
  play: (w: World) => Promise<{ expected: string[]; devices: Device[] }>,
): void => {
  test(name, async ({ browser, request }) => {
    test.setTimeout(Number(process.env.LIMIT ?? 300_000));
    const dir = path.join(OUT, `scene-${name.slice(0, 20).replace(/\W+/g, '-')}`);
    mkdirSync(dir, { recursive: true });
    const assets = await serveReleasedClientAssets(
      { old: path.join(OLD_DIR, VERSION), new: FIELD_DIR || path.join(OLD_DIR, VERSION) },
      0,
    );
    const all: Device[] = [];
    const start = async (url: string): Promise<Device> => {
      const d = await open(browser as Browser, url);
      all.push(d);
      return d;
    };
    const row: Record<string, unknown> = { scene: name, way: WAY, version: VERSION };
    try {
      const account = await makeAccount(
        `scene-${Date.now()}`,
        'SuperSync',
        true,
        request,
      );
      const a = await start(assets.url);
      const syncA = await signIn(a, 'SuperSync', account);
      for (const t of ['Groceries', 'Taxes']) await a.workView.addTask(t);
      await syncA.sync();
      const b = await start(assets.url);
      const syncB = await signIn(b, 'SuperSync', account);
      await syncB.sync();
      const { expected, devices } = await play({
        a,
        b,
        start,
        dir,
        oldUrl: assets.url,
        config: {
          baseUrl: SUPERSYNC_BASE_URL,
          accessToken: account.superSync!.accessToken,
        },
      });
      const wrong: string[] = [];
      for (const [i, d] of devices.entries()) {
        const seen = await titles(d);
        for (const t of expected)
          if (!seen.includes(t)) wrong.push(`device ${i + 1} lacks "${t}"`);
        for (const t of seen)
          if (!expected.includes(t)) wrong.push(`device ${i + 1} shows "${t}" too`);
      }
      row.wrong = wrong;
      row.said = all.flatMap((d) => d.said);
    } catch (e) {
      row.error = String((e as Error).message).slice(0, 500);
      await all
        .at(-1)
        ?.page.screenshot({ path: path.join(dir, 'error.png') })
        .catch(() => undefined);
    } finally {
      appendFileSync(path.join(OUT, 'scenes.jsonl'), `${JSON.stringify(row)}\n`);
      for (const d of all) await d.context.close().catch(() => undefined);
      await assets.close();
    }
    expect(row.error).toBeUndefined();
    expect(row.wrong).toEqual([]);
  });
};
/** No network for the sync server; the app itself still loads. */
const cutOff = (d: Device): Promise<unknown> =>
  d.context.route(`${SUPERSYNC_BASE_URL}/**`, (route) => route.abort());
const reconnect = (d: Device): Promise<void> =>
  d.context.unroute(`${SUPERSYNC_BASE_URL}/**`);

scene('1 a device that never sent its changes moves after the others', async (w) => {
  await cutOff(w.b);
  await w.b.workView.addTask('Only on the phone');
  await w.b.page.waitForTimeout(1200);
  const a = await moveTo(w, w.a, true, 'a');
  await reconnect(w.b);
  const b = await moveTo(w, w.b, false, 'b');
  await syncNow(b.page);
  await syncNow(a.page);
  return { expected: ['Groceries', 'Taxes', 'Only on the phone'], devices: [a, b] };
});

scene('2 a device comes back after five weeks', async (w) => {
  await cutOff(w.b);
  await w.b.workView.addTask('Before the holiday');
  await w.b.page.waitForTimeout(1200);
  const a = await moveTo(w, w.a, true, 'a');
  await a.workView.addTask('Meanwhile');
  await syncNow(a.page);
  await w.b.page.clock.install({ time: Date.now() + FIVE_WEEKS }).catch(() => undefined);
  await reconnect(w.b);
  const b = await moveTo(w, w.b, false, 'b');
  await syncNow(b.page);
  await syncNow(a.page);
  return {
    expected: ['Groceries', 'Taxes', 'Meanwhile', 'Before the holiday'],
    devices: [a, b],
  };
});

scene('3 a device stays with the old version and goes on syncing', async (w) => {
  const a = await moveTo(w, w.a, true, 'a');
  await a.workView.addTask('From the new version');
  await syncNow(a.page);
  await w.b.workView.addTask('From the old version');
  // It may be refused, or its changes taken over. It must not overwrite, and not forget.
  await syncNow(w.b.page).catch(() => undefined);
  const b = await moveTo(w, w.b, false, 'b');
  await syncNow(b.page);
  await syncNow(a.page);
  return {
    expected: ['Groceries', 'Taxes', 'From the new version', 'From the old version'],
    devices: [a, b],
  };
});

scene('4 the move breaks off in the middle', async (w) => {
  let requests = 0;
  // From the second request on nothing gets through, and the window is closed.
  const next = async (d: Device): Promise<void> =>
    void (await d.context.route(`${SUPERSYNC_BASE_URL}/**`, (route) =>
      route.request().method() === 'POST' && ++requests > 1
        ? route.abort()
        : route.continue(),
    ));
  const broken: World = {
    ...w,
    start: async (url) => {
      const d = await w.start(url);
      await next(d);
      return d;
    },
  };
  if (WAY === 'update') await next(w.a);
  const half = await moveTo(broken, w.a, true, 'a').catch(() => undefined);
  await half?.page.close().catch(() => undefined);
  if (WAY === 'update') await reconnect(w.a);
  // Again, as a person would.
  const a = await moveTo(w, w.a, true, 'a');
  const b = await moveTo(w, w.b, false, 'b');
  await syncNow(b.page);
  return { expected: ['Groceries', 'Taxes'], devices: [a, b] };
});

scene('5 two devices move at the same moment', async (w) => {
  await w.a.workView.addTask('Last one on the computer');
  await w.b.workView.addTask('Last one on the phone');
  const [a, b] = await Promise.all([
    moveTo(w, w.a, true, 'a'),
    // Neither knows of the other, so both set the password.
    moveTo(w, w.b, true, 'b'),
  ]);
  for (const d of [a, b, a, b]) await syncNow(d.page);
  return {
    expected: ['Groceries', 'Taxes', 'Last one on the computer', 'Last one on the phone'],
    devices: [a, b],
  };
});

scene('6 the way back', async (w) => {
  const a = await moveTo(w, w.a, true, 'a');
  await a.workView.addTask('Written with field sync');
  await syncNow(a.page);
  const file = path.join(w.dir, 'back.json');
  await takeOut(a, file);
  const old = await w.start(w.oldUrl);
  await putIn(old, file);
  return { expected: ['Groceries', 'Taxes', 'Written with field sync'], devices: [old] };
});
