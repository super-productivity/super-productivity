import { type Page } from '@playwright/test';
import { test, expect } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';

/** ImmediateUploadService's debounce (2s) plus a margin. */
const DEBOUNCE_PASSED_MS = 3000;

const blockAutomaticSync = (): void => {
  Object.assign(globalThis, { __SP_E2E_BLOCK_AUTO_SYNC: true });
};

/** Holds the next upload request on its way to the server until `release()`. */
const holdNextUpload = async (
  page: Page,
): Promise<{ started: Promise<void>; release: () => void }> => {
  let release!: () => void;
  let markStarted!: () => void;
  const released = new Promise<void>((resolve) => (release = resolve));
  const started = new Promise<void>((resolve) => (markStarted = resolve));
  let isHeld = false;
  await page.route(
    (url) => /^\/api\/(sync\/ops|field-sync)$/.test(url.pathname),
    async (route) => {
      if (route.request().method() === 'POST' && !isHeld) {
        isHeld = true;
        markStarted();
        await released;
      }
      await route.continue();
    },
  );
  return { started, release };
};

/**
 * #12694: an edit whose upload came due while another upload was still running was
 * forgotten. It stayed on the device until something else triggered a sync.
 */
test.describe('@supersync Edit during an upload', () => {
  test('sends an edit made during a slow upload once that upload is done', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(180000);

    let clientA: SimulatedE2EClient | null = null;
    let clientB: SimulatedE2EClient | null = null;

    try {
      const appUrl = baseURL || 'http://localhost:4242';
      const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));

      // Automatic full sync is blocked, so that no focus or timer sends the edit.
      clientA = await createSimulatedClient(browser, appUrl, 'A', testRunId);
      await clientA.sync.setupSuperSync({ ...syncConfig, enableWebSocket: true });
      await clientA.page.evaluate(blockAutomaticSync);
      await clientA.sync.syncAndWait();

      clientB = await createSimulatedClient(browser, appUrl, 'B', testRunId);
      await clientB.sync.setupSuperSync({ ...syncConfig, enableWebSocket: true });
      await clientB.page.evaluate(blockAutomaticSync);
      await clientB.sync.syncAndWait();

      const upload = await holdNextUpload(clientA.page);
      const firstTask = `During-Upload-First-${testRunId}`;
      const secondTask = `During-Upload-Second-${testRunId}`;
      await clientA.workView.addTask(firstTask);
      await upload.started;

      // The second edit's own upload comes due while the first is still held.
      await clientA.workView.addTask(secondTask);
      await clientA.page.waitForTimeout(DEBOUNCE_PASSED_MS);
      upload.release();

      await waitForTask(clientB.page, firstTask, 15000);
      await waitForTask(clientB.page, secondTask, 15000);
      expect(await clientA.sync.hasSyncError()).toBe(false);
      await expect(clientA.sync.syncCheckIcon).toBeVisible();
    } finally {
      if (clientA) await closeClient(clientA);
      if (clientB) await closeClient(clientB);
    }
  });
});
