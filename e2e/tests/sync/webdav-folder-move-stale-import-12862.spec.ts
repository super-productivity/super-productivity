import { expect, test } from '../../fixtures/webdav.fixture';
import { SyncPage } from '../../pages/sync.page';
import { WorkViewPage } from '../../pages/work-view.page';
import { waitForStatePersistence } from '../../utils/waits';
import {
  closeContextsSafely,
  confirmSyncConflictOverwriteIfShown,
  createSyncFolder,
  generateSyncFolderName,
  setupSyncClient,
  waitForSyncComplete,
  WEBDAV_CONFIG_TEMPLATE,
} from '../../utils/sync-helpers';

/**
 * #12862: two devices move to a new sync folder, one after the other.
 *
 * The first one fills the empty folder with a SYNC_IMPORT. The second one finds that
 * data, keeps its own ("Keep local") and so replaces it; the first one adopts the
 * replacement. Its own import used to stay in its log and silently filtered every
 * later change of the second device as concurrent to it.
 *
 * Run: npm run quiet -- e2e:webdav:file e2e/tests/sync/webdav-folder-move-stale-import-12862.spec.ts --retries=0
 */
test.describe('@webdav Moving two devices to a new sync folder (#12862)', () => {
  test('the first device to move receives later changes of the second', async ({
    browser,
    baseURL,
    request,
  }) => {
    test.slow();
    const oldFolder = generateSyncFolderName('e2e-move-old');
    const newFolder = generateSyncFolderName('e2e-move-new');
    await createSyncFolder(request, oldFolder);
    await createSyncFolder(request, newFolder);
    const oldConfig = { ...WEBDAV_CONFIG_TEMPLATE, syncFolderPath: `/${oldFolder}` };
    const newConfig = { ...WEBDAV_CONFIG_TEMPLATE, syncFolderPath: `/${newFolder}` };
    const shared = `Shared ${oldFolder}`;
    const afterMove = `After move ${newFolder}`;

    const first = await setupSyncClient(browser, baseURL);
    let second: Awaited<ReturnType<typeof setupSyncClient>> | undefined;
    try {
      // Both devices are in sync on the old folder.
      const syncFirst = new SyncPage(first.page);
      const workFirst = new WorkViewPage(first.page);
      await workFirst.waitForTaskList();
      await workFirst.addTask(shared);
      await waitForStatePersistence(first.page);
      await syncFirst.setupWebdavSync(oldConfig);
      expect(await waitForSyncComplete(first.page, syncFirst)).toBe('success');

      second = await setupSyncClient(browser, baseURL);
      const syncSecond = new SyncPage(second.page);
      const workSecond = new WorkViewPage(second.page);
      await workSecond.waitForTaskList();
      await syncSecond.setupWebdavSync(oldConfig);
      expect(await waitForSyncComplete(second.page, syncSecond)).toBe('success');
      await expect(second.page.locator('task', { hasText: shared })).toBeVisible();

      // The first device moves and fills the empty folder.
      await syncFirst.setupWebdavSync(newConfig, { isReconfigure: true });
      expect(await waitForSyncComplete(first.page, syncFirst)).toBe('success');

      // The second one moves and keeps its own data.
      await syncSecond.setupWebdavSync(newConfig, { isReconfigure: true });
      expect(
        await waitForSyncComplete(second.page, syncSecond, 30000, {
          expectConflict: true,
        }),
      ).toBe('conflict');
      const conflictDialog = second.page.locator('dialog-sync-conflict');
      syncSecond.prepareForNextSyncCycle('write');
      await conflictDialog.locator('button', { hasText: /Keep local/i }).click();
      await confirmSyncConflictOverwriteIfShown(second.page, conflictDialog);
      expect(
        await waitForSyncComplete(second.page, syncSecond, 30000, {
          allowResponseOnlyCompletion: true,
        }),
      ).toBe('success');

      // The first one adopts it.
      await syncFirst.triggerSync();
      expect(await waitForSyncComplete(first.page, syncFirst)).toBe('success');

      // Work goes on on the second device and must reach the first.
      await workSecond.addTask(afterMove);
      await waitForStatePersistence(second.page);
      await syncSecond.triggerSync();
      expect(await waitForSyncComplete(second.page, syncSecond)).toBe('success');
      await syncFirst.triggerSync();
      expect(await waitForSyncComplete(first.page, syncFirst)).toBe('success');
      await expect(first.page.locator('task', { hasText: afterMove })).toBeVisible();
      await expect(first.page.locator('task', { hasText: shared })).toBeVisible();
    } finally {
      await closeContextsSafely(first.context, second?.context);
    }
  });
});
