import { test, expect } from '../../fixtures/supersync.fixture';
import {
  createTestUser,
  getSuperSyncConfig,
  createSimulatedClient,
  closeClient,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';

/**
 * #12728: a sign-in used to end 365 days after it was made, however often the
 * device synced. Every released version keeps such a token for good, so the
 * server has to go on accepting it.
 *
 * Run: npm run quiet -- e2e:supersync:file e2e/tests/sync/supersync-old-sign-in-12728.spec.ts --retries=0
 */
test.describe('@supersync sign-in older than a year', () => {
  test('two devices keep syncing with a token whose 365 days are over', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    const user = await createTestUser(testRunId, undefined, 400);
    const config = getSuperSyncConfig(user);
    let clientA: SimulatedE2EClient | null = null;
    let clientB: SimulatedE2EClient | null = null;

    try {
      clientA = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
      await clientA.sync.setupSuperSync(config);
      const taskFromA = `FromA-${testRunId}`;
      await clientA.workView.addTask(taskFromA);
      await clientA.sync.syncAndWait();

      clientB = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
      await clientB.sync.setupSuperSync(config);
      await waitForTask(clientB.page, taskFromA);

      const taskFromB = `FromB-${testRunId}`;
      await clientB.workView.addTask(taskFromB);
      await clientB.sync.syncAndWait();
      await clientA.sync.syncAndWait();
      await waitForTask(clientA.page, taskFromB);
      await expect(clientA.sync.syncErrorIcon).toBeHidden();
    } finally {
      if (clientA) await closeClient(clientA);
      if (clientB) await closeClient(clientB);
    }
  });
});
