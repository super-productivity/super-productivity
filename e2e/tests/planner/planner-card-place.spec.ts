import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { PlannerPage } from '../../pages/planner.page';
import type { WorkViewPage } from '../../pages/work-view.page';
import { flushPendingWrites } from '../../utils/waits';

/** The cards without a time, today in the first column and tomorrow in the second. */
const cardsOfDay = (page: Page, dayIndex: number): Locator =>
  page.locator('planner-day').nth(dayIndex).locator('.normal-tasks planner-task');

const expectOrder = (cards: Locator, titles: string[]): Promise<void> =>
  expect(cards).toHaveText(titles.map((title) => new RegExp(title)));

/** Adds the tasks in the order in which they show, new ones go to the top. */
const addTasks = async (workViewPage: WorkViewPage, titles: string[]): Promise<void> => {
  for (const title of [...titles].reverse()) {
    await workViewPage.addTask(title, false, null);
  }
};

const openPlanner = async (page: Page): Promise<void> => {
  const plannerPage = new PlannerPage(page);
  await plannerPage.navigateToPlanner();
  await plannerPage.waitForPlannerView();
};

/**
 * Releases a card on the lower edge of the last one, which puts it below. The timed
 * cards follow right after it: a card of the same list must not go on into theirs.
 */
const dragBelow = async (
  page: Page,
  card: Locator,
  last: Locator,
  isSameList = false,
): Promise<void> => {
  const from = (await card.boundingBox())!;
  const to = (await last.boundingBox())!;
  const halfHeight = from.height / 2;
  const startY = from.y + halfHeight;
  const lowerEdge = to.y + to.height - 4;
  await page.mouse.move(from.x + 60, startY);
  await page.mouse.down();
  await page.mouse.move(from.x + 70, startY + 10, { steps: 5 });
  await expect(page.locator('.cdk-drag-preview')).toBeVisible();
  await page.mouse.move(to.x + 60, lowerEdge, { steps: 15 });
  // From another list it enters above the last card and has to pass it.
  if (!isSameList) await page.mouse.move(to.x + 60, lowerEdge + 8, { steps: 5 });
  await page.mouse.up();
  await expect(page.locator('.cdk-drag-preview')).toBeHidden();
};

test.describe('Place of a card in the Planner', () => {
  test.beforeEach(async ({ page, workViewPage }) => {
    // At noon the times below are still to come.
    await page.goto('about:blank');
    await page.clock.setSystemTime(new Date('2030-06-16T12:00:00'));
    await page.goto('/');
    await workViewPage.waitForTaskList();
  });

  test('puts a dragged card where it is released', async ({ page, workViewPage }) => {
    // Tasks with a time are part of today's order, but don't show among its cards.
    await addTasks(workViewPage, [
      'Early @14:00',
      'Late @16:00',
      'First @today',
      'Second @today',
      'Third @today',
      'Later @tomorrow',
    ]);
    await openPlanner(page);
    const today = cardsOfDay(page, 0);
    await expectOrder(today, ['First', 'Second', 'Third']);

    await dragBelow(page, today.first(), today.last(), true);
    await expectOrder(today, ['Second', 'Third', 'First']);

    await dragBelow(page, cardsOfDay(page, 1).first(), today.last());
    await expectOrder(today, ['Second', 'Third', 'First', 'Later']);

    const timed = page.locator('planner-day').first().locator('.scheduled-items');
    await dragBelow(page, timed.locator('planner-task').first(), today.last());
    await expectOrder(today, ['Second', 'Third', 'First', 'Later', 'Early']);
  });

  test('brings a deleted card back and keeps the order after a restart', async ({
    page,
    workViewPage,
  }) => {
    await addTasks(
      workViewPage,
      ['First', 'Second', 'Third', 'Fourth'].map((title) => `${title} @tomorrow`),
    );
    await openPlanner(page);
    const tomorrow = cardsOfDay(page, 1);
    await expectOrder(tomorrow, ['First', 'Second', 'Third', 'Fourth']);

    const deleteFirst = async (): Promise<void> => {
      await tomorrow.first().focus();
      await page.keyboard.press('Backspace');
      await page.locator('[e2e="confirmBtn"]').click();
      await expectOrder(tomorrow, ['Second', 'Third', 'Fourth']);
    };

    await deleteFirst();
    await page.locator('snack-custom').getByRole('button', { name: 'Undo' }).click();
    await expectOrder(tomorrow, ['First', 'Second', 'Third', 'Fourth']);

    await deleteFirst();
    await tomorrow.last().focus();
    await page.keyboard.press('Control+Shift+ArrowUp');
    const newOrder = ['Second', 'Fourth', 'Third'];
    await expectOrder(tomorrow, newOrder);

    await flushPendingWrites(page);
    await page.reload();
    await openPlanner(page);
    await expectOrder(tomorrow, newOrder);
  });
});
