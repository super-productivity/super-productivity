import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';

test.use({ viewport: { width: 1400, height: 900 } });

// Grid row 1 is 0:00, and each row is 5 minutes.
const TWO_PM_ROW = 169;
const HALF_PAST_TWO_PM = 870;
const TEN_PM = 1320;
const MIDNIGHT = 1440;

/** Viewport y of a minute of the day on the grid, after scrolling it into view. */
const scrollToMinute = async (grid: Locator, minutes: number): Promise<number> =>
  grid.evaluate((el, m) => {
    const rowHeight = Number.parseFloat(getComputedStyle(el).gridTemplateRows);
    const offset = (m / 5) * rowHeight;
    let scroller = el.parentElement;
    while (scroller && scroller.scrollHeight <= scroller.clientHeight + 1) {
      scroller = scroller.parentElement;
    }
    if (scroller) {
      const center = window.innerHeight / 2;
      scroller.scrollTop += el.getBoundingClientRect().top - center + offset;
    }
    return el.getBoundingClientRect().top + offset;
  }, minutes);

/** Waits until the app has rendered what the last input changed. */
const afterNextRender = (page: Page): Promise<void> =>
  page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );

const openTaskPanel = async (page: Page): Promise<void> => {
  const toggle = page.locator('.e2e-toggle-schedule-day-panel').first();
  // The button switches to the task panel once the Schedule route is active.
  await expect(toggle).toContainText('checklist');
  await toggle.click();
  await expect(page.locator('schedule-task-panel')).toBeVisible();
};

/** Draws a task at 14:30 in the Schedule's day view. */
const createBlockInDayView = async (
  page: Page,
  title: string,
): Promise<{ day: Locator; block: Locator; x: number }> => {
  await page.goto('/#/schedule');
  await page.getByRole('button', { name: 'View Day' }).click();
  const day = page.locator('schedule schedule-week');
  const grid = day.locator('.grid-container');
  // The day view replaces the week's grid as it renders.
  await expect(grid).toBeVisible();
  const gridBox = (await grid.boundingBox())!;
  const intoGrid = gridBox.width * 0.3;
  const x = gridBox.x + intoGrid;
  const y = await scrollToMinute(grid, HALF_PAST_TWO_PM);
  await page.mouse.move(x, y, { steps: 4 });
  await page.mouse.click(x, y);
  const input = day.locator('create-task-placeholder').getByRole('combobox');
  await input.fill(title);
  await input.press('Enter');
  const block = day
    .locator('schedule-event:not(.custom-drag-preview)')
    .filter({ hasText: title });
  await expect(block).toBeVisible();
  return { day, block, x };
};

test.describe('Schedule page: task panel', () => {
  test('lists tasks without a time instead of a second schedule', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Unscheduled panel task');
    await page.goto('/#/schedule');
    await openTaskPanel(page);

    const panel = page.locator('schedule-task-panel');
    await expect(panel.locator('planner-task')).toContainText(['Unscheduled panel task']);
    await expect(page.locator('schedule-day-panel')).toHaveCount(0);

    await panel.getByRole('searchbox').fill('nothing like it');
    await expect(panel.locator('planner-task')).toHaveCount(0);
  });

  test('keeps the one-day timeline beside the month, which takes no tasks', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await page.goto('/#/schedule');
    await openTaskPanel(page);

    await page.getByRole('button', { name: 'View Month' }).click();
    await expect(page.locator('schedule-day-panel')).toBeVisible();
    await expect(page.locator('schedule-task-panel')).toHaveCount(0);
    await expect(
      page.locator('.e2e-toggle-schedule-day-panel').first(),
    ).not.toContainText('checklist');

    await page.getByRole('button', { name: 'View Week' }).click();
    await expect(page.locator('schedule-task-panel')).toBeVisible();
    await expect(page.locator('schedule-day-panel')).toHaveCount(0);
  });

  test('a task dragged from the panel is scheduled where it is dropped', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Drag me onto the week 1h');
    await page.goto('/#/schedule');
    await page.getByRole('button', { name: 'View Week' }).click();
    await openTaskPanel(page);

    const card = page
      .locator('schedule-task-panel planner-task')
      .filter({ hasText: 'Drag me onto the week' });
    // Hovering waits for the card to stop moving: the panel slides in, and the
    // week's columns narrow with it.
    await card.hover();

    const week = page.locator('schedule schedule-week');
    const grid = week.locator('.grid-container');
    const col = week.locator('.col:not(.end-of-day)').nth(1);
    const colStart = await col.evaluate((el) => getComputedStyle(el).gridColumnStart);
    const colBox = (await col.boundingBox())!;
    const halfCol = colBox.width / 2;
    const x = colBox.x + halfCol;
    // The preview is centered on the pointer: a 1h block whose top is at 14:00.
    const y = await scrollToMinute(grid, HALF_PAST_TWO_PM);

    await card.hover();
    await page.mouse.down();
    await page.mouse.move(x, y, { steps: 25 });
    await expect(week.locator('schedule-event.custom-drag-preview')).toBeVisible();
    await page.mouse.up();

    // The preview lingers for a moment after the release and matches too.
    const event = week
      .locator('schedule-event:not(.custom-drag-preview)')
      .filter({ hasText: 'Drag me onto the week' });
    await expect(event).toHaveCSS('grid-row-start', String(TWO_PM_ROW));
    await expect(event).toHaveCSS('grid-column-start', colStart);
    // Scheduled now, it leaves the list of tasks without a time.
    await expect(card).toHaveCount(0);
  });

  test('a task dragged within the panel shows nowhere on the week', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Stays in the panel 1h');
    await page.goto('/#/schedule');
    await page.getByRole('button', { name: 'View Week' }).click();
    await openTaskPanel(page);

    const card = page
      .locator('schedule-task-panel planner-task')
      .filter({ hasText: 'Stays in the panel' });
    await card.hover();
    // The week is wider than the room beside the panel: the rest of its grid
    // lies under the panel, hidden.
    const gridBox = (await page
      .locator('schedule schedule-week .grid-container')
      .boundingBox())!;
    const cardBox = (await card.boundingBox())!;
    expect(gridBox.x + gridBox.width).toBeGreaterThan(cardBox.x + 40);

    await page.mouse.down();
    await page.mouse.move(cardBox.x + 40, cardBox.y + 200, { steps: 10 });
    await afterNextRender(page);
    await expect(
      page.locator('schedule schedule-week schedule-event.custom-drag-preview'),
    ).toHaveCount(0);
    await page.mouse.up();
    await expect(card).toBeVisible();
  });

  test('a block released over a snackbar moves to the time under it', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Planned for tomorrow');
    await page.goto('/#/schedule');
    await page.getByRole('button', { name: 'View Day' }).click();
    const day = page.locator('schedule schedule-week');
    const grid = day.locator('.grid-container');
    // The day view replaces the week's grid as it renders.
    await expect(grid).toBeVisible();
    const gridBox = (await grid.boundingBox())!;
    const intoGrid = gridBox.width * 0.3;
    const x = gridBox.x + intoGrid;
    const y = await scrollToMinute(grid, TEN_PM);
    await page.mouse.move(x, y, { steps: 4 });
    await page.mouse.click(x, y);
    const input = day.locator('create-task-placeholder').getByRole('combobox');
    await input.fill('Moved under the snackbar');
    await input.press('Enter');
    const block = day
      .locator('schedule-event:not(.custom-drag-preview)')
      .filter({ hasText: 'Moved under the snackbar' });
    await expect(block).toBeVisible();

    // Planning a task for tomorrow from the panel shows "Task planned for …".
    await openTaskPanel(page);
    await page
      .locator('schedule-task-panel planner-task')
      .filter({ hasText: 'Planned for tomorrow' })
      .click({ button: 'right' });
    await page
      .locator('.mat-mdc-menu-content .quick-access button')
      .filter({ hasText: 'Tomorrow' })
      .click();
    const snack = page.locator('snack-custom').filter({ hasText: 'Task planned for' });
    await expect(snack).toBeVisible();
    // Scrolled to the end of the day, the grid can't move on while the pointer
    // is near the window's bottom edge.
    await scrollToMinute(grid, MIDNIGHT);
    await expect(block).toBeInViewport();
    const snackBox = (await snack.boundingBox())!;
    const halfSnackWidth = snackBox.width / 2;
    const halfSnackHeight = snackBox.height / 2;
    const drop = { x: snackBox.x + halfSnackWidth, y: snackBox.y + halfSnackHeight };
    // The snackbar shows over the grid, which goes on underneath it.
    expect(
      await page.evaluate(({ x: px, y: py }) => {
        const [top, ...below] = document.elementsFromPoint(px, py);
        return (
          !!top?.closest('snack-custom') &&
          below.some((el) => el.matches('schedule schedule-week .col'))
        );
      }, drop),
    ).toBe(true);

    const coversDrop = async (target: Locator): Promise<boolean> => {
      const box = await target.boundingBox();
      return !!box && box.y < drop.y && box.y + box.height > drop.y;
    };

    // The snackbar closes 3 s after it opens, so the drag follows right away.
    await block.hover();
    await page.mouse.down();
    await page.mouse.move(drop.x, drop.y, { steps: 10 });
    // The preview follows the last step with a throttled update: wait for it.
    await expect
      .poll(() => coversDrop(day.locator('schedule-event.custom-drag-preview')))
      .toBe(true);
    await expect(snack).toBeVisible();
    await page.mouse.up();

    await expect(block).toHaveCount(1);
    await expect.poll(() => coversDrop(block)).toBe(true);
  });

  test('a block released on the row above the days keeps its time', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    const { day, block, x } = await createBlockInDayView(page, 'Dragged too far up');
    const topBefore = (await block.boundingBox())!.y;

    const navBox = (await page.locator('.schedule-nav-controls').boundingBox())!;
    const halfNavHeight = navBox.height / 2;
    await block.hover();
    await page.mouse.down();
    await page.mouse.move(x, topBefore - 60, { steps: 10 });
    const preview = day.locator('schedule-event.custom-drag-preview');
    await expect(preview).toBeVisible();
    await page.mouse.move(x, navBox.y + halfNavHeight, { steps: 10 });
    // No "unschedule" label either: the grid goes on underneath, scrolled away.
    await expect(preview).toHaveCount(0);
    await page.mouse.up();

    await expect(page.locator('.cdk-drag-preview')).toHaveCount(0);
    await afterNextRender(page);
    await expect(block).toHaveClass(/ScheduledTask/);
    expect((await block.boundingBox())!.y).toBeCloseTo(topBefore, 0);
  });

  test('a block released below the window keeps a time', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    const { day, block, x } = await createBlockInDayView(
      page,
      'Dragged out of the window',
    );
    const topBefore = (await block.boundingBox())!.y;

    const { height } = page.viewportSize()!;
    await block.hover();
    await page.mouse.down();
    await page.mouse.move(x, height - 60, { steps: 10 });
    await expect(day.locator('schedule-event.custom-drag-preview')).toBeVisible();
    await page.mouse.move(x, height + 30, { steps: 5 });
    await page.mouse.up();

    // Later in the day than before, not among the tasks without a time.
    await expect(block).toHaveCount(1);
    await expect
      .poll(async () => (await block.boundingBox())!.y)
      .toBeGreaterThan(topBefore + 60);
    await expect(block).toHaveClass(/ScheduledTask/);
  });

  test('a task opened from the panel leads back to the panel as it was', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Open me from the panel');
    await workViewPage.addTask('Searched away');
    await page.goto('/#/schedule');
    await openTaskPanel(page);
    const panel = page.locator('schedule-task-panel');
    await panel.getByRole('searchbox').fill('open me');
    await expect(panel.locator('planner-task')).toHaveCount(1);

    await panel.locator('planner-task').click();
    const details = page.locator('task-detail-panel');
    await expect(details).toContainText('Open me from the panel');
    await expect(panel).toHaveCount(0);

    // The month has no list to go back to; the way back returns with the week.
    const back = details.getByRole('button', { name: 'Back to the task list' });
    await page.getByRole('button', { name: 'View Month' }).click();
    await expect(back).toHaveCount(0);
    await page.getByRole('button', { name: 'View Week' }).click();
    await back.click();
    await expect(panel).toBeVisible();
    await expect(details).toHaveCount(0);
    await expect(panel.getByRole('searchbox')).toHaveValue('open me');
    await expect(panel.locator('planner-task')).toHaveCount(1);
    await expect(panel.locator('planner-task')).toContainText('Open me from the panel');
  });

  test('a task opened from the schedule itself has no way back to the panel', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await page.goto('/#/schedule');
    await page.getByRole('button', { name: 'View Day' }).click();
    const day = page.locator('schedule schedule-week');
    const grid = day.locator('.grid-container');
    // The day view replaces the week's grid as it renders.
    await expect(grid).toBeVisible();
    const box = (await grid.boundingBox())!;
    const intoGrid = box.width * 0.6;
    const x = box.x + intoGrid;
    const y = await scrollToMinute(grid, HALF_PAST_TWO_PM);
    await page.mouse.move(x, y, { steps: 4 });
    await page.mouse.click(x, y);
    const input = day.locator('create-task-placeholder').getByRole('combobox');
    await input.fill('Opened from the schedule');
    await input.press('Enter');

    await day
      .locator('schedule-event')
      .filter({ hasText: 'Opened from the schedule' })
      .click();
    const details = page.locator('task-detail-panel');
    await expect(details).toContainText('Opened from the schedule');
    await expect(
      details.getByRole('button', { name: 'Back to the task list' }),
    ).toHaveCount(0);
  });
});
