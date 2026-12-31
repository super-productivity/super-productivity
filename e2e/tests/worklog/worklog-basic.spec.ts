import { expect, test } from '../../fixtures/test.fixture';
import { recordTaskTimeDelta } from '../../utils/supersync-helpers';
import { deleteSubtask, readDay } from '../../utils/undo-subtask-delete';
import {
  flushPendingWrites,
  waitForMenuSettled,
  waitForStatePersistence,
} from '../../utils/waits';
import { readFile } from 'node:fs/promises';

/**
 * Worklog E2E Tests
 *
 * Tests the worklog/history feature:
 * - Navigate to worklog view
 * - View completed tasks
 * - Verify time tracking data
 */

test.describe('Worklog', () => {
  test('counts time tracked while a subtask was deleted after Undo', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-Parent`;
    const child = `${testPrefix}-Child`;
    await workViewPage.addTask(title);
    const parent = taskPage.getTaskByText(title);
    await workViewPage.addSubTask(parent, `${child} 10m/1h`);
    const day = await readDay(page);
    await deleteSubtask({ page }, child);
    await recordTaskTimeDelta({ page }, title, day, 5 * 60000);
    await page
      .locator('snack-custom')
      .getByRole('button', { name: 'Undo', exact: true })
      .click();
    await expect(taskPage.getSubTasks(parent)).toHaveCount(1);

    await flushPendingWrites(page);
    await page.goto('/#/tag/TODAY/history');
    await expect(page.locator('history .day-worked').first()).toHaveText('15m');
    await page.locator('history .week-header button').first().click();
    await expect(page.locator('dialog-worklog-export td.TIME_CLOCK')).toHaveText('0:15');
  });

  test('should show worklog after completing tasks', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();

    // Create and complete a task with deterministic tracked time
    const taskName = `${testPrefix}-Worklog; Task`;
    await workViewPage.addTask(`${taskName} 10m/1h`);

    const task = taskPage.getTaskByText(taskName);
    await expect(task).toBeVisible({ timeout: 10000 });
    await taskPage.markTaskAsDone(task);

    // Finish the day to move tasks to worklog
    const finishDayBtn = page.locator('.e2e-finish-day');
    await finishDayBtn.waitFor({ state: 'visible', timeout: 5000 });
    await finishDayBtn.click();

    // Wait for daily summary
    await page.waitForURL(/daily-summary/);

    // Save and go home
    const saveBtn = page.locator(
      'daily-summary button[mat-flat-button][color="primary"]:last-of-type',
    );
    await saveBtn.waitFor({ state: 'visible' });
    // The finish-day flow archives, flushes, then navigates back to Today
    // asynchronously. Wait for that redirect to settle before navigating away;
    // otherwise the deferred navigation clobbers the History route mid-render.
    await Promise.all([
      page.waitForURL(/#\/tag\/TODAY\/tasks/, { timeout: 15000 }),
      saveBtn.click(),
    ]);
    await expect(page.locator('task-list').first()).toBeVisible();

    // Navigate to full history
    await page.goto('/#/tag/TODAY/history');
    await expect(page).toHaveURL(/#\/tag\/TODAY\/history/);

    // Worklog should show today's completed task
    await expect(page.locator('history')).toBeVisible();
    const dayToggle = page.locator('history .week-row .day-toggle').first();
    await expect(dayToggle).toBeVisible();
    await dayToggle.click();
    await expect(dayToggle).toHaveAttribute('aria-expanded', 'true');

    const worklogRow = page
      .locator('.task-summary-table tr')
      .filter({ hasText: taskName });
    await expect(worklogRow.locator('td.title button')).toBeVisible();
    await expect(worklogRow.locator('td.worked .value-wrapper')).toHaveText('10m');

    // Correct the archived duration through the real inline editor
    const durationEditor = worklogRow.locator('td.worked inline-input');
    await durationEditor.click();
    const durationInput = durationEditor.locator('input.duration-input');
    await durationInput.fill('20m');
    await durationInput.press('Enter');
    await expect(worklogRow.locator('td.worked .value-wrapper')).toHaveText('20m');

    // The corrected archive value survives hydration
    await waitForStatePersistence(page);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.locator('history')).toBeVisible();
    const reloadedDayToggle = page.locator('history .week-row .day-toggle').first();
    await expect(reloadedDayToggle).toBeVisible();
    await reloadedDayToggle.click();
    await expect(reloadedDayToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(
      page
        .locator('.task-summary-table tr')
        .filter({ hasText: taskName })
        .locator('td.worked .value-wrapper'),
    ).toHaveText('20m');

    // The persisted correction is also the value exported to CSV
    await page
      .locator('history .month-title')
      .first()
      .getByRole('button', { name: /^Export data/ })
      .click();
    const exportDialog = page.locator('dialog-worklog-export');
    const previewRow = exportDialog.locator('table tr').filter({ hasText: taskName });
    await expect(previewRow).toContainText('0:20');

    // Returning from text view must leave the columns editable.
    await exportDialog.locator('.add-col').click();
    await page.getByRole('menuitem', { name: 'Task Notes' }).click();
    await expect(exportDialog.locator('th.NOTES')).toBeVisible();
    await exportDialog.locator('.options-collapsible .collapsible-header').click();
    const textToggle = exportDialog.getByRole('switch', { name: 'Show as text' });
    await textToggle.click();
    await expect(exportDialog.locator('textarea')).toHaveValue(/0:20/);
    await textToggle.click();
    const lastColumn = exportDialog.locator('table mat-select').last();
    await lastColumn.click();
    const projectOption = page.getByRole('option', { name: 'Project Names' });
    await projectOption.click();
    // Wait for the closing dropdown to detach before reopening the same control.
    await expect(projectOption).toHaveCount(0);
    await expect(previewRow.locator('td.PROJECTS')).toHaveText('Inbox');
    await lastColumn.click();
    await page.getByRole('option', { name: 'Remove', exact: true }).click();
    await expect(exportDialog.locator('th.PROJECTS')).toHaveCount(0);

    // Adding a column must update both the preview and the very next download.
    await exportDialog.locator('.add-col').click();
    await page.getByRole('menuitem', { name: 'Project Names' }).click();
    await expect(previewRow.locator('td.PROJECTS')).toHaveText('Inbox');

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      exportDialog.locator('a').filter({ hasText: 'Save to file' }).click(),
    ]);
    expect(await download.failure()).toBeNull();
    expect(download.suggestedFilename()).toMatch(
      /^tasks\d{4}-\d{2}-\d{2}-\d{4}-\d{2}-\d{2}\.csv$/,
    );

    const downloadPath = await download.path();
    if (!downloadPath) {
      throw new Error('Worklog CSV download path is unavailable');
    }
    const csv = await readFile(downloadPath, 'utf8');
    const rows = csv.replace(/^\uFEFF/, '').split(/\r?\n/);
    expect(rows[0]).toBe('Date;Start;End;Worked;Titles;Projects');
    const csvRow = rows.find((row) => row.includes('0:20'));
    expect(csvRow?.replace(/^\d{4}-\d{2}-\d{2}/, 'DATE')).toBe(
      `DATE; - ; - ;0:20;"${taskName}";Inbox`,
    );

    await page.keyboard.press('Escape');
    await durationEditor.click();
    await durationInput.fill('30m');
    // Moving focus to the title saves the edit on blur. Open the details in
    // the same turn, while History still displays the old archive row, and
    // restore from there.
    await worklogRow.locator('td.title button').evaluate((button: HTMLButtonElement) => {
      button.focus();
      button.click();
    });
    await expect(worklogRow.locator('td.worked .value-wrapper')).toHaveText('30m');
    await page.locator('.e2e-restore-archived-task').click();
    await page.locator('dialog-confirm [e2e="confirmBtn"]').click();
    await expect(taskPage.getUndoneTasks().filter({ hasText: taskName })).toBeVisible();
    await expect(task.locator('.time-val').first()).toHaveText('30m');
  });

  test('should navigate to worklog from side menu', async ({ page, workViewPage }) => {
    await workViewPage.waitForTaskList();

    // Right-click on Today context to open menu
    const contextBtn = page
      .locator('magic-side-nav .nav-list > li.nav-item:first-child nav-item')
      .first();

    await contextBtn.waitFor({ state: 'visible', timeout: 5000 });
    await contextBtn.click({ button: 'right' });

    const historyBtn = page
      .locator('.mat-mdc-menu-content button')
      .filter({ hasText: 'History' })
      .first();
    await expect(historyBtn).toBeVisible();
    await waitForMenuSettled(page);
    await historyBtn.click();

    await page.waitForURL(/history/);
    await expect(page).toHaveURL(/history/);
  });
});
