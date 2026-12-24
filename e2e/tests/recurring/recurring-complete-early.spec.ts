import { expect, test } from '../../fixtures/test.fixture';
import type { Locator, Page } from '@playwright/test';
import type { TaskPage } from '../../pages/task.page';
import type { WorkViewPage } from '../../pages/work-view.page';
import {
  getRepeatCopies,
  getRepeatSeriesView,
  gotoHashRoute,
  gotoToday,
  openRecurDialog,
  saveRecurDialog,
  setRecurQuickSetting,
} from '../../utils/recurring-task-helpers';
import { waitForMenuSettled, waitForStatePersistence } from '../../utils/waits';

/**
 * https://github.com/super-productivity/super-productivity/issues/8452
 *
 * The next occurrence of a recurring task can be finished before its day, from
 * the Recurring Tasks panel of the project. It adds a done copy of the series,
 * the panel moves on to the date after it, and the day itself adds no second
 * copy.
 */

const MONDAY = '2026-06-15T09:00:00';
const CONTROL = 'Every-day-control';

const panelRow = (page: Page, title: string): Locator =>
  page.locator('repeat-cfg-preview').filter({ hasText: title });

const gotoInbox = (page: Page, title: string): Promise<void> =>
  gotoHashRoute(page, '/#/project/INBOX_PROJECT/tasks', panelRow(page, title));

/**
 * A series whose first copy (15 June) is done, seen in its project, and a daily
 * control series.
 */
const startWithDoneCopy = async (
  page: Page,
  workViewPage: WorkViewPage,
  taskPage: TaskPage,
  title: string,
  quickSetting?: RegExp,
): Promise<void> => {
  await page.clock.setSystemTime(new Date(MONDAY));
  await page.reload();
  await workViewPage.waitForTaskList();
  for (const name of [CONTROL, title]) {
    await workViewPage.addTask(name);
    const task = taskPage.getTaskByText(name).first();
    await taskPage.openTaskDetail(task);
    await openRecurDialog(page);
    if (quickSetting && name === title) {
      await setRecurQuickSetting(page, quickSetting);
      await expect(page.locator('mat-option')).toHaveCount(0);
    }
    await saveRecurDialog(page);
    await page.keyboard.press('Escape');
  }
  await taskPage.markTaskAsDone(taskPage.getTaskByText(title).first());
  await gotoInbox(page, title);
};

const clickRowMenuItem = async (
  page: Page,
  title: string,
  name: string,
): Promise<void> => {
  // Off the list: rows move when one is finished, and the tooltip of the row the
  // mouse then rests on covers this one.
  await page.mouse.move(0, 0);
  await panelRow(page, title).click({ button: 'right' });
  await waitForMenuSettled(page);
  await page.locator('.mat-mdc-menu-panel').getByRole('menuitem', { name }).click();
};

/**
 * Reload on a later day and wait until the copies of that day are created; the
 * daily control series, which gets one every day, shows it.
 */
const reloadOn = async (page: Page, isoTime: string): Promise<void> => {
  await waitForStatePersistence(page);
  await page.goto('about:blank');
  await page.clock.setSystemTime(new Date(isoTime));
  await gotoToday(page);
  await expect
    .poll(
      async () => (await getRepeatSeriesView(page, CONTROL)).cfg?.lastTaskCreationDay,
      { timeout: 30000 },
    )
    .toBe(isoTime.slice(0, 10));
};

for (const isArchived of [false, true]) {
  test(`finishes the next copy early${isArchived ? ', then archives it' : ''}`, async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const title = `${testPrefix}-weekly`;
    await startWithDoneCopy(page, workViewPage, taskPage, title, /Every week on/);
    const date = panelRow(page, title).locator('.date');
    await expect(date).toHaveText(/22\/06/);

    await clickRowMenuItem(page, title, 'Mark 22/06 done');

    await expect(date).toHaveText(/29\/06/);
    await expect(page.locator('task.isDone').filter({ hasText: title })).toHaveCount(2);
    if (isArchived) {
      await page.locator('.e2e-move-done-to-archive').click();
      await expect.poll(() => getRepeatCopies(page, title)).toEqual([]);
    }

    // Its day adds no second copy, the week after it goes on.
    await reloadOn(page, '2026-06-22T09:00:00');
    await reloadOn(page, '2026-06-29T09:00:00');
    await expect
      .poll(
        async () =>
          (await getRepeatCopies(page, title)).filter((c) => c.endsWith('open')),
        {
          timeout: 15000,
        },
      )
      .toEqual(['2026-06-29 open']);
    expect((await getRepeatSeriesView(page, title)).cfg?.deletedInstanceDates).toEqual([
      '2026-06-22',
    ]);
  });
}

test('restarts the count of an after-completion series', async ({
  page,
  workViewPage,
  taskPage,
  testPrefix,
}) => {
  const title = `${testPrefix}-after`;
  await startWithDoneCopy(page, workViewPage, taskPage, title, /After I complete it/i);
  const row = panelRow(page, title);
  // Once a week instead of once a day
  await row.getByRole('button').click();
  const dialog = page.locator('mat-dialog-container');
  await dialog.locator('.repeat-cycle mat-select').first().click();
  await page
    .locator('mat-option')
    .filter({ hasText: /^\s*Weeks?\s*$/ })
    .click();
  await saveRecurDialog(page);
  await expect(row.locator('.date')).toHaveText(/22\/06/);

  await reloadOn(page, '2026-06-18T09:00:00');
  await gotoInbox(page, title);
  await clickRowMenuItem(page, title, 'Mark 22/06 done');

  // A week after today, and only one early copy per day
  await expect(row.locator('.date')).toHaveText(/25\/06/);
  expect(await getRepeatCopies(page, title)).toEqual(
    expect.arrayContaining([`2026-06-18 done`]),
  );
  await row.click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: /Skip for 25\/06/ })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: /^Mark/ })).toHaveCount(0);
  await page.keyboard.press('Escape');

  await reloadOn(page, '2026-06-25T09:00:00');
  await expect
    .poll(
      async () => (await getRepeatCopies(page, title)).filter((c) => c.endsWith('open')),
      {
        timeout: 15000,
      },
    )
    .toEqual(['2026-06-25 open']);
});

test('finishes, skips and separates the next date from the panel and its dialog', async ({
  page,
  workViewPage,
  taskPage,
  testPrefix,
}) => {
  const title = `${testPrefix}-daily`;
  await startWithDoneCopy(page, workViewPage, taskPage, title);
  const row = panelRow(page, title);
  const date = row.locator('.date');
  const dialog = page.locator('mat-dialog-container');

  await row.getByRole('button').click();
  const markDoneBtn = dialog.getByRole('button', {
    name: 'Mark 16/06 done',
    exact: true,
  });
  // Not while the rule that gave the date has unsaved changes
  await setRecurQuickSetting(page, /Every Monday through Friday/i);
  await expect(markDoneBtn).toBeDisabled();
  await expect(dialog.getByRole('button', { name: 'Skip for 16/06' })).toBeDisabled();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toHaveCount(0);
  await row.getByRole('button').click();
  await markDoneBtn.click();
  await expect(dialog).toHaveCount(0);
  await expect(date).toHaveText(/17\/06/);

  await clickRowMenuItem(page, title, 'Skip for 17/06');
  await dialog.getByRole('button').last().click();
  await expect(dialog).toHaveCount(0);
  await expect(date).toHaveText(/18\/06/);

  await clickRowMenuItem(page, title, 'Separate task for 18/06');
  await expect(date).toHaveText(/19\/06/);

  const { cfg, tasks } = await getRepeatSeriesView(page, title);
  expect(cfg?.deletedInstanceDates).toEqual(['2026-06-16', '2026-06-17', '2026-06-18']);
  expect(
    tasks
      .map(({ dueDay, isDone, repeatCfgId }) => [dueDay, isDone, !!repeatCfgId])
      .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
  ).toEqual([
    ['2026-06-15', true, true],
    ['2026-06-16', true, true],
    ['2026-06-18', false, false],
  ]);
});

test('brings an early copy back when it is unticked', async ({
  page,
  workViewPage,
  taskPage,
  testPrefix,
}) => {
  const title = `${testPrefix}-untick`;
  await startWithDoneCopy(page, workViewPage, taskPage, title);
  await clickRowMenuItem(page, title, 'Mark 16/06 done');
  await expect.poll(() => getRepeatCopies(page, title)).toContain('2026-06-16 done');

  const id = (await getRepeatSeriesView(page, title)).tasks.find((task) =>
    task.id.endsWith('2026-06-16'),
  )!.id;
  await page.locator(`task[data-task-id="${id}"] done-toggle`).click();
  await expect.poll(() => getRepeatCopies(page, title)).toContain('2026-06-16 open');

  await reloadOn(page, '2026-06-16T09:00:00');
  await expect(page.locator(`task[data-task-id="${id}"]`)).toBeVisible({
    timeout: 15000,
  });
  expect(
    (await getRepeatCopies(page, title)).filter((c) => c.startsWith('2026-06-16')),
  ).toEqual(['2026-06-16 open']);
});
