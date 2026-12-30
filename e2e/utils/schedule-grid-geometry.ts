import type { Locator } from '@playwright/test';

/** Minute of the day at a viewport y on a schedule grid. */
export const minuteAtY = (grid: Locator, y: number): Promise<number> =>
  grid.evaluate((el, viewportY) => {
    const pxPerMinute = Number.parseFloat(getComputedStyle(el).gridTemplateRows) / 5;
    return (viewportY - el.getBoundingClientRect().top) / pxPerMinute;
  }, y);

/** Minute of the day an element on a schedule grid ends at, as drawn. */
export const endMinuteOf = async (grid: Locator, el: Locator): Promise<number> =>
  minuteAtY(grid, await el.evaluate((node) => node.getBoundingClientRect().bottom));

/** Viewport y of the bottom of the area a schedule grid scrolls in. */
export const visibleBottomY = (grid: Locator): Promise<number> =>
  grid.evaluate((el) => {
    let scroller = el.parentElement;
    while (scroller && scroller.scrollHeight <= scroller.clientHeight + 1) {
      scroller = scroller.parentElement;
    }
    const bottom = scroller!.getBoundingClientRect().bottom;
    return Math.min(bottom, window.innerHeight);
  });

/** Viewport y where the grid starts to show, below its sticky header. */
export const visibleTopY = (grid: Locator): Promise<number> =>
  grid.evaluate((el) => {
    let scroller = el.parentElement;
    while (scroller && scroller.scrollHeight <= scroller.clientHeight + 1) {
      scroller = scroller.parentElement;
    }
    const header = el.closest('schedule-week')!.querySelector('.week-header');
    return Math.max(
      scroller!.getBoundingClientRect().top,
      header?.getBoundingClientRect().bottom ?? 0,
    );
  });
