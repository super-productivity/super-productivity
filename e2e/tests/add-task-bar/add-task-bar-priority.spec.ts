import { expect, test } from '../../fixtures/test.fixture';
import { ensureGlobalAddTaskBarOpen } from '../../utils/element-helpers';
import { waitForMenuSettled } from '../../utils/waits';

const ADD_TASK_BAR = 'add-task-bar.global';
const PRIORITY_BUTTON = `${ADD_TASK_BAR} [data-test="add-task-bar-priority-btn"]`;
const CLEAR_PRIORITY_BUTTON = `${ADD_TASK_BAR} [data-test="add-task-bar-clear-priority-btn"]`;

test.describe('Add Task Bar priority', () => {
  test.beforeEach(async ({ workViewPage }) => {
    await workViewPage.waitForTaskList();
  });

  test('a picked priority replaces typed syntax and lands on the new task', async ({
    page,
    taskPage,
    testPrefix,
  }) => {
    const title = `${testPrefix}-prio`;
    const input = await ensureGlobalAddTaskBarOpen(page);
    await input.fill(`${title} p2`);

    const priorityButton = page.locator(PRIORITY_BUTTON);
    await expect(priorityButton).toContainText('Medium');

    await priorityButton.click();
    await waitForMenuSettled(page);
    await page.getByRole('menuitemradio', { name: 'High' }).click();

    await expect(priorityButton).toContainText('High');
    await expect(priorityButton.locator('task-priority-indicator')).toHaveAttribute(
      'data-priority',
      '3',
    );
    await expect(input).toHaveValue(title);

    await input.press('Enter');

    const task = taskPage.getTaskByText(title).first();
    await expect(task.locator('task-priority-indicator')).toHaveAttribute(
      'data-priority',
      '3',
    );
  });

  test('clearing the priority removes the typed token', async ({ page, testPrefix }) => {
    const title = `${testPrefix}-clear`;
    const input = await ensureGlobalAddTaskBarOpen(page);
    await input.fill(`${title} p1`);

    await page.locator(CLEAR_PRIORITY_BUTTON).click();

    await expect(input).toHaveValue(title);
    await expect(page.locator(PRIORITY_BUTTON)).not.toHaveClass(/has-value/);
    await expect(page.locator(CLEAR_PRIORITY_BUTTON)).toHaveCount(0);
  });
});
