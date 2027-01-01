import { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import {
  gotoHashRoute,
  openRecurDialog,
  saveRecurDialog,
} from '../../utils/recurring-task-helpers';
import { createMissingTags } from '../../utils/view-helpers';
import { flushPendingWrites } from '../../utils/waits';

/** A CDK drag with real pointer moves (dragTo is too fast for CDK). */
const dragCard = async (page: Page, card: Locator, target: Locator): Promise<void> => {
  const from = await card.boundingBox();
  const to = await target.boundingBox();
  if (!from || !to) throw new Error('drag source or target not visible');
  const [fromHalfW, fromHalfH] = [from.width / 2, from.height / 2];
  const [toHalfW, toHalfH] = [to.width / 2, to.height / 2];
  const fromX = from.x + fromHalfW;
  const fromY = from.y + fromHalfH;
  await page.mouse.move(fromX, fromY);
  await page.mouse.down();
  await page.mouse.move(fromX, fromY + 8, { steps: 3 });
  await page.mouse.move(to.x + toHalfW, to.y + toHalfH, { steps: 15 });
  await page.mouse.up();
};

/**
 * Dragging a recurring task in the Eisenhower Matrix changed only that copy, so
 * users had to sort every new copy again. The drag now offers "Use from now on".
 * Moving clock (setSystemTime), as in #6230: the create effect debounces.
 */
test('Eisenhower Matrix: new copies stay in the quadrant a copy was dragged to', async ({
  page,
  workViewPage,
  taskPage,
  testPrefix,
}) => {
  const taskTitle = `${testPrefix}-RepeatMatrix`;
  await page.goto('about:blank');
  await page.clock.setSystemTime(new Date('2026-06-15T10:00:00'));
  await page.goto('/');
  await workViewPage.waitForTaskList();

  await workViewPage.addTask(taskTitle);
  const undone = taskPage.getUndoneTasks().filter({ hasText: taskTitle });
  await taskPage.openTaskDetail(undone.first());
  await openRecurDialog(page);
  await saveRecurDialog(page);
  await page.keyboard.press('Escape');

  // Closing the detail panel can take the app back to Today after the hash change;
  // the helper then loads the route again, so save first.
  await flushPendingWrites(page);
  await gotoHashRoute(page, '/#/boards/EISENHOWER_MATRIX', page.locator('.missing-tags'));
  await createMissingTags(page);
  const list = (panelId: string): Locator =>
    page.locator(`[data-board-selection-scope="${panelId}"] .task-items`);
  const card = (panelId: string): Locator =>
    page
      .locator(`[data-board-selection-scope="${panelId}"]`)
      .locator('planner-task:not(.cdk-drag-placeholder)')
      .filter({ hasText: taskTitle });
  const neither = 'NOT_URGENT_AND_NOT_IMPORTANT';
  const both = 'URGENT_AND_IMPORTANT';
  const snack = page.locator('snack-custom');

  // Undone while the offer is up: the offer goes, too.
  await dragCard(page, card(neither), list(both));
  await expect(card(both)).toBeVisible();
  await expect(snack).toContainText('Only this occurrence changed:');
  await dragCard(page, card(both), list(neither));
  await expect(card(neither)).toBeVisible();
  // shorter than the 8s the offer would stay by itself
  await expect(snack).toHaveCount(0, { timeout: 3000 });

  await dragCard(page, card(neither), list(both));
  await snack.getByRole('button', { name: 'Use from now on' }).click();
  await taskPage.markTaskAsDone(card(both));
  await flushPendingWrites(page);

  await page.clock.setSystemTime(new Date('2026-06-16T10:00:00'));
  await page.reload();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  // yesterday's done copy and today's open one
  await expect(card(both)).toHaveCount(2, { timeout: 60000 });
  await expect(card(neither)).toHaveCount(0);
});
