import { test, expect } from '../../fixtures/supersync.fixture';
import {
  archiveDoneTasks,
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  markTaskDone,
  navigateToWorkView,
  startTimeTracking,
  stopTimeTracking,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { liveTimeTrackingDays, timeSheetRow } from '../../utils/time-sheet';

/**
 * A finished day that arrives by sync moves start and end of work of earlier days
 * into this device's archive. Its time sheet kept using the archive as it was read
 * at app start, so those days lost both times until a restart.
 *
 * Run with: npm run e2e:supersync:file e2e/tests/sync/supersync-time-sheet-after-finish-day.spec.ts
 */

const DAY_1 = '2026-06-15';
const DAY_2 = '2026-06-16';

const setTime = (client: SimulatedE2EClient, time: string): Promise<void> =>
  client.page.clock.setSystemTime(new Date(time));

const trackUntil = async (
  client: SimulatedE2EClient,
  title: string,
  end: string,
): Promise<void> => {
  await startTimeTracking(client, title);
  // Ordinary ticks record the start of work, and after the jump its new end.
  await client.page.waitForTimeout(2500);
  await setTime(client, end);
  await client.page.waitForTimeout(2500);
  await stopTimeTracking(client, title);
};

test.describe('@supersync Time sheet after a finished day', () => {
  test('the receiving device keeps start and end of earlier days', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    test.setTimeout(120000);
    const clients: SimulatedE2EClient[] = [];
    try {
      const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
      for (const name of ['A', 'B']) {
        const client = await createSimulatedClient(browser, baseURL!, name, testRunId, {
          seedBeforeBoot: (page) =>
            page.clock.setSystemTime(new Date(`${DAY_1}T09:00:00`)),
        });
        clients.push(client);
        await client.sync.setupSuperSync(syncConfig);
      }
      const [a, b] = clients;

      await a.workView.addTask('Write report');
      // The clock kept running during the setup, which can take over a minute.
      await setTime(a, `${DAY_1}T09:00:00`);
      await trackUntil(a, 'Write report', `${DAY_1}T11:00:00`);
      await a.sync.syncAndWait();
      await b.sync.syncAndWait();
      const before = await timeSheetRow(b.page, 'Write report');
      expect(before.slice(0, 3)).toEqual([DAY_1, '09:00', '11:00']);
      await navigateToWorkView(b);

      for (const client of clients) {
        await setTime(client, `${DAY_2}T10:00:00`);
      }
      await a.workView.addTask('Call Anna');
      await trackUntil(a, 'Call Anna', `${DAY_2}T11:00:00`);
      await markTaskDone(a, 'Call Anna');
      await archiveDoneTasks(a);
      await a.sync.syncAndWait();
      await b.sync.syncAndWait();
      // The day has really left B's live state, so only its archive knows it now.
      expect(await liveTimeTrackingDays(b.page)).toEqual([DAY_2]);

      expect(await timeSheetRow(b.page, 'Write report')).toEqual(before);
    } finally {
      for (const client of clients) await closeClient(client);
    }
  });
});
