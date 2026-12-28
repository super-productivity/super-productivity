import { test, expect } from '../../fixtures/supersync.fixture';
import type { Locator } from '@playwright/test';
import {
  createTestUser,
  getSuperSyncConfig,
  createSimulatedClient,
  closeClient,
  waitForTask,
  type SimulatedE2EClient,
} from '../../utils/supersync-helpers';
import {
  crossDayWithControlSeries,
  getRepeatCopies,
  getRepeatSeriesView,
  gotoHashRoute,
  openRecurDialog,
  saveRecurDialog,
  setRecurQuickSetting,
} from '../../utils/recurring-task-helpers';
import { blockBackgroundSync } from '../../utils/time-preserving-resolution-helpers';
import { waitForMenuSettled } from '../../utils/waits';
import { TaskPage } from '../../pages/task.page';

/**
 * https://github.com/super-productivity/super-productivity/issues/8452
 *
 * "Mark <date> done" finishes the next occurrence of a series before its day.
 * It writes the day to `deletedInstanceDates`, then `addTask` (the linked copy,
 * same id on every device), then the done state as an update of its own.
 *
 * Two devices that do this, or skip the day, without having seen each other
 * must agree afterwards, keep the finished copies, and add no second copy when
 * the day comes. `deletedInstanceDates` is one last-write-wins value, so the
 * device that writes it first can lose a day; then the copy, live or archived,
 * has to hold the day.
 */

const START = '2026-06-15T09:00:00'; // a Monday
const LATER = '2026-06-15T18:00:00';

type Fixtures = {
  browser: Parameters<typeof createSimulatedClient>[0];
  baseURL?: string;
  testRunId: string;
};
type Client = SimulatedE2EClient;

interface Scenario {
  a: Client;
  b: Client;
  title: string;
  controlTitle: string;
}

const panelRow = (client: Client, title: string): Locator =>
  client.page.locator('repeat-cfg-preview').filter({ hasText: title });

const addSeries = async (
  client: Client,
  title: string,
  isAfterCompletion: boolean,
): Promise<void> => {
  await client.workView.addTask(title);
  await waitForTask(client.page, title);
  await new TaskPage(client.page).openTaskDetail(
    client.page.locator(`task:has-text("${title}")`).first(),
  );
  await openRecurDialog(client.page);
  if (isAfterCompletion) {
    await setRecurQuickSetting(client.page, /After I complete it/i);
    await expect(client.page.locator('mat-option')).toHaveCount(0);
  }
  await saveRecurDialog(client.page);
  await client.page.keyboard.press('Escape');
};

const clickRowMenuItem = async (
  { page }: Client,
  row: Locator,
  name: string,
): Promise<void> => {
  // Off the list: a finished copy moves the rows down, so the mouse would rest on
  // another one, whose tooltip covers this row.
  await page.mouse.move(0, 0);
  await row.click({ button: 'right' });
  await waitForMenuSettled(page);
  await page.locator('.mat-mdc-menu-panel').getByRole('menuitem', { name }).click();
};

/** Finish the next occurrence from the project's Recurring Tasks panel. */
const markDone = async (
  client: Client,
  title: string,
  monthDay: string,
): Promise<void> => {
  const row = panelRow(client, title);
  await clickRowMenuItem(client, row, `Mark ${monthDay} done`);
  await expect(row.locator('.date')).not.toHaveText(new RegExp(monthDay));
};

const skip = async (client: Client, title: string, monthDay: string): Promise<void> => {
  const row = panelRow(client, title);
  await clickRowMenuItem(client, row, `Skip for ${monthDay}`);
  await client.page.locator('mat-dialog-container').getByRole('button').last().click();
  await expect(row.locator('.date')).not.toHaveText(new RegExp(monthDay));
};

const converge = async (first: Client, second: Client): Promise<void> => {
  await first.sync.syncAndWait();
  await second.sync.syncAndWait();
  await first.sync.syncAndWait();
};

/** The copies of the series as "day done|open", the same on both devices. */
const expectSameCopies = async (
  { a, b, title }: Scenario,
  expected: string[],
  step: string,
): Promise<void> => {
  for (const client of [a, b]) {
    await expect
      .poll(() => getRepeatCopies(client.page, title), {
        timeout: 10000,
        message: `${step}, client ${client.clientName}`,
      })
      .toEqual(expected);
  }
  expect(await getRepeatSeriesView(a.page, title), step).toEqual(
    await getRepeatSeriesView(b.page, title),
  );
};

/** The day comes on both devices; each runs its own repeat generation first. */
const crossDayOnBoth = async (
  { a, b, controlTitle }: Scenario,
  day: string,
): Promise<void> => {
  await crossDayWithControlSeries(a.page, controlTitle, `${day}T00:05:00`);
  await crossDayWithControlSeries(b.page, controlTitle, `${day}T09:00:00`);
  await converge(a, b);
};

/** Both devices show the project with a series whose first copy is done. */
const runScenario = async (
  { browser, baseURL, testRunId }: Fixtures,
  body: (scenario: Scenario) => Promise<void>,
  isAfterCompletion = false,
): Promise<void> => {
  let clientA: Client | null = null;
  let clientB: Client | null = null;
  try {
    const syncConfig = getSuperSyncConfig(await createTestUser(testRunId));
    const title = `Early-${testRunId}`;
    const controlTitle = `Control-${testRunId}`;

    clientA = await createSimulatedClient(browser, baseURL!, 'A', testRunId);
    clientB = await createSimulatedClient(browser, baseURL!, 'B', testRunId);
    const a = clientA;
    const b = clientB;
    for (const client of [a, b]) {
      await client.page.clock.setSystemTime(new Date(START));
      await client.page.reload();
      await client.workView.waitForTaskList();
    }
    await a.sync.setupSuperSync(syncConfig);
    await b.sync.setupSuperSync(syncConfig);

    await addSeries(a, title, isAfterCompletion);
    await addSeries(a, controlTitle, false);
    await new TaskPage(a.page).markTaskAsDone(
      a.page.locator(`task:has-text("${title}")`).first(),
    );
    await converge(a, b);
    for (const client of [a, b]) {
      await gotoHashRoute(
        client.page,
        '/#/project/INBOX_PROJECT/tasks',
        panelRow(client, title),
      );
      await client.page.evaluate(blockBackgroundSync);
    }
    await body({ a, b, title, controlTitle });
  } finally {
    if (clientA) await closeClient(clientA);
    if (clientB) await closeClient(clientB);
  }
};

test.describe('@supersync Finish a recurring occurrence early (#8452)', () => {
  test('both devices finish the same day: one done copy, none on the day', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    await runScenario({ browser, baseURL, testRunId }, async (scenario) => {
      const { a, b, title } = scenario;
      await markDone(a, title, '16/06');
      await markDone(b, title, '16/06');
      await converge(a, b);
      const expected = ['2026-06-15 done', '2026-06-16 done'];
      await expectSameCopies(scenario, expected, 'after both finished it');

      await crossDayOnBoth(scenario, '2026-06-16');
      await expectSameCopies(scenario, expected, 'on the day');
    });
  });

  for (const resolver of ['A', 'B'] as const) {
    test(`one device finishes the day, the other skips it: the done copy stays (resolver ${resolver})`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      await runScenario({ browser, baseURL, testRunId }, async (scenario) => {
        const { a, b, title } = scenario;
        await markDone(a, title, '16/06');
        await skip(b, title, '16/06');
        await (resolver === 'A' ? converge(b, a) : converge(a, b));
        const expected = ['2026-06-15 done', '2026-06-16 done'];
        await expectSameCopies(scenario, expected, 'after both wrote');

        await crossDayOnBoth(scenario, '2026-06-16');
        await expectSameCopies(scenario, expected, 'on the day');
      });
    });

    test(`the day lost from the skip list does not come again, even once archived (resolver ${resolver})`, async ({
      browser,
      baseURL,
      testRunId,
    }) => {
      await runScenario({ browser, baseURL, testRunId }, async (scenario) => {
        const { a, b, title } = scenario;
        // B finishes two days, then A writes its list with only the first.
        await markDone(b, title, '16/06');
        await markDone(b, title, '17/06');
        await a.page.clock.setSystemTime(new Date(LATER));
        await markDone(a, title, '16/06');
        await (resolver === 'A' ? converge(b, a) : converge(a, b));
        await expectSameCopies(
          scenario,
          ['2026-06-15 done', '2026-06-16 done', '2026-06-17 done'],
          'after both wrote',
        );
        expect(
          (await getRepeatSeriesView(a.page, title)).cfg?.deletedInstanceDates,
          'the later list won, so this test covers the lost day',
        ).toEqual(['2026-06-16']);

        await a.page.locator('.e2e-move-done-to-archive').click();
        await expect
          .poll(async () => (await getRepeatSeriesView(a.page, title)).tasks)
          .toEqual([]);
        await converge(a, b);
        await expectSameCopies(scenario, [], 'archived');

        await crossDayOnBoth(scenario, '2026-06-16');
        await crossDayOnBoth(scenario, '2026-06-17');
        await expectSameCopies(scenario, [], 'on the lost day');

        await crossDayOnBoth(scenario, '2026-06-18');
        await expectSameCopies(scenario, ['2026-06-18 open'], 'the day after');
      });
    });
  }

  test('after completion: finished on different days, the count restarts once', async ({
    browser,
    baseURL,
    testRunId,
  }) => {
    await runScenario(
      { browser, baseURL, testRunId },
      async (scenario) => {
        const { a, b, title, controlTitle } = scenario;
        // Weekly, so 22 June is next on both devices.
        await crossDayWithControlSeries(a.page, controlTitle, '2026-06-17T09:00:00');
        await markDone(a, title, '22/06');
        await crossDayWithControlSeries(b.page, controlTitle, '2026-06-18T09:00:00');
        await markDone(b, title, '22/06');
        await crossDayWithControlSeries(a.page, controlTitle, '2026-06-18T09:30:00');
        await converge(a, b);
        const done = ['2026-06-15 done', '2026-06-17 done', '2026-06-18 done'];
        await expectSameCopies(scenario, done, 'after both finished it');
        for (const client of [a, b]) {
          await expect(panelRow(client, title).locator('.date')).toHaveText(/25\/06/);
        }

        await crossDayOnBoth(scenario, '2026-06-24');
        await expectSameCopies(scenario, done, 'a week after the first');
        await crossDayOnBoth(scenario, '2026-06-25');
        await expectSameCopies(
          scenario,
          [...done, '2026-06-25 open'],
          'a week after the last',
        );
      },
      true,
    );
  });
});
