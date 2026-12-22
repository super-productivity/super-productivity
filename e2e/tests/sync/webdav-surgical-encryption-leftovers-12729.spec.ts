import type { APIRequestContext, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/webdav.fixture';
import { SyncPage } from '../../pages/sync.page';
import { WorkViewPage } from '../../pages/work-view.page';
import {
  closeContextsSafely,
  createSyncFolder,
  generateSyncFolderName,
  setupSyncClient,
  waitForSyncComplete,
  WEBDAV_CONFIG_TEMPLATE,
} from '../../utils/sync-helpers';
import { waitForStatePersistence } from '../../utils/waits';

/**
 * #12729: with Surgical sync the full snapshot sits in
 * `sync-state__<version>__<random>.json`. Only `sync-ops.json` knows that name, so
 * replacing it without removing the snapshot leaves the old copy on the remote for
 * good: in plain text after turning encryption on, under the old password after
 * changing it.
 */
const headers = {
  Authorization: `Basic ${Buffer.from(
    `${WEBDAV_CONFIG_TEMPLATE.username}:${WEBDAV_CONFIG_TEMPLATE.password}`,
  ).toString('base64')}`,
};
const SNAPSHOT_FILE = /^sync-state__/;
const FIRST_PASSWORD = 'first-password-123';
const SECOND_PASSWORD = 'second-password-456';

/** Every file in the sync folder with its content; the app itself cannot list them. */
const readRemoteFiles = async (
  request: APIRequestContext,
  folderUrl: string,
): Promise<Record<string, string>> => {
  const listing = await request.fetch(folderUrl, {
    method: 'PROPFIND',
    headers: { ...headers, Depth: '1' },
  });
  expect(listing.status()).toBe(207);
  const folderPath = new URL(folderUrl).pathname;
  const names = [...(await listing.text()).matchAll(/<[^>]*href>([^<]+)</gi)]
    .map(([, href]) => decodeURIComponent(new URL(href, folderUrl).pathname))
    // The listing starts with the folder itself, with or without its last slash.
    .filter((path) => `${path.replace(/\/$/, '')}/` !== folderPath)
    .map((path) => path.slice(folderPath.length));
  const files: Record<string, string> = {};
  for (const name of names) {
    const response = await request.get(`${folderUrl}${name}`, { headers });
    expect(response.ok(), name).toBe(true);
    files[name] = await response.text();
  }
  return files;
};

const snapshotFiles = (files: Record<string, string>): string[] =>
  Object.keys(files).filter((name) => SNAPSHOT_FILE.test(name));

const changePassword = async (page: Page, sync: SyncPage): Promise<void> => {
  await sync.syncBtn.click({ button: 'right', noWaitAfter: true });
  await page.locator('.e2e-change-password-btn button').click();
  const dialog = page.locator('dialog-change-encryption-password');
  await dialog.locator('input[name="newPassword"]').fill(SECOND_PASSWORD);
  await dialog.locator('input[name="confirmPassword"]').fill(SECOND_PASSWORD);
  await dialog.locator('mat-dialog-actions button[mat-flat-button]').click();
  await dialog.waitFor({ state: 'hidden', timeout: 60000 });
};

test.describe('@webdav @encryption Surgical sync leaves no old snapshot behind', () => {
  test.beforeEach(async ({ webdavServerUp }) => {
    void webdavServerUp;
  });

  test('turning on encryption leaves nothing readable, and a second device can join', async ({
    browser,
    baseURL,
    request,
  }) => {
    test.slow();
    const folder = generateSyncFolderName('surgical-encrypt');
    const folderUrl = `${WEBDAV_CONFIG_TEMPLATE.baseUrl}${folder}/DEV/`;
    const config = {
      ...WEBDAV_CONFIG_TEMPLATE,
      syncFolderPath: `/${folder}`,
      isUseSplitSyncFiles: true,
    };
    const secretTask = `Secret-${folder}`;
    await createSyncFolder(request, folder);
    const a = await setupSyncClient(browser, baseURL);
    let b: Awaited<ReturnType<typeof setupSyncClient>> | undefined;
    try {
      const work = new WorkViewPage(a.page);
      const sync = new SyncPage(a.page);
      await work.waitForTaskList();
      await work.addTask(secretTask);
      await waitForStatePersistence(a.page);
      await sync.setupWebdavSync(config);
      await waitForSyncComplete(a.page, sync);

      const before = await readRemoteFiles(request, folderUrl);
      expect(snapshotFiles(before)).toHaveLength(1);
      expect(before[snapshotFiles(before)[0]]).toContain(secretTask);
      // A compaction (over 500 changes) backs up sync-state.json like this.
      const backup = await request.put(`${folderUrl}sync-state.json.bak`, {
        headers,
        data: before['sync-state.json'],
      });
      expect(backup.ok()).toBe(true);

      await sync.enableEncryption(FIRST_PASSWORD);

      const after = await readRemoteFiles(request, folderUrl);
      expect(Object.keys(after)).toContain('sync-ops.json');
      expect(
        Object.keys(after).filter((name) => after[name].includes(secretTask)),
        'files that are readable without the password',
      ).toEqual([]);
      expect(snapshotFiles(after)).toEqual([]);

      b = await setupSyncClient(browser, baseURL);
      const syncB = new SyncPage(b.page);
      await new WorkViewPage(b.page).waitForTaskList();
      await syncB.setupWebdavSync({
        ...config,
        encryptAtSetup: true,
        encryptionPassword: FIRST_PASSWORD,
      });
      await waitForSyncComplete(b.page, syncB);
      await expect(b.page.locator('task', { hasText: secretTask })).toBeVisible();
    } finally {
      await closeContextsSafely(a.context, b?.context);
    }
  });

  test('changing the password removes the snapshot under the old password', async ({
    browser,
    baseURL,
    request,
  }) => {
    test.slow();
    const folder = generateSyncFolderName('surgical-password');
    const folderUrl = `${WEBDAV_CONFIG_TEMPLATE.baseUrl}${folder}/DEV/`;
    await createSyncFolder(request, folder);
    const a = await setupSyncClient(browser, baseURL);
    try {
      const work = new WorkViewPage(a.page);
      const sync = new SyncPage(a.page);
      await work.waitForTaskList();
      await work.addTask(`Secret-${folder}`);
      await waitForStatePersistence(a.page);
      await sync.setupWebdavSync({
        ...WEBDAV_CONFIG_TEMPLATE,
        syncFolderPath: `/${folder}`,
        isUseSplitSyncFiles: true,
        encryptAtSetup: true,
        encryptionPassword: FIRST_PASSWORD,
      });
      await waitForSyncComplete(a.page, sync);
      const before = await readRemoteFiles(request, folderUrl);
      expect(snapshotFiles(before)).toHaveLength(1);

      await changePassword(a.page, sync);

      const after = await readRemoteFiles(request, folderUrl);
      expect(after['sync-ops.json']).toBeTruthy();
      expect(after['sync-ops.json']).not.toBe(before['sync-ops.json']);
      expect(snapshotFiles(after)).toEqual([]);
    } finally {
      await closeContextsSafely(a.context);
    }
  });
});
