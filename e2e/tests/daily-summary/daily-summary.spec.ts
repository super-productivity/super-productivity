import { expect, test } from '../../fixtures/test.fixture';

const SUMMARY_TABLE_TASK_EL = '.task-title .value-wrapper';
// Not a Friday: Fridays open the weekly review, which shows the week in place.
const WEDNESDAY = new Date('2026-10-14T12:00:00');

test.describe('Daily Summary', () => {
  test('names the day instead of celebrating when nothing is done', async ({ page }) => {
    await page.goto('/#/tag/TODAY/daily-summary');

    const doneHeadline = page.locator('.done-headline');
    await expect(doneHeadline).toContainText('Daily Summary for');
    await expect(doneHeadline).not.toContainText('celebrate');
  });

  test('celebrates once a task is done', async ({ page, workViewPage, taskPage }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('summary done task');
    await taskPage.markTaskAsDone(taskPage.getTaskByText('summary done task'));

    await page.goto('/#/tag/TODAY/daily-summary');

    await expect(page.locator('.done-headline')).toContainText(
      'Take a moment to celebrate',
    );
  });

  test('hides time parts while nothing is tracked and links the week to History', async ({
    page,
    workViewPage,
  }) => {
    await page.goto('about:blank');
    await page.clock.setSystemTime(WEDNESDAY);
    await page.goto('/');
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('untracked summary task');

    await page.goto('/#/tag/TODAY/daily-summary');

    await expect(page.locator(SUMMARY_TABLE_TASK_EL)).toContainText(
      'untracked summary task',
    );
    await expect(page.getByText('Time Spent / Estimated')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Round Time Spent' })).toHaveCount(0);
    await expect(page.getByText('Time Spent today by Tag')).toHaveCount(0);

    await page.getByRole('link', { name: 'See this week in History' }).click();
    await page.waitForURL(/tag\/TODAY\/history/);
  });

  test('shows time parts once time is tracked', async ({ page, workViewPage }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('tracked summary task 10m/1h');

    await page.goto('/#/tag/TODAY/daily-summary');

    await expect(page.locator(SUMMARY_TABLE_TASK_EL)).toContainText(
      'tracked summary task',
    );
    await expect(page.getByText('Time Spent / Estimated')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Round Time Spent' })).toBeVisible();
  });

  // Regression guard for #8449: the before-close "Finish Day" dialog navigates
  // via the context-resolved `/active/daily-summary` route. A bare
  // `/daily-summary` has no matching route and silently redirects to the start
  // page, so the summary never opens. Assert the `/active/...` route actually
  // resolves to the daily summary instead of falling through to the wildcard.
  test('the /active/daily-summary route resolves to the daily summary', async ({
    page,
  }) => {
    await page.goto('/#/active/daily-summary');

    // ActiveWorkContextGuard rewrites it to the active context (TODAY tag).
    await page.waitForURL(/daily-summary/);
    await expect(page.locator('daily-summary')).toBeVisible();
    await page.waitForSelector('.done-headline', { state: 'visible' });
  });

  test('show any added task in table', async ({ page, workViewPage }) => {
    // First navigate to work view to add task
    await page.goto('/');
    await workViewPage.waitForTaskList();

    // Add task
    const taskName = 'test task hohoho 1h/1h';
    await workViewPage.addTask(taskName);

    // Wait for task to appear
    await expect(page.locator('task')).toHaveCount(1, { timeout: 5000 });

    // Navigate to daily summary
    await page.goto('/#/tag/TODAY/daily-summary');

    // Wait for task element in summary table
    await page.waitForSelector(SUMMARY_TABLE_TASK_EL, {
      state: 'visible',
      timeout: 10000, // Reduced from 15s to 10s
    });

    // Assert task appears in summary (look for partial match of the task name)
    const taskElement = page.locator(SUMMARY_TABLE_TASK_EL);
    // Just check for a key part of the task name that would be present regardless of prefix
    await expect(taskElement).toContainText('hohoho', { timeout: 3000 }); // Reduced from 5s to 3s
  });

  test('project tables can be collapsed and expanded', async ({ page, workViewPage }) => {
    await page.goto('/');
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('collapsible summary task');
    await expect(page.locator('task')).toHaveCount(1, { timeout: 5000 });

    await page.goto('/#/tag/TODAY/daily-summary');

    const taskTitle = page.locator(SUMMARY_TABLE_TASK_EL);
    await expect(taskTitle).toContainText('collapsible summary task', {
      timeout: 10000,
    });

    const header = page.locator(
      'task-summary-tables collapsible.project-section .collapsible-header',
    );
    await expect(header).toHaveAttribute('aria-expanded', 'true');

    await header.click();
    await expect(header).toHaveAttribute('aria-expanded', 'false');
    await expect(taskTitle).toHaveCount(0);

    await header.click();
    await expect(header).toHaveAttribute('aria-expanded', 'true');
    await expect(taskTitle).toContainText('collapsible summary task');
  });
});
