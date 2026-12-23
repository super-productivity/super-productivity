import { type Page } from '@playwright/test';
import { expect } from '../fixtures/test.fixture';

/** Cells of a task's row in the time sheet exported from History: date, start, end, … */
export const timeSheetRow = async (page: Page, title: string): Promise<string[]> => {
  await page.goto('/#/tag/TODAY/history');
  await page.locator('history .year .level-header button').first().click();
  const dialog = page.locator('dialog-worklog-export');
  const row = dialog.locator('.table-wrapper tr', { hasText: title });
  await expect(row).toBeVisible();
  const cells = (await row.locator('td').allTextContents()).map((cell) => cell.trim());
  // The dialog focuses a button with a tooltip, which takes the first Escape once shown.
  await expect(async () => {
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden({ timeout: 1000 });
  }).toPass();
  return cells;
};

/** Days whose start and end of work are in the live state, not only in the archive. */
export const liveTimeTrackingDays = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    type State = { timeTracking: { tag: Record<string, Record<string, unknown>> } };
    type HelperWindow = Window & {
      __e2eTestHelpers: {
        store: { subscribe: (cb: (state: State) => void) => { unsubscribe: () => void } };
      };
    };
    let state!: State;
    (window as unknown as HelperWindow).__e2eTestHelpers.store
      .subscribe((value) => (state = value))
      .unsubscribe();
    return Object.keys(state.timeTracking.tag['TODAY'] ?? {});
  });
