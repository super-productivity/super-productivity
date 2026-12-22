import { expect, test } from '../../fixtures/test.fixture';
import type { Locator, Page } from '@playwright/test';

const openSlot = async (page: Page, fraction: number): Promise<Locator> => {
  const column = page.locator('schedule [data-day]').last();
  await column.click({
    position: {
      x: await column.evaluate((el) => el.clientWidth - 5),
      y: await column.evaluate((el, ratio) => el.clientHeight * ratio, fraction),
    },
  });
  return page.getByRole('combobox', { name: 'Schedule task...' });
};

for (const selection of ['keyboard', 'click'] as const) {
  test(`creates a matching title by ${selection} without moving the existing task`, async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await page.getByRole('menuitem', { name: 'Schedule', exact: true }).click();

    const firstInput = await openSlot(page, 0.4);
    await firstInput.fill('foo bar');
    await firstInput.press('Enter');
    const existing = page.locator('schedule-event').filter({ hasText: 'foo bar' });
    await expect(existing).toBeVisible();
    const originalRow = await existing.evaluate(
      (el) => getComputedStyle(el).gridRowStart,
    );
    const originalTime = await existing.locator('.time-badge').innerText();

    const input = await openSlot(page, 0.6);
    await input.fill('bar');
    const newRow = await page
      .locator('create-task-placeholder.edit-mode')
      .evaluate((el) => getComputedStyle(el).gridRowStart);
    const createOption = page.getByRole('option', {
      name: 'Add new Task: bar',
      exact: true,
    });
    await expect(createOption).toBeVisible();
    if (selection === 'keyboard') {
      await input.press('ArrowDown');
      await input.press('Enter');
    } else {
      await createOption.click();
    }

    const created = page.locator('schedule-event').filter({
      has: page.locator('.title-text', { hasText: /^\s*bar\s*$/ }),
    });
    await expect(created).toHaveCount(1);
    await expect(created).toHaveCSS('grid-row-start', newRow);
    await expect(existing).toHaveCSS('grid-row-start', originalRow);
    await expect(existing.locator('.time-badge')).toHaveText(originalTime);
  });
}

test('still selects an existing matching task with Enter', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  await page.getByRole('menuitem', { name: 'Schedule', exact: true }).click();
  const firstInput = await openSlot(page, 0.4);
  await firstInput.fill('foo bar');
  await firstInput.press('Enter');
  const existing = page.locator('schedule-event').filter({ hasText: 'foo bar' });
  await expect(existing).toBeVisible();

  const input = await openSlot(page, 0.6);
  await input.fill('bar');
  await expect(page.getByRole('option', { name: 'foo bar', exact: true })).toBeVisible();
  const newRow = await page
    .locator('create-task-placeholder.edit-mode')
    .evaluate((el) => getComputedStyle(el).gridRowStart);
  await input.press('Enter');

  await expect(existing).toHaveCount(1);
  await expect(existing).toHaveCSS('grid-row-start', newRow);
  await expect(
    page.locator('schedule-event .title-text').filter({ hasText: /^\s*bar\s*$/ }),
  ).toHaveCount(0);
});
