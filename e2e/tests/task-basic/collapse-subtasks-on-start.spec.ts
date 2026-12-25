import { expect, test } from '../../fixtures/test.fixture';
import type { Page } from '@playwright/test';

/**
 * Setting "Collapse all subtasks whenever the app starts": every task with
 * subtasks starts collapsed after a reload, and expanding one lasts only until
 * the next reload. The unit specs cover the session state; this pins that a
 * real reload starts a new session and that nothing expanded was persisted.
 *
 * Run: npm run e2e:file e2e/tests/task-basic/collapse-subtasks-on-start.spec.ts -- --retries=0
 */

const turnOnCollapseSubTasksOnStart = async (page: Page): Promise<void> => {
  // Tab 1 is "Tasks"; the section class comes from the form cfg key.
  await page.goto('/#/config?tab=1');
  await page.waitForURL(/config/);

  const section = page.locator('.section-tasks collapsible').first();
  await section.waitFor({ state: 'visible', timeout: 10000 });
  await section.scrollIntoViewIfNeeded();
  const isExpanded = await section.evaluate((el: Element) =>
    el.classList.contains('isExpanded'),
  );
  if (!isExpanded) {
    await section.locator('.collapsible-header').click();
    await section
      .locator('.collapsible-panel')
      .waitFor({ state: 'visible', timeout: 5000 });
  }

  const toggle = section
    .locator('mat-checkbox, mat-slide-toggle')
    .filter({ hasText: 'Collapse all subtasks whenever the app starts' })
    .first();
  await toggle.scrollIntoViewIfNeeded();
  await expect(toggle).not.toHaveClass(/checked/, { timeout: 5000 });
  await toggle.click();
  await expect(toggle).toHaveClass(/checked/, { timeout: 5000 });
};

test.describe('Collapse subtasks on start', () => {
  test('subtasks start collapsed after every reload', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const parentTitle = `${testPrefix}-Parent`;
    await workViewPage.addTask(parentTitle);
    const parent = taskPage.getTaskByText(parentTitle).first();
    await workViewPage.addSubTask(parent, 'Sub A');
    await workViewPage.addSubTask(parent, 'Sub B');
    const subTasks = taskPage.getSubTasks(parent);
    await expect(subTasks).toHaveCount(2);

    await turnOnCollapseSubTasksOnStart(page);
    await page.goto('/#/tag/TODAY/tasks');
    await workViewPage.waitForTaskList();

    // Turning the setting on already collapses the task.
    const toggleBtn = parent.locator('.toggle-sub-tasks-btn').first();
    await expect(toggleBtn.locator('mat-icon')).toHaveText('add');
    await expect(subTasks).toHaveCount(0);

    // Expanding lasts for this session only.
    await toggleBtn.click();
    await expect(subTasks).toHaveCount(2);

    await page.reload();
    await workViewPage.waitForTaskList();
    await expect(parent.locator('.toggle-sub-tasks-btn mat-icon').first()).toHaveText(
      'add',
    );
    await expect(subTasks).toHaveCount(0);

    // Adding a subtask opens the list, as it does with the setting off.
    await workViewPage.addSubTask(parent, 'Sub C');
    await expect(subTasks).toHaveCount(3);
  });
});
