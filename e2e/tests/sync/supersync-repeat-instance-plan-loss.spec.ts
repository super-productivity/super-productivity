import { test } from '../../fixtures/supersync.fixture';
import {
  expectPlanOfRepeatInstanceToWin,
  PLAN_SCENARIOS,
  planScenarioName,
  type CrossingClient,
} from '../../utils/repeat-plan-crossing';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { blockBackgroundSync } from '../../utils/time-preserving-resolution-helpers';

test.describe('@supersync a repeat instance another device adds too keeps its plan', () => {
  for (const scenario of PLAN_SCENARIOS) {
    test(planScenarioName(scenario), async ({ browser, baseURL, testRunId }) => {
      test.setTimeout(300000);
      const clients: SimulatedE2EClient[] = [];
      try {
        const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
        const join = async (name: string, time: string): Promise<CrossingClient> => {
          const client = await createSimulatedClient(browser, baseURL!, name, testRunId);
          clients.push(client);
          const { page, sync } = client;
          await page.clock.setSystemTime(new Date(time));
          await page.reload();
          await client.workView.waitForTaskList();
          await sync.setupSuperSync(syncConfig);
          await sync.syncAndWait();
          // From here on every sync is an explicit one.
          await page.addInitScript(blockBackgroundSync);
          await page.evaluate(blockBackgroundSync);
          return { page, sync: () => sync.syncAndWait() };
        };
        await expectPlanOfRepeatInstanceToWin(
          scenario,
          `Routine-${testRunId}`,
          join,
          async (_page, title) => clients[0].workView.addTask(title),
        );
      } finally {
        for (const client of clients) await closeClient(client);
      }
    });
  }
});
