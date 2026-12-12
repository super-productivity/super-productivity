import { test, expect } from '../../fixtures/webdav.fixture';
import { SyncPage } from '../../pages/sync.page';
import { WorkViewPage } from '../../pages/work-view.page';
import {
  WEBDAV_CONFIG_TEMPLATE,
  setupSyncClient,
  createSyncFolder,
  waitForSyncComplete,
  generateSyncFolderName,
  closeContextsSafely,
} from '../../utils/sync-helpers';
import { flushPendingWrites } from '../../utils/waits';

/**
 * #4565: "Only sync manually" must also skip the sync that runs when the app
 * starts. Client B turns it on and reloads; a task that client A uploaded in
 * the meantime must only arrive once B presses the sync button.
 */
// How long a startup sync would have to deliver the task. The startup sync is
// not delayed for WebDAV, so this only needs to cover a slow boot.
const STARTUP_SYNC_WINDOW_MS = 10_000;

test.describe('@webdav Manual-only sync skips the startup sync', () => {
  test.describe.configure({ mode: 'serial' });

  const SYNC_FOLDER_NAME = generateSyncFolderName('e2e-manual-startup');
  const WEBDAV_CONFIG = {
    ...WEBDAV_CONFIG_TEMPLATE,
    syncFolderPath: `/${SYNC_FOLDER_NAME}`,
  };

  test('a reload does not sync until the sync button is pressed', async ({
    browser,
    baseURL,
    request,
    webdavServerUp,
  }) => {
    test.setTimeout(120_000);
    await createSyncFolder(request, SYNC_FOLDER_NAME);

    const clientA = await setupSyncClient(browser, baseURL);
    let contextB: Awaited<ReturnType<typeof setupSyncClient>>['context'] | null = null;

    try {
      const syncPageA = new SyncPage(clientA.page);
      const workViewPageA = new WorkViewPage(clientA.page);
      await workViewPageA.waitForTaskList();
      await syncPageA.setupWebdavSync(WEBDAV_CONFIG);
      await syncPageA.triggerSync();
      await waitForSyncComplete(clientA.page, syncPageA);

      const clientB = await setupSyncClient(browser, baseURL);
      contextB = clientB.context;
      const syncPageB = new SyncPage(clientB.page);
      const workViewPageB = new WorkViewPage(clientB.page);
      await workViewPageB.waitForTaskList();
      await syncPageB.setupWebdavSync(WEBDAV_CONFIG);
      await syncPageB.triggerSync();
      await waitForSyncComplete(clientB.page, syncPageB);

      await clientB.page.evaluate(() => {
        (
          window as unknown as {
            __e2eTestHelpers: { store: { dispatch: (a: unknown) => void } };
          }
        ).__e2eTestHelpers.store.dispatch({
          type: '[Global Config] Update Global Config Section',
          sectionKey: 'sync',
          sectionCfg: { isManualSyncOnly: true },
          isSkipSnack: true,
          // Only persistent actions reach the op-log and survive the reload.
          meta: {
            isPersistent: true,
            entityType: 'GLOBAL_CONFIG',
            entityId: 'sync',
            opType: 'UPDATE',
          },
        });
      });
      await flushPendingWrites(clientB.page);

      const taskName = `ManualStartupTask-${Date.now()}`;
      await workViewPageA.addTask(taskName);
      await expect(clientA.page.locator(`task:has-text("${taskName}")`)).toBeVisible();
      await syncPageA.triggerSync();
      await waitForSyncComplete(clientA.page, syncPageA);

      await clientB.page.reload();
      await workViewPageB.waitForTaskList();
      // Deliberate wait: the absence of a startup sync can only be observed
      // after the time in which it would have run.
      await clientB.page.waitForTimeout(STARTUP_SYNC_WINDOW_MS);
      await expect(clientB.page.locator(`task:has-text("${taskName}")`)).toHaveCount(0);

      await syncPageB.triggerSync();
      await waitForSyncComplete(clientB.page, syncPageB);
      await expect(clientB.page.locator(`task:has-text("${taskName}")`)).toBeVisible();
    } finally {
      await closeContextsSafely(clientA.context, contextB);
    }
  });
});
