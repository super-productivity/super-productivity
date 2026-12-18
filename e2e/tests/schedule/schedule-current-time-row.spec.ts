import { expect, test } from '../../fixtures/test.fixture';
import type { Locator, Page } from '@playwright/test';

const DAY = 'schedule-week:not([inert] *)';

const openSchedule = async (
  page: Page,
  workViewPage: { waitForTaskList: () => Promise<void> },
  now: string,
  view: 'Day' | 'Week',
): Promise<void> => {
  await page.clock.setSystemTime(new Date(now));
  await page.reload();
  await workViewPage.waitForTaskList();
  await page.getByRole('menuitem', { name: 'Schedule' }).click();
  await page.getByRole('button', { name: `View ${view}` }).click();
};

// A point in the middle of the given five-minute row of the nth day column,
// relative to the grid.
const pointInRow = async (
  page: Page,
  dayIndex: number,
  rowsAbove: number,
): Promise<{ grid: Locator; position: { x: number; y: number } }> => {
  const grid = page.locator(`${DAY} .grid-container`);
  const col = page.locator(`${DAY} .col.end-of-day`).nth(dayIndex);
  const rowHeight = await grid.evaluate((el) =>
    Number.parseFloat(getComputedStyle(el).gridTemplateRows),
  );
  const gridBox = (await grid.boundingBox())!;
  const colBox = (await col.boundingBox())!;
  const halfWidth = colBox.width / 2;
  return {
    grid,
    position: {
      x: colBox.x - gridBox.x + halfWidth,
      y: rowHeight * (rowsAbove + 0.5),
    },
  };
};

test.describe('Schedule: the current-time row in today’s column', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test('a click in the row under the current-time line opens the new-task block', async ({
    page,
    workViewPage,
  }) => {
    // At 12:01 the current-time line is drawn in the row that starts at 11:55.
    await openSchedule(page, workViewPage, '2026-06-15T12:01:00', 'Day');
    const currentTime = page.locator(`${DAY} .current-time`);
    await expect(currentTime).toBeVisible();
    const rowsAboveLine = await currentTime.evaluate(
      (el) => Number.parseInt(getComputedStyle(el).gridRowStart, 10) - 1,
    );
    expect(rowsAboveLine).toBe(143);

    const { grid, position } = await pointInRow(page, 0, rowsAboveLine);
    await grid.click({ position });

    await expect(
      page.locator(`${DAY} create-task-placeholder`).getByRole('combobox'),
    ).toBeVisible();
  });

  test('just after midnight, today’s column opens the same time as tomorrow’s', async ({
    page,
    workViewPage,
  }) => {
    await openSchedule(page, workViewPage, '2026-06-15T00:01:00', 'Week');
    await expect(page.locator(`${DAY} .col.end-of-day`).first()).toHaveAttribute(
      'data-day',
      '2026-06-15',
    );
    // Every day keeps both column segments, also when today's split is at the top.
    await expect(
      page.locator(`${DAY} .col:not(.end-of-day)[data-day="2026-06-15"]`),
    ).toHaveCount(1);
    const placeholder = page.locator(`${DAY} create-task-placeholder`);

    // The 00:30 row, below the current-time line.
    const today = await pointInRow(page, 0, 6);
    await today.grid.hover({ position: today.position });
    await expect
      .poll(() => placeholder.evaluate((el) => getComputedStyle(el).gridColumnStart))
      .toBe('2');
    const todayTime = await placeholder.locator('.time').innerText();

    const tomorrow = await pointInRow(page, 1, 6);
    await tomorrow.grid.hover({ position: tomorrow.position });
    await expect
      .poll(() => placeholder.evaluate((el) => getComputedStyle(el).gridColumnStart))
      .toBe('3');
    const tomorrowTime = await placeholder.locator('.time').innerText();

    expect(todayTime).toBe(tomorrowTime);
  });
});
