/** What unmodified released versions do with a WebDAV folder that another device has switched to a new format. */
import { appendFileSync } from 'node:fs';
import {
  test,
  expect,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { SyncPage } from '../pages/sync.page';
import { WorkViewPage } from '../pages/work-view.page';
import {
  createSyncFolder,
  generateSyncFolderName,
  waitForSyncComplete,
  WEBDAV_CONFIG_TEMPLATE,
} from '../utils/sync-helpers';
import { serveReleasedClientAssets } from '../utils/released-client-assets';
import { waitForAppReady } from '../utils/waits';
import { encrypt } from '../../packages/sync-core/src/encryption';

const OLD = process.env.OLD_DIR!;
const OUT = process.env.OUT!;
const AUTH = { Authorization: 'Basic ' + Buffer.from('admin:admin').toString('base64') };
const only = (process.env.ONLY ?? '').split(';').filter(Boolean);

const open = async (
  browser: Browser,
  url: string,
): Promise<{ context: BrowserContext; page: Page; dialogs: string[] }> => {
  const context = await browser.newContext({
    baseURL: url,
    userAgent: 'PLAYWRIGHT WEBDAV-SYNC-CLIENT',
    serviceWorkers: 'block',
  });
  await context.addCookies([{ name: 'compat-release', value: 'old', url }]);
  const page = await context.newPage();
  await page.addInitScript(() => {
    localStorage.setItem('SUP_ONBOARDING_PRESET_DONE', 'true');
    localStorage.setItem('SUP_ONBOARDING_HINTS_DONE', 'true');
    localStorage.setItem('SUP_IS_SHOW_TOUR', 'true');
    localStorage.setItem('SUP_EXAMPLE_TASKS_CREATED', 'true');
  });
  const dialogs: string[] = [];
  page.on('dialog', async (d) => {
    if (d.type() !== 'beforeunload')
      dialogs.push(`${d.type()}: ${d.message().slice(0, 160)}`);
    if (d.type() === 'confirm') await d.accept();
    else if (d.type() !== 'beforeunload') await d.dismiss();
  });
  await page.goto('/');
  await waitForAppReady(page);
  return { context, page, dialogs };
};

const pending = (page: Page): Promise<number> =>
  page.evaluate(async () => {
    const db = await new Promise<IDBDatabase>((res, rej) => {
      const r = indexedDB.open('SUP_OPS');
      r.onsuccess = () => res(r.result);
      r.onerror = () => rej(r.error);
    });
    try {
      const rows = await new Promise<any[]>((res, rej) => {
        const r = db.transaction('ops', 'readonly').objectStore('ops').getAll();
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
      });
      return rows.filter(
        (x) =>
          x.source === 'local' &&
          !x.syncedAt &&
          !x.rejectedAt &&
          (x.op.e ?? x.op.entityType) === 'TASK',
      ).length;
    } finally {
      db.close();
    }
  });

const list = async (dir: string): Promise<string[]> => {
  const r = await fetch(dir, { method: 'PROPFIND', headers: { ...AUTH, Depth: '1' } });
  const text = await r.text();
  return [...text.matchAll(/<D:href>([^<]*)<\/D:href>/gi)]
    .map((m) => decodeURIComponent(m[1]).split('/').pop()!)
    .filter(Boolean)
    .sort();
};
const read = async (url: string): Promise<string> =>
  (await fetch(url, { headers: AUTH })).text();
const write = async (url: string, body: string): Promise<void> => {
  const r = await fetch(url, { method: 'PUT', headers: AUTH, body });
  expect(r.ok, `${url} ${r.status}`).toBe(true);
};

/** What the app tells the user, and the buttons it offers with it. */
const message = async (page: Page): Promise<string> => {
  const found: string[] = [];
  for (const sel of [
    '.mat-mdc-snack-bar-container',
    'snack-custom',
    'mat-dialog-container',
    '.global-error-alert',
    'banner',
  ])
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
  for (let i = 0; i < 24; i++) {
    await page.waitForTimeout(250);
    const now = await message(page);
    if (now && !said.includes(now)) said += (said ? ' >> ' : '') + now;
    if (i > 8 && (await page.locator('.sync-btn mat-icon.spin').count()) === 0) break;
  }
  return said;
};

type Case = {
  v: string;
  mode: 'single' | 'split';
  enc: boolean;
  sign: 'all' | 'primary only';
};
const cases: Case[] = [];
for (const v of ['v18.14.0', 'v19.0.1', 'v19.1.0', 'v20.4.0'])
  for (const mode of ['single', 'split'] as const)
    for (const enc of [false, true]) cases.push({ v, mode, enc, sign: 'all' });
for (const v of ['v18.14.0', 'v19.0.1', 'v19.1.0', 'v20.4.0'])
  for (const mode of ['single', 'split'] as const)
    cases.push({ v, mode, enc: false, sign: 'primary only' });

for (const c of cases) {
  const name = `${c.v} ${c.mode}${c.enc ? ' encrypted' : ''}, sign on ${c.sign}`;
  if (only.length && !only.some((o) => name.includes(o))) continue;
  test(name, async ({ browser, request }, info) => {
    const assets = await serveReleasedClientAssets(
      { old: `${OLD}/${c.v}`, new: `${OLD}/v20.4.0` },
      0,
    );
    const folder = generateSyncFolderName('stop');
    const dir = `${WEBDAV_CONFIG_TEMPLATE.baseUrl}${folder}/`;
    await createSyncFolder(request, folder);
    const config = {
      ...WEBDAV_CONFIG_TEMPLATE,
      syncFolderPath: `/${folder}`,
      isUseSplitSyncFiles: c.mode === 'split',
      ...(c.enc
        ? { encryptAtSetup: true, encryptionPassword: 'a-long-test-password' }
        : {}),
    };
    const out: Record<string, unknown> = { name };
    const contexts: BrowserContext[] = [];
    try {
      const { context, page, dialogs } = await open(browser, assets.url);
      contexts.push(context);
      const sync = new SyncPage(page);
      const work = new WorkViewPage(page);
      await sync.setupWebdavSync(config);
      await waitForSyncComplete(page, sync);
      for (const t of ['Sent one', 'Sent two']) {
        await work.addTask(t);
        await sync.triggerSync();
        await waitForSyncComplete(page, sync);
      }
      out.filesBefore = await list(dir);
      // offline: a change that never reached the folder
      await context.setOffline(true);
      await work.addTask('Unsent one');
      await expect.poll(() => pending(page)).toBeGreaterThan(0);
      const before = await pending(page);

      // Another device switches the folder: the new file first, then the backups, then the files in use.
      const files = (await list(dir)).filter((f) => f.startsWith('sync-'));
      const text = JSON.stringify({
        version: 4,
        syncVersion: 1_000_000,
        newFormat: 'cells.json',
      });
      const sign =
        c.enc && process.env.SIGN_ENC
          ? `pf_E4__${await encrypt(text, 'a-long-test-password')}`
          : `pf_4__${text}`;
      const cells = `cells ${'x'.repeat(2000)}`;
      await write(`${dir}cells.json`, cells);
      const signed: string[] = [];
      for (const f of [
        ...files.filter((x) => x.endsWith('.bak')),
        ...files.filter((x) => !x.endsWith('.bak')),
      ]) {
        if (c.sign === 'primary only' && f.endsWith('.bak')) continue;
        await write(dir + f, sign);
        signed.push(f);
      }
      out.signed = signed;
      const writes: string[] = [];
      page.on('request', (r) => {
        if (
          r.url().startsWith(dir) &&
          ['PUT', 'DELETE', 'MOVE', 'COPY', 'POST'].includes(r.method())
        )
          writes.push(`${r.method()} ${r.url().slice(dir.length)}`);
      });
      await context.setOffline(false);
      out.said = await syncOnce(page);
      await page.screenshot({ path: `${OUT}/${name.replace(/[ ,]+/g, '-')}.png` });
      await page.waitForTimeout(500);
      await work.addTask('Unsent two');
      out.saidAgain = await syncOnce(page);
      out.pending = `${before} -> ${await pending(page)} after one more change`;
      const last = await pending(page);
      await page.reload();
      await waitForAppReady(page);
      await page.waitForTimeout(4000);
      out.saidAfterRestart = (await message(page)) || (await syncOnce(page));
      out.pendingAfterRestart = await pending(page);
      out.writes = [...writes];
      const intact = async (): Promise<string[]> => {
        const bad: string[] = [];
        for (const f of signed) if ((await read(dir + f)) !== sign) bad.push(f);
        if ((await read(`${dir}cells.json`)) !== cells) bad.push('cells.json');
        return bad;
      };
      out.changedFiles = await intact();
      out.newFiles = (await list(dir)).filter(
        (f) => !files.includes(f) && f !== 'cells.json',
      );
      if (c.v !== 'v20.4.0') {
        writes.length = 0;
        await context.addCookies([
          { name: 'compat-release', value: 'new', url: assets.url },
        ]);
        await page.reload();
        await waitForAppReady(page);
        await page.waitForTimeout(2500);
        const said = (await message(page)) || (await syncOnce(page));
        out.afterUpdate = {
          pending: `${last} -> ${await pending(page)}`,
          said,
          writes: [...writes],
          changed: await intact(),
        };
      }
      out.dialogs = dialogs;
      // A device that joins with this old version.
      const fresh = await open(browser, assets.url);
      contexts.push(fresh.context);
      const w2: string[] = [];
      fresh.page.on('request', (r) => {
        if (
          r.url().startsWith(dir) &&
          ['PUT', 'DELETE', 'MOVE', 'COPY', 'POST'].includes(r.method())
        )
          w2.push(`${r.method()} ${r.url().slice(dir.length)}`);
      });
      await new SyncPage(fresh.page)
        .setupWebdavSync(config)
        .catch((e) => (out.joinSetup = String(e).slice(0, 160)));
      await fresh.page.waitForTimeout(3000);
      out.join = {
        said: (await message(fresh.page)) || (await syncOnce(fresh.page)),
        writes: [...w2],
        changed: await intact(),
        dialogs: fresh.dialogs,
      };
    } catch (e) {
      out.error = String(e).slice(0, 600);
      await contexts[0]
        ?.pages()[0]
        ?.screenshot({ path: `${OUT}/ERR-${name.replace(/[ ,]+/g, '-')}.png` })
        .catch(() => {});
    } finally {
      appendFileSync(`${OUT}/results.jsonl`, JSON.stringify(out) + '\n');
      for (const x of contexts) await x.close().catch(() => {});
      await assets.close();
    }
    expect(out.error).toBeUndefined();
  });
}

/** The switch happens while an old version is in the middle of an upload: it has read the old file and not written it yet. */
for (const v of ['v18.14.0', 'v19.0.1', 'v19.1.0', 'v20.4.0'])
  for (const mode of ['single', 'split'] as const) {
    if (v === 'v18.14.0' && mode === 'split') continue; // its split setting has no effect in this test
    const name = `${v} ${mode}, race`;
    if (only.length && !only.some((o) => name.includes(o))) continue;
    test(name, async ({ browser, request }) => {
      const assets = await serveReleasedClientAssets(
        { old: `${OLD}/${v}`, new: `${OLD}/v20.4.0` },
        0,
      );
      const folder = generateSyncFolderName('race');
      const dir = `${WEBDAV_CONFIG_TEMPLATE.baseUrl}${folder}/`;
      await createSyncFolder(request, folder);
      const out: Record<string, unknown> = { name };
      let context: BrowserContext | undefined;
      try {
        const opened = await open(browser, assets.url);
        context = opened.context;
        const page = opened.page;
        const sync = new SyncPage(page);
        const work = new WorkViewPage(page);
        await sync.setupWebdavSync({
          ...WEBDAV_CONFIG_TEMPLATE,
          syncFolderPath: `/${folder}`,
          isUseSplitSyncFiles: mode === 'split',
        });
        await waitForSyncComplete(page, sync);
        for (const t of ['Sent one', 'Sent two']) {
          await work.addTask(t);
          await sync.triggerSync();
          await waitForSyncComplete(page, sync);
        }
        const log: string[] = [];
        let release!: () => void;
        let arrived!: () => void;
        const gate = new Promise<void>((r) => (release = r));
        const held = new Promise<void>((r) => (arrived = r));
        await context.route(`${dir}**`, async (route) => {
          if (route.request().method() === 'PUT') {
            arrived();
            await gate;
          }
          await route.continue();
        });
        page.on('response', (r) => {
          if (r.url().startsWith(dir) && r.request().method() !== 'OPTIONS')
            log.push(
              `${r.request().method()} ${r.url().slice(dir.length)} ${r.status()}`,
            );
        });
        await work.addTask('In flight');
        await page
          .locator('button.sync-btn')
          .first()
          .click({ noWaitAfter: true })
          .catch(() => {});
        await held;
        const files = (await list(dir)).filter((f) => f.startsWith('sync-'));
        const sign = `pf_4__${JSON.stringify({ version: 4, syncVersion: 1_000_000, newFormat: 'cells.json' })}`;
        for (const f of [
          ...files.filter((x) => x.endsWith('.bak')),
          ...files.filter((x) => !x.endsWith('.bak')),
        ])
          await write(dir + f, sign);
        // the switching device looks once more: every file still carries the sign
        out.signedAll = (
          await Promise.all(files.map(async (f) => (await read(dir + f)) === sign))
        ).every(Boolean);
        release();
        await page.waitForTimeout(3500);
        out.said = await message(page);
        const alive = async (): Promise<string[]> => {
          const a: string[] = [];
          for (const f of await list(dir))
            if (f.startsWith('sync-') && (await read(dir + f)) !== sign) a.push(f);
          return a;
        };
        out.requests = log.splice(0);
        out.aliveAfterUpload = await alive();
        out.pending = await pending(page);
        out.saidNext = await syncOnce(page);
        out.requestsNext = log.splice(0);
        out.aliveAfterNextSync = await alive();
        out.pendingNext = await pending(page);
        if (process.env.SIGN_AGAIN) {
          // A device on the new design looks at the old files on its next sync: what was
          // written there after the switch is still readable, and the sign goes up again.
          const back = await list(dir);
          const texts = await Promise.all(
            back.filter((f) => f.startsWith('sync-')).map((f) => read(dir + f)),
          );
          out.lateChangeReadable = texts.some(
            (t) => !t.startsWith('pf_4__') && t.includes('In flight'),
          );
          const again = back.filter((f) => f.startsWith('sync-'));
          for (const f of [
            ...again.filter((x) => x.endsWith('.bak')),
            ...again.filter((x) => !x.endsWith('.bak')),
          ])
            await write(dir + f, sign);
          await work.addTask('After the second sign');
          log.splice(0);
          out.saidThen = await syncOnce(page);
          out.saidThenAgain = await syncOnce(page);
          await page.reload();
          await waitForAppReady(page);
          out.saidThenAfterRestart = await syncOnce(page);
          out.writesThen = log.splice(0).filter((l) => !/^(GET|PROPFIND|HEAD)/.test(l));
          out.aliveThen = await alive();
          out.pendingThen = await pending(page);
        }
      } catch (e) {
        out.error = String(e).slice(0, 600);
      } finally {
        appendFileSync(`${OUT}/results.jsonl`, JSON.stringify(out) + '\n');
        await context?.close().catch(() => {});
        await assets.close();
      }
      expect(out.error).toBeUndefined();
    });
  }
