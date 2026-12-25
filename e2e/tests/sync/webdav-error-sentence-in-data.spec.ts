import { test, expect } from '../../fixtures/webdav.fixture';
import { SyncPage } from '../../pages/sync.page';
import { WorkViewPage } from '../../pages/work-view.page';
import { waitForStatePersistence } from '../../utils/waits';
import {
  WEBDAV_CONFIG_TEMPLATE,
  setupSyncClient,
  createSyncFolder,
  waitForSyncComplete,
  generateSyncFolderName,
  closeContextsSafely,
} from '../../utils/sync-helpers';

/**
 * WebdavXmlParser.isHtmlResponse treated any downloaded body containing a
 * server's "not found" sentence as an HTML error page. An unencrypted,
 * uncompressed sync file holds task titles verbatim, so a task with that
 * sentence turned every download (and the post-upload verification) into
 * "remote file not found", on every cycle. Both clients must sync and agree.
 */
test.describe('@webdav WebDAV sync file containing the error sentence', () => {
  test.describe.configure({ mode: 'serial' });

  const SYNC_FOLDER_NAME = generateSyncFolderName('e2e-error-sentence');
  const WEBDAV_CONFIG = {
    ...WEBDAV_CONFIG_TEMPLATE,
    syncFolderPath: `/${SYNC_FOLDER_NAME}`,
  };

  test('syncs a task whose title contains the sentence', async ({
    browser,
    baseURL,
    request,
  }) => {
    test.slow();
    const url = baseURL || 'http://localhost:4242';
    await createSyncFolder(request, SYNC_FOLDER_NAME);

    const { context: contextA, page: pageA } = await setupSyncClient(browser, url);
    let contextB: Awaited<ReturnType<typeof setupSyncClient>>['context'] | undefined;
    try {
      const syncA = new SyncPage(pageA);
      const workA = new WorkViewPage(pageA);
      await workA.waitForTaskList();
      await syncA.setupWebdavSync(WEBDAV_CONFIG);
      await expect(syncA.syncBtn).toBeVisible();

      const title = 'Release notes: There is nothing here, sorry';
      await workA.addTask(title);
      await expect(pageA.locator('task')).toHaveCount(1);
      await waitForStatePersistence(pageA);

      // Two cycles: the first uploads the file and reads it back, the second
      // downloads it. The error must not come back on a later cycle either.
      const cyclesA: string[] = [];
      for (let cycle = 1; cycle <= 2; cycle++) {
        await syncA.triggerSync();
        cyclesA.push(
          await waitForSyncComplete(pageA, syncA).then(
            (result) => String(result),
            (e: unknown) => `cycle ${cycle} failed: ${String(e)}`,
          ),
        );
      }
      expect(cyclesA).toEqual(['success', 'success']);

      const clientB = await setupSyncClient(browser, url);
      contextB = clientB.context;
      const pageB = clientB.page;
      const syncB = new SyncPage(pageB);
      const workB = new WorkViewPage(pageB);
      await workB.waitForTaskList();
      await syncB.setupWebdavSync(WEBDAV_CONFIG);
      await expect(syncB.syncBtn).toBeVisible();

      await syncB.triggerSync();
      expect(await waitForSyncComplete(pageB, syncB)).toBe('success');
      await expect(pageB.locator('task')).toHaveCount(1);
      await expect(pageB.locator('task').first()).toContainText(title);

      // After B joined, A downloads the file once more.
      await syncA.triggerSync();
      expect(await waitForSyncComplete(pageA, syncA)).toBe('success');
    } finally {
      await closeContextsSafely(contextA, contextB);
    }
  });
});
