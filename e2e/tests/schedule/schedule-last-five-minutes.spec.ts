import { expect, test } from '../../fixtures/test.fixture';
import type { Page } from '@playwright/test';

// The day grid has 24 * 12 five-minute rows; this is the middle of the last one.
const ROWS_ABOVE_23_57 = 287.5;

const clickLastRow = async (page: Page, dayIndex: number): Promise<void> => {
  const day = page.locator('schedule-week:not([inert] *)');
  const grid = day.locator('.grid-container');
  const col = day.locator('.col:not(.end-of-day)').nth(dayIndex);
  const rowHeight = await grid.evaluate((el) =>
    Number.parseFloat(getComputedStyle(el).gridTemplateRows),
  );
  const gridBox = (await grid.boundingBox())!;
  const colBox = (await col.boundingBox())!;
  const halfWidth = colBox.width / 2;
  await grid.click({
    position: {
      x: colBox.x - gridBox.x + halfWidth,
      y: rowHeight * ROWS_ABOVE_23_57,
    },
  });
};

test.describe('Schedule: last five minutes of a day', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test.beforeEach(async ({ page, workViewPage }) => {
    // At noon, so the current-time line isn't drawn in the row the tests click.
    await page.clock.setSystemTime(new Date('2026-06-15T12:00:00'));
    await page.reload();
    await workViewPage.waitForTaskList();
    await page.getByRole('menuitem', { name: 'Schedule' }).click();
  });

  // Today's column is split at the current time, later days at the work start.
  test('a click at 23:57 today opens the new-task block', async ({ page }) => {
    await page.getByRole('button', { name: 'View Day' }).click();
    await expect(
      page.locator('schedule-week:not([inert] *) .col.end-of-day').first(),
    ).toHaveAttribute('data-day', '2026-06-15');
    await clickLastRow(page, 0);
    await expect(
      page
        .locator('schedule-week:not([inert] *) create-task-placeholder')
        .getByRole('combobox'),
    ).toBeVisible();
  });

  test('a click at 23:57 on a later day opens the new-task block', async ({ page }) => {
    await page.getByRole('button', { name: 'View Week' }).click();
    await clickLastRow(page, 1);
    await expect(
      page
        .locator('schedule-week:not([inert] *) create-task-placeholder')
        .getByRole('combobox'),
    ).toBeVisible();
  });
});
