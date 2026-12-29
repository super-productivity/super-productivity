/**
 * An account that syncs through a WebDAV folder moves to field sync while released versions
 * still use the folder: does any of them overwrite something, and do they ask for an update?
 *
 *   BENCH_DIR=<folder with fieldSyncBench> OLD_DIR=… OUT=… npx playwright test \
 *     --config e2e/old-versions/playwright.config.ts files-move
 *
 * NO_SIGN=1 leaves the stop signs out: then this has to fail.
 */
import { appendFileSync } from 'node:fs';
import {
  expect,
  test,
  type Browser,
  type BrowserContext,
  type Page,
} from '@playwright/test';
import { SyncPage } from '../pages/sync.page';
import { WorkViewPage } from '../pages/work-view.page';
import { serveReleasedClientAssets } from '../utils/released-client-assets';
import {
  createSyncFolder,
  generateSyncFolderName,
  waitForSyncComplete,
  WEBDAV_CONFIG_TEMPLATE,
} from '../utils/sync-helpers';
import { waitForAppReady } from '../utils/waits';

const AUTH = { Authorization: 'Basic ' + Buffer.from('admin:admin').toString('base64') };
const PASSWORD = 'a-long-test-password';
const base = WEBDAV_CONFIG_TEMPLATE.baseUrl;

const open = async (
  browser: Browser,
  url: string,
): Promise<{ context: BrowserContext; page: Page }> => {
  const context = await browser.newContext({
    baseURL: url,
    userAgent: 'PLAYWRIGHT WEBDAV-SYNC-CLIENT',
    serviceWorkers: 'block',
  });
  await context.addCookies([{ name: 'compat-release', value: 'old', url }]);
  const page = await context.newPage();
  await page.addInitScript(() => {
    for (const key of [
      'SUP_ONBOARDING_PRESET_DONE',
      'SUP_ONBOARDING_HINTS_DONE',
      'SUP_IS_SHOW_TOUR',
      'SUP_EXAMPLE_TASKS_CREATED',
    ])
      localStorage.setItem(key, 'true');
  });
  page.on('dialog', (d) => d.accept().catch(() => undefined));
  await page.goto('/');
  await waitForAppReady(page);
  return { context, page };
};
const list = async (dir: string): Promise<string[]> => {
  const r = await fetch(dir, { method: 'PROPFIND', headers: { ...AUTH, Depth: '1' } });
  return [...(await r.text()).matchAll(/<D:href>([^<]*)<\/D:href>/gi)]
    .map((m) => decodeURIComponent(m[1]).split('/').pop()!)
    .filter(Boolean)
    .sort();
};
const read = async (url: string): Promise<string> =>
  (await fetch(url, { headers: AUTH })).text();

/** While the app syncs by itself, it refuses a second one. */
const syncTrial = async (page: Page): Promise<unknown> => {
  for (let i = 0; ; i++) {
    const said = await page.evaluate(() => (globalThis as any).bench.sync('full'));
    if (said !== 'HANDLED_ERROR' || i === 10) return said;
    await page.waitForTimeout(500);
  }
};

/** What the app says after a click on the sync button. */
const syncAndListen = async (page: Page): Promise<string> => {
  const said = new Set<string>();
  await page
    .locator('button.sync-btn')
    .first()
    .click({ noWaitAfter: true, timeout: 5000 })
    .catch(() => undefined);
  for (let i = 0; i < 20; i++) {
    await page.waitForTimeout(250);
    for (const el of await page
      .locator('.mat-mdc-snack-bar-container, snack-custom, mat-dialog-container, banner')
      .all())
      said.add(
        (await el.innerText({ timeout: 300 }).catch(() => ''))
          .replace(/\s+/g, ' ')
          .trim(),
      );
  }
  return [...said].filter(Boolean).join(' || ').slice(0, 500);
};

for (const v of ['v19.1.0', 'v20.4.0'])
  for (const mode of ['single', 'split'] as const)
    for (const isEncrypted of [false, true])
      for (const isInFlight of [false, true]) {
        const name = `${v}, ${mode}, ${isEncrypted ? 'encrypted' : 'plain'}${isInFlight ? ', upload under way' : ''}`;
        test(name, async ({ browser, request }) => {
          const old = await serveReleasedClientAssets(
            { old: `${process.env.OLD_DIR}/${v}`, new: `${process.env.OLD_DIR}/v20.4.0` },
            0,
          );
          const trialDir = `${process.env.BENCH_DIR}/fieldSyncBench/browser`;
          const trial = await serveReleasedClientAssets(
            { old: trialDir, new: trialDir },
            0,
          );
          const folder = generateSyncFolderName('move');
          const dir = `${base}${folder}/`;
          await createSyncFolder(request, folder);
          const out: Record<string, unknown> = { name };
          const contexts: BrowserContext[] = [];
          const from = Date.now();
          const step = (what: string): void =>
            console.log(`${what} after ${Math.round((Date.now() - from) / 1000)} s`);
          try {
            const a = await open(browser, old.url);
            contexts.push(a.context);
            step('opened');
            const sync = new SyncPage(a.page);
            const work = new WorkViewPage(a.page);
            await sync.setupWebdavSync({
              ...WEBDAV_CONFIG_TEMPLATE,
              syncFolderPath: `/${folder}`,
              isUseSplitSyncFiles: mode === 'split',
              ...(isEncrypted
                ? { encryptAtSetup: true, encryptionPassword: PASSWORD }
                : {}),
            });
            await waitForSyncComplete(a.page, sync);
            step('set up');
            await work.addTask('Sent');
            await sync.triggerSync();
            await waitForSyncComplete(a.page, sync);
            // A second one makes the old version write its backup, too.
            await work.addTask('Sent, too');
            await sync.triggerSync();
            await waitForSyncComplete(a.page, sync);

            step('sent');
            let release = (): void => undefined;
            if (isInFlight) {
              const gate = new Promise<void>((r) => (release = r));
              let arrived!: () => void;
              const held = new Promise<void>((r) => (arrived = r));
              await a.context.route(`${dir}**`, async (route) => {
                if (route.request().method() === 'PUT') {
                  arrived();
                  await gate;
                }
                await route.continue().catch(() => undefined);
              });
              await work.addTask('In flight');
              await a.page
                .locator('button.sync-btn')
                .first()
                .click({ noWaitAfter: true });
              await held;
            } else {
              await a.context.setOffline(true);
              await work.addTask('Unsent');
            }

            step('unsent');
            // The account moves.
            const t = await open(browser, trial.url);
            contexts.push(t.context);
            await t.page.waitForFunction(() => !!(globalThis as any).bench);
            const cfg = {
              baseUrl: base,
              folder: `/${folder}`,
              ...(isEncrypted ? { encryptKey: PASSWORD } : {}),
            };
            const trialSync = (): Promise<unknown> => syncTrial(t.page);
            const trialSays: unknown[] = [];
            await t.page.evaluate((c) => (globalThis as any).bench.connectFolder(c), cfg);
            await t.page.evaluate(() =>
              (globalThis as any).bench.addTask('From field sync'),
            );
            trialSays.push(await trialSync());
            if (!process.env.NO_SIGN)
              out.signed = await t.page.evaluate(() =>
                (globalThis as any).bench.stopOldVersions(),
              );
            step('moved');
            const isSign = async (f: string): Promise<boolean> =>
              /^pf_E?4__/.test(await read(dir + f));
            const unsigned = async (): Promise<string[]> => {
              const bad: string[] = [];
              for (const f of await list(dir))
                if (/^sync-(data|ops|state)\.json/.test(f) && !(await isSign(f)))
                  bad.push(f);
              return bad;
            };
            out.unsignedAfterMove = await unsigned();

            const writes: string[] = [];
            a.page.on('request', (r) => {
              if (
                r.url().startsWith(dir) &&
                !/GET|HEAD|PROPFIND|OPTIONS/.test(r.method())
              )
                writes.push(`${r.method()} ${r.url().slice(dir.length)}`);
            });
            if (isInFlight) {
              release();
              await a.page.waitForTimeout(4000);
              out.unsignedAfterLateUpload = await unsigned();
              // The next sync of a new device looks again.
              trialSays.push(await trialSync());
              out.unsignedAfterNextSync = await unsigned();
              writes.length = 0;
            } else await a.context.setOffline(false);

            step('back');
            out.said = await syncAndListen(a.page);
            await work.addTask('One more');
            await syncAndListen(a.page);
            await a.page.reload();
            await waitForAppReady(a.page);
            out.saidAfterRestart = await syncAndListen(a.page);
            out.writes = [...new Set(writes)];
            const own = await a.page.locator('task').allInnerTexts();
            out.keepsItsTasks = [
              'Sent',
              'One more',
              isInFlight ? 'In flight' : 'Unsent',
            ].every((title) => own.some((text) => text.includes(title)));
            out.unsignedAtTheEnd = await unsigned();

            step('listened');
            // And the new files are as good as before.
            const second = await open(browser, trial.url);
            contexts.push(second.context);
            await second.page.waitForFunction(() => !!(globalThis as any).bench);
            await second.page.evaluate(
              (c) => (globalThis as any).bench.connectFolder(c),
              cfg,
            );
            trialSays.push(await syncTrial(second.page));
            out.newDevice = await second.page.evaluate(() =>
              (globalThis as any).bench.titles(),
            );
            out.trialSays = trialSays;
          } catch (e) {
            out.error = String(e).slice(0, 700);
          } finally {
            appendFileSync(`${process.env.OUT}/move.jsonl`, JSON.stringify(out) + '\n');
            for (const c of contexts) await c.close().catch(() => undefined);
            await old.close();
            await trial.close();
          }
          expect(out.error).toBeUndefined();
          expect(out.writes).toEqual([]);
          expect(out.unsignedAtTheEnd).toEqual([]);
          // v19.1.0 has no other text for this than: all devices need the same version.
          expect(out.said).toMatch(/please update|same version/i);
          expect(out.keepsItsTasks).toBe(true);
          expect(out.newDevice).toContain('From field sync');
          expect(out.trialSays).not.toContain('HANDLED_ERROR');
        });
      }
