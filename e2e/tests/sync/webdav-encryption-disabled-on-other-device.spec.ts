import { type Page } from '@playwright/test';
import { test, expect } from '../../fixtures/webdav.fixture';
import { SyncPage } from '../../pages/sync.page';
import { WorkViewPage } from '../../pages/work-view.page';
import { waitForStatePersistence } from '../../utils/waits';
import { translationText } from '../../utils/i18n-strings';
import {
  WEBDAV_CONFIG_TEMPLATE,
  WEBDAV_SYNC_FILE,
  setupSyncClient,
  createSyncFolder,
  waitForSyncComplete,
  generateSyncFolderName,
  closeContextsSafely,
} from '../../utils/sync-helpers';

const AUTHORIZATION = `Basic ${Buffer.from(
  `${WEBDAV_CONFIG_TEMPLATE.username}:${WEBDAV_CONFIG_TEMPLATE.password}`,
).toString('base64')}`;

const snackTexts = async (page: Page): Promise<string[]> =>
  (await page.locator('.mat-mdc-snack-bar-container').allInnerTexts()).map((s) =>
    s.replace(/\s+/g, ' ').trim(),
  );

/**
 * Device A turns encryption off. Device B, still encrypted, rejects the
 * unencrypted remote and tells the user to disable encryption there too.
 * Following that advice must work: B's encryption goes off, B syncs again,
 * both devices end with the same tasks, and the remote stays unencrypted.
 */
test.describe('@webdav @encryption WebDAV encryption turned off on another device', () => {
  test.describe.configure({ mode: 'serial' });

  const SYNC_FOLDER_NAME = generateSyncFolderName('e2e-encrypt-off-elsewhere');
  const PASSWORD = 'other-device-password-123';
  const WEBDAV_CONFIG = {
    ...WEBDAV_CONFIG_TEMPLATE,
    syncFolderPath: `/${SYNC_FOLDER_NAME}`,
  };

  test('lets the second device disable encryption as the stop advises', async ({
    browser,
    baseURL,
    request,
  }) => {
    test.slow();
    const url = baseURL || 'http://localhost:4242';
    const uniqueId = Date.now();
    const sharedTask = `Shared-${uniqueId}`;
    const afterOffTask = `AfterOffOnA-${uniqueId}`;
    const localTask = `LocalOnB-${uniqueId}`;
    const syncFileUrl = `${WEBDAV_CONFIG.baseUrl}${SYNC_FOLDER_NAME}/DEV/${WEBDAV_SYNC_FILE}`;
    const remotePrefix = async (): Promise<string> => {
      const response = await request.get(syncFileUrl, {
        headers: { Authorization: AUTHORIZATION },
      });
      expect(response.ok(), 'remote sync file').toBe(true);
      const text = await response.text();
      return text.slice(0, text.indexOf('__') + 2);
    };
    await createSyncFolder(request, SYNC_FOLDER_NAME);

    const clientA = await setupSyncClient(browser, url);
    let contextB: typeof clientA.context | undefined;
    try {
      // 1. Both devices sync with encryption on.
      const syncA = new SyncPage(clientA.page);
      const workA = new WorkViewPage(clientA.page);
      await workA.waitForTaskList();
      await syncA.setupWebdavSync({
        ...WEBDAV_CONFIG,
        encryptAtSetup: true,
        encryptionPassword: PASSWORD,
      });
      await workA.addTask(sharedTask);
      await waitForStatePersistence(clientA.page);
      await syncA.triggerSync();
      expect(await waitForSyncComplete(clientA.page, syncA)).toBe('success');

      const clientB = await setupSyncClient(browser, url);
      contextB = clientB.context;
      const pageB = clientB.page;
      const syncB = new SyncPage(pageB);
      const workB = new WorkViewPage(pageB);
      await workB.waitForTaskList();
      await syncB.setupWebdavSync({
        ...WEBDAV_CONFIG,
        encryptAtSetup: true,
        encryptionPassword: PASSWORD,
      });
      await syncB.triggerSync();
      expect(await waitForSyncComplete(pageB, syncB)).toBe('success');
      await expect(pageB.locator(`task:has-text("${sharedTask}")`)).toBeVisible();
      expect(await remotePrefix(), 'precondition: remote encrypted').toMatch(/^pf_C?E/);

      // 2. A turns encryption off and syncs a new task.
      await syncA.disableEncryptionForFileBased();
      await workA.addTask(afterOffTask);
      await waitForStatePersistence(clientA.page);
      await syncA.triggerSync();
      expect(await waitForSyncComplete(clientA.page, syncA)).toBe('success');
      expect(await remotePrefix(), 'remote unencrypted after A').toMatch(/^pf_C?\d/);

      // 3. B has a local task and syncs: it stops on the unencrypted remote.
      await workB.addTask(localTask);
      await waitForStatePersistence(pageB);
      await syncB.triggerSync();
      const stopped = await waitForSyncComplete(pageB, syncB).catch(
        (e: Error) => `error: ${e.message}`,
      );
      expect(stopped, 'precondition: B stops on the unencrypted remote').not.toBe(
        'success',
      );
      // ...and it is the plaintext stop, whose snackbar advises disabling here too.
      await expect(
        pageB.locator('.mat-mdc-snack-bar-container', {
          hasText: translationText('F.SYNC.S.REMOTE_NOT_ENCRYPTED'),
        }),
      ).toBeVisible();

      // 4. B follows the advice: Sync settings -> Disable Encryption.
      await syncB.disableEncryptionForFileBased().catch(async (e: Error) => {
        throw new Error(
          `disabling encryption on B did not complete; snackbars: ` +
            `${JSON.stringify(await snackTexts(pageB))}; ${e.message.split('\n')[0]}`,
        );
      });

      // 5. B syncs again; both devices end with all three tasks.
      await syncB.triggerSync();
      expect(await waitForSyncComplete(pageB, syncB)).toBe('success');
      await syncA.triggerSync();
      expect(await waitForSyncComplete(clientA.page, syncA)).toBe('success');
      for (const page of [clientA.page, pageB]) {
        for (const title of [sharedTask, afterOffTask, localTask]) {
          await expect(page.locator(`task:has-text("${title}")`)).toBeVisible();
        }
      }
      expect(await remotePrefix(), 'remote stays unencrypted').toMatch(/^pf_C?\d/);
    } finally {
      await closeContextsSafely(clientA.context, contextB);
    }
  });
});
