import { expect, type Locator, type Page } from '@playwright/test';

/**
 * Safely checks if an element is visible, returning false on any error.
 * Use this instead of `.isVisible().catch(() => false)` pattern.
 *
 * @param locator - Playwright locator to check
 * @param timeout - Optional timeout in ms (default uses Playwright's default)
 * @returns Promise<boolean> - true if visible, false otherwise
 */
export const safeIsVisible = async (
  locator: Locator,
  timeout?: number,
): Promise<boolean> => {
  try {
    return await locator.isVisible({ timeout });
  } catch {
    return false;
  }
};

/**
 * Ensures the global add task bar is open and returns the input locator.
 * If the bar is closed, it will click the add button to open it.
 * Uses proper condition-based waiting to avoid race conditions.
 *
 * @param page - Playwright page object
 * @returns Promise<Locator> - The add task input locator, ready for interaction
 */
export const ensureGlobalAddTaskBarOpen = async (page: Page): Promise<Locator> => {
  const ADD_TASK_INPUT = 'add-task-bar.global .main-input';
  const addTaskInput = page.locator(ADD_TASK_INPUT).first();
  const isVisible = await addTaskInput.isVisible().catch(() => false);

  if (!isVisible) {
    const addBtn = page.locator('.tour-addBtn').first();
    await addBtn.waitFor({ state: 'visible', timeout: 10000 });
    await addBtn.click();
  }

  await addTaskInput.waitFor({ state: 'visible', timeout: 10000 });
  return addTaskInput;
};

/**
 * The calendar header's "next month" arrow inside a scope (usually a dialog).
 *
 * Do not reach for this by role: the datetime picker's quick-access row has its
 * own "Next month" shortcut, so `getByRole('button', { name: /next month/i })`
 * matches two elements and fails on strict mode.
 *
 * @param scope - Locator to search within, e.g. the schedule dialog
 * @returns Locator - The calendar's next-month navigation button
 */
export const calendarNextMonthBtn = (scope: Locator): Locator =>
  scope.locator('.mat-calendar-next-button');

/**
 * Waits until the calendar in `scope` shows `day` as selected.
 *
 * The app is zoneless: a calendar click reaches the date picker's inputs only
 * on the next render. Focusing the time field before that makes the picker see
 * no picked day and default to today, overwriting the click (#12012 spec flake).
 * Call this after clicking a day and before touching the time field.
 */
export const expectCalendarDaySelected = (scope: Locator, day: number): Promise<void> =>
  expect(scope.locator('.mat-calendar-body-selected')).toHaveText(
    new RegExp(`^\\s*${day}\\s*$`),
  );
