import { expect, test } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';

/**
 * "Enable Encryption" and "Change Password" in the sync settings delete everything
 * on the server and upload this device's state instead. Without a sync right before,
 * that dropped what this device had not downloaded, for every device.
 */
test.describe('@supersync Encryption change on a stale device', () => {
  let clients: SimulatedE2EClient[];

  test.beforeEach(() => {
    test.setTimeout(180000);
    clients = [];
  });

  test.afterEach(async () => {
    for (const client of clients) await closeClient(client);
  });

  test('Enable Encryption asks for the password of an encrypted account', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    const config = getSuperSyncConfig(await createTestUser(testRunId));
    const accountTask = `Account-${testRunId}`;

    const a = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
    clients.push(a);
    await a.sync.setupSuperSync(config);
    await a.workView.addTask(accountTask);
    await a.sync.syncAndWait();

    // B closes the prompt for the account's password. Its settings then offer to
    // enable encryption, as B does not know that the account is encrypted.
    const b = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
    clients.push(b);
    await b.sync.setupSuperSync({
      ...config,
      isEncryptionEnabled: false,
      waitForInitialSync: false,
    });
    const passwordPrompt = b.page.locator('dialog-enter-encryption-password');
    await expect(passwordPrompt).toBeVisible({ timeout: 30000 });
    await passwordPrompt.getByRole('button', { name: 'Cancel' }).click();
    await expect(passwordPrompt).toBeHidden();

    await b.sync.openSuperSyncSettings();
    await b.sync.enableEncryptionBtn.click();
    const enableDialog = b.page.locator('dialog-enable-encryption');
    const newPasswords = enableDialog.locator('input');
    const enableBtn = enableDialog.locator('button[mat-flat-button]');
    await expect(async () => {
      await newPasswords.nth(0).fill(config.password!);
      await newPasswords.nth(1).fill(config.password!);
      await expect(enableBtn).toBeEnabled({ timeout: 1000 });
    }).toPass({ timeout: 10000 });
    await enableBtn.click();

    await expect(enableDialog).toBeHidden({ timeout: 30000 });
    await a.sync.syncAndWait();
    await waitForTask(a.page, accountTask);

    await expect(passwordPrompt).toBeVisible();
    await passwordPrompt.locator('input').fill(config.password!);
    await passwordPrompt.locator('button[mat-flat-button][color="primary"]').click();
    await waitForTask(b.page, accountTask);
  });

  test('Change Password keeps a task that another device synced', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    const config = getSuperSyncConfig(await createTestUser(testRunId));
    const newPassword = `new-password-${testRunId}`;
    const sharedTask = `Shared-${testRunId}`;
    const peerTask = `Peer-${testRunId}`;

    const a = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
    clients.push(a);
    await a.sync.setupSuperSync(config);
    await a.workView.addTask(sharedTask);
    await a.sync.syncAndWait();

    const b = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
    clients.push(b);
    await b.sync.setupSuperSync(config);
    await b.sync.syncAndWait();
    await waitForTask(b.page, sharedTask);
    await b.workView.addTask(peerTask);
    await b.sync.syncAndWait();

    // Precondition: A has not downloaded B's task when it changes the password.
    await expect(a.page.locator(`task:has-text("${peerTask}")`)).toHaveCount(0);
    await a.sync.changeEncryptionPassword(newPassword);

    // A fresh device sees exactly what the account now holds.
    const c = await createSimulatedClient(browser, baseURL!, 'C', testRunId);
    clients.push(c);
    await c.sync.setupSuperSync({ ...config, password: newPassword });
    await c.sync.syncAndWait();
    await waitForTask(c.page, sharedTask);
    await waitForTask(c.page, peerTask);
  });
});
