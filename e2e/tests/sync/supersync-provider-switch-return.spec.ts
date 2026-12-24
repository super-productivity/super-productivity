import type { Page } from '@playwright/test';
import { test, expect } from '../../fixtures/supersync.fixture';
import {
  createTestUser,
  getSuperSyncConfig,
  createSimulatedClient,
  closeClient,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { countLocalFullStateOps } from '../../utils/audit-error-paths-helpers';
import { getStoreTaskTitles } from '../../utils/audit-winners-helpers';
import {
  WEBDAV_CONFIG_TEMPLATE,
  createSyncFolder,
  generateSyncFolderName,
  waitForSyncComplete,
} from '../../utils/sync-helpers';
import { SyncPage } from '../../pages/sync.page';
import { isWebDavServerUp } from '../../utils/check-webdav';
import { waitForAppReady } from '../../utils/waits';

/**
 * SuperSync → WebDAV → SuperSync (#12690)
 *
 * An op has one "synced" mark for all providers, so what a device did on WebDAV
 * is never sent when it returns to its SuperSync account, and what the account
 * got meanwhile is dropped or replaces the device's work. The device must ask
 * which side to keep instead of showing "in sync" with different data.
 *
 * Needs the SuperSync and the WebDAV server, see e2e/AGENTS.md.
 */

const sortedTitles = (client: SimulatedE2EClient): Promise<string[]> =>
  getStoreTaskTitles(client.page);

/** Back-dates the synced ops past the retention window, then compacts for real. */
const compactSyncedOps = async (page: Page): Promise<void> => {
  await page.evaluate(async () => {
    const AGE = 8 * 24 * 60 * 60 * 1000;
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open('SUP_OPS');
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('ops', 'readwrite');
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        const request = tx.objectStore('ops').openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) return;
          const entry = cursor.value as { syncedAt?: number; appliedAt: number };
          if (entry.syncedAt !== undefined) {
            entry.syncedAt -= AGE;
            entry.appliedAt -= AGE;
            cursor.update(entry);
          }
          cursor.continue();
        };
      });
      await (
        window as unknown as { __e2eTestHelpers: { compact: () => Promise<boolean> } }
      ).__e2eTestHelpers.compact();
    } finally {
      db.close();
    }
  });
  expect(await countLocalFullStateOps(page)).toBe(0);
};

interface Scenario {
  a: SimulatedE2EClient;
  b: SimulatedE2EClient;
  /** What B holds before it returns: its account tasks and its WebDAV work. */
  titlesOfB: string[];
  /** What the account holds before B returns. */
  titlesOfA: string[];
}

test.describe('@supersync Return to SuperSync after using WebDAV (#12690)', () => {
  let clients: SimulatedE2EClient[] = [];

  test.beforeEach(async ({}, testInfo) => {
    test.setTimeout(240000);
    const isWebDavUp = await isWebDavServerUp();
    if (!isWebDavUp && process.env.E2E_REQUIRE_WEBDAV === 'true') {
      throw new Error('WebDAV is required for provider-switch coverage.');
    }
    testInfo.skip(!isWebDavUp, 'WebDAV server not running on localhost:2345');
  });

  test.afterEach(async () => {
    for (const client of clients) await closeClient(client);
    clients = [];
  });

  /**
   * A and B share an account. B moves to WebDAV and works there while A works
   * on in the account. Then B restarts and saves the SuperSync settings again.
   */
  const returnToSuperSync = async (
    browser: Parameters<typeof createSimulatedClient>[0],
    appUrl: string,
    testRunId: string,
    { isCompacted }: { isCompacted: boolean },
  ): Promise<Scenario> => {
    const config = getSuperSyncConfig(await createTestUser(testRunId));

    const a = await createSimulatedClient(browser, appUrl, 'A', testRunId);
    clients.push(a);
    await a.sync.setupSuperSync(config);
    await a.workView.addTask(`Shared-${testRunId}`);
    await a.sync.syncAndWait();

    const b = await createSimulatedClient(browser, appUrl, 'B', testRunId);
    clients.push(b);
    await b.sync.setupSuperSync(config);
    await waitForTask(b.page, `Shared-${testRunId}`);
    await b.workView.addTask(`B-Before-${testRunId}`);
    await b.sync.syncAndWait();
    await a.sync.syncAndWait();
    await waitForTask(a.page, `B-Before-${testRunId}`);

    const folder = generateSyncFolderName(`e2e-switch-return-${testRunId}`);
    const webdavContext = await browser.newContext();
    try {
      await createSyncFolder(webdavContext.request, folder);
    } finally {
      await webdavContext.close();
    }
    const webdavSync = new SyncPage(b.page);
    await webdavSync.setupWebdavSync(
      { ...WEBDAV_CONFIG_TEMPLATE, syncFolderPath: `/${folder}` },
      { isReconfigure: true },
    );
    await webdavSync.triggerSync();
    await waitForSyncComplete(b.page, webdavSync);
    await b.workView.addTask(`B-On-WebDAV-${testRunId}`);
    await webdavSync.triggerSync();
    await waitForSyncComplete(b.page, webdavSync);

    await a.workView.addTask(`A-Meanwhile-${testRunId}`);
    await a.sync.syncAndWait();

    if (isCompacted) await compactSyncedOps(b.page);
    await b.page.reload();
    await waitForAppReady(b.page);

    const titlesOfA = await sortedTitles(a);
    const titlesOfB = await sortedTitles(b);
    expect(titlesOfA).toHaveLength(3);
    expect(titlesOfB).toHaveLength(3);
    expect(titlesOfA).not.toEqual(titlesOfB);

    // The realtime options leave immediate upload on, as in the real app.
    await b.sync.setupSuperSync({
      ...config,
      enableWebSocket: true,
      waitForInitialSync: false,
    });
    return { a, b, titlesOfA, titlesOfB };
  };

  for (const isCompacted of [false, true]) {
    const suffix = isCompacted ? 'after compaction' : 'before compaction';

    test(`asks, and using the account keeps the devices equal (${suffix})`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      const { a, b, titlesOfA } = await returnToSuperSync(browser, baseURL!, testRunId, {
        isCompacted,
      });

      await expect(b.sync.conflictDialog).toBeVisible({ timeout: 15000 });
      await b.sync.resolveConflictDialog('remote');
      // Fails if the question comes back after it was answered.
      await b.sync.syncAndWait();
      await a.sync.syncAndWait();

      expect(await sortedTitles(b)).toEqual(titlesOfA);
      expect(await sortedTitles(a)).toEqual(titlesOfA);
    });

    test(`asks, and keeping the device's data reaches the other device (${suffix})`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      const { a, b, titlesOfB } = await returnToSuperSync(browser, baseURL!, testRunId, {
        isCompacted,
      });

      await expect(b.sync.conflictDialog).toBeVisible({ timeout: 15000 });
      await b.sync.resolveConflictDialog('local');
      await b.sync.syncAndWait();
      await a.sync.syncAndWait();

      expect(await sortedTitles(b)).toEqual(titlesOfB);
      expect(await sortedTitles(a)).toEqual(titlesOfB);
    });
  }

  test('cancelling changes neither side, and the next sync asks again', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    const { a, b, titlesOfA, titlesOfB } = await returnToSuperSync(
      browser,
      baseURL!,
      testRunId,
      { isCompacted: false },
    );

    await expect(b.sync.conflictDialog).toBeVisible({ timeout: 15000 });
    await b.sync.conflictDialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(b.sync.conflictDialog).toBeHidden();

    // An edit triggers the immediate upload, which must wait for the answer too.
    const taskAfterCancel = `B-After-Cancel-${testRunId}`;
    await b.workView.addTask(taskAfterCancel);
    // Longer than the 2s upload debounce: nothing visible marks a skipped upload.
    await b.page.waitForTimeout(5000);
    await a.sync.syncAndWait();
    expect(await sortedTitles(a)).toEqual(titlesOfA);
    const titlesAfterCancel = await sortedTitles(b);
    expect(titlesAfterCancel.filter((t) => !t.includes(taskAfterCancel))).toEqual(
      titlesOfB,
    );
    expect(titlesAfterCancel).toHaveLength(titlesOfB.length + 1);

    await b.sync.syncBtn.click();
    await expect(b.sync.conflictDialog).toBeVisible({ timeout: 15000 });
  });
});
