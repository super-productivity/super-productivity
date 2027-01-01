import { expect, test } from '../../fixtures/test.fixture';
import { SEARCH, searchFor, searchResult } from '../../utils/search-helpers';
import { openRecurDialog, saveRecurDialog } from '../../utils/recurring-task-helpers';

/**
 * Between two copies of a recurring task, search used to find only the old,
 * finished copy. It now finds the series, with its rule and next date.
 */
test('finds a recurring task between two copies and opens its settings', async ({
  page,
  workViewPage,
  taskPage,
  testPrefix,
}) => {
  await page.clock.setSystemTime(new Date('2026-06-15T09:00:00'));
  await page.reload();
  await workViewPage.waitForTaskList();

  const title = `${testPrefix}-recurring`;
  await workViewPage.addTask(title);
  const task = taskPage.getTaskByText(title).first();
  await taskPage.openTaskDetail(task);
  await openRecurDialog(page);
  await saveRecurDialog(page);
  await page.keyboard.press('Escape');

  // While a copy is open, that copy is the result.
  await searchFor(page, title);
  await expect(searchResult(page, title)).toHaveCount(1);
  await expect(searchResult(page, title).locator('.glyph')).toHaveText(
    'radio_button_unchecked',
  );
  await page.keyboard.press('Escape');
  await expect(page.locator(SEARCH.PANEL)).toHaveCount(0);

  await taskPage.markTaskAsDone(task);
  await searchFor(page, title);
  const series = searchResult(page, title);
  await expect(series).toHaveCount(1);
  await expect(series.locator('.glyph')).toHaveText('repeat');
  await expect(series).toContainText('Every day');
  await expect(series).toContainText('16/06');

  await page.keyboard.press('Enter');
  const dialog = page.locator('mat-dialog-container');
  await expect(dialog).toHaveCount(1);
  await expect(
    dialog.getByRole('heading', { name: 'Edit recurring task' }),
  ).toBeVisible();
});
