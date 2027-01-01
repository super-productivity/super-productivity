import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { SyncPage } from '../pages/sync.page';
import { WorkViewPage } from '../pages/work-view.page';
import type { FakeDropbox } from './fake-dropbox';
import { pendingOpCount } from './file-sync-churn';
import { passSyncSignInDialog, setupSyncClient } from './sync-helpers';

export interface DropboxClient {
  page: Page;
  sync: SyncPage;
  work: WorkViewPage;
}

export const createDropboxClient = async (
  browser: Browser,
  baseURL: string | undefined,
  contexts: BrowserContext[],
  dropbox: FakeDropbox,
): Promise<DropboxClient> => {
  const { context, page } = await setupSyncClient(browser, baseURL);
  contexts.push(context);
  await dropbox.attach(context);
  const work = new WorkViewPage(page);
  await work.waitForTaskList();
  return { page, sync: new SyncPage(page), work };
};

export const enterDropboxAuthCode = async (
  page: Page,
  account: string,
): Promise<void> => {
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
const syncAfter = async (
  c: DropboxClient,
  trigger: () => Promise<void>,
): Promise<void> => {
  const response = c.page.waitForResponse(/dropboxapi\.com\/2\/files\//);
  await trigger();
  await response;
  await expect(c.sync.syncSpinner).toBeHidden({ timeout: 30000 });
  await expect(c.sync.syncConfirmedIcon).toBeVisible({ timeout: 30000 });
  await expect.poll(() => pendingOpCount(c.page)).toBe(0);
};

export const syncDropboxNow = (c: DropboxClient): Promise<void> =>
  syncAfter(c, () => c.sync.syncBtn.click());

/** Stops at the encryption question: signed in, but the provider is not saved yet. */
export const signInForDropboxSetup = async (
  c: DropboxClient,
  account: string,
): Promise<void> => {
  await c.sync.syncBtn.click();
  await passSyncSignInDialog(c.page);
  await c.sync.providerSelect.click();
  await c.page.locator('mat-option', { hasText: 'Dropbox' }).click();
  await c.sync.saveBtn.click();
  await enterDropboxAuthCode(c.page, account);
  await expect(c.page.locator('.e2e-setup-encrypt-skip')).toBeVisible();
};

export const skipDropboxSetupEncryption = async (c: DropboxClient): Promise<void> => {
  await syncAfter(c, () => c.page.locator('.e2e-setup-encrypt-skip').click());
  await expect(c.page.locator('dialog-sync-cfg')).toBeHidden();
};

export const setupDropbox = async (c: DropboxClient, account: string): Promise<void> => {
  await signInForDropboxSetup(c, account);
  await skipDropboxSetupEncryption(c);
};
