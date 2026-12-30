import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { closeDetailPanelIfOpen } from '../../utils/schedule-task-helper';

// #12434: past days are selectable for the planned date and the deadline, and a
// time that has already passed must not pop up a reminder.

const SCHEDULE_DIALOG = 'dialog-schedule-task';
const DEADLINE_DIALOG = 'dialog-deadline';
const REMINDER_DIALOG = 'dialog-view-task-reminder';
// The reminder worker checks every 10s; wait out more than one full cycle.
const WORKER_CHECK_WINDOW = 13000;

/** Picks the 10th of last month in the open dialog. */
const pickPastDay = async (dialog: Locator): Promise<void> => {
  await dialog.locator('.mat-calendar-previous-button').click();
  await dialog
    .locator('.mat-calendar-body-cell')
    .filter({ hasText: /^\s*10\s*$/ })
    .click();
  await expect(dialog.locator('.mat-calendar-body-selected')).toHaveText(/^\s*10\s*$/);
};

/** Enter picks the day the calendar opened on, a second Enter submits. */
const confirmFocusedDay = async (page: Page, dialog: Locator): Promise<void> => {
  await expect(dialog.locator('.mat-calendar-body-active')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(dialog.locator('.press-enter-msg')).toBeVisible();
  // The message is there on key down, the picked day only after key up. Until
  // then a second Enter would pick again.
  await expect(dialog.locator('.mat-calendar-body-selected')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(dialog).toBeHidden();
};

const expectNoReminder = async (page: Page): Promise<void> => {
  await page.waitForTimeout(WORKER_CHECK_WINDOW);
  await expect(page.locator(REMINDER_DIALOG)).toBeHidden();
};

test.describe('Pick a past date (#12434)', () => {
  test('plans a task in the past as overdue, without a reminder', async ({
    page,
    workViewPage,
    testPrefix,
  }, testInfo) => {
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-past-plan`;
    await workViewPage.addTask(title);
    await page.locator('task').filter({ hasText: title }).first().focus();
    await page.keyboard.press('s');

    const dialog = page.locator(SCHEDULE_DIALOG);
    await expect(dialog).toBeVisible();
    await pickPastDay(dialog);
    await dialog.locator('input[type="time"]').fill('10:00');
    await page.screenshot({ path: testInfo.outputPath('schedule-dialog.png') });
    await dialog.locator('[data-test-id="schedule-submit-btn"]').click();
    await expect(dialog).toBeHidden();

    await expect(page.locator('.overdue-tasks').filter({ hasText: title })).toBeVisible();
    await expectNoReminder(page);
  });

  test('plans a task on a past day without a time as overdue', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-past-day`;
    await workViewPage.addTask(title);
    await page.locator('task').filter({ hasText: title }).first().focus();
    await page.keyboard.press('s');

    const dialog = page.locator(SCHEDULE_DIALOG);
    await expect(dialog).toBeVisible();
    await pickPastDay(dialog);
    await dialog.locator('[data-test-id="schedule-submit-btn"]').click();
    await expect(dialog).toBeHidden();

    await expect(page.locator('.overdue-tasks').filter({ hasText: title })).toBeVisible();
  });

  test('sets a deadline in the past as overdue, without a reminder', async ({
    page,
    workViewPage,
    testPrefix,
  }, testInfo) => {
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-past-deadline`;
    await workViewPage.addTask(title);
    const task = page.locator('task').filter({ hasText: title }).first();
    await task.focus();
    await page.keyboard.press('Shift+S');

    const dialog = page.locator(DEADLINE_DIALOG);
    await expect(dialog).toBeVisible();
    await pickPastDay(dialog);
    await dialog.locator('input[type="time"]').fill('10:00');
    await dialog.locator('mat-select').last().click();
    await page.locator('mat-option').filter({ hasText: 'At deadline' }).click();
    await page.screenshot({ path: testInfo.outputPath('deadline-dialog.png') });
    await dialog.getByRole('button', { name: 'Set deadline' }).click();
    await expect(dialog).toBeHidden();
    await closeDetailPanelIfOpen(page);

    await expect(task.locator('.deadline-btn')).toHaveClass(/mat-warn/);
    await expectNoReminder(page);
  });

  test('plans a task by a past date typed into its title, without a reminder', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-typed-past`;
    await workViewPage.addTask(title);
    await page.locator('task task-title .display-value').click();
    const input = page.locator('task task-title textarea');
    // Day and month are the same, so their order does not matter.
    await input.fill(`${title} @1.1.${new Date().getFullYear() - 1} 10:00`);
    await input.press('Enter');

    await expect(page.locator('.overdue-tasks').filter({ hasText: title })).toBeVisible();
    await expectNoReminder(page);
  });

  // The calendar must not start on the old day: Enter would save it again.
  // The reload settles focus: a closing dialog hands it back with a delay, which
  // would race the next shortcut.
  test('replans an overdue task for today with Enter, Enter', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-replan`;
    await workViewPage.addTask(title);
    const task = page.locator('task').filter({ hasText: title }).first();
    const overdueTask = page.locator('.overdue-tasks').filter({ hasText: title });
    const dialog = page.locator(SCHEDULE_DIALOG);
    await task.press('s');
    await pickPastDay(dialog);
    await dialog.locator('[data-test-id="schedule-submit-btn"]').click();
    await expect(overdueTask).toBeVisible();
    await page.reload();
    await workViewPage.waitForTaskList();
    await expect(overdueTask).toBeVisible();

    await task.press('s');
    await confirmFocusedDay(page, dialog);

    await expect(overdueTask).toBeHidden();
    await expect(task).toBeVisible();
  });

  test('moves an overdue deadline to today with Enter, Enter', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-new-deadline`;
    await workViewPage.addTask(title);
    const task = page.locator('task').filter({ hasText: title }).first();
    const dialog = page.locator(DEADLINE_DIALOG);
    await task.press('Shift+S');
    await pickPastDay(dialog);
    await dialog.getByRole('button', { name: 'Set deadline' }).click();
    await expect(task.locator('.deadline-btn')).toHaveClass(/mat-warn/);
    await page.reload();
    await workViewPage.waitForTaskList();
    await expect(task.locator('.deadline-btn')).toHaveClass(/mat-warn/);

    await task.press('Shift+S');
    await confirmFocusedDay(page, dialog);

    await expect(task.locator('.deadline-btn')).toBeVisible();
    await expect(task.locator('.deadline-btn')).not.toHaveClass(/mat-warn/);
  });
});
