import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { startTaskDrag } from '../../utils/task-multi-drag';

/**
 * A day's tasks end far above the end of its column. Someone who drags a task
 * straight to the next day lets go in the free space below them.
 */
test.describe('Planner drop area', () => {
  const card = (page: Page, title: string): Locator =>
    page.locator('planner-task').filter({ hasText: title });

  const middleOf = async (el: Locator): Promise<{ x: number; y: number }> => {
    const box = await el.boundingBox();
    if (!box) throw new Error('Element has no bounds');
    const halfWidth = box.width / 2;
    const halfHeight = box.height / 2;
    return { x: box.x + halfWidth, y: box.y + halfHeight };
  };

  const dropAt = async (
    page: Page,
    source: Locator,
    { x, y }: { x: number; y: number },
  ): Promise<void> => {
    await startTaskDrag(page, source);
    await page.mouse.move(x, y, { steps: 25 });
    await page.mouse.up();
    await expect(page.locator('.cdk-drag-preview')).toBeHidden();
  };

  test('takes a task that is dragged straight to the next day', async ({
    page,
    workViewPage,
    plannerPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const titles = [1, 2, 3, 4, 5, 6].map((nr) => `${testPrefix}-Task ${nr}`);
    for (const title of [...titles].reverse()) await workViewPage.addTask(title);
    await plannerPage.navigateToPlanner();
    const [today, tomorrow] = [0, 1].map((i) => page.locator('planner-day').nth(i));
    await expect(today.locator('planner-task')).toHaveCount(titles.length);

    const last = card(page, titles[5]);
    const { x } = await middleOf(tomorrow);
    const { y } = await middleOf(last);
    await dropAt(page, last, { x, y });

    await expect(tomorrow.locator('planner-task')).toHaveText([new RegExp(titles[5])]);
    await expect(today.locator('planner-task')).toHaveCount(titles.length - 1);
    await expect(page.locator('mat-dialog-container')).toHaveCount(0);
  });

  test('leaves a task its time in the free space of another day', async ({
    page,
    workViewPage,
    plannerPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-Dentist`;
    await workViewPage.addTask(`${title} @tomorrow 3pm`, false, null);
    await plannerPage.navigateToPlanner();
    const [tomorrow, dayAfter] = [1, 2].map((i) => page.locator('planner-day').nth(i));
    const timed = (day: Locator): Locator =>
      day.locator('.scheduled-item').filter({ hasText: title });
    await expect(timed(tomorrow).locator('.row-time')).toContainText('15:00');

    await dropAt(page, card(page, title), await middleOf(dayAfter));

    await expect(timed(dayAfter).locator('.row-time')).toContainText('15:00');
    await expect(tomorrow.locator('planner-task')).toHaveCount(0);
    await expect(page.locator('mat-dialog-container')).toHaveCount(0);
  });
});
