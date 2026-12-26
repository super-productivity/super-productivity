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

const LOGIN_PAGE =
  '<!DOCTYPE html><html><head><title>Sign in</title></head>' +
  '<body>Please sign in to use this network</body></html>';

const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8"?>\n';

/**
 * #12691: a router, proxy or maintenance page can answer a sync with an HTML
 * page and status 200. The app read that as "the sync file does not exist" and
 * prepared a full import of its local data. The next normal sync then asked
 * "Keep local" or "Keep remote", although the device had nothing unsynced.
 */
test.describe('@webdav WebDAV server answers with a web page (#12691)', () => {
  for (const {
    name,
    hasUnsyncedTask = false,
    isPageForUploadOnly = false,
    isRestartWithXhtml = false,
  } of [
    { name: 'nothing unsynced' },
    { name: 'an unsynced task', hasUnsyncedTask: true },
    { name: 'a failed upload', hasUnsyncedTask: true, isPageForUploadOnly: true },
    // The automatic file format is detected anew after each start.
    { name: 'a start behind an XHTML page', isRestartWithXhtml: true },
  ]) {
    test(`reports an error and merges on the next sync, with ${name}`, async ({
      browser,
      baseURL,
      request,
      webdavServerUp,
    }) => {
      void webdavServerUp;
      test.slow();
      const url = baseURL || 'http://localhost:4242';
      const folder = generateSyncFolderName('e2e-web-page-12691');
      const config = { ...WEBDAV_CONFIG_TEMPLATE, syncFolderPath: `/${folder}` };
      const setupOptions = { useProductFormatDefault: isRestartWithXhtml };
      await createSyncFolder(request, folder);

      const { context: contextA, page: pageA } = await setupSyncClient(browser, url);
      const { context: contextB, page: pageB } = await setupSyncClient(browser, url);
      try {
        const syncA = new SyncPage(pageA);
        const syncB = new SyncPage(pageB);
        const workA = new WorkViewPage(pageA);
        const workB = new WorkViewPage(pageB);
        const taskOnA = (title: string): ReturnType<typeof pageA.locator> =>
          pageA.locator('task', { hasText: title });
        const taskOnB = (title: string): ReturnType<typeof pageB.locator> =>
          pageB.locator('task', { hasText: title });

        // Both devices share one folder and have nothing left to upload.
        await workA.waitForTaskList();
        await workA.addTask('A-first');
        await waitForStatePersistence(pageA);
        await syncA.setupWebdavSync(config, setupOptions);
        await syncA.triggerSync();
        expect(await waitForSyncComplete(pageA, syncA)).toBe('success');

        await workB.waitForTaskList();
        await syncB.setupWebdavSync(config, setupOptions);
        await syncB.triggerSync();
        expect(await waitForSyncComplete(pageB, syncB)).toBe('success');
        await expect(taskOnB('A-first')).toBeVisible();
        await workB.addTask('B-first');
        await waitForStatePersistence(pageB);
        await syncB.triggerSync();
        expect(await waitForSyncComplete(pageB, syncB)).toBe('success');

        // A keeps working, so the server holds a change that B has not seen.
        await syncA.triggerSync();
        expect(await waitForSyncComplete(pageA, syncA)).toBe('success');
        await workA.addTask('A-meanwhile');
        await waitForStatePersistence(pageA);
        await syncA.triggerSync();
        expect(await waitForSyncComplete(pageA, syncA)).toBe('success');

        if (hasUnsyncedTask) {
          await workB.addTask('B-unsynced');
          await waitForStatePersistence(pageB);
        }

        // B syncs once while a login page answers for the server. The CORS header
        // lets the web app read it, as the desktop and mobile apps always can.
        const syncFolderRoute = `**/${folder}/**`;
        const methodsBehindPage: string[] = [];
        await pageB.route(syncFolderRoute, async (route) => {
          const method = route.request().method();
          const isRealAnswer =
            isPageForUploadOnly && method !== 'PUT' && !methodsBehindPage.includes('PUT');
          if (method === 'OPTIONS' || isRealAnswer) return route.continue();
          methodsBehindPage.push(method);
          await route.fulfill({
            status: 200,
            contentType: 'text/html',
            headers: { ['access-control-allow-origin']: '*' },
            body: isRestartWithXhtml ? XML_DECLARATION + LOGIN_PAGE : LOGIN_PAGE,
          });
        });
        if (isRestartWithXhtml) {
          await pageB.reload();
          await waitForAppReady(pageB);
        }
        await syncB.triggerSync();
        await expect(waitForSyncComplete(pageB, syncB)).rejects.toThrow(/sync/i);
        // Soft, so that a failure here still shows what the next sync does.
        const errorSnack = pageB.locator('.mat-mdc-snack-bar-container', {
          hasText: 'web page instead of your sync data',
        });
        await expect.soft(errorSnack).toBeVisible();
        expect(methodsBehindPage).toContain('GET');
        // Without an answer about the remote file, B must not try to replace it.
        expect.soft(methodsBehindPage.includes('PUT')).toBe(isPageForUploadOnly);
        await pageB.unroute(syncFolderRoute);
        // The message stays for 12 seconds and would read as an error of the next sync.
        await expect(errorSnack).toBeHidden({ timeout: 20000 });

        // The real server is back: B merges without asking which side to keep.
        await syncB.triggerSync();
        expect(await waitForSyncComplete(pageB, syncB)).toBe('success');
        const titles = ['A-first', 'B-first', 'A-meanwhile'];
        if (hasUnsyncedTask) titles.push('B-unsynced');
        for (const title of titles) {
          await expect(taskOnB(title)).toBeVisible();
        }

        // B's next change still reaches A, and nothing on A was replaced.
        await workB.addTask('B-afterwards');
        await waitForStatePersistence(pageB);
        await syncB.triggerSync();
        expect(await waitForSyncComplete(pageB, syncB)).toBe('success');
        await syncA.triggerSync();
        expect(await waitForSyncComplete(pageA, syncA)).toBe('success');
        titles.push('B-afterwards');
        for (const title of titles) {
          await expect(taskOnA(title)).toBeVisible();
        }
        await expect(pageA.locator('task')).toHaveCount(titles.length);
        await expect(pageB.locator('task')).toHaveCount(titles.length);
      } finally {
        await closeContextsSafely(contextA, contextB);
      }
    });
  }
});
