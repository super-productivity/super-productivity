import { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { WorkViewPage } from '../../pages/work-view.page';
import { TaskPage } from '../../pages/task.page';
import { rowOf } from '../../utils/nested-subtask-sync';
import { scheduleToday } from '../../utils/schedule-task-helper';

// Nested subtasks plan §9 item 3: on Today, a family whose root is not in
// Today. The middle task's row (and the sub-subtask inside it) belongs to one
// list at a time.

const TWO_HOURS_MS = 2 * 60 * 60 * 1000;
const INDENT = 'Alt+Shift+ArrowRight';

const getFutureTimeToday = (): string => {
  const now = new Date();
  const future = new Date(now.getTime() + TWO_HOURS_MS);
  if (future.getDate() !== now.getDate()) {
    // Close to midnight: clamp to the last minutes of today.
    return '23:59';
  }
  const hh = String(future.getHours()).padStart(2, '0');
  const mm = String(future.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
};

/**
 * Root (in the Inbox, not in Today) with Middle and Child, Child nested under
 * Middle. Give Middle a distinct priority so grouping would split the two.
 */
const setUpFamily = async (
  { workViewPage, taskPage }: { workViewPage: WorkViewPage; taskPage: TaskPage },
  prefix: string,
): Promise<{ middle: Locator; child: Locator }> => {
  await workViewPage.gotoInbox();
  await workViewPage.addTask(`${prefix}-Root`);
  const root = taskPage.getTaskByText(`${prefix}-Root`).first();
  await workViewPage.addSubTask(root, `${prefix}-Middle p1`);
  await workViewPage.addSubTask(root, `${prefix}-Child`);
  const subTasks = taskPage.getSubTasks(root);
  const middle = subTasks.filter({ hasText: `${prefix}-Middle` }).first();
  // Nesting leaves the old row behind until it has animated out; rowOf skips it.
  const child = rowOf({ page: root.page() }, `${prefix}-Child`);

  await child.focus();
  await child.press(INDENT);
  await expect(taskPage.getSubTasks(middle)).toHaveCount(1);
  // The app focuses the moved row two frames later. Going on before that can
  // send the next key to it instead of the row the test focuses next.
  await expect(child).toBeFocused();
  return { middle, child };
};

const goToToday = async (page: Page, workViewPage: WorkViewPage): Promise<void> => {
  await page.goto('/#/tag/TODAY/tasks');
  await expect(page.locator('page-title .page-title-text')).toHaveText('Today');
  await workViewPage.waitForTaskList();
};

const groupByPriority = async (page: Page): Promise<void> => {
  await page.locator('.task-filter-btn').click();
  await page.locator('.mat-mdc-menu-item', { hasText: 'Group By' }).click();
  await page.locator('.mat-mdc-menu-item', { hasText: 'Priority' }).last().click();
  await page.keyboard.press('Escape');
  await expect(page.getByText('High', { exact: true })).toBeVisible();
};

test('groups an overdue family once and adds both tasks to Today', async ({
  page,
  workViewPage,
  taskPage,
  testPrefix: p,
}) => {
  // Install the clock before the app starts its RxJS timers.
  await page.goto('about:blank');
  await page.clock.setFixedTime(new Date('2026-03-16T12:00:00'));
  const { middle, child } = await setUpFamily({ workViewPage, taskPage }, p);
  await scheduleToday(page, middle);
  await scheduleToday(page, child);
  await page.clock.setFixedTime(new Date('2026-03-17T12:00:00'));
  await goToToday(page, workViewPage);

  const overdue = page.locator('.overdue-tasks');
  await expect(overdue).toBeVisible({ timeout: 30000 });
  await groupByPriority(page);
  await expect(
    overdue.getByText('From previous days (1)', { exact: true }),
  ).toBeVisible();
  await expect(overdue.locator('task-title', { hasText: `${p}-Child` })).toHaveCount(1);

  // The hover button of a row under the pointer is "Add to Today [Shift+T]".
  await overdue.getByRole('button', { name: 'Add to Today', exact: true }).click();
  await expect(overdue).toBeHidden();
  await expect(
    page.locator('task-list[listModelId="UNDONE"] task task task-title', {
      hasText: `${p}-Child`,
    }),
  ).toBeVisible();
});

test.describe('Later Today: nested subtasks', () => {
  test('a tracked sub-subtask moves its middle task to the main list', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const p = testPrefix;
    const { middle } = await setUpFamily({ workViewPage, taskPage }, p);
    await scheduleToday(page, middle, getFutureTimeToday());
    await goToToday(page, workViewPage);

    const panel = page.locator('task-list[listModelId="LATER_TODAY"]');
    const mainList = page.locator('task-list[listModelId="UNDONE"]').first();
    const childInPanel = panel.locator('task').filter({ hasText: `${p}-Child` });
    await expect(childInPanel.first()).toBeVisible({ timeout: 10000 });

    await childInPanel.last().focus();
    await page.keyboard.press('y');

    // Working on the sub-subtask makes its middle task current, like a stored
    // subtask takes its parent out of the panel.
    await expect(
      mainList.locator('task').filter({ hasText: `${p}-Child` }),
    ).not.toHaveCount(0);
    await expect(panel.locator('task').filter({ hasText: `${p}-Middle` })).toHaveCount(0);
    await expect(page.locator('task-title', { hasText: `${p}-Child` })).toHaveCount(1);
  });

  test('a sub-subtask due today shows once, inside its middle task', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const p = testPrefix;
    const { middle, child } = await setUpFamily({ workViewPage, taskPage }, p);
    await scheduleToday(page, middle, getFutureTimeToday());
    await scheduleToday(page, child);
    await goToToday(page, workViewPage);

    const panel = page.locator('task-list[listModelId="LATER_TODAY"]');
    const middleInPanel = panel.locator('task').filter({ hasText: `${p}-Middle` });
    await expect(middleInPanel.first()).toBeVisible({ timeout: 10000 });
    await expect(page.locator('task-title', { hasText: `${p}-Child` })).toHaveCount(1);
    await expect(taskPage.getSubTasks(middleInPanel.first())).toHaveCount(1);
  });

  test('an upcoming child stays under its middle task in the main list', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix: p,
  }) => {
    const { middle, child } = await setUpFamily({ workViewPage, taskPage }, p);
    await scheduleToday(page, middle);
    await scheduleToday(page, child, getFutureTimeToday());
    await goToToday(page, workViewPage);

    await expect(page.locator('task-title', { hasText: `${p}-Child` })).toHaveCount(1);
    await expect(
      page.locator('task-list[listModelId="UNDONE"] task task task-title', {
        hasText: `${p}-Child`,
      }),
    ).toBeVisible();
    await expect(page.locator('task-list[listModelId="LATER_TODAY"]')).toHaveCount(0);
  });

  test('groups and counts a nested family once in Later Today', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix: p,
  }) => {
    const { middle, child } = await setUpFamily({ workViewPage, taskPage }, p);
    await scheduleToday(page, middle, getFutureTimeToday());
    await scheduleToday(page, child, getFutureTimeToday());
    await goToToday(page, workViewPage);

    await groupByPriority(page);
    await expect(page.getByText('Later Today (1)', { exact: true })).toBeVisible();
    await expect(page.locator('task-title', { hasText: `${p}-Child` })).toHaveCount(1);
  });
});
