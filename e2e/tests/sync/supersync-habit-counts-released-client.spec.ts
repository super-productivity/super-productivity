import { test, expect } from '../../fixtures/supersync.fixture';
import {
  addCounts,
  createHabit,
  habitLabel,
  type CrossingClient,
} from '../../utils/habit-count-crossing';
import { serveReleasedClientAssets } from '../../utils/released-client-assets';
import {
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { blockBackgroundSync } from '../../utils/time-preserving-resolution-helpers';

/**
 * #12925 beside a released device: it ignores `increaseBy`, sends totals only
 * and takes the merged count of two current devices like any other row.
 * Supply the untouched released web assets (COMPAT_OLD_ASSETS, see e2e/README.md).
 */
test.describe('@supersync released device beside concurrent habit counts', () => {
  const oldAssets = process.env.COMPAT_OLD_ASSETS;
  test.skip(!oldAssets, 'Set COMPAT_OLD_ASSETS to the unmodified released assets');
  let assets: Awaited<ReturnType<typeof serveReleasedClientAssets>>;
  test.beforeAll(async () => {
    // A free port: other released suites may serve their bundle concurrently.
    assets = await serveReleasedClientAssets({ old: oldAssets!, new: oldAssets! }, 0);
  });
  test.afterAll(async () => assets?.close());

  for (const { name, taps, order, expected } of [
    {
      name: 'shows the sum of two current devices',
      taps: { A: 2, B: 1, Old: 0 },
      order: ['A', 'Old', 'B'],
      expected: '3',
    },
    // The later total wins, as without the released device's knowledge of it.
    {
      name: 'agrees when it counted last and syncs second',
      taps: { A: 2, B: 0, Old: 1 },
      order: ['A', 'Old', 'B'],
      expected: '1',
    },
    {
      name: 'agrees when it counted last and syncs first',
      taps: { A: 2, B: 0, Old: 1 },
      order: ['Old', 'A', 'B'],
      expected: '1',
    },
  ] as const) {
    test(name, async ({ browser, baseURL, testRunId }) => {
      test.setTimeout(300000);
      const clients: SimulatedE2EClient[] = [];
      try {
        const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
        const join = async (clientName: string, url: string): Promise<CrossingClient> => {
          const client = await createSimulatedClient(browser, url, clientName, testRunId);
          clients.push(client);
          const { page, sync } = client;
          await sync.setupSuperSync(syncConfig);
          await sync.syncAndWait();
          await page.addInitScript(blockBackgroundSync);
          await page.evaluate(blockBackgroundSync);
          return { page, sync: () => sync.syncAndWait() };
        };
        const a = await join('A', baseURL!);
        await createHabit(a, `Habit-${testRunId}`, 'Click Counter');
        await a.sync();
        const devices = {
          A: a,
          B: await join('B', baseURL!),
          Old: await join('Old', assets.url),
        };

        await addCounts(devices.A, taps.A);
        await addCounts(devices.B, taps.B);
        await addCounts(devices.Old, taps.Old);
        for (let round = 0; round < 3; round++) {
          for (const device of order) await devices[device].sync();
        }
        const all = [...Object.values(devices), await join('New', baseURL!)];
        for (const device of all) {
          await expect(habitLabel(device)).toHaveText(expected);
        }
      } finally {
        for (const client of clients) await closeClient(client);
      }
    });
  }
});
