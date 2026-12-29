import { appendFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { closeClient } from '../../utils/supersync-helpers';
import {
  createSyncFolder,
  generateSyncFolderName,
  WEBDAV_CONFIG_TEMPLATE,
} from '../../utils/sync-helpers';
import type { State } from './account';
import { differences, sharedComparison } from './compare';
import {
  at,
  Device,
  exportOf,
  isMoved,
  NEW,
  openWith,
  serveVersions,
  startsAgain,
  tapSync,
} from './devices';
import {
  folderAccount,
  goOnline,
  isExplained,
  missingIn,
  rename,
  threeDevices,
} from './situation';

/**
 * Files over WebDAV: one button on the first device, one tap on each of the others. The
 * third one goes on with its old version for a while, and with the old files.
 */
const OUT = process.env.MOVE_OUT ?? '.tmp/move-results';
const VERSIONS = (process.env.MOVE_VERSIONS ?? 'v20.4.0').split(',');
const PASSWORDS = (process.env.MOVE_PASSWORDS ?? 'none,secret-pw').split(',');

const { baseUrl, username, password } = WEBDAV_CONFIG_TEMPLATE;
const AUTH = { Authorization: `Basic ${btoa(`${username}:${password}`)}` };
const oldFiles = async (folder: string): Promise<string> => {
  const found: string[] = [];
  for (const name of ['sync-data.json', 'sync-data.json.bak', 'sync-ops.json']) {
    const res = await fetch(`${baseUrl}${folder}/${name}`, { headers: AUTH });
    if (res.ok)
      found.push(
        `${name} ${createHash('md5')
          .update(await res.text())
          .digest('hex')}`,
      );
  }
  return found.join(', ');
};
const button = (page: Page, text: string): ReturnType<Page['locator']> =>
  page.locator('banner button', { hasText: text });

for (const version of VERSIONS)
  for (const secret of PASSWORDS)
    test(`WebDAV from ${version}, password ${secret}`, async ({ browser }, info) => {
      test.setTimeout(900_000);
      mkdirSync(OUT, { recursive: true });
      const run = `D-${info.testId.slice(-6)}-${Date.now()}`;
      const out: Record<string, unknown> = { way: 'WebDAV', version, secret };
      const app = await serveVersions();
      const devices: Device[] = [];
      try {
        const folder = generateSyncFolderName(run);
        const context = await browser.newContext();
        await createSyncFolder(context.request, folder);
        await context.close();
        const account = folderAccount(folder, secret === 'none' ? undefined : secret);
        const { a, b, c, has } = await threeDevices(
          browser,
          app.url,
          version,
          run,
          info.outputPath('account.json'),
          account,
        );
        devices.push(a, b, c);

        await openWith(a, NEW);
        out['A says'] = await tapSync(a);
        const updated = await exportOf(a);
        out['the update alone changes'] = differences(has['A'], updated).length;
        has['A'] = updated;
        await tapSync(a);
        const before = await oldFiles(folder);
        await Promise.all([
          a.page.waitForEvent('load', { timeout: 60_000 }),
          button(a.page, 'Move to the new sync').click(),
        ]);
        out['A starts again, s'] = await startsAgain(a);
        await tapSync(a);
        out['A has moved'] = await isMoved(a);
        out['old files changed by the move'] = before !== (await oldFiles(folder));
        at('A has moved');

        await goOnline(b);
        await openWith(b, NEW);
        out['B says'] = await tapSync(b);
        await Promise.all([
          b.page.waitForEvent('load', { timeout: 60_000 }),
          button(b.page, 'Use the new sync').click(),
        ]);
        out['B starts again, s'] = await startsAgain(b);
        await tapSync(b);
        await tapSync(a);
        await rename(a, 'Shared 4', 'Shared 4, renamed by A later');
        await tapSync(a);
        at('B has moved');

        // C goes on with the old version, and with the old files.
        const left = await oldFiles(folder);
        await goOnline(c);
        await openWith(c, version);
        out['C says, still old'] = await tapSync(c);
        // It says "in sync" a moment before it has sent everything.
        for (let i = 0; i < 20 && left === (await oldFiles(folder)); i++)
          await tapSync(c);
        out['old files changed by C'] = left !== (await oldFiles(folder));
        await a.page.evaluate(() =>
          localStorage.removeItem('SUP_FIELD_SYNC_MOVE_ASKED_AT'),
        );
        out['A says, a day later'] = await tapSync(a);
        await openWith(c, NEW);
        out['C says'] = await tapSync(c);
        await Promise.all([
          c.page.waitForEvent('load', { timeout: 60_000 }),
          button(c.page, 'Use the new sync').click(),
        ]);
        out['C starts again, s'] = await startsAgain(c);
        for (const d of [c, a, b, c]) await tapSync(d);
        await a.page.evaluate(() =>
          localStorage.removeItem('SUP_FIELD_SYNC_MOVE_ASKED_AT'),
        );
        await openWith(a, NEW);
        out['A says, when all have moved'] = await tapSync(a);
        out['on the new sync'] = await Promise.all(devices.map(isMoved));
        const end: State[] = await Promise.all(devices.map(exportOf));
        out['A and B differ'] = differences(end[0], end[1]);
        out['A and C differ'] = differences(end[0], end[2]);
        out['shared comparison, A and B'] = sharedComparison(end[0], end[1]);
        out['shared comparison, A and C'] = sharedComparison(end[0], end[2]);
        out['shared comparison, before and after'] = sharedComparison(has['A'], end[0]);
        out.account = process.env.MOVE_ACCOUNT?.replace(/.*\/|\.json/g, '') ?? 'own';
        const changed = differences(has['A'], end[0]);
        const isFine = isExplained(has, end[0]);
        out['changed as it should'] = changed.filter(isFine);
        out['not explained'] = changed.filter((x) => !isFine(x));
        out.missing = devices.flatMap((d, i) =>
          missingIn(end[i]).map((x) => `${d.clientName} lacks ${x}`),
        );
      } catch (e) {
        out.error = String(e).slice(0, 1500);
      } finally {
        for (const d of devices)
          await d.page
            .screenshot({ path: `${OUT}/D-${version}-${secret}-${d.clientName}.png` })
            .catch(() => 0);
        appendFileSync(`${OUT}/webdav.jsonl`, `${JSON.stringify(out)}\n`);
        for (const d of devices) await closeClient(d).catch(() => undefined);
        app.close();
      }
      expect(out.error).toBeUndefined();
      expect(out['not explained']).toEqual([]);
      expect(out.missing).toEqual([]);
      expect(out['A and B differ']).toEqual([]);
      expect(out['A and C differ']).toEqual([]);
      expect(out['shared comparison, A and B']).toEqual([]);
      expect(out['shared comparison, A and C']).toEqual([]);
    });
