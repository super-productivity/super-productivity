import { Browser, expect, test } from '@playwright/test';
import { readFileSync } from 'fs';
import path from 'path';
import { ImportPage } from '../pages/import.page';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  SimulatedE2EClient,
} from '../utils/supersync-helpers';
import { waitForAppReady } from '../utils/waits';

/**
 * A backup goes into the app of the self-test, over the server to a second device, out
 * again and into the released app. All of it with the app's own buttons.
 *
 *   OWN_APP_URL, OLD_APP_URL and SUPERSYNC_E2E_URL say where the two apps and the server are,
 *   ACCOUNTS is the folder that tools/field-sync/own-test/accounts.mjs has filled.
 */
const { OWN_APP_URL = 'http://localhost:4345', OLD_APP_URL = 'http://localhost:4346' } =
  process.env;
const ACCOUNTS = process.env.ACCOUNTS ?? '.tmp/own-test/accounts';

interface Comparison {
  counts: { kind: string; before: number; after: number }[];
  differences: { field: string; how: string; count: number; why?: string }[];
  tracked: [number, number];
}

const put = async (client: SimulatedE2EClient, file: string): Promise<void> => {
  const page = new ImportPage(client.page);
  await page.navigateToImportPage();
  await page.importBackupFile(file);
};
const take = async (client: SimulatedE2EClient, file: string): Promise<void> => {
  await new ImportPage(client.page).navigateToImportPage();
  const download = client.page.waitForEvent('download');
  await client.page.locator('file-imex button:has(mat-icon:text("file_upload"))').click();
  await (await download).saveAs(file);
};
const open = (browser: Browser, url: string, name: string): Promise<SimulatedE2EClient> =>
  createSimulatedClient(browser, url, name, 'own', { serviceWorkers: 'block' });
const compare = async (before: string, after: string): Promise<Comparison> => {
  const { compareBackups } = (await import(
    path.resolve('tools/field-sync/own-test/compare-backup.mjs')
  )) as { compareBackups(a: unknown, b: unknown): Comparison };
  const [a, b] = [before, after].map((file) => JSON.parse(readFileSync(file, 'utf8')));
  return compareBackups(a, b);
};
const report = (title: string, { counts, differences }: Comparison): void => {
  const filled = counts.filter(({ before, after }) => before || after);
  console.log(
    `${title}: ${filled.map((c) => `${c.kind} ${c.before}${c.before === c.after ? '' : `->${c.after}`}`).join(', ')}`,
  );
  for (const d of differences)
    console.log(`   ${d.field}: ${d.how} (${d.count})${d.why ? ` - ${d.why}` : ' !!!'}`);
};

for (const name of (process.env.ACCOUNT ?? 'everything,old,large').split(','))
  test(`the account "${name}" comes back whole`, async ({ browser }) => {
    test.setTimeout(400_000);
    const dir = test.info().outputDir;
    const [first, second, released] = ['a', 'b', 'old'].map((x) =>
      path.join(dir, `${x}.json`),
    );
    const config = getSuperSyncConfig(await createTestUser(`own-${name}-${Date.now()}`));

    const a = await open(browser, OWN_APP_URL, 'A');
    await put(a, path.resolve(ACCOUNTS, `${name}.json`));
    // What the app makes of it by itself: it repairs and completes old shapes.
    await take(a, first);
    await a.sync.setupSuperSync(config);
    await a.sync.syncAndWait();

    const b = await open(browser, OWN_APP_URL, 'B');
    await b.sync.setupSuperSync(config);
    await b.sync.syncAndWait();
    // Also after a restart.
    await b.page.reload();
    await waitForAppReady(b.page);
    await take(b, second);

    const r = await open(browser, OLD_APP_URL, 'R');
    await put(r, second);
    await take(r, released);

    const results = [
      ['put in -> first device', path.resolve(ACCOUNTS, `${name}.json`), first],
      ['first device -> second device', first, second],
      ['second device -> v20.4.0', second, released],
      ['put in -> v20.4.0', path.resolve(ACCOUNTS, `${name}.json`), released],
    ] as const;
    const unexplained: string[] = [];
    for (const [title, x, y] of results) {
      const result = await compare(x, y);
      report(`${name}: ${title}`, result);
      unexplained.push(
        ...result.differences
          .filter((d) => !d.why)
          .map((d) => `${title}: ${d.field} ${d.how}`),
      );
      expect(result.tracked[1]).toBe(result.tracked[0]);
    }
    for (const client of [a, b, r]) await closeClient(client);
    expect(unexplained).toEqual([]);
  });
