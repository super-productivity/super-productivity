import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { PlannerPage } from '../../pages/planner.page';

const cardWithTitle = (page: Page, title: string): Locator =>
  page.locator('planner-task[data-task-selectable="true"]').filter({ hasText: title });

const assignEditTitleShortcut = async (page: Page, key: string): Promise<void> => {
  await page.goto('/#/config?tab=0&section=keyboard');
  const field = page.getByLabel('Edit title', { exact: true });
  await field.scrollIntoViewIfNeeded();
  await field.click();
  await page.keyboard.press(key);
  await expect(field).toHaveValue(key.toUpperCase());
  await page.keyboard.press('Tab');
  await expect(
    page
      .locator('simple-snack-custom, .mat-mdc-snack-bar-container')
      .filter({ hasText: /keyboard/i }),
  ).toBeVisible();
};

test.describe('Planner edit title shortcut (#12457)', () => {
  test('edits a focused card title with short syntax and keeps keyboard focus', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-Plan card`;
    await workViewPage.addTask(title);
    await assignEditTitleShortcut(page, 'r');

    const plannerPage = new PlannerPage(page);
    await plannerPage.navigateToPlanner();
    await plannerPage.waitForPlannerView();
    const card = cardWithTitle(page, title);
    await expect(card).toBeVisible();

    await card.focus();
    await page.keyboard.press('r');
    const editor = card.locator('task-title textarea');
    await expect(editor).toBeFocused();

    const renamed = `${testPrefix}-Renamed card`;
    await page.keyboard.press('Control+a');
    await page.keyboard.type(`${renamed} 2h`);
    await page.keyboard.press('Enter');

    const renamedCard = cardWithTitle(page, renamed);
    await expect(renamedCard).toBeVisible();
    await expect(renamedCard).toBeFocused();
    // short syntax was parsed out of the title and applied as the estimate
    await expect(renamedCard.locator('.title')).toHaveText(renamed);
    await expect(renamedCard.locator('.planner-time-remaining-shared')).toContainText(
      '2h',
    );
  });
});
