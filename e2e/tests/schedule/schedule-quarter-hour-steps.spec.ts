import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import {
  at,
  dragOnGrid,
  openTomorrow,
  pxPerMinute,
  rowOfMinute,
} from '../../utils/schedule-grid';

test.use({ viewport: { width: 1280, height: 900 } });

const centerOf = (box: {
  x: number;
  y: number;
  width: number;
  height: number;
}): { x: number; y: number } => {
  const halfWidth = box.width / 2;
  const halfHeight = box.height / 2;
  return { x: box.x + halfWidth, y: box.y + halfHeight };
};

/** Draws a 10:00–11:00 task on tomorrow's schedule and returns its block. */
const createHourTask = async (
  page: Page,
  title: string,
): Promise<{ day: Locator; grid: Locator; event: Locator }> => {
  const { day, grid } = await openTomorrow(page);
  await dragOnGrid(page, grid, at(10), at(10, 55));
  await page.mouse.up();
  const input = day.locator('create-task-placeholder').getByRole('combobox');
  await input.fill(title);
  await input.press('Enter');
  const event = day
    .locator('schedule-event:not(.custom-drag-preview)')
    .filter({ hasText: title });
  await expect(event).toHaveCSS('grid-row-start', String(rowOfMinute(at(10))));
  await expect(event).toHaveCSS('grid-row-end', 'span 12');
  return { day, grid, event };
};

test('moving a task on the schedule steps its start by 15 minutes', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  const { day, grid, event } = await createHourTask(page, 'Moved task');

  const { x, y: startY } = centerOf((await event.boundingBox())!);
  // 25 minutes down puts the top at 10:25, which snaps to 10:30.
  const moveBy = (await pxPerMinute(grid)) * 25;
  const targetY = startY + moveBy;
  await page.mouse.move(x, startY);
  await page.mouse.down();
  await page.mouse.move(x, startY + 10, { steps: 3 });
  await page.mouse.move(x, targetY, { steps: 20 });

  const preview = day.locator('schedule-event.custom-drag-preview');
  await expect(preview).toHaveCSS('grid-row-start', String(rowOfMinute(at(10, 30))));
  await page.mouse.up();

  await expect(event).toHaveCSS('grid-row-start', String(rowOfMinute(at(10, 30))));
  await expect(event).toHaveCSS('grid-row-end', 'span 12');
});

test('resizing a task snaps its end to 15 minutes and shows the new time', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  const { grid, event } = await createHourTask(page, 'Resized task');

  await event.hover();
  const handle = event.locator('.resize-handle');
  const { x, y: startY } = centerOf((await handle.boundingBox())!);
  // 22 minutes down puts the end at 11:22, which snaps to 11:15.
  const resizeBy = (await pxPerMinute(grid)) * 22;
  const targetY = startY + resizeBy;
  await page.mouse.move(x, startY);
  await page.mouse.down();
  await page.mouse.move(x, targetY, { steps: 10 });

  const badge = event.locator('.time-tab');
  await expect(badge).toContainText('11:15');
  await expect(badge).toContainText('(1h 15m)');
  await page.mouse.up();

  await expect(badge).toHaveCount(0);
  await expect(event).toHaveCSS('grid-row-start', String(rowOfMinute(at(10))));
  await expect(event).toHaveCSS('grid-row-end', 'span 15');
});
