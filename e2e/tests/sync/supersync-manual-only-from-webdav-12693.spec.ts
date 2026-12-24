import type { Page } from '@playwright/test';
import { test, expect } from '../../fixtures/supersync.fixture';
import {
  createTestUser,
  getSuperSyncConfig,
  getLocalOpLogSummary,
} from '../../utils/supersync-helpers';
import {
  WEBDAV_CONFIG_TEMPLATE,
  createSyncFolder,
  generateSyncFolderName,
  setupSyncClient,
  waitForSyncComplete,
  closeContextsSafely,
} from '../../utils/sync-helpers';
import { SyncPage } from '../../pages/sync.page';
import { SuperSyncPage } from '../../pages/supersync.page';
import { WorkViewPage } from '../../pages/work-view.page';
import { flushPendingWrites } from '../../utils/waits';
import { isWebDavServerUp } from '../../utils/check-webdav';

/**
 * #12693: "Only sync manually" is an option of the file providers. SuperSync's
 * settings don't show it, so a value left over from WebDAV must not switch off
 * SuperSync's automatic sync.
 *
 * Needs the SuperSync server and the WebDAV server.
 */

const isManualSyncOnlyStored = (page: Page): Promise<boolean | undefined> =>
  page.evaluate(() => {
    type Root = { globalConfig: { sync: { isManualSyncOnly?: boolean } } };
    type StoreLike = {
      subscribe: (next: (state: Root) => void) => { unsubscribe: () => void };
    };
    let value: boolean | undefined;
    (
      window as unknown as { __e2eTestHelpers: { store: StoreLike } }
    ).__e2eTestHelpers.store
      .subscribe((state) => (value = state.globalConfig.sync.isManualSyncOnly))
      .unsubscribe();
    return value;
  });

const countPendingOps = async (page: Page): Promise<number> =>
  (await getLocalOpLogSummary(page)).filter((op) => !op.isSynced).length;

test.describe('@supersync "Only sync manually" left over from WebDAV', () => {
  test('SuperSync still sends an offline edit when the device is back online', async ({
    browser,
    baseURL,
    testRunId,
  }, testInfo) => {
    test.setTimeout(180_000);
    const webdavAvailable = await isWebDavServerUp();
    if (!webdavAvailable && process.env.E2E_REQUIRE_WEBDAV === 'true') {
      throw new Error('WebDAV is required for provider-switch coverage.');
    }
    testInfo.skip(!webdavAvailable, 'WebDAV server not running on localhost:2345');

    const user = await createTestUser(testRunId);
    const folder = generateSyncFolderName(`e2e-manual-only-${testRunId}`);
    const { context, page } = await setupSyncClient(browser, baseURL);

    try {
      await createSyncFolder(context.request, folder);
      const webdav = new SyncPage(page);
      const workView = new WorkViewPage(page);
      await workView.waitForTaskList();
      await webdav.setupWebdavSync({
        ...WEBDAV_CONFIG_TEMPLATE,
        syncFolderPath: `/${folder}`,
      });
      await waitForSyncComplete(page, webdav);

      // Turn the option on in the WebDAV settings.
      await webdav.clickSyncBtn({ button: 'right', noWaitAfter: true });
      const dialog = page.locator('dialog-sync-cfg');
      await dialog.waitFor({ state: 'visible' });
      await webdav.expandAdvancedSettings();
      await dialog.getByRole('checkbox', { name: /Only sync manually/ }).check();
      await dialog.getByRole('button', { name: /save/i }).click();
      await dialog.waitFor({ state: 'hidden' });
      await expect.poll(() => isManualSyncOnlyStored(page)).toBe(true);

      // enableWebSocket leaves every automatic sync path of the app unblocked.
      const superSync = new SuperSyncPage(page);
      await superSync.setupSuperSync({
        ...getSuperSyncConfig(user),
        enableWebSocket: true,
      });
      // The value is kept for a return to a file provider.
      expect(await isManualSyncOnlyStored(page)).toBe(true);
      await expect.poll(() => countPendingOps(page), { timeout: 30_000 }).toBe(0);

      await context.setOffline(true);
      await workView.addTask(`Offline-${testRunId}`);
      await flushPendingWrites(page);
      // Deliberate wait: the immediate upload (2s debounce) must give up while
      // offline. Fired after the reconnect, it would send the edit by itself and
      // hide a missing automatic sync.
      await page.waitForTimeout(4000);
      expect(await countPendingOps(page)).toBeGreaterThan(0);

      // No click on the sync button from here on.
      await context.setOffline(false);
      await expect.poll(() => countPendingOps(page), { timeout: 30_000 }).toBe(0);
    } finally {
      await closeContextsSafely(context);
    }
  });
});
