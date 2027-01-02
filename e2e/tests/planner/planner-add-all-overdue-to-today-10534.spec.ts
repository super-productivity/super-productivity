import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { PlannerPage } from '../../pages/planner.page';
import { flushPendingWrites } from '../../utils/waits';

const cardWithTitle = (page: Page, title: string): Locator =>
  page.locator('planner-task[data-task-selectable="true"]').filter({ hasText: title });

const openPlanner = async (page: Page): Promise<void> => {
  const plannerPage = new PlannerPage(page);
  await plannerPage.navigateToPlanner();
  await plannerPage.waitForPlannerView();
  await expect(page.locator('planner-task').first()).toBeVisible();
};

// #10534: the overdue block plans all its tasks for today in one step.
test.describe('Planner: add all overdue tasks to today (#10534)', () => {
  for (const { name, viewport } of [
    { name: 'columns', viewport: { width: 1280, height: 800 } },
    { name: 'mobile list', viewport: { width: 390, height: 844 } },
  ]) {
    test(`moves every overdue card to today (${name})`, async ({
      page,
      workViewPage,
      testPrefix,
    }, testInfo) => {
      await workViewPage.waitForTaskList();
      const [first, second, stay] = ['First', 'Second', 'Stay'].map(
        (title) => `${testPrefix}-${title}`,
      );
      for (const title of [stay, second, first]) await workViewPage.addTask(title);
      await openPlanner(page);

      const overdue = page.locator('planner-day-overdue');
      await expect(overdue).toHaveCount(0);
      for (const title of [first, second]) {
        await cardWithTitle(page, title).focus();
        await page.keyboard.press('Control+Shift+ArrowLeft');
        await expect(overdue.locator(cardWithTitle(page, title))).toBeVisible();
      }

      await page.setViewportSize(viewport);
      const addAllBtn = overdue.getByRole('button', { name: 'Add to Today' });
      await expect(addAllBtn).toBeVisible();
      await page.screenshot({ path: testInfo.outputPath('overdue.png') });
      const overdueTitles = await overdue.locator('planner-task').allTextContents();
      await addAllBtn.focus();
      await page.keyboard.press('Enter');

      await expect(overdue).toHaveCount(0);
      const todayCards = page
        .locator('planner-day')
        .first()
        .locator('.normal-tasks-items planner-task');
      await expect(todayCards).toHaveCount(3);
      await expect(todayCards).toHaveText([...overdueTitles, new RegExp(stay)]);
      await expect(todayCards.first()).toBeFocused();

      await flushPendingWrites(page);
      await page.reload();
      await expect(todayCards).toHaveCount(3);
      await expect(overdue).toHaveCount(0);
    });
  }
});
