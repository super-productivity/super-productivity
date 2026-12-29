import { expect, test } from '@playwright/test';
import { ImportPage } from '../pages/import.page';
import { SuperSyncPage } from '../pages/supersync.page';
import { WorkViewPage } from '../pages/work-view.page';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  type SimulatedE2EClient,
} from '../utils/supersync-helpers';
import { waitForAppReady } from '../utils/waits';

/**
 * A device restores a backup without having heard the news of its account. Two of today's tests
 * expect something else here (supersync-import-clean-slate 67, supersync-account-switch-return
 * 232), so this says what a person ends up with.
 */
const BACKUP = [
  'E2E Import Test - Active Task With Subtask',
  'E2E Import Test - Simple Active Task',
  'E2E Import Test - Subtask of Active Task',
];
const titles = (c: SimulatedE2EClient, id: string): Promise<string[]> =>
  c.page.evaluate((suffix) => {
    const { store } = (
      window as unknown as {
        __e2eTestHelpers: {
          store: { subscribe(f: (s: unknown) => void): { unsubscribe(): void } };
        };
      }
    ).__e2eTestHelpers;
    let all: string[] = [];
    store
      .subscribe((s) => {
        const { tasks } = s as { tasks: { entities: Record<string, { title: string }> } };
        all = Object.values(tasks.entities).map((t) => t.title);
      })
      .unsubscribe();
    // The page object puts the device and the test before each title.
    return all.map((t) => t.split(`${suffix}-`).pop()!).sort();
  }, id);
const restore = async (c: SimulatedE2EClient, id: string): Promise<void> => {
  const page = new ImportPage(c.page);
  await page.navigateToImportPage();
  await page.importBackupFile(ImportPage.getFixturePath('test-backup.json'));
  await c.page.goto('/', { waitUntil: 'commit' });
  c.workView = new WorkViewPage(c.page, `${c.clientName}-${id}`);
  c.sync = new SuperSyncPage(c.page);
  await waitForAppReady(c.page, { ensureRoute: false });
};
const questions = (c: SimulatedE2EClient): Promise<string[]> =>
  c.page.locator('mat-dialog-container').allInnerTexts();

test('a backup beside news that the device had not heard', async ({
  browser,
  baseURL,
}, info) => {
  test.setTimeout(240_000);
  const id = `news-${Date.now()}-${info.workerIndex}`;
  const config = getSuperSyncConfig(await createTestUser(id));
  const make = async (n: string): Promise<SimulatedE2EClient> => {
    const c = await createSimulatedClient(browser as never, baseURL!, n, id);
    await c.sync.setupSuperSync(config);
    return c;
  };
  const a = await make('A');
  await a.workView.addTask('Known to both');
  await a.sync.syncAndWait();
  const b = await make('B');
  await b.workView.addTask('Sent by B, not heard by A');
  await b.sync.syncAndWait();
  await a.workView.addTask('Not sent by A');
  await restore(a, id);
  await a.sync.setupSuperSync({ ...config, waitForInitialSync: false });
  await a.page.waitForTimeout(8000);
  expect(await questions(a)).toEqual([]);
  for (const c of [a, b, a, b]) await c.sync.syncAndWait();
  // Nothing is gone. There is one task more than in the backup, and nobody is asked.
  const all = [...BACKUP, 'Sent by B, not heard by A'];
  expect(await titles(a, id)).toEqual(all);
  expect(await titles(b, id)).toEqual(all);
  await closeClient(a);
  await closeClient(b);
});

for (const isSent of [true, false])
  test(`a backup, and then back to the first account: it was ${isSent ? '' : 'never '}sent`, async ({
    browser,
    baseURL,
  }, info) => {
    test.setTimeout(300_000);
    const id = `back-${isSent}-${Date.now()}-${info.workerIndex}`;
    const [x, y] = [
      getSuperSyncConfig(await createTestUser(`${id}-x`)),
      getSuperSyncConfig(await createTestUser(`${id}-y`)),
    ];
    const make = async (n: string, config = x): Promise<SimulatedE2EClient> => {
      const c = await createSimulatedClient(browser as never, baseURL!, n, id);
      await c.sync.setupSuperSync(config);
      return c;
    };
    const a = await make('A');
    await a.workView.addTask('Known to both');
    await a.sync.syncAndWait();
    const b = await make('B');
    await b.sync.setupSuperSync(y);
    await b.sync.syncAndWait();
    await b.workView.addTask('Written in the other account');
    await b.sync.syncAndWait();
    // After a restart the app syncs by itself, and that sends the backup to the other account.
    if (!isSent) await b.page.route(/\/api\/field-sync/, (route) => route.abort());
    await restore(b, id);
    await b.page.waitForTimeout(5000);
    expect(await titles(b, id)).toEqual(BACKUP);
    let isAsked = false;
    const dialog = b.page.locator('dialog-sync-conflict');
    const watch = dialog
      .waitFor({ timeout: 60_000 })
      .then(() => (isAsked = true))
      .catch(() => undefined);
    // Only the way to the first account is open again.
    await b.page.unroute(/\/api\/field-sync/);
    if (!isSent)
      await b.page.route(/\/api\/field-sync/, (route) =>
        route.request().headers()['authorization']?.includes(x.accessToken)
          ? route.continue()
          : route.abort(),
      );
    const setUp = b.sync.setupSuperSync({ ...x, waitForInitialSync: false });
    if (isSent) {
      // Nobody is asked, and nothing is gone: the backup is in the other account.
      await setUp;
      expect(await titles(b, id)).toEqual(['Known to both']);
      expect(await titles(await make('C', y), id)).toEqual(BACKUP);
    } else {
      // The helper gives up at a question that it doesn't know.
      await setUp.catch(() => undefined);
      await watch;
      expect(await titles(b, id)).toEqual(BACKUP);
    }
    expect(isAsked).toBe(!isSent);
    expect(await titles(a, id)).toEqual(['Known to both']);
  });
