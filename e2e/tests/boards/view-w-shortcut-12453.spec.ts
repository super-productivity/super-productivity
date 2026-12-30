import { expect, test } from '../../fixtures/test.fixture';

// #12453: pressing W in a view jumped to the last open project. A view is
// already a task list, so W now stays and focuses its first task.
test.describe('Views: W shortcut #12453', () => {
  test('stays on the view and focuses its first task', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const taskName = `${testPrefix}-view-w`;
    await workViewPage.addTask(taskName);

    await page.goto('/#/boards/EISENHOWER_MATRIX');
    await expect(page.locator('boards')).toBeVisible({ timeout: 10000 });
    const createTagsBtn = page.locator('button', { hasText: /create tags?/i });
    if (await createTagsBtn.isVisible().catch(() => false)) {
      await createTagsBtn.click();
    }
    const card = page.locator('boards planner-task').filter({ hasText: taskName });
    await expect(card).toBeVisible({ timeout: 10000 });

    await page.locator('body').click({ position: { x: 1, y: 1 } });
    await page.keyboard.press('w');

    await expect(card).toBeFocused();
    expect(page.url()).toContain('/boards/EISENHOWER_MATRIX');
  });
});
