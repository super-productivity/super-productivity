import { expect, test } from '../../fixtures/webdav.fixture';
import { SyncPage } from '../../pages/sync.page';
import {
  createSyncFolder,
  generateSyncFolderName,
  waitForSyncComplete,
  WEBDAV_CONFIG_TEMPLATE,
  WEBDAV_SYNC_FILE,
} from '../../utils/sync-helpers';
import {
  closeClient,
  createSimulatedClient,
  renameTask,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { blockBackgroundSync } from '../../utils/time-preserving-resolution-helpers';
import { waitForAppReady } from '../../utils/waits';

/**
 * #12947: A's upload reaches the file, but A never gets the response and sends the
 * same ops again. B, which edited the same task, must still sync.
 */
test.describe('@webdav a lost upload response beside a conflict (#12947)', () => {
  for (const isANewer of [false, true]) {
    test(`${isANewer ? 'the retrying' : 'the other'} device edits last`, async ({
      browser,
      baseURL,
      request,
      webdavServerUp,
    }, testInfo) => {
      void webdavServerUp;
      test.setTimeout(240000);
      const clients: SimulatedE2EClient[] = [];
      const folder = generateSyncFolderName('e2e-lost-response');
      await createSyncFolder(request, folder);
      const id = testInfo.testId;
      const sync = async ({ page }: SimulatedE2EClient): Promise<void> => {
        const syncPage = new SyncPage(page);
        await syncPage.triggerSync();
        expect(
          await waitForSyncComplete(page, syncPage, 60000, {
            allowResponseOnlyCompletion: true,
          }),
        ).toBe('success');
      };
      try {
        const shared = `Shared-${id}`;
        for (const name of ['A', 'B']) {
          const client = await createSimulatedClient(browser, baseURL!, name, id);
          clients.push(client);
          const syncPage = new SyncPage(client.page);
          await syncPage.setupWebdavSync({
            ...WEBDAV_CONFIG_TEMPLATE,
            syncFolderPath: `/${folder}`,
          });
          expect(await waitForSyncComplete(client.page, syncPage)).toBe('success');
          await client.page.addInitScript(blockBackgroundSync);
          await client.page.evaluate(blockBackgroundSync);
          if (name === 'A') {
            await client.workView.addTask(shared);
            await sync(client);
          }
          await waitForTask(client.page, shared);
        }
        const [a, b] = clients;

        const added = `Added-${id}`;
        const titles = { a: `RenamedOnA-${id}`, b: `RenamedOnB-${id}` };
        const editA = async (): Promise<void> => {
          await renameTask(a, shared, titles.a);
          await a.workView.addTask(added);
        };
        const editB = (): Promise<void> => renameTask(b, shared, titles.b);
        for (const edit of isANewer ? [editB, editA] : [editA, editB]) await edit();

        // The file that holds the ops in the format under test (v2 or v3).
        const syncFileUrl = `**:2345/**/${WEBDAV_SYNC_FILE}`;
        let isStored = false;
        await a.page.route(syncFileUrl, async (route) => {
          if (route.request().method() !== 'PUT') return route.continue();
          if (!isStored) {
            const response = await route.fetch();
            expect(response.ok()).toBe(true);
            isStored = true;
          }
          await route.abort('failed');
        });
        const syncPageA = new SyncPage(a.page);
        await syncPageA.triggerSync();
        await expect.poll(() => isStored, { timeout: 30000 }).toBe(true);
        await expect(syncPageA.syncSpinner).toBeHidden();
        await a.page.unroute(syncFileUrl);
        // Also removes the message of the failed sync.
        await a.page.reload();
        await waitForAppReady(a.page);

        for (const client of [a, b, a, b]) await sync(client);

        const winner = isANewer ? titles.a : titles.b;
        const loser = isANewer ? titles.b : titles.a;
        for (const client of clients) {
          await waitForTask(client.page, winner);
          await expect(client.page.locator('task', { hasText: loser })).toHaveCount(0);
          await expect(client.page.locator('task', { hasText: added })).toHaveCount(1);
        }
      } finally {
        for (const client of clients) await closeClient(client);
      }
    });
  }
});
