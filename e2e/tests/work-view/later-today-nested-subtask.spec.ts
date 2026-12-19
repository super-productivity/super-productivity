import { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { WorkViewPage } from '../../pages/work-view.page';
import { TaskPage } from '../../pages/task.page';

// Nested subtasks plan §9 item 3: on Today, a family whose root is not in
// Today and whose middle task starts later today. The middle task's row (and
// the sub-subtask inside it) belongs to one list at a time.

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

/** Schedules `task` for today, at `time` when given, via the dialog ('s'). */
const scheduleToday = async (page: Page, task: Locator, time?: string): Promise<void> => {
  await task.focus();
  await page.keyboard.press('s');
  const dialog = page.locator('dialog-schedule-task');
  await expect(dialog).toBeVisible({ timeout: 10000 });
  await dialog.locator('.mat-calendar-body-today').first().click();
  if (time) {
    const timeInput = dialog.locator('input[type="time"]');
    await timeInput.waitFor({ state: 'visible', timeout: 10000 });
    await timeInput.fill(time);
  }
  await dialog.locator('[data-test-id="schedule-submit-btn"]').click();
  await dialog.waitFor({ state: 'hidden', timeout: 10000 });
};

/**
 * Root (in the Inbox, not in Today) with Middle and Child, Child nested under
 * Middle, and Middle scheduled later today. Returns the Child row locator.
 */
const setUpFamily = async (
  page: Page,
  { workViewPage, taskPage }: { workViewPage: WorkViewPage; taskPage: TaskPage },
  prefix: string,
): Promise<{ child: Locator }> => {
  await page.goto('/#/project/INBOX_PROJECT/tasks');
  await workViewPage.waitForTaskList();
  await workViewPage.addTask(`${prefix}-Root`);
  const root = taskPage.getTaskByText(`${prefix}-Root`).first();
  await workViewPage.addSubTask(root, `${prefix}-Middle`);
  await workViewPage.addSubTask(root, `${prefix}-Child`);
  const subTasks = taskPage.getSubTasks(root);
  const middle = subTasks.filter({ hasText: `${prefix}-Middle` }).first();
  const child = subTasks.filter({ hasText: `${prefix}-Child` }).last();

  await child.focus();
  await child.press(INDENT);
  await expect(taskPage.getSubTasks(middle)).toHaveCount(1);
  await scheduleToday(page, middle, getFutureTimeToday());
  return { child };
};

const goToToday = async (page: Page, workViewPage: WorkViewPage): Promise<void> => {
  await page.goto('/#/tag/TODAY/tasks');
  await workViewPage.waitForTaskList();
};

test.describe('Later Today: nested subtasks', () => {
  test('a tracked sub-subtask moves its middle task to the main list', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const p = testPrefix;
    await setUpFamily(page, { workViewPage, taskPage }, p);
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
    const { child } = await setUpFamily(page, { workViewPage, taskPage }, p);
    await scheduleToday(page, child);
    await goToToday(page, workViewPage);

    const panel = page.locator('task-list[listModelId="LATER_TODAY"]');
    const middleInPanel = panel.locator('task').filter({ hasText: `${p}-Middle` });
    await expect(middleInPanel.first()).toBeVisible({ timeout: 10000 });
    await expect(page.locator('task-title', { hasText: `${p}-Child` })).toHaveCount(1);
    await expect(taskPage.getSubTasks(middleInPanel.first())).toHaveCount(1);
  });
});
