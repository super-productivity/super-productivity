import type { Browser, BrowserContext, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/supersync.fixture';
import { SuperSyncPage } from '../../pages/supersync.page';
import { SyncPage } from '../../pages/sync.page';
import { WorkViewPage } from '../../pages/work-view.page';
import { countServerOpsOfType } from '../../utils/audit-error-paths-helpers';
import { isWebDavServerUp } from '../../utils/check-webdav';
import { compactSyncedOps } from '../../utils/compaction-helpers';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getLocalOpLogSummary,
  getSuperSyncConfig,
  seedSuperSyncCredentials,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import {
  closeContextsSafely,
  createSyncFolder,
  generateSyncFolderName,
  setupSyncClient,
  waitForSyncComplete,
  WEBDAV_CONFIG_TEMPLATE,
} from '../../utils/sync-helpers';
import { waitForAppReady, waitForStatePersistence } from '../../utils/waits';

/**
 * A device synced with WebDAV until that server went away. A week later
 * compaction has removed all its synced ops: the log holds neither the older
 * tasks nor any sign that the device ever synced. Moving to SuperSync must still
 * upload the whole state to an empty account, and must ask before the data of a
 * used account replaces the device's own.
 *
 * Needs the SuperSync and the WebDAV server, see e2e/AGENTS.md.
 */
test.describe('@supersync Moving to SuperSync after compaction removed all synced ops', () => {
  test.beforeEach(async ({}, testInfo) => {
    test.setTimeout(180000);
    const isWebDavUp = await isWebDavServerUp();
    if (!isWebDavUp && process.env.E2E_REQUIRE_WEBDAV === 'true') {
      throw new Error('WebDAV is required for provider-switch coverage.');
    }
    testInfo.skip(!isWebDavUp, 'WebDAV server not running on localhost:2345');
  });

  const createCompactedDevice = async (
    browser: Browser,
    baseURL: string | undefined,
    testRunId: string,
    titles: string[],
  ): Promise<{ context: BrowserContext; page: Page }> => {
    const { context, page } = await setupSyncClient(browser, baseURL);
    const folder = generateSyncFolderName(`e2e-compacted-${testRunId}`);
    await createSyncFolder(context.request, folder);
    const workView = new WorkViewPage(page);
    const sync = new SyncPage(page);
    await workView.waitForTaskList();
    for (const title of titles) await workView.addTask(title);
    await waitForStatePersistence(page);
    await sync.setupWebdavSync({
      ...WEBDAV_CONFIG_TEMPLATE,
      syncFolderPath: `/${folder}`,
    });
    expect(await waitForSyncComplete(page, sync)).toBe('success');
    await page.route(`${WEBDAV_CONFIG_TEMPLATE.baseUrl}**`, (route) => route.abort());
    await compactSyncedOps(page);
    expect((await getLocalOpLogSummary(page)).filter((op) => op.isSynced)).toEqual([]);
    return { context, page };
  };

  test('an empty account gets the whole state', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    const syncedTitles = [`Synced-1-${testRunId}`, `Synced-2-${testRunId}`];
    const laterTitle = `Later-${testRunId}`;
    const user = await createTestUser(testRunId);
    // The encryption key is saved already. Setting it up here would upload the
    // whole state anyway.
    const config = { ...getSuperSyncConfig(user), isEncryptionEnabled: false };
    const seedCredentials = (page: Page): Promise<void> =>
      seedSuperSyncCredentials(page, {
        baseUrl: config.baseUrl,
        accessToken: config.accessToken,
        encryptKey: config.password!,
      });
    const device = await createCompactedDevice(browser, baseURL, testRunId, syncedTitles);
    let other: SimulatedE2EClient | undefined;
    try {
      await new WorkViewPage(device.page).addTask(laterTitle);
      await waitForStatePersistence(device.page);
      await seedCredentials(device.page);
      await device.page.reload({ waitUntil: 'domcontentloaded' });
      await waitForAppReady(device.page);

      const superSync = new SuperSyncPage(device.page);
      await superSync.setupSuperSync(config);
      await superSync.syncAndWait();
      expect(await countServerOpsOfType(user.userId, 'SYNC_IMPORT')).toBe(1);

      other = await createSimulatedClient(browser, baseURL!, 'B', testRunId, {
        seedBeforeBoot: seedCredentials,
      });
      await other.sync.setupSuperSync(config);
      await other.sync.syncAndWait();
      for (const title of [...syncedTitles, laterTitle]) {
        await waitForTask(other.page, title);
      }
    } finally {
      await closeContextsSafely(device.context);
      if (other) await closeClient(other);
    }
  });

  test('an account with other data does not replace the device without asking', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    const titles = [`Device-1-${testRunId}`, `Device-2-${testRunId}`];
    const config = getSuperSyncConfig(await createTestUser(testRunId));
    const other = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
    let device: Awaited<ReturnType<typeof createCompactedDevice>> | undefined;
    try {
      await other.sync.setupSuperSync(config);
      await other.workView.addTask(`Account-${testRunId}`);
      await other.sync.syncAndWait();

      device = await createCompactedDevice(browser, baseURL, testRunId, titles);
      const superSync = new SuperSyncPage(device.page);
      await superSync.setupSuperSync({ ...config, waitForInitialSync: false });
      await expect(superSync.syncImportConflictDialog).toBeVisible({ timeout: 30000 });

      await superSync.chooseSyncImportUseLocal();
      await superSync.syncAndWait();
      await other.sync.syncAndWait();
      for (const title of titles) {
        await waitForTask(device.page, title);
        await waitForTask(other.page, title);
      }
    } finally {
      if (device) await closeContextsSafely(device.context);
      await closeClient(other);
    }
  });
});
