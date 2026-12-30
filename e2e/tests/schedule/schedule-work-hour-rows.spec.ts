import { expect, test } from '../../fixtures/test.fixture';

const DAY = 'schedule-week:not([inert] *)';

test.describe('Schedule: the work-start and work-end rows', () => {
  test.use({ viewport: { width: 1280, height: 720 } });

  test.beforeEach(async ({ page, workViewPage }) => {
    await page.clock.setSystemTime(new Date('2026-06-15T12:00:00'));
    await page.reload();
    await workViewPage.waitForTaskList();
    await page.getByRole('menuitem', { name: 'Schedule' }).click();
    await page.getByRole('button', { name: 'View Week' }).click();
  });

  for (const marker of ['work-start', 'work-end']) {
    test(`a click in the ${marker} row of a later day opens the new-task block`, async ({
      page,
    }) => {
      const grid = page.locator(`${DAY} .grid-container`);
      const line = page.locator(`${DAY} .${marker}`);
      await expect(line).toBeVisible();
      const rowsAboveLine = await line.evaluate(
        (el) => Number.parseInt(getComputedStyle(el).gridRowStart, 10) - 1,
      );
      const rowHeight = await grid.evaluate((el) =>
        Number.parseFloat(getComputedStyle(el).gridTemplateRows),
      );
      // The second day's column; the marker's label sits in the first one.
      const gridBox = (await grid.boundingBox())!;
      const colBox = (await page.locator(`${DAY} .col.end-of-day`).nth(1).boundingBox())!;

      const halfWidth = colBox.width / 2;

      await grid.click({
        position: {
          x: colBox.x - gridBox.x + halfWidth,
          y: rowHeight * (rowsAboveLine + 0.5),
        },
      });

      await expect(
        page.locator(`${DAY} create-task-placeholder`).getByRole('combobox'),
      ).toBeVisible();
    });
  }

  test('hovering a marker’s label still highlights its line', async ({ page }) => {
    const line = page.locator(`${DAY} .work-end`);
    await expect(line).not.toHaveCSS('z-index', '22');
    await line.locator('> div').hover();
    await expect(line).toHaveCSS('z-index', '22');
  });
});
