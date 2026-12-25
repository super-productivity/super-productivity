import { test } from '../../fixtures/supersync.fixture';
import {
  expectHabitCountsToAddUp,
  expectRunningStopwatchToCountOnce,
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

type Run = (
  title: string,
  join: (name: string) => Promise<CrossingClient>,
) => Promise<void>;

const RUNS: readonly [name: string, run: Run][] = [
  ...HABIT_SCENARIOS.map((scenario): [string, Run] => [
    habitScenarioName(scenario),
    (title, join) => expectHabitCountsToAddUp(scenario, title, join),
  ]),
  ['Stopwatch, still running during the merge', expectRunningStopwatchToCountOnce],
];

test.describe('@supersync two devices count the same habit, both counts add up', () => {
  for (const [name, run] of RUNS) {
    test(name, async ({ browser, baseURL, testRunId }) => {
      test.setTimeout(300000);
      const clients: SimulatedE2EClient[] = [];
      try {
        const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
        const join = async (clientName: string): Promise<CrossingClient> => {
          const client = await createSimulatedClient(
            browser,
            baseURL!,
            clientName,
            testRunId,
          );
          clients.push(client);
          const { page, sync } = client;
          await sync.setupSuperSync(syncConfig);
          await sync.syncAndWait();
          // From here on every sync is an explicit one.
          await page.addInitScript(blockBackgroundSync);
          await page.evaluate(blockBackgroundSync);
          return { page, sync: () => sync.syncAndWait() };
        };
        await run(`Habit-${testRunId}`, join);
      } finally {
        for (const client of clients) await closeClient(client);
      }
    });
  }
});
