import type { APIRequestContext, Browser, BrowserContext, Page } from '@playwright/test';
import { test, expect } from '../../fixtures/webdav.fixture';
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
import { pendingOpCount } from '../../utils/file-sync-churn';

/**
 * #12692: a new WebDAV password for the same URL, user and folder used to count
 * as a new sync target. B then restarted from position 0 and, with an unsynced
 * change, had to choose "Keep local" or "Keep remote", which drops one side.
 */

const OLD_PASSWORD = WEBDAV_CONFIG_TEMPLATE.password;
const MISTYPED_PASSWORD = 'mistyped-password';
const NEW_PASSWORD = 'rotated-password';

const basicAuth = (password: string): string =>
  'Basic ' +
  Buffer.from(`${WEBDAV_CONFIG_TEMPLATE.username}:${password}`).toString('base64');

/**
 * Plays a server whose password was changed, for this page only: the old one gets
 * a 401, as does a mistyped one. The new one is swapped back on the way out, because the shared test
 * server's real password can't change.
 */
const rotateServerPassword = async (page: Page): Promise<string[]> => {
  const rejected: string[] = [];
  await page.route(`${WEBDAV_CONFIG_TEMPLATE.baseUrl}**`, async (route) => {
    const headers = route.request().headers();
    if (headers['authorization'] === basicAuth(NEW_PASSWORD)) {
      await route.continue({
        headers: {
          ...headers,
          authorization: basicAuth(OLD_PASSWORD),
        },
      });
      return;
    }
    rejected.push(headers['authorization']);
    await route.fulfill({
      status: 401,
      // eslint-disable-next-line @typescript-eslint/naming-convention
      headers: { 'access-control-allow-origin': '*' },
      body: '',
    });
  });
  return rejected;
};

interface Client {
  page: Page;
  sync: SyncPage;
  work: WorkViewPage;
}

interface Folder {
  syncFolderPath: string;
}

const newFolder = async (request: APIRequestContext, name: string): Promise<Folder> => {
  const folder = generateSyncFolderName(name);
  await createSyncFolder(request, folder);
  return { syncFolderPath: `/${folder}` };
};

/** Both clients synced once; then B's password stops working and B adds a task. */
const setupPendingBehindOldPassword = async (
  browser: Browser,
  baseURL: string | undefined,
  contexts: BrowserContext[],
  folder: Folder,
): Promise<{ a: Client; b: Client; rejected: string[] }> => {
  const config = { ...WEBDAV_CONFIG_TEMPLATE, ...folder };
  const client = async (): Promise<Client> => {
    const { context, page } = await setupSyncClient(browser, baseURL);
    contexts.push(context);
    const work = new WorkViewPage(page);
    await work.waitForTaskList();
    return { page, sync: new SyncPage(page), work };
  };

  const a = await client();
  await a.work.addTask('Shared task');
  await waitForStatePersistence(a.page);
  await a.sync.setupWebdavSync(config);
  expect(await waitForSyncComplete(a.page, a.sync)).toBe('success');

  const b = await client();
  await b.sync.setupWebdavSync(config);
  expect(await waitForSyncComplete(b.page, b.sync)).toBe('success');
  await expect(b.page.locator('task', { hasText: 'Shared task' })).toBeVisible();

  const rejected = await rotateServerPassword(b.page);
  await b.work.addTask('B unsynced task');
  await waitForStatePersistence(b.page);
  await b.sync.triggerSync();
  await expect.poll(() => rejected).toContain(basicAuth(OLD_PASSWORD));
  expect(await pendingOpCount(b.page)).toBeGreaterThan(0);
  return { a, b, rejected };
};

const addTaskAndSync = async (c: Client, title: string): Promise<void> => {
  await c.work.addTask(title);
  await waitForStatePersistence(c.page);
  await c.sync.triggerSync();
  expect(await waitForSyncComplete(c.page, c.sync)).toBe('success');
};

test.describe('@webdav password change with unsynced changes #12692', () => {
  test.beforeEach(async ({ webdavServerUp }) => {
    expect(webdavServerUp).toBe(true);
  });

  test('same folder: keeps both sides without asking, also after a mistyped password', async ({
    browser,
    baseURL,
    request,
  }) => {
    test.setTimeout(180000);
    const contexts: BrowserContext[] = [];
    try {
      const folder = await newFolder(request, 'password-change');
      const { a, b, rejected } = await setupPendingBehindOldPassword(
        browser,
        baseURL,
        contexts,
        folder,
      );
      await addTaskAndSync(a, 'A meanwhile task');

      await b.sync.setupWebdavSync(
        { ...WEBDAV_CONFIG_TEMPLATE, ...folder, password: MISTYPED_PASSWORD },
        { isReconfigure: true },
      );
      await expect.poll(() => rejected).toContain(basicAuth(MISTYPED_PASSWORD));

      // Saving starts the sync. Without the fix it ends in 'conflict'.
      await b.sync.setupWebdavSync(
        { ...WEBDAV_CONFIG_TEMPLATE, ...folder, password: NEW_PASSWORD },
        { isReconfigure: true },
      );
      expect(await waitForSyncComplete(b.page, b.sync)).toBe('success');
      await expect(b.page.locator('task', { hasText: 'A meanwhile task' })).toBeVisible();
      expect(await pendingOpCount(b.page)).toBe(0);

      await a.sync.triggerSync();
      expect(await waitForSyncComplete(a.page, a.sync)).toBe('success');
      for (const { page } of [a, b]) {
        for (const title of ['Shared task', 'A meanwhile task', 'B unsynced task']) {
          await expect(page.locator('task', { hasText: title })).toBeVisible();
        }
        await expect(page.locator('task')).toHaveCount(3);
      }
    } finally {
      await closeContextsSafely(...contexts);
    }
  });

  test('other folder: still asks which side to keep', async ({
    browser,
    baseURL,
    request,
  }) => {
    test.setTimeout(180000);
    const contexts: BrowserContext[] = [];
    try {
      const { a, b } = await setupPendingBehindOldPassword(
        browser,
        baseURL,
        contexts,
        await newFolder(request, 'password-change-old'),
      );
      const otherFolder = await newFolder(request, 'password-change-other');
      await a.sync.setupWebdavSync(
        { ...WEBDAV_CONFIG_TEMPLATE, ...otherFolder },
        { isReconfigure: true },
      );
      expect(await waitForSyncComplete(a.page, a.sync)).toBe('success');
      await addTaskAndSync(a, 'Other folder task');

      await b.sync.setupWebdavSync(
        { ...WEBDAV_CONFIG_TEMPLATE, ...otherFolder, password: NEW_PASSWORD },
        { isReconfigure: true },
      );
      expect(
        await waitForSyncComplete(b.page, b.sync, 30000, { expectConflict: true }),
      ).toBe('conflict');
      expect(await pendingOpCount(b.page)).toBeGreaterThan(0);
    } finally {
      await closeContextsSafely(...contexts);
    }
  });
});
