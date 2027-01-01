import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { PlannerPage } from '../../pages/planner.page';
import { toggleSetting } from '../../utils/config-helpers';
import { flushPendingWrites } from '../../utils/waits';

const openPlanner = async (page: Page): Promise<void> => {
  const plannerPage = new PlannerPage(page);
  await plannerPage.navigateToPlanner();
  await plannerPage.waitForPlannerView();
};

const expectOrder = (cards: Locator, titles: string[]): Promise<void> =>
  expect(cards).toHaveText(titles.map((title) => new RegExp(title)));

test('shows completed tasks below open ones in the Planner when enabled', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  for (const title of ['Third', 'Second', 'First']) {
    await workViewPage.addTask(`${title} @tomorrow`, false, null);
  }

  // Tab 1 is "Tasks".
  await page.goto('/#/config?tab=1');
  await page.locator('.section-tasks .collapsible-header').first().click();
  await toggleSetting(page, 'Show completed tasks below open ones in the Planner');

  await openPlanner(page);
  const cards = page.locator('planner-day').nth(1).locator('.normal-tasks planner-task');
  await expectOrder(cards, ['First', 'Second', 'Third']);

  await cards.first().focus();
  await page.keyboard.press('d');
  await expectOrder(cards, ['Second', 'Third', 'First']);
  await expect(cards.first()).toBeFocused();

  // Released below the completed card, an open one goes to the end of the open ones.
  const from = (await cards.first().boundingBox())!;
  const to = (await cards.last().boundingBox())!;
  const halfHeight = from.height / 2;
  await page.mouse.move(from.x + 60, from.y + halfHeight);
  await page.mouse.down();
  await page.mouse.move(from.x + 70, from.y + halfHeight + 10, { steps: 5 });
  await expect(page.locator('.cdk-drag-preview')).toBeVisible();
  await page.mouse.move(to.x + 60, to.y + to.height - 4, { steps: 15 });
  await page.mouse.move(to.x + 60, to.y + to.height + 4, { steps: 5 });
  await page.mouse.up();
  await expectOrder(cards, ['Third', 'Second', 'First']);

  await flushPendingWrites(page);
  await page.reload();
  await openPlanner(page);
  await expectOrder(cards, ['Third', 'Second', 'First']);
});
