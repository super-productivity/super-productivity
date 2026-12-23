import type { BrowserContext, Page } from '@playwright/test';
import { test, expect } from '../../fixtures/test.fixture';
import { WorkViewPage } from '../../pages/work-view.page';
import {
  createDropboxClient,
  enterDropboxAuthCode,
  setupDropbox,
  signInForDropboxSetup,
  skipDropboxSetupEncryption,
  syncDropboxNow,
  type DropboxClient,
} from '../../utils/dropbox-sync-client';
import { FakeDropbox } from '../../utils/fake-dropbox';
import { pendingOpCount } from '../../utils/file-sync-churn';
import { closeContextsSafely } from '../../utils/sync-helpers';
import { waitForStatePersistence } from '../../utils/waits';

/**
 * #12731: signing in to the same Dropbox account again used to count as a new
 * sync target. B then restarted from position 0 and, with an unsynced change, had
 * to choose "Keep local" or "Keep remote", which drops one side.
 */

const ACCOUNT = 'dbid:account-1';
const OTHER_ACCOUNT = 'dbid:account-2';

/** Presses "Re-authenticate"; the app syncs by itself about a second later. */
const signInAgain = async (c: DropboxClient, account: string): Promise<void> => {
  await c.sync.syncBtn.click({ button: 'right', noWaitAfter: true });
  const dialog = c.page.locator('dialog-sync-cfg');
  await expect(dialog).toBeVisible();
  await c.sync.expandAdvancedSettings();
  await dialog.getByRole('button', { name: 'Re-authenticate' }).click();
  await enterDropboxAuthCode(c.page, account);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
};

const addTask = async (c: DropboxClient, title: string): Promise<void> => {
  await c.work.addTask(title);
  await waitForStatePersistence(c.page);
};

const expectTasks = async (c: DropboxClient, titles: string[]): Promise<void> => {
  for (const title of titles) {
    await expect(c.page.locator('task', { hasText: title })).toBeVisible();
  }
  await expect(c.page.locator('task')).toHaveCount(titles.length);
};

/** Turns the stored sign-in into one made before the account was stored. */
const forgetStoredAccount = async (page: Page): Promise<void> => {
  await page.evaluate(
    () =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open('sup-sync');
        open.onerror = (): void => reject(open.error);
        open.onsuccess = (): void => {
          const db = open.result;
          const tx = db.transaction('credentials', 'readwrite');
          const store = tx.objectStore('credentials');
          const get = store.get('__sp_cred_Dropbox');
          get.onsuccess = (): void => {
            const cfg = { ...get.result };
            delete cfg.accountId;
            store.put(cfg, '__sp_cred_Dropbox');
          };
          tx.oncomplete = (): void => {
            db.close();
            resolve();
          };
        };
      }),
  );
  await page.reload();
  await new WorkViewPage(page).waitForTaskList();
};

test.describe('Dropbox sign-in with unsynced changes #12731', () => {
  let contexts: BrowserContext[];
  let dropbox: FakeDropbox;
  let a: DropboxClient;
  let b: DropboxClient;

  test.beforeEach(async ({ browser, baseURL }) => {
    test.setTimeout(180000);
    contexts = [];
    dropbox = new FakeDropbox();
    a = await createDropboxClient(browser, baseURL, contexts, dropbox);
    await addTask(a, 'Shared task');
    await setupDropbox(a, ACCOUNT);
    b = await createDropboxClient(browser, baseURL, contexts, dropbox);
    await setupDropbox(b, ACCOUNT);
    await expectTasks(b, ['Shared task']);
  });

  test.afterEach(async () => {
    await closeContextsSafely(...contexts);
  });

  const expectBothSidesKept = async (): Promise<void> => {
    await addTask(a, 'A meanwhile task');
    await syncDropboxNow(a);
    await addTask(b, 'B unsynced task');
    expect(await pendingOpCount(b.page)).toBeGreaterThan(0);

    await signInAgain(b, ACCOUNT);
    // Without the fix the sync after the sign-in ends in the conflict dialog.
    await expect
      .poll(
        async () =>
          (await b.page.locator('dialog-sync-conflict').isVisible())
            ? 'conflict'
            : await pendingOpCount(b.page),
        { timeout: 30000 },
      )
      .toBe(0);

    await syncDropboxNow(a);
    const all = ['Shared task', 'A meanwhile task', 'B unsynced task'];
    await expectTasks(a, all);
    await expectTasks(b, all);
  };

  test('same account: keeps both sides without asking', async () => {
    await expectBothSidesKept();
  });

  test('same account, first signed in before the account was stored: keeps both sides', async () => {
    await forgetStoredAccount(b.page);
    dropbox.expireAccessTokens();
    await syncDropboxNow(b);
    await expectBothSidesKept();
  });

  test('other account: still asks which side to keep', async ({ browser, baseURL }) => {
    const other = await createDropboxClient(browser, baseURL, contexts, dropbox);
    await addTask(other, 'Other account task');
    await setupDropbox(other, OTHER_ACCOUNT);

    await addTask(b, 'B unsynced task');
    await signInAgain(b, OTHER_ACCOUNT);
    await expect(b.page.locator('dialog-sync-conflict')).toBeVisible({ timeout: 30000 });
    expect(await pendingOpCount(b.page)).toBeGreaterThan(0);
  });
});

test.describe('Dropbox first setup', () => {
  const contexts: BrowserContext[] = [];

  test.afterEach(async () => {
    await closeContextsSafely(...contexts.splice(0));
  });

  test('does not sync before the encryption question is answered', async ({
    browser,
    baseURL,
  }) => {
    const client = await createDropboxClient(
      browser,
      baseURL,
      contexts,
      new FakeDropbox(),
    );
    const pageErrors: string[] = [];
    client.page.on('pageerror', ({ message }) => pageErrors.push(message));
    await addTask(client, 'First task');
    await signInForDropboxSetup(client, ACCOUNT);

    // The app used to sync one second after the sign-in, without a saved provider.
    await client.page.waitForTimeout(2500);
    expect(pageErrors).toEqual([]);

    await skipDropboxSetupEncryption(client);
    await expectTasks(client, ['First task']);
  });
});
