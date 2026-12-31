import type { Page } from '@playwright/test';
import { test, expect } from '../../fixtures/webdav.fixture';
import { SyncPage } from '../../pages/sync.page';
import { WorkViewPage } from '../../pages/work-view.page';
import { waitForAppReady, waitForStatePersistence } from '../../utils/waits';
import {
  WEBDAV_CONFIG_TEMPLATE,
  setupSyncClient,
  createSyncFolder,
  waitForSyncComplete,
  generateSyncFolderName,
  closeContextsSafely,
} from '../../utils/sync-helpers';

/**
 * Sync needs only GET, PUT, DELETE and MKCOL. Some working servers refuse PROPFIND,
 * for the whole server (nginx's built-in DAV module answers 405) or only for the
 * base address. The first fix for #12876 asked for one after every missing file, so
 * these users could not set up sync, or sync again after an app start.
 */
const refusePropfind = (page: Page): Promise<void> =>
  page.route(/127\.0\.0\.1:2345/, async (route) => {
    if (route.request().method() !== 'PROPFIND') return route.continue();
    await route.fulfill({
      status: 405,
      headers: { ['access-control-allow-origin']: '*' },
    });
  });

test.describe('@webdav WebDAV server without PROPFIND (#12876)', () => {
  test('sets up sync, syncs again after an app start and moves to a new folder', async ({
    browser,
    baseURL,
    request,
    webdavServerUp,
  }) => {
    void webdavServerUp;
    test.slow();
    const url = baseURL || 'http://localhost:4242';
    const folder = generateSyncFolderName('e2e-no-propfind-12876');
    const nextFolder = `${folder}-next`;
    const configFor = (name: string): Parameters<SyncPage['setupWebdavSync']>[0] => ({
      ...WEBDAV_CONFIG_TEMPLATE,
      syncFolderPath: `/${name}`,
    });
    await createSyncFolder(request, folder);
    await createSyncFolder(request, nextFolder);

    const { context: contextA, page: pageA } = await setupSyncClient(browser, url);
    const { context: contextB, page: pageB } = await setupSyncClient(browser, url);
    try {
      await refusePropfind(pageA);
      await refusePropfind(pageB);
      const syncA = new SyncPage(pageA);
      const syncB = new SyncPage(pageB);
      const workA = new WorkViewPage(pageA);
      const workB = new WorkViewPage(pageB);

      // First setup of both devices, with the default file format.
      await workA.waitForTaskList();
      await workA.addTask('A-first');
      await waitForStatePersistence(pageA);
      await syncA.setupWebdavSync(configFor(folder), { useProductFormatDefault: true });
      expect(await waitForSyncComplete(pageA, syncA)).toBe('success');
      await workB.waitForTaskList();
      await syncB.setupWebdavSync(configFor(folder), { useProductFormatDefault: true });
      expect(await waitForSyncComplete(pageB, syncB)).toBe('success');
      await expect(pageB.locator('task', { hasText: 'A-first' })).toBeVisible();

      // An app start looks for the remote file format again.
      await pageB.reload();
      await waitForAppReady(pageB);
      await workB.addTask('B-after-start');
      await waitForStatePersistence(pageB);
      await syncB.triggerSync();
      expect(await waitForSyncComplete(pageB, syncB)).toBe('success');
      await syncA.triggerSync();
      expect(await waitForSyncComplete(pageA, syncA)).toBe('success');
      await expect(pageA.locator('task', { hasText: 'B-after-start' })).toBeVisible();

      // A device that has synced before fills an empty folder with all its data.
      await syncA.setupWebdavSync(configFor(nextFolder), {
        isReconfigure: true,
        useProductFormatDefault: true,
      });
      expect(await waitForSyncComplete(pageA, syncA)).toBe('success');
      const { context: contextC, page: pageC } = await setupSyncClient(browser, url);
      try {
        await refusePropfind(pageC);
        const syncC = new SyncPage(pageC);
        await new WorkViewPage(pageC).waitForTaskList();
        await syncC.setupWebdavSync(configFor(nextFolder), {
          useProductFormatDefault: true,
        });
        expect(await waitForSyncComplete(pageC, syncC)).toBe('success');
        for (const title of ['A-first', 'B-after-start']) {
          await expect(pageC.locator('task', { hasText: title })).toBeVisible();
        }
      } finally {
        await closeContextsSafely(contextC);
      }
    } finally {
      await closeContextsSafely(contextA, contextB);
    }
  });
});
