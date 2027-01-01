import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';

/**
 * Ticks the row's done box, then runs a follow-up click well inside the 200ms
 * checkmark animation. Both happen in the page: Playwright round trips could
 * outlast the animation and make the test pass for the wrong reason.
 */
const tickThenClick = async (
  page: Page,
  toggleSelector: string,
  nextSelector: string,
): Promise<void> => {
  const elapsed = await page.evaluate(
    async ([toggle, next]) => {
      const toggleEl = document.querySelector<HTMLElement>(toggle);
      const nextEl = document.querySelector<HTMLElement>(next);
      if (!toggleEl || !nextEl) throw new Error(`Missing ${toggle} or ${next}`);
      const start = performance.now();
      toggleEl.click();
      await new Promise((resolve) => setTimeout(resolve, 50));
      nextEl.click();
      return performance.now() - start;
    },
    [toggleSelector, nextSelector],
  );
  expect(elapsed).toBeLessThan(200);
};

test.describe('Done animation', () => {
  test('keeps a task done when its view is left during the animation', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Leave the list');
    await expect(page.locator('task')).toHaveCount(1);

    await tickThenClick(page, 'task done-toggle', 'magic-side-nav a[href="#/planner"]');
    await expect(page).toHaveURL(/planner/);
    await expect(page.locator('task')).toHaveCount(0);

    await page.goto('/#/tag/TODAY/tasks');
    await expect(page.locator('task')).toHaveCount(1);
    await expect(page.locator('task.isDone')).toHaveCount(1);
  });

  test('keeps a planner task done when the planner is left during the animation', async ({
    page,
    workViewPage,
    plannerPage,
  }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Leave the planner');
    await plannerPage.navigateToPlanner();
    await expect(page.locator('planner-task').first()).toBeVisible();

    await tickThenClick(
      page,
      'planner-task done-toggle',
      'magic-side-nav a[href="#/schedule"]',
    );
    await expect(page).toHaveURL(/schedule/);
    await expect(page.locator('planner-task')).toHaveCount(0);

    await page.goto('/#/tag/TODAY/tasks');
    await expect(page.locator('task')).toHaveCount(1);
    await expect(page.locator('task.isDone')).toHaveCount(1);
  });

  test('leaves the task open when it is unticked during the animation', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Changed my mind');
    await expect(page.locator('task')).toHaveCount(1);

    await tickThenClick(page, 'task done-toggle', 'task done-toggle');
    // Outlast the animation: a completion still pending would land by now.
    await page.waitForTimeout(600);
    await expect(page.locator('task:not(.isDone)')).toHaveCount(1);
    await expect(page.locator('task done-toggle.is-done')).toHaveCount(0);
  });
});
