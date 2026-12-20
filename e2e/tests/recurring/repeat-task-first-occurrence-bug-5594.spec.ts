import { expect, test } from '../../fixtures/test.fixture';
import { openRecurDialog, saveRecurDialog } from '../../utils/recurring-task-helpers';

/**
 * Bug: https://github.com/super-productivity/super-productivity/issues/5594
 *
 * When creating a repeat task (e.g., Mon/Wed/Fri) on a day that doesn't match
 * the pattern (e.g., Saturday), the first task instance should be scheduled
 * for the NEXT matching day (Monday), not today (Saturday).
 *
 * Strategy: Use `page.clock.setFixedTime()` to set the date to a Saturday,
 * create a task, configure it as a Mon/Wed/Fri weekly repeat, save, and
 * verify the task is NOT in Today but IS scheduled for Monday.
 */
test.describe('Issue #5594: First repeat occurrence should not always be today', () => {
  test('weekly Mon/Wed/Fri repeat created on Saturday should schedule for Monday', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const taskTitle = `${testPrefix}-WeeklyRepeat5594`;

    // 1. Set clock to Saturday 2026-06-13 and reload so the app boots on that day
    await page.goto('about:blank');
    await page.clock.setFixedTime(new Date('2026-06-13T10:00:00'));
    await page.goto('/');
    await workViewPage.waitForTaskList();

    // 2. Create a task
    await workViewPage.addTask(taskTitle);
    const task = taskPage.getTaskByText(taskTitle).first();
    await expect(task).toBeVisible({ timeout: 10000 });

    // 3. Open task detail and click the repeat/recurrence icon
    await taskPage.openTaskDetail(task);
    // 4. Wait for repeat dialog
    const repeatDialog = await openRecurDialog(page);

    // 5. Change quickSetting to CUSTOM
    const quickSettingSelect = repeatDialog.locator('mat-select').first();
    await quickSettingSelect.click();
    const customOption = page.locator('mat-option').filter({ hasText: /Custom/i });
    await customOption.click();

    // 6. Wait for the custom config section to be visible
    const repeatCycleSelect = repeatDialog.locator('.repeat-cycle mat-select').first();
    await expect(repeatCycleSelect).toBeVisible({ timeout: 5000 });

    // Ensure repeat cycle is WEEKLY (should be default)
    const repeatCycleText = await repeatCycleSelect.textContent();
    if (!repeatCycleText?.includes('Week')) {
      await repeatCycleSelect.click();
      const weeklyOption = page.locator('mat-option').filter({ hasText: /Week/i });
      await weeklyOption.click();
    }

    // 7. Set weekday checkboxes: enable Mon/Wed/Fri, disable Tue/Thu/Sat/Sun
    // The default has Mon-Fri enabled. We need to uncheck Tue and Thu.
    const weekdaysContainer = repeatDialog.locator('.weekdays');
    await expect(weekdaysContainer).toBeVisible({ timeout: 5000 });

    // Each day is a chip: a native checkbox named by the day, inside its label.
    const tuesdayCheckbox = weekdaysContainer.getByRole('checkbox', { name: 'Tuesday' });
    const thursdayCheckbox = weekdaysContainer.getByRole('checkbox', {
      name: 'Thursday',
    });

    // Uncheck Tuesday and Thursday
    if (await tuesdayCheckbox.isChecked()) {
      await weekdaysContainer.locator('label').filter({ hasText: 'Tue' }).click();
    }
    if (await thursdayCheckbox.isChecked()) {
      await weekdaysContainer.locator('label').filter({ hasText: 'Thu' }).click();
    }
    await expect(tuesdayCheckbox).not.toBeChecked();
    await expect(thursdayCheckbox).not.toBeChecked();

    // 8. Save the repeat config
    await saveRecurDialog(page);

    // Close task detail panel
    await page.keyboard.press('Escape');
    await page.waitForTimeout(1000);

    // 9. ASSERTION: The task should NOT be in today's undone task list
    // because Saturday is not in the Mon/Wed/Fri pattern.
    // The task should have been rescheduled to Monday (2026-06-15).
    const undoneTasksWithTitle = taskPage.getUndoneTasks().filter({ hasText: taskTitle });

    // The task should disappear from Today view
    await expect(undoneTasksWithTitle).toHaveCount(0, { timeout: 15000 });

    console.log(
      '[Bug #5594] Task correctly removed from Today when repeat pattern does not match today',
    );

    // 10. Navigate to the full planner view to verify the task appears on a future day
    await page.goto('/#/planner');
    await page.waitForLoadState('networkidle');
    await page.waitForTimeout(2000);

    // The task should appear in the planner under Monday (June 15)
    // Planner renders tasks in day columns — look for the task text anywhere on the page
    const plannerTask = page.getByText(
      taskTitle.replace(testPrefix + '-', testPrefix + '-'),
    );
    await expect(plannerTask.first()).toBeVisible({ timeout: 15000 });

    console.log('[Bug #5594] Task correctly appears in planner for future day');
  });

  test('daily repeat created on any day should keep task in Today', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const taskTitle = `${testPrefix}-DailyRepeat5594`;

    // 1. Set clock to a Saturday
    await page.goto('about:blank');
    await page.clock.setFixedTime(new Date('2026-06-13T10:00:00'));
    await page.goto('/');
    await workViewPage.waitForTaskList();

    // 2. Create a task and configure as DAILY repeat (default)
    await workViewPage.addTask(taskTitle);
    const task = taskPage.getTaskByText(taskTitle).first();
    await expect(task).toBeVisible({ timeout: 10000 });

    // 3. Open repeat dialog
    await taskPage.openTaskDetail(task);
    // 4. Save with default DAILY settings
    await openRecurDialog(page);
    await saveRecurDialog(page);

    // Close task detail panel
    await page.keyboard.press('Escape');

    // 5. ASSERTION: Task SHOULD remain in Today for DAILY repeat
    const undoneTasksWithTitle = taskPage.getUndoneTasks().filter({ hasText: taskTitle });
    await expect(undoneTasksWithTitle.first()).toBeVisible({ timeout: 10000 });

    console.log('[Bug #5594] Daily repeat task correctly stays in Today');
  });
});
