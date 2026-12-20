import { expect, test } from '../../fixtures/test.fixture';
import {
  gotoHashRoute,
  openRecurDialog,
  saveRecurDialog,
  setRecurStartDate,
} from '../../utils/recurring-task-helpers';

/**
 * Bug: https://github.com/super-productivity/super-productivity/issues/7423
 *
 * When a recurring task already has lastTaskCreationDay set (because
 * updateTaskAfterMakingItRepeatable$ stamped it on initial save), and the
 * user later edits the repeat config to move startDate to an EARLIER date,
 * the live task instance was rescheduled to the day after the OLD
 * startDate (because getNextRepeatOccurrence advanced from the stale
 * lastTaskCreationDay) instead of landing on the NEW startDate.
 *
 * Repro from the issue (today fixed to 2026-05-01):
 *   1. Create task → make recurring → startDate = 2026-05-04 → save
 *   2. Reopen recur dialog → change startDate to 2026-05-02 → save
 * Expected post-fix: task lands on 2026-05-02.
 * Bug:               task lands on 2026-05-05 (May 4 + 1 day).
 *
 * Dates kept close to today so they fit inside the planner's default
 * 15-day desktop window without horizontal scrolling.
 */

const FIXED_TODAY = new Date('2026-05-01T10:00:00');

test.describe('Recurring Task - Move Start Date Earlier (#7423)', () => {
  test('changing startDate to an earlier date re-anchors the task on the new startDate', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const taskTitle = `${testPrefix}-MoveStartEarlier7423`;

    // Fix today to Friday, May 1, 2026 so calendar interactions are deterministic.
    await page.goto('about:blank');
    await page.clock.setFixedTime(FIXED_TODAY);
    await page.goto('/');
    await workViewPage.waitForTaskList();

    // 1. Create the task and open its detail panel.
    await workViewPage.addTask(taskTitle);
    const task = taskPage.getTaskByText(taskTitle).first();
    await expect(task).toBeVisible({ timeout: 10000 });
    await taskPage.openTaskDetail(task);

    // 2. First save: startDate = May 4, 2026 (3 days from today; daily by default).
    await openRecurDialog(page);
    await setRecurStartDate(page, '04/05/2026');
    await saveRecurDialog(page);

    // After the first save the task moves out of TODAY (dueDay = May 4) and the
    // detail panel re-renders. Reopen the panel via the Inbox project view,
    // which lists tasks regardless of due day.
    const taskAfterFirstSave = page
      .locator('task')
      .filter({ hasText: taskTitle })
      .first();
    await gotoHashRoute(page, '/#/project/INBOX_PROJECT/tasks', taskAfterFirstSave);
    await taskPage.openTaskDetail(taskAfterFirstSave);

    // 3. Second save: change startDate to May 2, 2026 (1 day from today,
    //    still earlier than the previous value).
    await openRecurDialog(page);
    await setRecurStartDate(page, '02/05/2026');
    await saveRecurDialog(page);

    // 4. Verify in planner: task lands on May 2 ("02/05"), NOT on May 5 ("05/05").
    //    The planner header for each day uses the format DD/M (locale-aware).
    await gotoHashRoute(page, '/#/planner', page.locator('planner-day').first());

    // The LIVE task instance lives in <planner-task>; subsequent days render
    // the same recurring task as <planner-repeat-projection> (faded preview).
    // The bug puts the live task on May 5; the fix puts it on May 2.
    const dayMay2 = page
      .locator('planner-day')
      .filter({ has: page.locator('.date', { hasText: /^02\/05$/ }) });
    await expect(
      dayMay2.locator('planner-task').filter({ hasText: taskTitle }),
    ).toHaveCount(1, { timeout: 15000 });

    const dayMay5 = page
      .locator('planner-day')
      .filter({ has: page.locator('.date', { hasText: /^05\/05$/ }) });
    await expect(
      dayMay5.locator('planner-task').filter({ hasText: taskTitle }),
    ).toHaveCount(0);
  });
});
