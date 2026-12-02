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
 * #12189: enabling encryption re-uploads this device's whole state. On a device
 * that had not yet downloaded a peer's synced task, that upload dropped the
 * task from the sync folder for every device.
 */
test.describe('@webdav @encryption WebDAV encryption change on a stale device', () => {
  test.describe.configure({ mode: 'serial' });

  const SYNC_FOLDER_NAME = generateSyncFolderName('e2e-encrypt-stale');
  const ENCRYPTION_PASSWORD = 'test-password-123';
  const WEBDAV_CONFIG = {
    ...WEBDAV_CONFIG_TEMPLATE,
    syncFolderPath: `/${SYNC_FOLDER_NAME}`,
  };

  test('keeps a peer task synced after the stale device last synced', async ({
    browser,
    baseURL,
    request,
  }) => {
    test.slow();
    const url = baseURL || 'http://localhost:4242';
    const uniqueId = Date.now();
    const sharedTask = `Shared-${uniqueId}`;
    const peerTask = `Peer-${uniqueId}`;
    await createSyncFolder(request, SYNC_FOLDER_NAME);

    const { context: contextA, page: pageA } = await setupSyncClient(browser, url);
    const syncPageA = new SyncPage(pageA);
    const workViewPageA = new WorkViewPage(pageA);
    await workViewPageA.waitForTaskList();
    await syncPageA.setupWebdavSync(WEBDAV_CONFIG);
    await workViewPageA.addTask(sharedTask);
    await waitForStatePersistence(pageA);
    await syncPageA.triggerSync();
    expect(await waitForSyncComplete(pageA, syncPageA)).toBe('success');

    const { context: contextB, page: pageB } = await setupSyncClient(browser, url);
    const syncPageB = new SyncPage(pageB);
    const workViewPageB = new WorkViewPage(pageB);
    await workViewPageB.waitForTaskList();
    await syncPageB.setupWebdavSync(WEBDAV_CONFIG);
    await syncPageB.triggerSync();
    expect(await waitForSyncComplete(pageB, syncPageB)).toBe('success');
    await expect(pageB.locator(`task:has-text("${sharedTask}")`).first()).toBeVisible();
    await workViewPageB.addTask(peerTask);
    await waitForStatePersistence(pageB);
    await syncPageB.triggerSync();
    expect(await waitForSyncComplete(pageB, syncPageB)).toBe('success');

    // Precondition: A has not downloaded B's task when it enables encryption.
    await expect(pageA.locator(`task:has-text("${peerTask}")`)).toHaveCount(0);
    await syncPageA.enableEncryption(ENCRYPTION_PASSWORD);

    // A fresh device sees exactly what the sync folder now holds.
    const { context: contextC, page: pageC } = await setupSyncClient(browser, url);
    const syncPageC = new SyncPage(pageC);
    const workViewPageC = new WorkViewPage(pageC);
    await workViewPageC.waitForTaskList();
    await syncPageC.setupWebdavSync({
      ...WEBDAV_CONFIG,
      isEncryptionEnabled: true,
      encryptionPassword: ENCRYPTION_PASSWORD,
    });
    await syncPageC.triggerSync();
    expect(await waitForSyncComplete(pageC, syncPageC)).toBe('success');
    await expect(pageC.locator(`task:has-text("${sharedTask}")`).first()).toBeVisible();
    await expect(pageC.locator(`task:has-text("${peerTask}")`).first()).toBeVisible();

    await closeContextsSafely(contextA, contextB, contextC);
  });
});
