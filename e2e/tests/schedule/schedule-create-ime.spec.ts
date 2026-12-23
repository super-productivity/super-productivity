import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { startComposing, pressSafariImeEnter, readTaskTitles } from '../../utils/ime';

const openDraft = async (page: Page): Promise<Locator> => {
  await page.goto('/#/schedule');
  const col = page.locator('schedule-week .col:not(.end-of-day)').nth(2);
  await expect(col).toBeVisible();
  const box = (await col.boundingBox())!;
  const x = box.x + 10;
  await page.mouse.move(x, 450);
  await page.mouse.click(x, 450);
  const input = page.locator('create-task-placeholder input');
  await expect(input).toBeFocused();
  return input;
};

test('confirming an IME candidate with Enter keeps the schedule draft open', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  const input = await openDraft(page);

  const ime = await startComposing(page, '日本');
  await ime.pressEnter();
  await expect(input).toBeFocused();
  expect(await readTaskTitles(page)).toEqual([]);
  await ime.commit();

  await pressSafariImeEnter(input);
  await expect(input).toBeFocused();
  expect(await readTaskTitles(page)).toEqual([]);

  await page.keyboard.insertText('の予定');
  await expect(input).toHaveValue('日本の予定');
  await input.press('Enter');
  await expect.poll(() => readTaskTitles(page)).toEqual(['日本の予定']);
  await expect(
    page.locator('schedule-event').filter({ hasText: '日本の予定' }),
  ).toBeVisible();
});

test('confirming an IME candidate with Enter does not pick a suggested task', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  await workViewPage.addTask('日本語');
  const titles = await readTaskTitles(page);
  const input = await openDraft(page);

  const ime = await startComposing(page, '日本');
  await expect(page.locator('.select-task-minimal-panel mat-option')).toHaveCount(1);
  await ime.pressEnter();
  await expect(input).toHaveValue('日本');
  await ime.commit();
  await pressSafariImeEnter(input);
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('日本');
  expect(await readTaskTitles(page)).toEqual(titles);
});
