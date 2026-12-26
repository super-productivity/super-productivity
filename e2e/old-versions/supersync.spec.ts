/** What unmodified released versions do when SuperSync refuses an account that has switched to a new format. */
import { appendFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  SUPERSYNC_BASE_URL,
  type SimulatedE2EClient,
} from '../utils/supersync-helpers';
import { serveReleasedClientAssets } from '../utils/released-client-assets';
import { waitForAppReady } from '../utils/waits';

const OLD = process.env.OLD_DIR!;
const OUT = process.env.OUT!;
const only = (process.env.ONLY ?? '').split(';').filter(Boolean);

const rows = (page: Page): Promise<{ pending: number; rejected: number }> =>
  page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open('SUP_OPS');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    try {
      const all = await new Promise<any[]>((res, rej) => {
        const r = db.transaction('ops', 'readonly').objectStore('ops').getAll();
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      const mine = all.filter(
        (x) =>
          x.source === 'local' && !x.syncedAt && (x.op.e ?? x.op.entityType) === 'TASK',
      );
      return {
        pending: mine.filter((x) => !x.rejectedAt).length,
        rejected: mine.filter((x) => x.rejectedAt).length,
      };
    } finally {
      db.close();
    }
  });
const signedIn = (page: Page): Promise<boolean> =>
  page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open('sup-sync');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    try {
      const c = await new Promise<any>((res) => {
        const r = db
          .transaction('credentials', 'readonly')
          .objectStore('credentials')
          .get('__sp_cred_SuperSync');
        r.onsuccess = () => res(r.result);
        r.onerror = () => res(undefined);
      });
      return !!c?.accessToken;
    } finally {
      db.close();
    }
  });
const message = async (page: Page): Promise<string> => {
  const found: string[] = [];
  for (const sel of ['.mat-mdc-snack-bar-container', 'mat-dialog-container', 'banner'])
    for (const el of await page.locator(sel).all()) {
      const t = (await el.innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
      if (t && !found.some((f) => f.includes(t) || t.includes(f)))
        found.push(t.slice(0, 260));
    }
  return found.join(' || ');
};
const syncOnce = async (page: Page): Promise<string> => {
  let said = '';
  await page
    .locator('button.sync-btn')
    .first()
    .click({ noWaitAfter: true, timeout: 5000 })
    .catch(() => {});
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(250);
    const now = await message(page);
    if (now && !said.includes(now)) said += (said ? ' >> ' : '') + now;
    if (i > 6 && (await page.locator('.sync-btn mat-icon.spin').count()) === 0) break;
  }
  return said;
};

for (const v of ['v18.14.0', 'v19.0.1', 'v19.1.0', 'v20.4.0'])
  for (const status of [503, 426]) {
    const name = `${v} refused with ${status}`;
    if (only.length && !only.some((o) => name.includes(o))) continue;
    test(name, async ({ browser }, info) => {
      const assets = await serveReleasedClientAssets(
        { old: `${OLD}/${v}`, new: `${OLD}/v20.4.0` },
        0,
      );
      const pick = (page: Page, release: 'old' | 'new'): Promise<void> =>
        page
          .context()
          .addCookies([{ name: 'compat-release', value: release, url: assets.url }]);
      const run = `stop-${Date.now()}-${info.testId.slice(-6)}`;
      const out: Record<string, unknown> = { name };
      const clients: SimulatedE2EClient[] = [];
      try {
        const user = await createTestUser(run);
        const config = getSuperSyncConfig(user);
        const client = await createSimulatedClient(browser, assets.url, 'Old', run, {
          serviceWorkers: 'block',
          seedBeforeBoot: (page) => pick(page, 'old'),
        });
        clients.push(client);
        await client.workView.waitForTaskList();
        await client.sync.setupSuperSync(config);
        await client.workView.addTask('Sent one');
        await client.sync.syncAndWait();
        out.start = await rows(client.page);

        // The account has switched: the server refuses every request of the old protocol.
        const refused: Record<string, number> = {};
        await client.page.route(`${SUPERSYNC_BASE_URL}/api/sync/**`, async (route) => {
          const key = `${route.request().method()} ${new URL(route.request().url()).pathname}`;
          refused[key] = (refused[key] ?? 0) + 1;
          await route.fulfill({
            status,
            contentType: 'application/json',
            body: JSON.stringify({
              error: 'This account uses a newer format',
              errorCode: 'CLIENT_UPDATE_REQUIRED',
            }),
          });
        });
        await client.workView.addTask('Unsent one');
        const said: string[] = [];
        for (let i = 0; i < 4; i++) said.push(await syncOnce(client.page));
        out.said = [...new Set(said)];
        await client.page.screenshot({
          path: `${OUT}/${name.replace(/[ ,]+/g, '-')}.png`,
        });
        out.afterFourTries = await rows(client.page);
        await client.workView.addTask('Unsent two');
        await syncOnce(client.page);
        await client.page.reload();
        await waitForAppReady(client.page);
        await client.page.waitForTimeout(2500);
        out.saidAfterRestart =
          (await message(client.page)) || (await syncOnce(client.page));
        out.afterRestart = await rows(client.page);
        out.signedIn = await signedIn(client.page);
        out.refused = { ...refused };
        if (v !== 'v20.4.0') {
          await pick(client.page, 'new');
          await client.page.reload();
          await waitForAppReady(client.page);
          await client.page.waitForTimeout(2000);
          out.saidAfterUpdate =
            (await message(client.page)) || (await syncOnce(client.page));
          out.afterUpdate = await rows(client.page);
          out.signedInAfterUpdate = await signedIn(client.page);
        }
        // Stands in for "the new version takes the unsent changes over": they still upload.
        await client.page.unroute(`${SUPERSYNC_BASE_URL}/api/sync/**`);
        await client.sync.syncAndWait();
        out.end = await rows(client.page);
        const observer = await createSimulatedClient(browser, assets.url, 'New', run, {
          serviceWorkers: 'block',
          seedBeforeBoot: (page) => pick(page, 'new'),
        });
        clients.push(observer);
        await observer.workView.waitForTaskList();
        await observer.sync.setupSuperSync(config);
        await observer.sync.syncAndWait();
        const seen: string[] = [];
        for (const t of ['Sent one', 'Unsent one', 'Unsent two'])
          if (await observer.page.locator('task', { hasText: t }).count()) seen.push(t);
        out.observerSees = seen;
      } catch (e) {
        out.error = String(e).slice(0, 700);
        await clients[0]?.page
          .screenshot({ path: `${OUT}/ERR-${name.replace(/[ ,]+/g, '-')}.png` })
          .catch(() => {});
      } finally {
        appendFileSync(`${OUT}/results.jsonl`, JSON.stringify(out) + '\n');
        for (const c of clients) await closeClient(c).catch(() => {});
        await assets.close();
      }
      expect(out.error).toBeUndefined();
    });
  }
