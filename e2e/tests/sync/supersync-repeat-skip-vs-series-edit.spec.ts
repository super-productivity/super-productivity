import { test, expect } from '../../fixtures/supersync.fixture';
import {
  createTestUser,
  getSuperSyncConfig,
  createSimulatedClient,
  closeClient,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import {
  getRepeatSeriesView,
  gotoHashRoute,
  gotoToday,
  openRecurDialog,
  saveRecurDialog,
  setRecurQuickSetting,
} from '../../utils/recurring-task-helpers';
import { blockBackgroundSync } from '../../utils/time-preserving-resolution-helpers';
import { TaskPage } from '../../pages/task.page';

/**
 * https://github.com/super-productivity/super-productivity/issues/11699
 *
 * "Skip for <date>" on a projected occurrence of a recurring task adds the day
 * to the series' `deletedInstanceDates`. Device A skips Tuesday while device B,
 * before it has seen that skip, changes the same series:
 *
 * - `rule edit`: B switches the rule from Daily to Monday through Friday (the
 *   skipped Tuesday stays an occurrence). Both changes must hold.
 * - `other skip`: B skips Wednesday. Both write the same list, so the later
 *   skip wins, but all devices must agree on it.
 *
 * Checked on both devices after the sync, after a reload, and on a fresh
 * device. Both conflict directions (which device resolves) and both timestamp
 * winners (whose write is later) are covered.
 */

const START = '2026-06-15T15:00:00'; // a Monday
const LATER_SAME_DAY = '2026-06-15T18:00:00';
const SKIPPED_BY_A = { day: '2026-06-16', label: '16/06' };
const SKIPPED_BY_B = { day: '2026-06-17', label: '17/06' };

type Fixtures = {
  browser: Parameters<typeof createSimulatedClient>[0];
  baseURL?: string;
  testRunId: string;
};
type Concurrent = 'rule edit' | 'other skip';
type Side = 'A' | 'B';

const openRepeatDialogOfTask = async (
  client: SimulatedE2EClient,
  title: string,
): Promise<void> => {
  const task = client.page.locator(`task:not(.isDone):has-text("${title}")`).first();
  await new TaskPage(client.page).openTaskDetail(task);
  await openRecurDialog(client.page);
};

const makeDaily = async (client: SimulatedE2EClient, title: string): Promise<void> => {
  await client.workView.addTask(title);
  await waitForTask(client.page, title);
  await openRepeatDialogOfTask(client, title);
  await saveRecurDialog(client.page);
  await client.page.keyboard.press('Escape');
};

const editRuleToWeekdays = async (
  client: SimulatedE2EClient,
  title: string,
): Promise<void> => {
  await gotoHashRoute(
    client.page,
    '/#/tag/TODAY/tasks',
    client.page.locator(`task:has-text("${title}")`).first(),
  );
  await openRepeatDialogOfTask(client, title);
  await setRecurQuickSetting(client.page, /Every Monday through Friday/i);
  await saveRecurDialog(client.page);
  await client.page.keyboard.press('Escape');
  await expect
    .poll(async () => (await getRepeatSeriesView(client.page, title)).cfg?.quickSetting)
    .toBe('MONDAY_TO_FRIDAY');
};

/** "Skip for <date>" on the planner projection of `day`, confirmed. */
const skipDay = async (
  client: SimulatedE2EClient,
  title: string,
  { day, label }: { day: string; label: string },
): Promise<void> => {
  const projection = client.page
    .locator(`planner-day[data-day="${day}"] planner-repeat-projection`)
    .filter({ hasText: title });
  await gotoHashRoute(client.page, '/#/planner', projection.first());
  await projection.click();
  const dialog = client.page.locator(
    'mat-dialog-container:has(dialog-edit-task-repeat-cfg)',
  );
  await dialog.getByRole('button', { name: `Skip for ${label}`, exact: true }).click();
  await client.page.locator('dialog-confirm [e2e="confirmBtn"]').click();
  await expect(client.page.locator('mat-dialog-container')).toHaveCount(0, {
    timeout: 10000,
  });
  await expect
    .poll(
      async () =>
        (await getRepeatSeriesView(client.page, title)).cfg?.deletedInstanceDates,
    )
    .toContain(day);
};

const runScenario = async (
  { browser, baseURL, testRunId }: Fixtures,
  concurrent: Concurrent,
  resolver: Side,
  laterWriter: Side,
): Promise<void> => {
  const clients: SimulatedE2EClient[] = [];
  try {
    const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
    const kind = concurrent === 'rule edit' ? 'rule' : 'skip';
    const title = `Skip-${kind}-${resolver}${laterWriter}-${testRunId}`;

    const a = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
    clients.push(a);
    const b = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
    clients.push(b);
    for (const client of [a, b]) {
      await client.page.clock.setSystemTime(new Date(START));
      await client.page.reload();
      await client.workView.waitForTaskList();
    }
    await a.sync.setupSuperSync(syncConfig);
    await b.sync.setupSuperSync(syncConfig);

    // 1. A creates the daily series; both devices agree.
    await makeDaily(a, title);
    await a.sync.syncAndWait();
    await b.sync.syncAndWait();
    await waitForTask(b.page, title);
    for (const client of [a, b]) {
      await client.page.evaluate(blockBackgroundSync);
      await client.page.addInitScript(blockBackgroundSync);
    }

    // 2. A skips Tuesday; B changes the series without having seen it.
    const writes: Record<Side, () => Promise<void>> = {
      A: () => skipDay(a, title, SKIPPED_BY_A),
      B: () =>
        concurrent === 'rule edit'
          ? editRuleToWeekdays(b, title)
          : skipDay(b, title, SKIPPED_BY_B),
    };
    const earlierWriter: Side = laterWriter === 'A' ? 'B' : 'A';
    await writes[earlierWriter]();
    const later = laterWriter === 'A' ? a : b;
    await later.page.clock.setSystemTime(new Date(LATER_SAME_DAY));
    await writes[laterWriter]();

    // 3. Converge; `resolver` downloads the other side's write while its own
    //    is pending.
    const [first, second] = resolver === 'A' ? [b, a] : [a, b];
    await first.sync.syncAndWait();
    await second.sync.syncAndWait();
    await first.sync.syncAndWait();

    const expectedSkips = [
      concurrent === 'rule edit' || laterWriter === 'A'
        ? SKIPPED_BY_A.day
        : SKIPPED_BY_B.day,
    ];
    const expectSeries = async (
      client: SimulatedE2EClient,
      step: string,
    ): Promise<void> => {
      const message = `${step}, client ${client.clientName}`;
      await expect
        .poll(
          async () =>
            (await getRepeatSeriesView(client.page, title)).cfg?.deletedInstanceDates,
          { timeout: 10000, message },
        )
        .toEqual(expectedSkips);
      const view = await getRepeatSeriesView(client.page, title);
      expect(view.cfg?.quickSetting, message).toBe(
        concurrent === 'rule edit' ? 'MONDAY_TO_FRIDAY' : 'DAILY',
      );
      // No task was created for a skipped day.
      expect(
        view.tasks.filter((task) => expectedSkips.includes(task.dueDay ?? '')),
        message,
      ).toEqual([]);
    };

    for (const client of [a, b]) {
      await expectSeries(client, 'after sync');
    }
    for (const client of [a, b]) {
      // The planner, where the skip was made, has no task list to wait for.
      await gotoToday(client.page);
      await client.page.reload();
      await client.workView.waitForTaskList();
      await expectSeries(client, 'after reload');
    }

    // 4. A fresh device sees the same.
    const c = await createSimulatedClient(browser, baseURL!, 'C', testRunId);
    clients.push(c);
    await c.page.clock.setSystemTime(new Date(LATER_SAME_DAY));
    await c.page.reload();
    await c.workView.waitForTaskList();
    await c.sync.setupSuperSync(syncConfig);
    await c.sync.syncAndWait();
    await waitForTask(c.page, title);
    await expectSeries(c, 'fresh device');
  } finally {
    for (const client of clients) {
      await closeClient(client);
    }
  }
};

test.describe('@supersync Skip for date vs a concurrent series change (#11699)', () => {
  for (const concurrent of ['rule edit', 'other skip'] as const) {
    for (const resolver of ['B', 'A'] as const) {
      for (const laterWriter of ['B', 'A'] as const) {
        test(`devices agree after a concurrent ${concurrent} (resolver ${resolver}, later write ${laterWriter})`, async ({
          browser,
          baseURL,
          testRunId,
        }) => {
          await runScenario(
            { browser, baseURL, testRunId },
            concurrent,
            resolver,
            laterWriter,
          );
        });
      }
    }
  }
});
