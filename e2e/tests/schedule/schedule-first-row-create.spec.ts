import { expect, test } from '../../fixtures/test.fixture';

test.use({ viewport: { width: 1280, height: 720 } });

test('a click in the first row of a day schedules a new task at 00:00', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  await page.goto('/#/schedule');
  await page.getByRole('button', { name: 'View Day' }).click();
  const day = page.locator('schedule-week:not([inert] *)');
  const col = day.locator('.col:not(.end-of-day)').first();
  const today = await col.getAttribute('data-day');
  // Tomorrow's column covers the whole day; today's starts at the current time.
  await page.getByRole('button', { name: 'Next Day' }).click();
  await expect(col).not.toHaveAttribute('data-day', today!);
  const selectedDay = await col.getAttribute('data-day');
  await col.evaluate((el) => el.scrollIntoView({ block: 'start' }));

  // A real pointer, not locator.click(): on the broken path the placeholder
  // lands outside the grid's rows and shifts the layout under the pointer.
  const box = (await col.boundingBox())!;
  await page.mouse.move(box.x + 40, box.y + 2);
  await page.mouse.click(box.x + 40, box.y + 2);
  const editor = day.locator('create-task-placeholder');
  await expect(editor.locator('.time')).not.toContainText('Invalid Date');
  await editor.getByRole('combobox').fill('Midnight task');
  await editor.getByRole('combobox').press('Enter');

  const saved = day.locator('schedule-event').filter({ hasText: 'Midnight task' });
  // Row 1 of the grid is 00:00.
  await expect(saved).toHaveCSS('grid-row-start', '1');
  await expect(col).toHaveAttribute('data-day', selectedDay!);
});
