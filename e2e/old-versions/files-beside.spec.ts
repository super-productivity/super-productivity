/**
 * Released versions and field sync use the same WebDAV folder: does each side keep its own
 * files, and do the old versions go on syncing with each other?
 *
 *   BENCH_DIR=<folder with fieldSyncBench> OLD_DIR=… OUT=… npx playwright test \
 *     --config e2e/old-versions/playwright.config.ts files-beside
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
  confirmSyncConflictOverwriteIfShown,
  createSyncFolder,
  generateSyncFolderName,
  waitForSyncComplete,
  WEBDAV_CONFIG_TEMPLATE,
} from '../utils/sync-helpers';
import { waitForAppReady } from '../utils/waits';

const AUTH = { Authorization: 'Basic ' + Buffer.from('admin:admin').toString('base64') };
const PASSWORD = 'a-long-test-password';
const NEXT_PASSWORD = 'another-long-password';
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
const read = async (url: string): Promise<string> =>
  (await fetch(url, { headers: AUTH })).text();
const list = async (dir: string): Promise<string[]> => {
  const r = await fetch(dir, { method: 'PROPFIND', headers: { ...AUTH, Depth: '1' } });
  return [...(await r.text()).matchAll(/<D:href>([^<]*)<\/D:href>/gi)]
    .map((m) => decodeURIComponent(m[1]).split('/').pop()!)
    .filter(Boolean)
    .sort();
};
/** While the app syncs by itself, it refuses a second one. */
const syncTrial = async (page: Page): Promise<unknown> => {
  for (let i = 0; ; i++) {
    const said = await page.evaluate(() => (globalThis as any).bench.sync('full'));
    if (said !== 'HANDLED_ERROR' || i === 10) return said;
    await page.waitForTimeout(500);
  }
};

for (const v of ['v19.1.0', 'v20.4.0'])
  for (const mode of ['single', 'split'] as const)
    for (const isEncrypted of [false, true]) {
      const name = `${v}, ${mode}, ${isEncrypted ? 'encrypted' : 'plain'}`;
      test(name, async ({ browser, request }) => {
        const dirOld = `${process.env.OLD_DIR}/${v}`;
        const dirTrial = `${process.env.BENCH_DIR}/fieldSyncBench/browser`;
        const old = await serveReleasedClientAssets({ old: dirOld, new: dirOld }, 0);
        const trial = await serveReleasedClientAssets(
          { old: dirTrial, new: dirTrial },
          0,
        );
        const folder = generateSyncFolderName('beside');
        const dir = `${base}${folder}/`;
        await createSyncFolder(request, folder);
        const out: Record<string, unknown> = { name };
        const contexts: BrowserContext[] = [];
        /** Everything but reading, by side. */
        const writes: Record<string, Set<string>> = { old: new Set(), trial: new Set() };
        const watch = (page: Page, side: string): void => {
          page.on('request', (r) => {
            if (r.url().startsWith(dir) && !/GET|HEAD|PROPFIND|OPTIONS/.test(r.method()))
              writes[side].add(r.url().slice(dir.length));
          });
        };
        try {
          const olds = [];
          for (let i = 0; i < 2; i++) {
            const { context, page } = await open(browser, old.url);
            contexts.push(context);
            watch(page, 'old');
            const sync = new SyncPage(page);
            await sync.setupWebdavSync({
              ...WEBDAV_CONFIG_TEMPLATE,
              syncFolderPath: `/${folder}`,
              isUseSplitSyncFiles: mode === 'split',
              ...(isEncrypted
                ? { encryptAtSetup: true, encryptionPassword: PASSWORD }
                : {}),
            });
            await waitForSyncComplete(page, sync);
            olds.push({ page, sync, work: new WorkViewPage(page) });
          }
          const trials: Page[] = [];
          for (let i = 0; i < 2; i++) {
            const { context, page } = await open(browser, trial.url);
            contexts.push(context);
            watch(page, 'trial');
            await page.waitForFunction(() => !!(globalThis as any).bench);
            await page.evaluate((c) => (globalThis as any).bench.connectFolder(c), {
              baseUrl: base,
              folder: `/${folder}`,
              ...(isEncrypted ? { encryptKey: PASSWORD } : {}),
            });
            await syncTrial(page);
            trials.push(page);
          }
          // In turns: whoever overwrote something would hide what came before.
          const oldSync = async ({ page, sync }: (typeof olds)[0]): Promise<void> => {
            // A message from before, such as one about the password, counts as an answer.
            for (let attempt = 1; ; attempt++) {
              for (const close of await page
                .locator('.mat-mdc-snack-bar-container button')
                .all())
                await close.click({ timeout: 500 }).catch(() => undefined);
              try {
                await sync.triggerSync();
                await waitForSyncComplete(page, sync);
                return;
              } catch (e) {
                out.repeatedOldSyncs = Number(out.repeatedOldSyncs ?? 0) + 1;
                if (attempt === 3) throw e;
              }
            }
          };
          const ROUNDS = 12;
          const nr = (round: number, i: number): string =>
            `${String(round).padStart(2, '0')}${i}`;
          for (let round = 1; round <= ROUNDS; round++)
            for (const i of [0, 1]) {
              await olds[i].work.addTask(`Old ${nr(round, i)}`);
              await oldSync(olds[i]);
              await trials[i].evaluate(
                (t) => (globalThis as any).bench.addTask(t),
                `New ${nr(round, i)}`,
              );
              await syncTrial(trials[i]);
            }
          // One of the trial's devices takes everything of its own out of the folder again.
          for (const o of [...olds, ...olds]) await oldSync(o);
          for (const t of [...trials, ...trials]) await syncTrial(t);
          out.files = await list(dir);
          const shown = async (page: Page): Promise<string[]> =>
            (await page.locator('task').allInnerTexts())
              .flatMap((text) => text.match(/(Old|New) \d{3}/g) ?? [])
              .sort();
          out.old = await Promise.all(olds.map(({ page }) => shown(page)));
          out.trial = await Promise.all(
            trials.map((p) =>
              p.evaluate(() =>
                (globalThis as any).bench
                  .titles()
                  .filter((t: string) => /^(Old|New) \d{3}$/.test(t))
                  .sort(),
              ),
            ),
          );
          // What replaces everything in the old app. The new files must not change by a byte.
          const mine = async (isNew: boolean): Promise<string> => {
            const texts: string[] = [];
            for (const f of await list(dir))
              if (f.startsWith('field-sync') === isNew)
                texts.push(`${f}\n${await read(dir + f)}`);
            return texts.join('\n');
          };
          const newFiles = await mine(true);
          const config = {
            ...WEBDAV_CONFIG_TEMPLATE,
            syncFolderPath: `/${folder}`,
            isUseSplitSyncFiles: mode === 'split',
            ...(isEncrypted
              ? { encryptAtSetup: true, encryptionPassword: PASSWORD }
              : {}),
          };
          const joinWithOwnTask = async (title: string, keep: RegExp): Promise<Page> => {
            const { context, page } = await open(browser, old.url);
            contexts.push(context);
            watch(page, 'old');
            await new WorkViewPage(page).addTask(title);
            const sync = new SyncPage(page);
            await sync.setupWebdavSync(config);
            const conflict = page.locator('mat-dialog-container', {
              hasText: 'Conflicting Data',
            });
            await conflict.waitFor({ state: 'visible', timeout: 30_000 });
            await conflict.locator('button', { hasText: keep }).click();
            await confirmSyncConflictOverwriteIfShown(page, conflict);
            await waitForSyncComplete(page, sync, 30_000, {
              allowResponseOnlyCompletion: true,
            });
            return page;
          };
          const third = await joinWithOwnTask('Old 901', /Keep remote/i);
          // The old list leaves while the new one comes.
          await third.waitForTimeout(3000);
          out.keptRemote = await shown(third);
          const fourth = await joinWithOwnTask('Old 902', /Keep local/i);
          out.keptLocal = await shown(fourth);
          for (const o of olds) {
            await oldSync(o);
            await expect
              .poll(() => shown(o.page), { timeout: 10_000 })
              .toEqual(['Old 902'])
              .catch(() => undefined);
          }
          out.oldAfterKeepLocal = await Promise.all(olds.map(({ page }) => shown(page)));
          // Another password, or the first one.
          const [first, second] = olds;
          if (isEncrypted) {
            await first.sync.syncBtn.click({ button: 'right', noWaitAfter: true });
            await first.page.locator('.e2e-change-password-btn button').click();
            const dialog = first.page.locator('dialog-change-encryption-password');
            const fields = dialog.locator('input');
            await fields.nth(0).fill(NEXT_PASSWORD);
            await fields.nth(1).fill(NEXT_PASSWORD);
            await dialog.locator('button[mat-flat-button]').last().click();
            await dialog.waitFor({ state: 'hidden', timeout: 60_000 });
          } else await first.sync.enableEncryption(NEXT_PASSWORD);
          await first.work.addTask('Old 903');
          await oldSync(first);
          await second.sync.syncBtn.click({ noWaitAfter: true });
          const ask = second.page.locator('mat-dialog-container', {
            has: second.page.locator('input[type="password"]'),
          });
          await ask.waitFor({ state: 'visible', timeout: 30_000 });
          await ask.locator('input[type="password"]').first().fill(NEXT_PASSWORD);
          out.askedFor = (await ask.innerText()).replace(/\s+/g, ' ').slice(0, 160);
          await ask.locator('button[mat-flat-button][color="primary"]').first().click();
          await expect
            .poll(() => shown(second.page), { timeout: 40_000 })
            .toContain('Old 903');
          out.newFilesUnchanged = (await mine(true)) === newFiles;
          for (const t of trials) await syncTrial(t);
          out.trialAfterwards = await Promise.all(
            trials.map((p) =>
              p.evaluate(() => (globalThis as any).bench.titles().length),
            ),
          );

          // And the other way round: field sync takes everything of its own out again.
          const oldFiles = await mine(false);
          await trials[0].evaluate(() => (globalThis as any).bench.cleanUp());
          out.filesAfterCleanUp = await list(dir);
          out.oldFilesUnchanged = (await mine(false)) === oldFiles;
          await first.work.addTask('Old 999');
          for (const o of olds) await oldSync(o);
          out.oldAfterCleanUp = await shown(second.page);
          out.writes = Object.fromEntries(
            Object.entries(writes).map(([side, names]) => [side, [...names].sort()]),
          );
        } catch (e) {
          out.error = String(e).slice(0, 700);
        } finally {
          appendFileSync(`${process.env.OUT}/beside.jsonl`, JSON.stringify(out) + '\n');
          for (const c of contexts) await c.close().catch(() => undefined);
          await old.close();
          await trial.close();
        }
        expect(out.error).toBeUndefined();
        const all = (side: string): string[] =>
          Array.from(
            { length: 24 },
            (_, n) => `${side} ${String((n >> 1) + 1).padStart(2, '0')}${n % 2}`,
          );
        expect(out.old).toEqual([all('Old'), all('Old')]);
        expect(out.trial).toEqual([all('New'), all('New')]);
        expect(out.keptRemote).toEqual(all('Old'));
        expect(out.keptLocal).toEqual(['Old 902']);
        expect(out.oldAfterKeepLocal).toEqual([['Old 902'], ['Old 902']]);
        expect(out.newFilesUnchanged).toBe(true);
        expect(out.oldFilesUnchanged).toBe(true);
        expect(out.trialAfterwards).toEqual([24, 24]);
        expect(out.oldAfterCleanUp).toEqual(['Old 902', 'Old 903', 'Old 999']);
        const { old: byOld, trial: byTrial } = out.writes as Record<string, string[]>;
        expect(byTrial.filter((f) => !f.startsWith('field-sync'))).toEqual([]);
        expect(byOld.filter((f) => f.startsWith('field-sync'))).toEqual([]);
        expect(
          (out.filesAfterCleanUp as string[]).some((f) => /^field-sync/.test(f)),
        ).toBe(false);
      });
    }
