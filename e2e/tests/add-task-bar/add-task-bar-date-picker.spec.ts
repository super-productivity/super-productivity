import { type Locator, type Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { ensureGlobalAddTaskBarOpen } from '../../utils/element-helpers';

const ADD_TASK_BAR = 'add-task-bar.global';
const ADD_TASK_INPUT = `${ADD_TASK_BAR} .main-input`;
const DUE_BUTTON = `${ADD_TASK_BAR} [data-test="add-task-bar-due-btn"]`;
const CLEAR_DUE_BUTTON = `${ADD_TASK_BAR} [data-test="add-task-bar-clear-due-btn"]`;
const PANEL = `${ADD_TASK_BAR} add-task-bar-panel`;
const SCHEDULE_DIALOG = 'dialog-schedule-task';
const QUICK_ACCESS_BTN = '.quick-access button';

const getChoice = (page: Page, name: string): Locator =>
  page.locator(PANEL).getByRole('button', { name, exact: true });

const openScheduleDialogFromBar = async (page: Page): Promise<Locator> => {
  await page.locator(DUE_BUTTON).click();
  await getChoice(page, 'Other day').click();

  const dialog = page.locator(SCHEDULE_DIALOG);
  await dialog.waitFor({ state: 'visible', timeout: 10000 });
  return dialog;
};

test.describe('Add Task Bar date picker', () => {
  let input: Locator;
  let dueButton: Locator;

  test.beforeEach(async ({ page, workViewPage, testPrefix }) => {
    await workViewPage.waitForTaskList();
    input = await ensureGlobalAddTaskBarOpen(page);
    dueButton = page.locator(DUE_BUTTON);

    const clearButton = page.locator(CLEAR_DUE_BUTTON);
    if (await clearButton.isVisible()) {
      await clearButton.click();
    }
    await expect(dueButton).not.toHaveClass(/has-value/);
    await input.fill(`${testPrefix}-quick date`);
  });

  test('a day and a time are picked in the bar', async ({
    page,
    taskPage,
    testPrefix,
  }) => {
    await dueButton.click();
    await getChoice(page, 'Tomorrow').click();
    await expect(dueButton).toContainText('Tomorrow');

    // The time is next, so the choices stay
    await page.locator(`${PANEL} [data-test="add-task-bar-choice-15:00"]`).click();
    await expect(page.locator(`${PANEL} .choice`)).toHaveCount(0);
    await expect(dueButton).toContainText(/Tomorrow (3:00 PM|15:00)/);

    await expect(input).toBeFocused();
    await dueButton.click();
    await getChoice(page, 'Today').click();
    await input.press('Enter');
    await expect(taskPage.getTaskByText(`${testPrefix}-quick date`)).toBeVisible();
  });

  test('the dialog for another day keeps the bar open and sets the date', async ({
    page,
  }) => {
    const dialog = await openScheduleDialogFromBar(page);
    await dialog.locator(QUICK_ACCESS_BTN).nth(1).click();
    await dialog.waitFor({ state: 'hidden', timeout: 10000 });

    await expect(page.locator(ADD_TASK_INPUT)).toBeFocused();
    await expect(dueButton).toHaveClass(/has-value/);
    await expect(dueButton).toContainText('Tomorrow');
  });

  test('canceling the dialog keeps add-task-bar open without setting a date', async ({
    page,
  }) => {
    const dialog = await openScheduleDialogFromBar(page);
    await dialog.locator('button:has-text("Cancel")').click();
    await dialog.waitFor({ state: 'hidden', timeout: 10000 });

    await expect(page.locator(ADD_TASK_INPUT)).toBeFocused();
    await expect(dueButton).not.toHaveClass(/has-value/);
  });
});
