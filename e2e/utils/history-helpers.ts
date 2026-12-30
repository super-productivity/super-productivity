import { expect, type Page } from '@playwright/test';

/** Restores an archived task through the History of Today, from its latest day. */
export const restoreFromArchive = async (page: Page, title: string): Promise<void> => {
  await page.goto('/#/tag/TODAY/history');
  await page.locator('history .week-row .day-toggle').first().click();
  // The titles still move and are clipped while the day opens: a click can be
  // pressed on one and released beside it, and nothing happens.
  await expect(page.locator('history .ng-animating')).toHaveCount(0);
  const row = page.locator('.task-summary-table tr', { hasText: title });
  await row.locator('td.title button').click();
  await page.locator('.e2e-restore-archived-task').click();
  await page.getByRole('button', { name: 'Do it!' }).click();
  // Restoring opens the task with a deferred focus hand-off that retries until
  // the row has animated in. Wait for it to land, or it can move focus off the
  // next row the test focuses and the following key press hits this task.
  await expect(page.locator('task', { hasText: title })).toBeFocused();
};
