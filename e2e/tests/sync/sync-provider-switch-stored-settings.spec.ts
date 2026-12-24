import { type Locator, type Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { passSyncSignInDialog } from '../../utils/sync-helpers';

// Never resolves: the route below aborts every request to it.
const HOST = 'e2e.invalid';

type Fields = Record<string, string>;

const NEXTCLOUD: Fields = {
  serverUrl: `https://cloud.${HOST}`,
  userName: 'cloud-user',
  password: 'cloud-pass',
  syncFolderPath: 'my-cloud-folder',
};
const WEBDAV: Fields = {
  baseUrl: `https://dav.${HOST}/`,
  userName: 'dav-user',
  password: 'dav-pass',
  syncFolderPath: 'my-dav-folder',
};
const SUPER_SYNC: Fields = {
  baseUrl: `https://sync.${HOST}`,
  accessToken: 'e2e-stored-token',
};

const cfgDialog = (page: Page): Locator => page.locator('dialog-sync-cfg');

/** Formly ids end with `_<key>_<index>`; only the chosen provider is rendered. */
const field = (page: Page, key: string): Locator =>
  cfgDialog(page).locator(`input[id*="_${key}_"]`);

const openDialog = async (page: Page): Promise<void> => {
  await page.locator('button.sync-btn').first().click({ button: 'right' });
  await passSyncSignInDialog(page);
};

const pickProvider = async (page: Page, name: string): Promise<void> => {
  await cfgDialog(page).locator('mat-select').first().click();
  await page.locator('mat-option').filter({ hasText: name }).click();
  await expect(page.locator('mat-option')).toHaveCount(0);
};

const expandAdvanced = async (page: Page): Promise<void> => {
  const header = cfgDialog(page).locator('.collapsible-header');
  await header.click();
};

const save = async (page: Page): Promise<void> => {
  await cfgDialog(page).locator('mat-dialog-actions button[mat-flat-button]').click();
  // First setup of a file provider offers encryption; later saves don't.
  const skip = page.locator('.e2e-setup-encrypt-skip');
  await expect(async () => {
    if (await skip.isVisible()) await skip.click();
    await expect(cfgDialog(page)).toBeHidden({ timeout: 500 });
  }).toPass();
};

const setUp = async (page: Page, name: string, values: Fields): Promise<void> => {
  await openDialog(page);
  await pickProvider(page, name);
  for (const [key, value] of Object.entries(values)) {
    await field(page, key).fill(value);
  }
  await save(page);
};

const expectShown = async (page: Page, values: Fields): Promise<void> => {
  for (const [key, value] of Object.entries(values)) {
    await expect(field(page, key)).toHaveValue(value);
  }
};

const storedCfg = (page: Page, providerId: string): Promise<Fields> =>
  page.evaluate(
    (id) =>
      new Promise<Fields>((resolve, reject) => {
        const open = indexedDB.open('sup-sync');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const get = db
            .transaction('credentials')
            .objectStore('credentials')
            .get(`__sp_cred_${id}`);
          get.onerror = () => reject(get.error);
          get.onsuccess = () => {
            db.close();
            resolve(get.result as Fields);
          };
        };
      }),
    providerId,
  );

test.describe('Switching to a sync provider that was configured earlier', () => {
  test.beforeEach(async ({ page, workViewPage }) => {
    await page.context().route(`**://*.${HOST}/**`, (route) => route.abort());
    await workViewPage.waitForTaskList();
  });

  test('shows and keeps the stored file provider settings', async ({ page }) => {
    await setUp(page, 'Nextcloud', NEXTCLOUD);
    await setUp(page, 'WebDAV', WEBDAV);

    await openDialog(page);
    await expectShown(page, WEBDAV);
    await pickProvider(page, 'Nextcloud');
    await expectShown(page, NEXTCLOUD);
    // Loading the settings must not take the keyboard focus away.
    await expect(cfgDialog(page).locator('mat-select').first()).toBeFocused();
    await save(page);

    expect(await storedCfg(page, 'Nextcloud')).toMatchObject(NEXTCLOUD);
    expect(await storedCfg(page, 'WebDAV')).toMatchObject(WEBDAV);
  });

  test('keeps the stored SuperSync server when only the token is replaced', async ({
    page,
  }) => {
    await openDialog(page);
    await pickProvider(page, 'SuperSync');
    await field(page, 'accessToken').fill(SUPER_SYNC.accessToken);
    await expandAdvanced(page);
    await field(page, 'baseUrl').fill(SUPER_SYNC.baseUrl);
    await save(page);
    await setUp(page, 'WebDAV', WEBDAV);

    // Only the token is replaced; the custom server must not become the default.
    await openDialog(page);
    await pickProvider(page, 'SuperSync');
    await field(page, 'accessToken').fill('e2e-new-token');
    await save(page);

    expect(await storedCfg(page, 'SuperSync')).toMatchObject({
      ...SUPER_SYNC,
      accessToken: 'e2e-new-token',
    });
  });

  test('keeps unsaved edits when switching back and forth', async ({ page }) => {
    await setUp(page, 'Nextcloud', NEXTCLOUD);
    await setUp(page, 'WebDAV', WEBDAV);

    await openDialog(page);
    await field(page, 'syncFolderPath').fill('edited-dav-folder');
    await expandAdvanced(page);
    const manualOnly = cfgDialog(page).getByRole('checkbox', { name: /manual/i });
    await manualOnly.check();
    await pickProvider(page, 'Nextcloud');
    await expectShown(page, NEXTCLOUD);
    await expect(manualOnly).toBeChecked();
    await field(page, 'syncFolderPath').fill('edited-cloud-folder');

    await pickProvider(page, 'WebDAV');
    await expectShown(page, { ...WEBDAV, syncFolderPath: 'edited-dav-folder' });
    await pickProvider(page, 'Nextcloud');
    await expectShown(page, { ...NEXTCLOUD, syncFolderPath: 'edited-cloud-folder' });
    await expect(manualOnly).toBeChecked();
    await save(page);

    expect(await storedCfg(page, 'Nextcloud')).toMatchObject({
      ...NEXTCLOUD,
      syncFolderPath: 'edited-cloud-folder',
    });
    // Edits of a provider that was not saved are dropped, as before.
    expect(await storedCfg(page, 'WebDAV')).toMatchObject(WEBDAV);
  });
});
