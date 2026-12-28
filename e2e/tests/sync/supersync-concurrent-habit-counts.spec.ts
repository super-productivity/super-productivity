import { test } from '../../fixtures/supersync.fixture';
import {
  expectHabitCountsToAddUp,
  HABIT_SCENARIOS,
  habitScenarioName,
  type CrossingClient,
} from '../../utils/habit-count-crossing';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { blockBackgroundSync } from '../../utils/time-preserving-resolution-helpers';

test.describe('@supersync two devices count the same habit, both counts add up', () => {
  for (const scenario of HABIT_SCENARIOS) {
    test(habitScenarioName(scenario), async ({ browser, baseURL, testRunId }) => {
      test.setTimeout(300000);
      const clients: SimulatedE2EClient[] = [];
      try {
        const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
        const join = async (name: string): Promise<CrossingClient> => {
          const client = await createSimulatedClient(browser, baseURL!, name, testRunId);
          clients.push(client);
          const { page, sync } = client;
          await sync.setupSuperSync(syncConfig);
          await sync.syncAndWait();
          // From here on every sync is an explicit one.
          await page.addInitScript(blockBackgroundSync);
          await page.evaluate(blockBackgroundSync);
          return { page, sync: () => sync.syncAndWait() };
        };
        await expectHabitCountsToAddUp(scenario, `Habit-${testRunId}`, join);
      } finally {
        for (const client of clients) await closeClient(client);
      }
    });
  }
});
