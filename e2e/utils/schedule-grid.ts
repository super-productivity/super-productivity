import { expect, Locator, Page } from '@playwright/test';

const ROWS_PER_HOUR = 12;

/** Minute of the day for a clock time. */
export const at = (hours: number, minutes = 0): number => {
  const hourMinutes = hours * 60;
  return hourMinutes + minutes;
};

/** Grid row of a minute of the day: row 1 is 0:00, and each row is 5 minutes. */
export const rowOfMinute = (minutes: number): number => {
  const rowsBefore = minutes / 5;
  return rowsBefore + 1;
};

export const rowOfHour = (hours: number): number => {
  const rowsBefore = hours * ROWS_PER_HOUR;
  return rowsBefore + 1;
};

/** Height of one minute on the grid, in px. */
export const pxPerMinute = (grid: Locator): Promise<number> =>
  grid.evaluate((el) => Number.parseFloat(getComputedStyle(el).gridTemplateRows) / 5);

/** Viewport y of a minute of the day on the grid; scrolls it to mid-screen. */
export const yForMinute = async (
  grid: Locator,
  minutes: number,
  isScroll = true,
): Promise<number> =>
  grid.evaluate(
    (el, [m, scroll]) => {
      const rowHeight = Number.parseFloat(getComputedStyle(el).gridTemplateRows);
      const offset = (Number(m) / 5) * rowHeight;
      let scroller = el.parentElement;
      while (scroller && scroller.scrollHeight <= scroller.clientHeight + 1) {
        scroller = scroller.parentElement;
      }
      if (scroll && scroller) {
        const center = window.innerHeight / 2;
        const offsetFromCenter = el.getBoundingClientRect().top - center;
        scroller.scrollTop += offsetFromCenter + offset;
      }
      return el.getBoundingClientRect().top + offset;
    },
    [minutes, isScroll] as const,
  );

/** An x in the day column; the first grid column holds the time labels. */
export const dayColumnX = async (grid: Locator): Promise<number> => {
  const box = (await grid.boundingBox())!;
  const intoGrid = box.width * 0.6;
  return box.x + intoGrid;
};

/** Opens tomorrow in the Schedule's day view; its column has no current-time split. */
export const openTomorrow = async (
  page: Page,
): Promise<{ day: Locator; grid: Locator }> => {
  await page.goto('/#/schedule');
  await page.getByRole('button', { name: 'View Day' }).click();
  const day = page.locator('schedule-week:not([inert] *)');
  const col = day.locator('.col:not(.end-of-day)').first();
  const today = await col.getAttribute('data-day');
  await page.getByRole('button', { name: 'Next Day' }).click();
  await expect(col).not.toHaveAttribute('data-day', today!);
  return { day, grid: day.locator('.grid-container') };
};

/** Presses on the grid at one minute and drags to another, without releasing. */
export const dragOnGrid = async (
  page: Page,
  grid: Locator,
  fromMinutes: number,
  toMinutes: number,
): Promise<void> => {
  const x = await dayColumnX(grid);
  const fromY = await yForMinute(grid, fromMinutes);
  await page.mouse.move(x, fromY);
  await page.mouse.down();
  const toY = await yForMinute(grid, toMinutes, false);
  await page.mouse.move(x, toY, { steps: 8 });
};

/** Waits until the app has rendered what the last input changed. */
export const afterNextRender = (page: Page): Promise<void> =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
