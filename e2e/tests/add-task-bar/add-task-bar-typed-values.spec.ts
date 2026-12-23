import { expect, test } from '../../fixtures/test.fixture';
import { ensureGlobalAddTaskBarOpen } from '../../utils/element-helpers';

const PANEL = 'add-task-bar.global add-task-bar-panel';

test.describe('Add Task Bar: typed values', () => {
  test('Enter completes what is typed, then adds the task', async ({
    page,
    workViewPage,
    taskPage,
    tagPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const tagName = `${testPrefix}-calls`;
    await tagPage.createTag(tagName);

    const title = `${testPrefix} Call Anna`;
    const input = await ensureGlobalAddTaskBarOpen(page);
    await input.click();
    await page.keyboard.type(`${title} @tod`);
    await expect(page.locator(`${PANEL} .isMarked`)).toHaveText(/Today/);
    await page.keyboard.press('Enter');
    await expect(input).toHaveValue(`${title} @today `);

    await page.keyboard.type(`#${tagName.slice(0, -2)}`);
    await expect(page.locator(`${PANEL} .isMarked`)).toHaveText(new RegExp(tagName));
    await page.keyboard.press('Enter');
    await expect(input).toHaveValue(`${title} @today #${tagName} `);

    await page.keyboard.press('Enter');
    await expect(input).toHaveValue('');
    const task = taskPage.getTaskByText(title);
    await expect(task).toBeVisible();
    await expect(tagPage.getTagOnTask(task, tagName)).toBeVisible();
  });

  test('a shortcut opens the same choices for the arrow keys', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    const input = await ensureGlobalAddTaskBarOpen(page);
    await input.fill('Call Anna');

    await input.press('Control+7');
    await expect(page.locator(`${PANEL} .choice`).first()).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');

    await expect(
      page.locator('add-task-bar.global [data-test="add-task-bar-estimate-btn"]'),
    ).toContainText('10m');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('Call Anna');
  });

  // The bar's own example names a tag, so a first task often leads to this question.
  test('Enter creates the new tag that a task names', async ({
    page,
    workViewPage,
    taskPage,
    tagPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const title = `${testPrefix} Call Anna`;
    const tagName = `${testPrefix}-family`;
    const input = await ensureGlobalAddTaskBarOpen(page);
    await input.fill(`${title} #${tagName}`);
    await input.press('Enter');
    const question = page.locator('dialog-confirm');
    await expect(question).toContainText(`create the new tag ${tagName}?`);
    await expect(question.getByRole('button', { name: 'Create tag' })).toBeFocused();

    await page.keyboard.press('Enter');
    const task = taskPage.getTaskByText(title);
    await expect(tagPage.getTagOnTask(task, tagName)).toBeVisible();
  });

  // #8046: the second task got the first one's time and estimate, unnoticed.
  test('the next task gets the day but neither the time nor the estimate', async ({
    page,
    workViewPage,
    plannerPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const input = await ensureGlobalAddTaskBarOpen(page);
    await input.fill(`${testPrefix} Dentist @tomorrow 3pm t30m`);
    await input.press('Enter');
    await expect(input).toHaveValue('');
    await input.fill(`${testPrefix} Buy milk`);
    await input.press('Enter');
    await expect(input).toHaveValue('');
    await input.press('Escape');

    await plannerPage.navigateToPlanner();
    const tomorrow = page.locator('planner-day').nth(1);
    const timed = tomorrow.locator('.scheduled-items planner-task');
    await expect(timed).toHaveCount(1);
    await expect(timed).toContainText('Dentist');
    await expect(timed).toContainText('30m');
    const untimed = tomorrow.locator('.normal-tasks-items planner-task');
    await expect(untimed).toHaveCount(1);
    await expect(untimed).toContainText('Buy milk');
    await expect(untimed).not.toContainText('30m');
  });
});
