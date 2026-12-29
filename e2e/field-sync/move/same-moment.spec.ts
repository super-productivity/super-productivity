import { appendFileSync, mkdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import {
  closeClient,
  createTestUser,
  getSuperSyncConfig,
} from '../../utils/supersync-helpers';
import { createSyncFolder, generateSyncFolderName } from '../../utils/sync-helpers';
import { makeAccount } from './account';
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
import { folderAccount, goOffline, isServer, superSyncAccount } from './situation';

/**
 * Two devices start the move at the same moment: both find an account that has not moved,
 * and both have sent something just before. Then they wait for each other.
 */
const OUT = process.env.MOVE_OUT ?? '.tmp/move-results';
const TIMES = Number(process.env.MOVE_TIMES ?? 3);
/** Both devices have restored a backup before: `sent` some time ago, or `unsent`. */
const RESTORED = process.env.MOVE_RESTORED;

for (const way of (process.env.MOVE_WAYS ?? 'SuperSync,WebDAV').split(','))
  for (let n = 1; n <= TIMES; n++)
    test(`two devices at the same moment, ${way} ${n}`, async ({ browser }, info) => {
      test.setTimeout(400_000);
      mkdirSync(OUT, { recursive: true });
      const run = `M-${info.testId.slice(-6)}-${Date.now()}`;
      const out: Record<string, unknown> = {
        way,
        n,
        isCalm: way === 'WebDAV' && !(n % 2),
      };
      const app = await serveVersions();
      const devices: Device[] = [];
      try {
        for (const name of ['A', 'B'])
          devices.push(await newDevice(browser, app.url, name, 'v20.4.0', run));
        const [a, b] = devices;
        const folder = generateSyncFolderName(run);
        const config = getSuperSyncConfig(await createTestUser(run));
        if (way === 'WebDAV') {
          const context = await browser.newContext();
          await createSyncFolder(context.request, folder);
          await context.close();
        }
        const account =
          way === 'WebDAV' ? folderAccount(folder) : superSyncAccount(config);
        await importInto(a, makeAccount(), info.outputPath('account.json'));
        await a.workView.addTask('Shared 1');
        await account.join(a);
        await account.join(b);
        if (RESTORED) {
          const backup = await exportOf(a);
          // The page of the settings is still leaving.
          await a.page.waitForTimeout(1500);
          for (const d of devices) {
            if (RESTORED === 'unsent') await goOffline(d);
            await importInto(d, backup, info.outputPath(`${d.clientName}.json`));
            if (RESTORED === 'unsent') continue;
            // Today's sync asks what counts: the backup that was just restored.
            for (const x of [d, a, b]) {
              await tapSync(x);
              if (!(await x.page.locator('dialog-sync-import-conflict').count()))
                continue;
              if (x === d) await x.sync.chooseSyncImportUseLocal();
              else await x.sync.chooseSyncImportUseRemote();
              await tapSync(x);
            }
          }
          out.restored = RESTORED;
        }
        letOldDevicesFade(userOf(config));

        // Every second time over WebDAV, they are in sync before. Otherwise today's sync
        // already gets into trouble with two uploads at the same moment.
        const isCalm = way === 'WebDAV' && n % 2 === 0;
        // Both wait with the first write of the move until the other one is there, too.
        let waiting = 0;
        let go: () => void = () => undefined;
        const both = new Promise<void>((done) => (go = done));
        const isFirstWrite = (url: string, method: string): boolean =>
          way === 'WebDAV'
            ? method === 'PUT' && /field-sync-base/.test(url)
            : method === 'POST' && /api\/field-sync/.test(url);
        for (const { page } of devices) {
          let isHeld = false;
          await page.route(/field-sync/, async (route) => {
            const request = route.request();
            if (!isHeld && isFirstWrite(request.url(), request.method())) {
              isHeld = true;
              if (++waiting === 2) go();
              await Promise.race([both, page.waitForTimeout(15_000)]).catch(() => 0);
            }
            await route.continue();
          });
        }
        await Promise.all(devices.map((d) => openWith(d, NEW)));
        await Promise.all(
          [a, b].map((d) => d.workView.addTask(`Before from ${d.clientName}`)),
        );
        // Not a word about them until here: the network comes back for both at once.
        if (RESTORED === 'unsent')
          await Promise.all(devices.map(({ page }) => page.unroute(isServer)));
        if (isCalm) for (const d of [a, b, a, b]) await tapSync(d);
        else await Promise.all(devices.map((d) => tapSync(d)));
        if (way === 'WebDAV')
          await Promise.all(
            devices.map(({ page }) =>
              page
                .locator('banner button', { hasText: /new sync/ })
                .click()
                .catch(() => 0),
            ),
          );
        let asked = 0;
        const questions: string[] = [];
        for (let i = 0; i < 6; i++) {
          const said = await Promise.all(devices.map((d) => tapSync(d)));
          at(`${way} ${n}, round ${i}: ${JSON.stringify(said).slice(0, 300)}`);
          if ((await Promise.all(devices.map(isMoved))).every(Boolean)) break;
          for (const { page } of devices) {
            // Today's sync asks this when two devices write its file at the same moment.
            const cancel = page.locator('mat-dialog-container button', {
              hasText: 'Cancel',
            });
            if (await cancel.count()) {
              asked++;
              questions.push(
                (page === a.page ? 'A: ' : 'B: ') +
                  (await page.locator('mat-dialog-container').innerText()).slice(0, 200),
              );
              // Two backups that nobody has seen: a person has to say which one counts.
              const isImport = await page.locator('dialog-sync-import-conflict').count();
              if (RESTORED && isImport)
                await (page === a.page
                  ? a.sync.chooseSyncImportUseLocal()
                  : b.sync.chooseSyncImportUseRemote());
              else await cancel.first().click();
            }
            await page
              .locator('banner button', { hasText: 'Use the new sync' })
              .click({ timeout: 500 })
              .catch(() => 0);
          }
        }
        out['both waited'] = waiting;
        out['questions of the old sync'] = asked;
        if (RESTORED) out.questions = questions;
        await Promise.all(
          [a, b].map((d) => d.workView.addTask(`After from ${d.clientName}`)),
        );
        for (const d of [a, b, a, b, a]) await tapSync(d);
        out.moved = await Promise.all(devices.map(isMoved));
        const ends = await Promise.all(devices.map(exportOf));
        out['A and B differ'] = differences(ends[0], ends[1]);
        out.titles = (Object.values(ends[0]['task'].entities) as { title: string }[])
          .map(({ title }) => title.replace(/^.*\d{13}-/, ''))
          .filter((title) => /^(Before|After|Shared)/.test(title))
          .sort();
        if (way !== 'WebDAV')
          out['old log ended at'] = sql(
            `SELECT moved_seq, last_seq FROM user_sync_state WHERE user_id = ${userOf(config)}`,
          );
        at(`${way} ${n} is done`);
      } catch (e) {
        out.error = String(e).slice(0, 1500);
        for (const d of devices)
          await d.page
            .screenshot({ path: `${OUT}/M-${way}-${n}-${d.clientName}.png` })
            .catch(() => 0);
      } finally {
        appendFileSync(`${OUT}/same-moment.jsonl`, `${JSON.stringify(out)}\n`);
        for (const d of devices) await closeClient(d).catch(() => undefined);
        app.close();
      }
      expect(out).toMatchObject({
        moved: [true, true],
        titles: [
          'After from A',
          'After from B',
          'Before from A',
          // Given up by an answer: B took the account's data.
          ...(RESTORED === 'unsent' ? [] : ['Before from B']),
          'Shared 1',
        ],
      });
      expect(out['A and B differ']).toEqual([]);
      if (RESTORED === 'unsent') expect(out.questions).not.toEqual([]);
      if (RESTORED === 'sent') expect(out.questions).toEqual([]);
      expect(out.error).toBeUndefined();
    });
