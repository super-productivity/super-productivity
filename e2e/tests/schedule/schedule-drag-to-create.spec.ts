import { expect, Locator, Page, test } from '../../fixtures/test.fixture';
import {
  endMinuteOf,
  minuteAtY,
  visibleBottomY,
} from '../../utils/schedule-grid-geometry';

test.use({ viewport: { width: 1280, height: 900 } });

const ROWS_PER_HOUR = 12;
// Grid row 1 is 0:00, and each row is 5 minutes.
const rowOfHour = (hours: number): number => {
  const rowsBefore = hours * ROWS_PER_HOUR;
  return rowsBefore + 1;
};

const at = (hours: number, minutes = 0): number => {
  const hourMinutes = hours * 60;
  return hourMinutes + minutes;
};

/** Viewport y of a minute of the day on the grid; scrolls it to mid-screen. */
const yForMinute = async (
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
const dayColumnX = async (grid: Locator): Promise<number> => {
  const box = (await grid.boundingBox())!;
  const intoGrid = box.width * 0.6;
  return box.x + intoGrid;
};

const openTomorrow = async (page: Page): Promise<{ day: Locator; grid: Locator }> => {
  await page.goto('/#/schedule');
  await page.getByRole('button', { name: 'View Day' }).click();
  const day = page.locator('schedule-week:not([inert] *)');
  const col = day.locator('.col:not(.end-of-day)').first();
  const today = await col.getAttribute('data-day');
  // Tomorrow's column is not split at the current time.
  await page.getByRole('button', { name: 'Next Day' }).click();
  await expect(col).not.toHaveAttribute('data-day', today!);
  return { day, grid: day.locator('.grid-container') };
};

/** Waits until the app has rendered what the last input changed. */
const afterNextRender = (page: Page): Promise<void> =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );

const dragOnGrid = async (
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

test('dragging over the schedule sizes the new task in 15-minute steps', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  const { day, grid } = await openTomorrow(page);

  // 14:05 to 15:25 covers the 15-minute slots from 14:00 to 15:30.
  await dragOnGrid(page, grid, at(14, 5), at(15, 25));
  const placeholder = day.locator('create-task-placeholder');
  await expect(placeholder).toHaveCSS('grid-row-start', String(rowOfHour(14)));
  await expect(placeholder).toHaveCSS('grid-row-end', 'span 18');
  await page.mouse.up();

  const input = placeholder.getByRole('combobox');
  await expect(input).toBeFocused();
  await input.fill('Drawn task');
  await input.press('Enter');

  const saved = day.locator('schedule-event').filter({ hasText: 'Drawn task' });
  await expect(saved).toHaveCSS('grid-row-start', String(rowOfHour(14)));
  await expect(saved).toHaveCSS('grid-row-end', 'span 18');
});

test('a dragged block sets the estimate of an existing task it schedules', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  await workViewPage.addTask('Existing task');
  const { day, grid } = await openTomorrow(page);

  await dragOnGrid(page, grid, at(10, 5), at(10, 55));
  await page.mouse.up();

  const placeholder = day.locator('create-task-placeholder');
  const input = placeholder.getByRole('combobox');
  await input.fill('Existing task');
  await page.getByRole('option', { name: /Existing task/ }).click();

  const saved = day.locator('schedule-event').filter({ hasText: 'Existing task' });
  await expect(saved).toHaveCSS('grid-row-start', String(rowOfHour(10)));
  await expect(saved).toHaveCSS('grid-row-end', 'span 12');
});

// The block shows the time left, so time already tracked must not shorten it.
test('a dragged block keeps its length for a task with tracked time', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  // 30 minutes tracked of a 2-hour estimate.
  await workViewPage.addTask('Worked task 30m/2h');
  const { day, grid } = await openTomorrow(page);

  await dragOnGrid(page, grid, at(10, 5), at(10, 55));
  await page.mouse.up();

  const placeholder = day.locator('create-task-placeholder');
  const input = placeholder.getByRole('combobox');
  await input.fill('Worked task');
  await page.getByRole('option', { name: /Worked task/ }).click();

  const saved = day.locator('schedule-event').filter({ hasText: 'Worked task' });
  await expect(saved).toHaveCSS('grid-row-start', String(rowOfHour(10)));
  await expect(saved).toHaveCSS('grid-row-end', 'span 12');
});

test('a plain click still opens a 30-minute block', async ({ page, workViewPage }) => {
  await workViewPage.waitForTaskList();
  const { day, grid } = await openTomorrow(page);

  const y = await yForMinute(grid, at(11, 20));
  await page.mouse.click(await dayColumnX(grid), y);

  const placeholder = day.locator('create-task-placeholder');
  await expect(placeholder.getByRole('combobox')).toBeFocused();
  await expect(placeholder).toHaveCSS('grid-row-start', String(rowOfHour(11) + 3));
  await expect(placeholder).toHaveCSS('grid-row-end', 'span 6');
});

test('hovering the schedule shows the new block only with Ctrl held', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  const { day, grid } = await openTomorrow(page);
  const placeholder = day.locator('create-task-placeholder');

  await page.mouse.move(await dayColumnX(grid), await yForMinute(grid, at(11, 20)), {
    steps: 5,
  });
  // Ctrl shows where a click would create the task, so the hover was tracked.
  await page.keyboard.down('Control');
  await expect(placeholder).toHaveCSS('grid-row-start', String(rowOfHour(11) + 3));
  await page.keyboard.up('Control');
  await expect(placeholder).toHaveCount(0);

  // A click opens the block there.
  await page.mouse.down();
  await page.mouse.up();
  await expect(placeholder.getByRole('combobox')).toBeFocused();
  await expect(placeholder).toHaveCSS('grid-row-start', String(rowOfHour(11) + 3));
});

test('pressing shows nothing until the pointer drags or lets go', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  const { day, grid } = await openTomorrow(page);
  const placeholder = day.locator('create-task-placeholder');

  const x = await dayColumnX(grid);
  const y = await yForMinute(grid, at(11, 20));
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + 2);
  // The class shows the press was handled and rendered.
  await expect(day).toHaveClass(/is-creating-task/);
  await expect(placeholder).toHaveCount(0);

  const toY = await yForMinute(grid, at(12, 25), false);
  await page.mouse.move(x, toY, { steps: 4 });
  await expect(placeholder).toHaveCSS('grid-row-end', 'span 15');
  await expect(placeholder.locator('.msg')).toHaveCount(0);
});

test('a drag while a new block is open draws the next one', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  const { day, grid } = await openTomorrow(page);
  const placeholder = day.locator('create-task-placeholder');

  await dragOnGrid(page, grid, at(10, 5), at(10, 55));
  await page.mouse.up();
  await expect(placeholder.getByRole('combobox')).toBeFocused();

  await dragOnGrid(page, grid, at(14, 5), at(15, 25));
  await expect(placeholder).toHaveCSS('grid-row-start', String(rowOfHour(14)));
  await expect(placeholder).toHaveCSS('grid-row-end', 'span 18');
  await page.mouse.up();

  const input = placeholder.getByRole('combobox');
  await expect(input).toBeFocused();
  await input.fill('Second block');
  await input.press('Enter');
  const saved = day.locator('schedule-event').filter({ hasText: 'Second block' });
  await expect(saved).toHaveCSS('grid-row-start', String(rowOfHour(14)));
  await expect(saved).toHaveCSS('grid-row-end', 'span 18');
});

test('a block drawn after a day-planned one keeps its time', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  const { day, grid } = await openTomorrow(page);
  const placeholder = day.locator('create-task-placeholder');
  const input = placeholder.getByRole('combobox');

  await dragOnGrid(page, grid, at(10, 5), at(10, 55));
  await page.mouse.up();
  await expect(input).toBeFocused();
  // Ctrl+1 switches the open block to planning for the day.
  await input.press('Control+1');
  await expect(placeholder.locator('.time mat-icon')).toHaveText('today');

  // Ctrl keeps the block mounted, so the next one reuses its editor.
  await page.keyboard.down('Control');
  await dragOnGrid(page, grid, at(14, 5), at(15, 25));
  await page.mouse.up();
  await page.keyboard.up('Control');

  await expect(input).toBeFocused();
  await expect(placeholder.locator('.time mat-icon')).toHaveText('alarm');
  await input.fill('Timed block');
  await input.press('Enter');
  const saved = day.locator('schedule-event').filter({ hasText: 'Timed block' });
  await expect(saved).toHaveCSS('grid-row-start', String(rowOfHour(14)));
  await expect(saved).toHaveCSS('grid-row-end', 'span 18');
});

test('a click beside an open new block only closes it', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  const { day, grid } = await openTomorrow(page);
  const placeholder = day.locator('create-task-placeholder');
  const x = await dayColumnX(grid);

  await page.mouse.click(x, await yForMinute(grid, at(11, 20)));
  await expect(placeholder.getByRole('combobox')).toBeFocused();

  // Held like a person's click, so the app renders between press and release.
  await page.mouse.click(x, await yForMinute(grid, at(14, 20)), { delay: 100 });
  await expect(placeholder).toHaveCount(0);
  await afterNextRender(page);
  await expect(placeholder).toHaveCount(0);
});

test('Escape drops a block while it is drawn', async ({ page, workViewPage }) => {
  await workViewPage.waitForTaskList();
  const { day, grid } = await openTomorrow(page);
  const placeholder = day.locator('create-task-placeholder');

  await dragOnGrid(page, grid, at(14, 5), at(15, 25));
  await expect(placeholder).toHaveCSS('grid-row-end', 'span 18');
  await page.keyboard.press('Escape');
  await expect(placeholder).toHaveCount(0);

  await page.mouse.up();
  await afterNextRender(page);
  await expect(placeholder).toHaveCount(0);
});

test('a block being drawn is dropped when the grid loses the pointer', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  const { day, grid } = await openTomorrow(page);
  const placeholder = day.locator('create-task-placeholder');

  await dragOnGrid(page, grid, at(14, 5), at(15, 25));
  await expect(placeholder).toHaveCSS('grid-row-end', 'span 18');
  // As when the window loses focus with the button held and no pointerup arrives.
  await grid.dispatchEvent('lostpointercapture');
  await expect(placeholder).toHaveCount(0);

  await page.mouse.up();
  await afterNextRender(page);
  await expect(placeholder).toHaveCount(0);
});

test('the block being drawn follows the wheel', async ({ page, workViewPage }) => {
  await workViewPage.waitForTaskList();
  const { day, grid } = await openTomorrow(page);
  const placeholder = day.locator('create-task-placeholder');

  await dragOnGrid(page, grid, at(10, 5), at(10, 55));
  await expect(placeholder).toHaveCSS('grid-row-end', 'span 12');
  // The grid scrolls up under the held pointer, which then points at a later time.
  await page.mouse.wheel(0, 300);
  await expect
    .poll(async () =>
      placeholder.evaluate((el) =>
        Number.parseInt(getComputedStyle(el).gridRowEnd.replace('span ', ''), 10),
      ),
    )
    .toBeGreaterThan(12);
});

test.describe('a drag held at the bottom of the schedule', () => {
  /** Creates a 30-minute task at 10:00 tomorrow. */
  const addTaskAtTen = async (
    page: Page,
    day: Locator,
    grid: Locator,
    title: string,
  ): Promise<Locator> => {
    await page.mouse.click(await dayColumnX(grid), await yForMinute(grid, at(10)));
    const input = day.locator('create-task-placeholder').getByRole('combobox');
    await input.fill(title);
    await input.press('Enter');
    const event = day.locator('schedule-event.draggable').filter({ hasText: title });
    await expect(event).toBeVisible();
    return event;
  };

  test('scrolls the day while a new block is drawn, which grows with it', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    const { day, grid } = await openTomorrow(page);
    const placeholder = day.locator('create-task-placeholder');
    const x = await dayColumnX(grid);
    await page.mouse.move(x, await yForMinute(grid, at(10)));
    await page.mouse.down();
    const bottomY = await visibleBottomY(grid);
    const lastVisibleMinute = await minuteAtY(grid, bottomY);

    await page.mouse.move(x, bottomY - 4, { steps: 8 });
    await expect
      .poll(() => endMinuteOf(grid, placeholder))
      .toBeGreaterThan(lastVisibleMinute + 60);
    await page.mouse.up();
    await expect(placeholder.getByRole('combobox')).toBeFocused();
  });

  test('scrolls the day while a block is moved there', async ({ page, workViewPage }) => {
    await workViewPage.waitForTaskList();
    const { day, grid } = await openTomorrow(page);
    const event = await addTaskAtTen(page, day, grid, 'Moved task');
    await event.hover({ position: { x: 20, y: 5 } });
    await page.mouse.down();
    const bottomY = await visibleBottomY(grid);
    const lastVisibleMinute = await minuteAtY(grid, bottomY);

    await page.mouse.move(await dayColumnX(grid), bottomY - 4, { steps: 10 });
    const preview = day.locator('schedule-event.custom-drag-preview');
    await expect
      .poll(() => endMinuteOf(grid, preview))
      .toBeGreaterThan(lastVisibleMinute + 60);
    await page.mouse.up();
    await expect
      .poll(() => endMinuteOf(grid, event))
      .toBeGreaterThan(lastVisibleMinute + 60);
  });

  test('scrolls the day for a block moved to the edge in one step', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    const { day, grid } = await openTomorrow(page);
    const event = await addTaskAtTen(page, day, grid, 'Flicked task');
    await event.hover({ position: { x: 20, y: 5 } });
    await page.mouse.down();
    const bottomY = await visibleBottomY(grid);
    const lastVisibleMinute = await minuteAtY(grid, bottomY);

    // One move starts the drag there, and CDK reports no move for it.
    await page.mouse.move(await dayColumnX(grid), bottomY - 4);
    const preview = day.locator('schedule-event.custom-drag-preview');
    await expect
      .poll(() => endMinuteOf(grid, preview))
      .toBeGreaterThan(lastVisibleMinute + 60);
    await page.mouse.up();
  });

  test('scrolls the day while a block is resized there', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    const { day, grid } = await openTomorrow(page);
    const event = await addTaskAtTen(page, day, grid, 'Resized task');
    await event.hover();
    await event.locator('.resize-handle').hover();
    await page.mouse.down();
    const bottomY = await visibleBottomY(grid);
    const lastVisibleMinute = await minuteAtY(grid, bottomY);

    await page.mouse.move(await dayColumnX(grid), bottomY - 4, { steps: 10 });
    await expect
      .poll(() => endMinuteOf(grid, event))
      .toBeGreaterThan(lastVisibleMinute + 60);
    await page.mouse.up();
    await expect
      .poll(() => endMinuteOf(grid, event))
      .toBeGreaterThan(lastVisibleMinute + 60);
  });
});

test('keeps a block held below the window in its day of the week, to the end of the day', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  await page.goto('/#/schedule');
  const week = page.locator('schedule-week:not([inert] *)');
  const grid = week.locator('.grid-container');
  // A later day: below the window, the block went to the first day shown.
  const col = week.locator('.col:not(.end-of-day)').nth(2);
  await expect(col).toBeVisible();
  const colBox = (await col.boundingBox())!;
  const halfColWidth = colBox.width / 2;
  const x = colBox.x + halfColWidth;
  await page.mouse.click(x, await yForMinute(grid, at(10)));
  const input = week.locator('create-task-placeholder').getByRole('combobox');
  await input.fill('Held task');
  await input.press('Enter');
  const event = week.locator('schedule-event.draggable').filter({ hasText: 'Held task' });
  const colStart = await col.evaluate((el) => getComputedStyle(el).gridColumnStart);
  await expect(event).toHaveCSS('grid-column-start', colStart);

  await event.hover({ position: { x: 20, y: 5 } });
  await page.mouse.down();
  // The hover can scroll the week sideways to reach the block.
  const heldColBox = (await col.boundingBox())!;
  const halfHeldColWidth = heldColBox.width / 2;
  const heldX = heldColBox.x + halfHeldColWidth;
  const lastVisibleMinute = await minuteAtY(grid, await visibleBottomY(grid));
  await page.mouse.move(heldX, page.viewportSize()!.height + 40, { steps: 10 });
  const preview = week.locator('schedule-event.custom-drag-preview');
  await expect
    .poll(() => endMinuteOf(grid, preview))
    .toBeGreaterThan(lastVisibleMinute + 60);
  await expect(preview).toHaveCSS('grid-column-start', colStart);

  // Held on until the grid has scrolled to the end of the day, it keeps a time.
  const isScrolledToEnd = (): Promise<boolean> =>
    grid.evaluate((el) => {
      let scroller = el.parentElement;
      while (scroller && scroller.scrollHeight <= scroller.clientHeight + 1) {
        scroller = scroller.parentElement;
      }
      const maxScrollTop = scroller!.scrollHeight - scroller!.clientHeight;
      return scroller!.scrollTop >= maxScrollTop - 1;
    });
  await expect.poll(isScrolledToEnd).toBe(true);
  await afterNextRender(page);
  await expect.poll(isScrolledToEnd).toBe(true);
  await expect(preview).toHaveCSS('grid-column-start', colStart);
  await expect(page.getByText('Unschedule Time')).toHaveCount(0);
  await page.mouse.up();

  await expect(event).toHaveCSS('grid-column-start', colStart);
  await expect.poll(() => endMinuteOf(grid, event)).toBeGreaterThan(at(23));
});
