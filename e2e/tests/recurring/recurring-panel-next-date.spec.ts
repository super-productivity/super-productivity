import { expect, test } from '../../fixtures/test.fixture';
import type { Locator, Page } from '@playwright/test';
import {
  openRecurDialog,
  saveRecurDialog,
  setRecurQuickSetting,
} from '../../utils/recurring-task-helpers';
import { waitForMenuSettled } from '../../utils/waits';

/**
 * The Recurring Tasks panel of a project shows when each series comes next,
 * soonest first, also while the task list is grouped.
 */

const panelRows = (page: Page): Locator => page.locator('repeat-cfg-preview');

const groupByTag = async (page: Page): Promise<void> => {
  await page.locator('.task-filter-btn').click();
  const groupByItem = page.locator('.mat-mdc-menu-item', { hasText: 'Group By' });
  await waitForMenuSettled(page);
  await groupByItem.click();
  const tagOption = page.locator('.mat-mdc-menu-item', { hasText: 'Tag' }).last();
  await expect(tagOption).toBeVisible();
  await waitForMenuSettled(page);
  await tagOption.click();
  await page.keyboard.press('Escape');
};

test('shows the next date of finished recurring tasks in a grouped project', async ({
  page,
  workViewPage,
  taskPage,
  testPrefix,
}) => {
  await page.clock.setSystemTime(new Date('2026-06-15T09:00:00')); // a Monday
  await page.reload();
  await workViewPage.waitForTaskList();

  // By title the weekly series would come first.
  const weekly = `${testPrefix}-A-weekly`;
  const daily = `${testPrefix}-B-daily`;
  for (const title of [weekly, daily]) {
    await workViewPage.addTask(title);
    const task = taskPage.getTaskByText(title).first();
    await taskPage.openTaskDetail(task);
    await openRecurDialog(page);
    if (title === weekly) {
      await setRecurQuickSetting(page, /Every week on/);
    }
    await saveRecurDialog(page);
    await page.keyboard.press('Escape');
    await taskPage.markTaskAsDone(task);
  }

  await page.locator('magic-side-nav').getByText('Inbox', { exact: true }).click();
  await expect(panelRows(page)).toHaveCount(2);
  await groupByTag(page);

  await expect(panelRows(page).locator('.title')).toHaveText([daily, weekly]);
  await expect(panelRows(page).locator('.date')).toHaveText([/16\/06/, /22\/06/]);

  await panelRows(page).first().getByRole('button').press('Enter');
  const dialog = page.locator('mat-dialog-container');
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(panelRows(page).first().getByRole('button')).toBeFocused();
});
