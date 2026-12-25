import { expect, test } from '../../fixtures/test.fixture';

test.use({ viewport: { width: 1280, height: 900 } });

// A task whose time spent ran past its estimate has no time left, so the
// schedule draws it as its shortest block. Resizing that block must make the
// dropped length its time left, instead of first paying off the overrun.
test('resizing an overrun task keeps the length it was dropped at', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  await page.goto('/#/schedule');
  await page.getByRole('button', { name: 'View Day' }).click();
  const day = page.locator('schedule-week:not([inert] *)');
  const col = day.locator('.col:not(.end-of-day)').first();
  const today = await col.getAttribute('data-day');
  // Tomorrow's column has no current-time line to split the block at.
  await page.getByRole('button', { name: 'Next Day' }).click();
  await expect(col).not.toHaveAttribute('data-day', today!);
  const grid = day.locator('.grid-container');

  // Click around 10:00, scrolled to the middle of the screen.
  const tenOClockY = await grid.evaluate((el) => {
    const rowHeight = Number.parseFloat(getComputedStyle(el).gridTemplateRows);
    const offset = 10 * 12 * rowHeight;
    let scroller = el.parentElement;
    while (scroller && scroller.scrollHeight <= scroller.clientHeight + 1) {
      scroller = scroller.parentElement;
    }
    if (scroller) {
      const halfScreen = window.innerHeight / 2;
      scroller.scrollTop += el.getBoundingClientRect().top - halfScreen + offset;
    }
    return el.getBoundingClientRect().top + offset;
  });
  const gridBox = (await grid.boundingBox())!;
  const intoDayColumn = gridBox.width * 0.6;
  await page.mouse.click(gridBox.x + intoDayColumn, tenOClockY);

  // 75 minutes spent on a 1-hour estimate.
  const input = day.locator('create-task-placeholder').getByRole('combobox');
  await input.fill('Overrun task 75m/1h');
  await input.press('Enter');
  const event = day.locator('schedule-event').filter({ hasText: 'Overrun task' });
  await expect(event).toHaveCSS('grid-row-end', 'span 1');

  // Drag the bottom edge until the block is as tall as a 30-minute block
  // (six 5-minute rows, less the gap below each block).
  const thirtyMinuteHeight = await event.evaluate((el) => {
    const gridEl = el.closest('.grid-container')!;
    const rowHeight = Number.parseFloat(getComputedStyle(gridEl).gridTemplateRows);
    const sixRows = 6 * rowHeight;
    return sixRows - Number.parseFloat(getComputedStyle(el).marginBottom);
  });
  await event.hover();
  const startBox = (await event.boundingBox())!;
  const handleBox = (await event.locator('.resize-handle').boundingBox())!;
  const halfHandleWidth = handleBox.width / 2;
  const halfHandleHeight = handleBox.height / 2;
  const x = handleBox.x + halfHandleWidth;
  const startY = handleBox.y + halfHandleHeight;
  await page.mouse.move(x, startY);
  await page.mouse.down();
  await page.mouse.move(x, startY + thirtyMinuteHeight - startBox.height, {
    steps: 10,
  });
  // With the gap below it: a block this short has a smaller one.
  const heightWithGap = (): Promise<number> =>
    event.evaluate(
      (el) =>
        el.getBoundingClientRect().height +
        Number.parseFloat(getComputedStyle(el).marginBottom),
    );
  const droppedHeight = await heightWithGap();
  await page.mouse.up();

  // 30 minutes left: the estimate is the 75 minutes spent plus 30.
  await expect(event).toHaveCSS('grid-row-end', 'span 6');
  expect(Math.abs((await heightWithGap()) - droppedHeight)).toBeLessThan(2);
});
