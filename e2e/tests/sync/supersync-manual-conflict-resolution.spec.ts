import type { Browser } from '@playwright/test';
import { expect, test } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  getTaskElement,
  renameTask,
  type SimulatedE2EClient,
  waitForTask,
} from '../../utils/supersync-helpers';

const setUpManualConflict = async (
  browser: Browser,
  baseURL: string,
  testRunId: string,
  manualClientName: 'A' | 'B',
  localWinsLww: boolean,
  clients: SimulatedE2EClient[],
): Promise<{
  manualClient: SimulatedE2EClient;
  otherClient: SimulatedE2EClient;
  remoteTitle: string;
  localTitle: string;
}> => {
  const config = getSuperSyncConfig(await createTestUser(testRunId));
  const clientA = await createSimulatedClient(browser, baseURL, 'A', testRunId);
  clients.push(clientA);
  const clientB = await createSimulatedClient(browser, baseURL, 'B', testRunId);
  clients.push(clientB);

  await clientA.sync.setupSuperSync(config);
  await clientB.sync.setupSuperSync(config);

  const manualClient = manualClientName === 'A' ? clientA : clientB;
  const otherClient = manualClientName === 'A' ? clientB : clientA;
  const settingsDialog = await manualClient.sync.openSuperSyncSettings();
  const advancedHeader = settingsDialog.locator(
    'formly-collapsible .collapsible-header:has-text("Advanced")',
  );
  const advancedPanel = settingsDialog
    .locator('formly-collapsible .collapsible-panel')
    .first();
  await advancedHeader.waitFor({ state: 'visible', timeout: 5000 });
  if (!(await advancedPanel.isVisible().catch(() => false))) {
    await advancedHeader.click();
  }
  await advancedPanel.waitFor({ state: 'visible', timeout: 5000 });
  const autoResolveCheckbox = settingsDialog.getByRole('checkbox', {
    name: 'Automatically resolve sync conflicts',
  });
  await expect(autoResolveCheckbox).toBeChecked();
  await autoResolveCheckbox.uncheck();
  await manualClient.sync.saveBtn.click();
  await expect(settingsDialog).toBeHidden();
  await manualClient.sync.syncAndWait();

  const taskName = `Manual-conflict-${testRunId}`;
  const remoteTitle = `${taskName}-remote`;
  const localTitle = `${taskName}-local`;
  await clientA.workView.addTask(taskName);
  await clientA.sync.syncAndWait();
  await clientB.sync.syncAndWait();
  await waitForTask(clientB.page, taskName);

  const remoteClient = manualClient === clientA ? clientB : clientA;
  if (localWinsLww) {
    await renameTask(remoteClient, taskName, remoteTitle);
    await remoteClient.page.waitForTimeout(500);
    await renameTask(manualClient, taskName, localTitle);
  } else {
    await renameTask(manualClient, taskName, localTitle);
    await manualClient.page.waitForTimeout(500);
    await renameTask(remoteClient, taskName, remoteTitle);
  }
  await remoteClient.sync.syncAndWait();

  return { manualClient, otherClient, remoteTitle, localTitle };
};

test.describe('@supersync manual conflict resolution', () => {
  test('lets the user keep remote changes instead of the newer local edit', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.slow();
    const clients: SimulatedE2EClient[] = [];
    try {
      const setup = await setUpManualConflict(
        browser,
        baseURL!,
        testRunId,
        'B',
        true,
        clients,
      );

      await setup.manualClient.sync.syncAndWait({ conflictDialog: 'remote' });

      await expect(getTaskElement(setup.manualClient, setup.remoteTitle)).toHaveCount(1);
      await expect(getTaskElement(setup.manualClient, setup.localTitle)).toHaveCount(0);
      await setup.otherClient.sync.syncAndWait();
      await expect(getTaskElement(setup.otherClient, setup.remoteTitle)).toHaveCount(1);
    } finally {
      for (const client of clients) {
        await closeClient(client);
      }
    }
  });

  test('lets the user keep local changes and upload them to the other device', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.slow();
    const clients: SimulatedE2EClient[] = [];
    try {
      const setup = await setUpManualConflict(
        browser,
        baseURL!,
        testRunId,
        'A',
        false,
        clients,
      );

      await setup.manualClient.sync.syncAndWait({ conflictDialog: 'local' });

      await expect(getTaskElement(setup.manualClient, setup.localTitle)).toHaveCount(1);
      await setup.otherClient.sync.syncAndWait();
      await expect(getTaskElement(setup.otherClient, setup.localTitle)).toHaveCount(1);
      await expect(getTaskElement(setup.otherClient, setup.remoteTitle)).toHaveCount(0);
    } finally {
      for (const client of clients) {
        await closeClient(client);
      }
    }
  });
});
