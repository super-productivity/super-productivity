import { test, expect } from '../../fixtures/supersync.fixture';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getLocalOpLogSummary,
  getSuperSyncConfig,
  getTaskTitles,
  routeSuperSyncOps,
  unrouteSuperSyncOps,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';

/** More than one upload request holds (MAX_OPS_PER_UPLOAD_REQUEST = 25). */
const NR_OF_TASKS = 30;

/** The answer of @fastify/rate-limit, which guards POST /api/sync/ops. */
const RATE_LIMIT_ANSWER = {
  statusCode: 429,
  error: 'Too Many Requests',
  message: 'Rate limit exceeded, retry in 56 seconds',
};

/**
 * #13077: after an import of several thousand tasks, sync needed more upload
 * requests than the server allows per minute. The app forgot what the server had
 * already taken, so every later sync sent the same first requests again and
 * stopped at the same limit: the rest never reached the server.
 *
 * Here the server takes one upload request per sync instead of 100 per minute.
 *
 * Run with: npm run e2e:supersync:file e2e/tests/sync/supersync-rate-limited-upload-13077.spec.ts
 */
test.describe('@supersync Rate-limited upload (#13077)', () => {
  test('the next sync goes on where the rate limit stopped the last one', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(180000);
    const appUrl = baseURL || 'http://localhost:4242';
    let clientA: SimulatedE2EClient | null = null;
    let clientB: SimulatedE2EClient | null = null;

    try {
      const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
      clientA = await createSimulatedClient(browser, appUrl, 'A', testRunId);
      const { page, sync, workView } = clientA;
      await sync.setupSuperSync(syncConfig);
      for (let i = 0; i < NR_OF_TASKS; i++) {
        await workView.addTask(`Imported-${i}-${testRunId}`, i < NR_OF_TASKS - 1);
      }

      let uploadsLeft = 1;
      let refusedUploads = 0;
      await routeSuperSyncOps(page, async (route) => {
        if (route.request().method() !== 'POST' || uploadsLeft-- > 0) {
          await route.continue();
          return;
        }
        refusedUploads++;
        await route.fulfill({ status: 429, json: RATE_LIMIT_ANSWER });
      });

      await sync.clickSyncBtn();
      await expect.poll(() => refusedUploads).toBe(1);
      await expect(sync.syncSpinner).toBeHidden();
      // The stop is still reported, and the server's share is done with.
      await expect(sync.syncErrorIcon).toBeVisible();
      const nrOfPendingOps = async (): Promise<number> =>
        (await getLocalOpLogSummary(page)).filter(({ isSynced }) => !isSynced).length;
      expect(await nrOfPendingOps()).toBeLessThan(NR_OF_TASKS);

      // The next minute: again one request, which now carries the rest.
      uploadsLeft = 1;
      await sync.syncAndWait();
      expect(refusedUploads).toBe(1);
      expect(await nrOfPendingOps()).toBe(0);
      await unrouteSuperSyncOps(page);

      clientB = await createSimulatedClient(browser, appUrl, 'B', testRunId);
      await clientB.sync.setupSuperSync(syncConfig);
      await clientB.sync.syncAndWait();
      await waitForTask(clientB.page, `Imported-${NR_OF_TASKS - 1}-${testRunId}`);
      const importedTitles = (await getTaskTitles(clientB)).filter((title) =>
        title.includes('Imported-'),
      );
      expect(new Set(importedTitles).size).toBe(NR_OF_TASKS);
    } finally {
      if (clientA) await closeClient(clientA);
      if (clientB) await closeClient(clientB);
    }
  });
});
