import type { Browser, BrowserContext, Page } from '@playwright/test';
import { test, expect } from '../../fixtures/test.fixture';
import { SyncPage } from '../../pages/sync.page';
import { WorkViewPage } from '../../pages/work-view.page';
import { FakeDropbox } from '../../utils/fake-dropbox';
import { pendingOpCount } from '../../utils/file-sync-churn';
import {
  closeContextsSafely,
  passSyncSignInDialog,
  setupSyncClient,
} from '../../utils/sync-helpers';
import { waitForStatePersistence } from '../../utils/waits';

/**
 * #12731: signing in to the same Dropbox account again used to count as a new
 * sync target. B then restarted from position 0 and, with an unsynced change, had
 * to choose "Keep local" or "Keep remote", which drops one side.
 */

const ACCOUNT = 'dbid:account-1';
const OTHER_ACCOUNT = 'dbid:account-2';

interface Client {
  page: Page;
  sync: SyncPage;
  work: WorkViewPage;
}

const createClient = async (
  browser: Browser,
  baseURL: string | undefined,
  contexts: BrowserContext[],
  dropbox: FakeDropbox,
): Promise<Client> => {
  const { context, page } = await setupSyncClient(browser, baseURL);
  contexts.push(context);
  await dropbox.attach(context);
  const work = new WorkViewPage(page);
  await work.waitForTaskList();
  return { page, sync: new SyncPage(page), work };
};

const enterAuthCode = async (page: Page, account: string): Promise<void> => {
  const dialog = page.locator('dialog-get-and-enter-auth-code');
  const saveBtn = dialog.locator('button[mat-flat-button]');
  // A fill right after the dialog opens can land before ngModel is connected. The
  // code then never reaches the model and Save stays disabled, so fill again.
  await expect(async () => {
    await dialog.locator('input').fill('');
    await dialog.locator('input').fill(account);
    await expect(saveBtn).toBeEnabled({ timeout: 1000 });
  }).toPass({ timeout: 15000 });
  await saveBtn.click();
  await expect(dialog).toBeHidden();
};

/** SyncPage only knows the file names of WebDAV and the SuperSync endpoints. */
const syncAfter = async (c: Client, trigger: () => Promise<void>): Promise<void> => {
  const response = c.page.waitForResponse(/dropboxapi\.com\/2\/files\//);
  await trigger();
  await response;
  await expect(c.sync.syncSpinner).toBeHidden({ timeout: 30000 });
  await expect(c.sync.syncConfirmedIcon).toBeVisible({ timeout: 30000 });
  await expect.poll(() => pendingOpCount(c.page)).toBe(0);
};

const syncNow = (c: Client): Promise<void> => syncAfter(c, () => c.sync.syncBtn.click());

/** Stops at the encryption question: signed in, but the provider is not saved yet. */
const signInForSetup = async (c: Client, account: string): Promise<void> => {
  await c.sync.syncBtn.click();
  await passSyncSignInDialog(c.page);
  await c.sync.providerSelect.click();
  await c.page.locator('mat-option', { hasText: 'Dropbox' }).click();
  await c.sync.saveBtn.click();
  await enterAuthCode(c.page, account);
  await expect(c.page.locator('.e2e-setup-encrypt-skip')).toBeVisible();
};

const skipEncryption = async (c: Client): Promise<void> => {
  await syncAfter(c, () => c.page.locator('.e2e-setup-encrypt-skip').click());
  await expect(c.page.locator('dialog-sync-cfg')).toBeHidden();
};

const setupDropbox = async (c: Client, account: string): Promise<void> => {
  await signInForSetup(c, account);
  await skipEncryption(c);
};

/** Presses "Re-authenticate"; the app syncs by itself about a second later. */
const signInAgain = async (c: Client, account: string): Promise<void> => {
  await c.sync.syncBtn.click({ button: 'right', noWaitAfter: true });
  const dialog = c.page.locator('dialog-sync-cfg');
  await expect(dialog).toBeVisible();
  await c.sync.expandAdvancedSettings();
  await dialog.getByRole('button', { name: 'Re-authenticate' }).click();
  await enterAuthCode(c.page, account);
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
};

const addTask = async (c: Client, title: string): Promise<void> => {
  await c.work.addTask(title);
  await waitForStatePersistence(c.page);
};

const expectTasks = async (c: Client, titles: string[]): Promise<void> => {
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
  let a: Client;
  let b: Client;

  test.beforeEach(async ({ browser, baseURL }) => {
    test.setTimeout(180000);
    contexts = [];
    dropbox = new FakeDropbox();
    a = await createClient(browser, baseURL, contexts, dropbox);
    await addTask(a, 'Shared task');
    await setupDropbox(a, ACCOUNT);
    b = await createClient(browser, baseURL, contexts, dropbox);
    await setupDropbox(b, ACCOUNT);
    await expectTasks(b, ['Shared task']);
  });

  test.afterEach(async () => {
    await closeContextsSafely(...contexts);
  });

  const expectBothSidesKept = async (): Promise<void> => {
    await addTask(a, 'A meanwhile task');
    await syncNow(a);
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

    await syncNow(a);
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
    await syncNow(b);
    await expectBothSidesKept();
  });

  test('other account: still asks which side to keep', async ({ browser, baseURL }) => {
    const other = await createClient(browser, baseURL, contexts, dropbox);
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
    const client = await createClient(browser, baseURL, contexts, new FakeDropbox());
    const pageErrors: string[] = [];
    client.page.on('pageerror', ({ message }) => pageErrors.push(message));
    await addTask(client, 'First task');
    await signInForSetup(client, ACCOUNT);

    // The app used to sync one second after the sign-in, without a saved provider.
    await client.page.waitForTimeout(2500);
    expect(pageErrors).toEqual([]);

    await skipEncryption(client);
    await expectTasks(client, ['First task']);
  });
});
