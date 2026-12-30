import { test, expect } from '../../fixtures/supersync.fixture';
import {
  createTestUser,
  getSuperSyncConfig,
  createSimulatedClient,
  closeClient,
  seedSuperSyncCredentials,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { countServerOpsOfType } from '../../utils/audit-error-paths-helpers';
import {
  WEBDAV_CONFIG_TEMPLATE,
  createSyncFolder,
  generateSyncFolderName,
  setupSyncClient,
  waitForSyncComplete,
  closeContextsSafely,
} from '../../utils/sync-helpers';
import { SyncPage } from '../../pages/sync.page';
import { SuperSyncPage } from '../../pages/supersync.page';
import { WorkViewPage } from '../../pages/work-view.page';
import { waitForAppReady, waitForStatePersistence } from '../../utils/waits';
import { isWebDavServerUp } from '../../utils/check-webdav';

/**
 * SuperSync Provider Switch (WebDAV → SuperSync) E2E Tests
 *
 * Scenario I.7: Switching from WebDAV to SuperSync migrates data via SYNC_IMPORT
 *
 * When a client that has been syncing to WebDAV switches to SuperSync,
 * the server migration logic detects the empty SuperSync server and the
 * client's existing synced ops, creating a SYNC_IMPORT to migrate data.
 * Another client joining the SuperSync account should receive all tasks.
 *
 * The SuperSync encryption key is seeded before the switch. Otherwise the
 * setup's enable-encryption step deletes the server data and re-uploads it as
 * its own clean-slate SYNC_IMPORT, which carries the data even when the
 * migration does nothing.
 *
 * Prerequisites:
 * - super-sync-server running on localhost:1901 with TEST_MODE=true
 * - WebDAV server running on localhost:2345
 * - Frontend running on localhost:4242
 *
 * Run with: npm run e2e:supersync:file e2e/tests/sync/supersync-provider-switch-to-supersync.spec.ts
 */

test.describe('@supersync Provider Switch WebDAV to SuperSync', () => {
  /**
   * Scenario I.7: Switching from WebDAV to SuperSync migrates data via SYNC_IMPORT
   *
   * Actions:
   * 1. Client A sets up WebDAV sync, creates tasks, syncs to WebDAV
   * 2. Client A switches to SuperSync (new empty server) on the same page
   * 3. Server migration detects empty server + client has synced ops
   *
   * Verify:
   * - Tasks are preserved after provider switch
   * - Client B joining SuperSync receives all tasks
   */
  test('Switching from WebDAV to SuperSync migrates data via SYNC_IMPORT', async ({
    browser,
    baseURL,
    testRunId,
  }, testInfo) => {
    test.setTimeout(180000);

    // Skip if WebDAV server is not available
    const webdavAvailable = await isWebDavServerUp();
    if (!webdavAvailable && process.env.E2E_REQUIRE_WEBDAV === 'true') {
      throw new Error('WebDAV is required for provider-switch coverage.');
    }
    testInfo.skip(!webdavAvailable, 'WebDAV server not running on localhost:2345');

    const appUrl = baseURL || 'http://localhost:4242';
    let contextA: Awaited<ReturnType<typeof browser.newContext>> | null = null;
    let clientB: SimulatedE2EClient | null = null;

    try {
      const user = await createTestUser(testRunId);
      const syncConfig = getSuperSyncConfig(user);

      // Create WebDAV sync folder
      const syncFolderName = generateSyncFolderName(`e2e-to-supersync-${testRunId}`);
      const webdavRequestContext = await browser.newContext();
      try {
        await createSyncFolder(webdavRequestContext.request, syncFolderName);
      } finally {
        await webdavRequestContext.close();
      }

      const webdavConfig = {
        ...WEBDAV_CONFIG_TEMPLATE,
        syncFolderPath: `/${syncFolderName}`,
      };

      // ============ PHASE 1: Set up WebDAV and create tasks ============
      console.log('[I.7] Phase 1: Set up WebDAV sync and create tasks');

      // Use setupSyncClient which auto-accepts confirm dialogs
      const { context, page: pageA } = await setupSyncClient(browser, appUrl);
      contextA = context;
      const syncPageA = new SyncPage(pageA);
      const workViewPageA = new WorkViewPage(pageA);

      await workViewPageA.waitForTaskList();
      await syncPageA.setupWebdavSync(webdavConfig);
      await expect(syncPageA.syncBtn).toBeVisible();
      console.log('[I.7] Client A: WebDAV sync configured');

      // Create tasks
      const task1 = `WebDAV-To-SS-1-${testRunId}`;
      const task2 = `WebDAV-To-SS-2-${testRunId}`;
      await workViewPageA.addTask(task1);
      await workViewPageA.addTask(task2);
      await expect(pageA.locator('task')).toHaveCount(2);
      console.log(`[I.7] Client A: Created tasks: ${task1}, ${task2}`);

      // Sync to WebDAV
      await waitForStatePersistence(pageA);
      await syncPageA.triggerSync();
      await waitForSyncComplete(pageA, syncPageA);
      console.log('[I.7] Client A: Synced to WebDAV');

      // ============ PHASE 2: Switch to SuperSync on the same page ============
      console.log('[I.7] Phase 2: Switching to SuperSync (same browser context)');

      // Seed the encryption key, then reload so the credential store reads it:
      // the setup then skips the enable-encryption clean slate (see header).
      await seedSuperSyncCredentials(pageA, {
        baseUrl: syncConfig.baseUrl,
        accessToken: syncConfig.accessToken,
        encryptKey: syncConfig.password!,
      });
      await pageA.reload({ waitUntil: 'domcontentloaded' });
      await waitForAppReady(pageA);
      await workViewPageA.waitForTaskList();

      // Use SuperSyncPage on the SAME page to switch providers
      // setupSuperSync right-clicks the sync button to open settings,
      // which works even when another provider is already configured
      const superSyncPageA = new SuperSyncPage(pageA);
      await superSyncPageA.setupSuperSync({ ...syncConfig, isEncryptionEnabled: false });
      console.log('[I.7] Client A: Switched to SuperSync (seeded encryption key)');

      // Sync to upload all data to SuperSync
      await superSyncPageA.syncAndWait();
      console.log('[I.7] Client A: Synced to SuperSync');

      // The data reached the server through the migration: exactly one SYNC_IMPORT.
      expect(await countServerOpsOfType(user.userId, 'SYNC_IMPORT')).toBe(1);

      // Verify tasks still exist after the switch
      await expect(pageA.locator('task', { hasText: task1 })).toBeVisible({
        timeout: 10000,
      });
      await expect(pageA.locator('task', { hasText: task2 })).toBeVisible({
        timeout: 10000,
      });
      console.log('[I.7] Client A: Tasks preserved after switch to SuperSync');

      // ============ PHASE 3: Client B joins SuperSync ============
      console.log('[I.7] Phase 3: Client B joins SuperSync');

      clientB = await createSimulatedClient(browser, appUrl, 'B', testRunId, {
        seedBeforeBoot: (page) =>
          seedSuperSyncCredentials(page, {
            baseUrl: syncConfig.baseUrl,
            accessToken: syncConfig.accessToken,
            encryptKey: syncConfig.password!,
          }),
      });
      await clientB.sync.setupSuperSync({ ...syncConfig, isEncryptionEnabled: false });
      await clientB.sync.syncAndWait();

      // Verify Client B received the tasks
      await waitForTask(clientB.page, task1);
      await waitForTask(clientB.page, task2);
      console.log('[I.7] Client B: Received tasks from SuperSync');

      // No errors on either client
      const hasErrorA = await superSyncPageA.hasSyncError();
      const hasErrorB = await clientB.sync.hasSyncError();
      expect(hasErrorA).toBe(false);
      expect(hasErrorB).toBe(false);

      console.log(
        '[I.7] ✓ WebDAV → SuperSync provider switch migrated data successfully',
      );
    } finally {
      if (contextA) await closeContextsSafely(contextA);
      if (clientB) await closeClient(clientB);
    }
  });

  /**
   * The account already has data, so the device must choose. Its synced tasks went
   * to WebDAV, not to this account: the question names all of them, not only the
   * pending provider change, and recommends nothing (#12900).
   */
  test('Switching from WebDAV to a SuperSync account with data names the tasks at stake', async ({
    browser,
    baseURL,
    testRunId,
  }, testInfo) => {
    test.setTimeout(180000);

    const webdavAvailable = await isWebDavServerUp();
    if (!webdavAvailable && process.env.E2E_REQUIRE_WEBDAV === 'true') {
      throw new Error('WebDAV is required for provider-switch coverage.');
    }
    testInfo.skip(!webdavAvailable, 'WebDAV server not running on localhost:2345');

    const appUrl = baseURL || 'http://localhost:4242';
    let clientA: SimulatedE2EClient | null = null;
    let contextB: Awaited<ReturnType<typeof browser.newContext>> | null = null;

    try {
      const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));

      // ============ A sets up the account ============
      clientA = await createSimulatedClient(browser, appUrl, 'A', testRunId);
      await clientA.sync.setupSuperSync(syncConfig);
      const taskA = `Account-${testRunId}`;
      await clientA.workView.addTask(taskA);
      await clientA.sync.syncAndWait();

      // ============ B syncs four tasks with WebDAV ============
      const syncFolderName = generateSyncFolderName(`e2e-join-supersync-${testRunId}`);
      const webdavRequestContext = await browser.newContext();
      try {
        await createSyncFolder(webdavRequestContext.request, syncFolderName);
      } finally {
        await webdavRequestContext.close();
      }
      const { context, page: pageB } = await setupSyncClient(browser, appUrl);
      contextB = context;
      const syncPageB = new SyncPage(pageB);
      const workViewPageB = new WorkViewPage(pageB);
      await workViewPageB.waitForTaskList();
      await syncPageB.setupWebdavSync({
        ...WEBDAV_CONFIG_TEMPLATE,
        syncFolderPath: `/${syncFolderName}`,
      });
      for (let i = 1; i <= 4; i++) {
        await workViewPageB.addTask(`Device-${i}-${testRunId}`);
      }
      await waitForStatePersistence(pageB);
      await syncPageB.triggerSync();
      await waitForSyncComplete(pageB, syncPageB);

      // ============ B switches to the account ============
      const superSyncPageB = new SuperSyncPage(pageB);
      await superSyncPageB.setupSuperSync({ ...syncConfig, waitForInitialSync: false });

      const dialog = superSyncPageB.syncImportConflictDialog;
      await expect(dialog).toBeVisible({ timeout: 30000 });
      await expect(dialog.locator('.e2e-first-sync-count')).toHaveText(
        'Tasks on this device: 4',
      );
      const useAccount = superSyncPageB.firstSyncUseAccountRadio.locator('input');
      await expect(useAccount).not.toBeChecked();
      await expect(superSyncPageB.firstSyncSubmitBtn).toBeDisabled();

      await useAccount.check();
      await expect(dialog.locator('.e2e-first-sync-warning')).toContainText(
        'removes all tasks on this device (4)',
      );
      await expect(superSyncPageB.firstSyncSubmitBtn).toHaveText(/Remove 4 tasks/);

      await superSyncPageB.chooseSyncImportUseRemote();
      await superSyncPageB.syncAndWait();
      await waitForTask(pageB, taskA);
      await expect(pageB.locator('task')).toHaveCount(1);
    } finally {
      if (clientA) await closeClient(clientA);
      if (contextB) await closeContextsSafely(contextB);
    }
  });
});
