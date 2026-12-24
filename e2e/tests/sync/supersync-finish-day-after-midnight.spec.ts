import type { Page } from '@playwright/test';
import { test, expect } from '../../fixtures/supersync.fixture';
import {
  archiveDoneTasks,
  closeClient,
  createSimulatedClient,
  createTestUser,
  getSuperSyncConfig,
  getTaskElement,
  markTaskDone,
  startTimeTracking,
  stopTimeTracking,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import { blockBackgroundSync } from '../../utils/time-preserving-resolution-helpers';
import { waitForAppReady } from '../../utils/waits';

const minutes = (n: number): number => n * 60_000;

type SessionData = { s?: number; e?: number };

const setStartOfNextDay = (page: Page, startOfNextDayTime: string): Promise<void> =>
  page.evaluate((time) => {
    (
      window as unknown as {
        __e2eTestHelpers: { store: { dispatch: (action: unknown) => void } };
      }
    ).__e2eTestHelpers.store.dispatch({
      type: '[Global Config] Update Global Config Section',
      sectionKey: 'misc',
      sectionCfg: { startOfNextDayTime: time },
      isSkipSnack: true,
      meta: {
        isPersistent: true,
        entityType: 'GLOBAL_CONFIG',
        entityId: 'misc',
        opType: 'UPD',
      },
    });
  }, startOfNextDayTime);

/** The app's day, and the start and end of work that Today has for it. */
const readLogicalDay = (page: Page): Promise<{ day: string; session?: SessionData }> =>
  page.evaluate(() => {
    type State = {
      appState: { todayStr: string };
      timeTracking: { tag: Record<string, Record<string, SessionData> | undefined> };
    };
    let result!: { day: string; session?: SessionData };
    (
      window as unknown as {
        __e2eTestHelpers: {
          store: { subscribe: (cb: (s: State) => void) => { unsubscribe: () => void } };
        };
      }
    ).__e2eTestHelpers.store
      .subscribe((s) => {
        const day = s.appState.todayStr;
        result = { day, session: s.timeTracking.tag['TODAY']?.[day] };
      })
      .unsubscribe();
    return result;
  });

const track = async (
  client: SimulatedE2EClient,
  taskName: string,
  from: number,
  to: number,
): Promise<void> => {
  await client.page.clock.setFixedTime(from);
  // Let the real interval consume the clock change before tracking starts.
  await client.page.waitForTimeout(1100);
  await startTimeTracking(client, taskName);
  // Two ticks: the first one stamps the start, the last one the end.
  for (const [time, end] of [
    [from + 1000, from],
    [to, to],
  ]) {
    await client.page.clock.setFixedTime(time);
    await expect
      .poll(async () => (await readLogicalDay(client.page)).session?.e)
      .toBe(end);
  }
  await stopTimeTracking(client, taskName);
};

// With a start of the next day at 04:00, half past midnight still belongs to the
// evening before. "Finish day" used to archive that day on both devices while it was
// going on, so the next tracked minute started it again: the day began at 00:30
// instead of 22:00, and that went to every device.
test.describe('@supersync Finish day after midnight', () => {
  for (const continuesOn of ['A', 'B'] as const) {
    test(`keeps the start of work when ${continuesOn === 'A' ? 'the finishing' : 'the other'} device continues`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      test.setTimeout(180000);
      const eveningTask = `Evening-${testRunId}`;
      const nightTask = `Night-${testRunId}`;
      const clients: SimulatedE2EClient[] = [];
      try {
        const config = getSuperSyncConfig(await createTestUser(testRunId));
        let evening = 0;
        for (const name of ['A', 'B']) {
          const client = await createSimulatedClient(browser, baseURL!, name, testRunId, {
            // Install before boot so existing RxJS timers never change clocks.
            seedBeforeBoot: async (page) => {
              // 22:00 of the day before, in the browser's timezone
              evening = await page.evaluate(() => new Date().setHours(-2, 0, 0, 0));
              await page.clock.setFixedTime(evening);
            },
          });
          clients.push(client);
          await client.sync.setupSuperSync(config);
          await client.page.evaluate(blockBackgroundSync);
          await client.page.addInitScript(blockBackgroundSync);
          if (name === 'A') {
            await setStartOfNextDay(client.page, '04:00');
            await client.workView.addTask(nightTask);
            await client.workView.addTask(eveningTask);
            await track(client, eveningTask, evening, evening + minutes(5));
            await markTaskDone(client, eveningTask);
          }
          await client.sync.syncAndWait();
          await waitForTask(client.page, nightTask);
        }
        const [a, b] = clients;
        const { day, session } = await readLogicalDay(b.page);
        expect(session).toEqual({ s: evening, e: evening + minutes(5) });

        const night = evening + minutes(150);
        for (const client of clients) {
          await client.page.clock.setFixedTime(night);
        }
        await archiveDoneTasks(a);
        await a.sync.syncAndWait();
        await b.sync.syncAndWait();
        await expect(getTaskElement(b, eveningTask)).toHaveCount(0);

        const [active, other] = continuesOn === 'A' ? [a, b] : [b, a];
        await track(active, nightTask, night, night + minutes(5));
        await active.sync.syncAndWait();
        await other.sync.syncAndWait();

        for (const client of clients) {
          for (const isReloaded of [false, true]) {
            if (isReloaded) {
              await client.page.reload();
              await waitForAppReady(client.page);
            }
            await expect
              .poll(() => readLogicalDay(client.page))
              .toEqual({ day, session: { s: evening, e: night + minutes(5) } });
          }
          await client.page.goto('/#/tag/TODAY/history');
          await expect(client.page.locator('.week-row').first()).toContainText('22:00');
        }
      } finally {
        for (const client of clients) await closeClient(client);
      }
    });
  }
});
