import { expect, test } from '../../fixtures/test.fixture';

/**
 * A phone's month view shows one task per day, so a day has to be opened to see
 * the rest of it (#12951).
 *
 * The day is picked in the next month: it is always in the future, whatever day
 * the suite runs on.
 *
 * Run: npm run e2e:file e2e/tests/schedule/schedule-month-open-day.spec.ts -- --retries=0
 */
const PHONE_VIEWPORT = { width: 390, height: 844 };
const DESKTOP_VIEWPORT = { width: 1280, height: 720 };
const DAY_COL = 'schedule-week:not([inert] *) .col:not(.end-of-day)[data-day]';

test.describe('Schedule month view', () => {
  for (const [name, viewport] of [
    ['phone', PHONE_VIEWPORT],
    ['desktop', DESKTOP_VIEWPORT],
  ] as const) {
    test(`opens a day from its number on a ${name}`, async ({ page, workViewPage }) => {
      await workViewPage.waitForTaskList();
      await page.getByRole('menuitem', { name: 'Schedule' }).click();
      await page.setViewportSize(viewport);
      await page.getByRole('button', { name: 'View Month' }).click();

      const cells = page.locator('schedule-month .month-day-cell');
      const firstDay = (): Promise<string | null> =>
        cells.first().getAttribute('data-day');
      const before = await firstDay();
      await page.getByRole('button', { name: 'Next Month' }).click();
      await expect.poll(firstDay).not.toBe(before);

      // The middle of the grid always belongs to the displayed month.
      const cell = cells.nth(15);
      const day = await cell.getAttribute('data-day');
      await cell.getByRole('button').click();

      await expect(page.getByRole('button', { name: 'View Day' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      await expect(page.locator(DAY_COL)).toHaveCount(1);
      await expect(page.locator(DAY_COL)).toHaveAttribute('data-day', day as string);
    });
  }
});
