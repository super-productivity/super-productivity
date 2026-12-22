import { expect, test } from '../../fixtures/test.fixture';
import { waitForMenuSettled } from '../../utils/waits';

/**
 * Bug: https://github.com/super-productivity/super-productivity/issues/12313
 *
 * A parent task with subtasks (one done) is planned for today. On the next day
 * the parent is overdue, but its id stays in the stored TODAY_TAG.taskIds order
 * until the app processes the day change: the 1s tick has to notice it, then
 * repairTodayTagConsistency$ / removeOverdueFormToday$ drop the id (on Android
 * resume the sync window delays both by ~3s). planTasksForToday treated that
 * stored order as membership, so choosing "Today" for the remaining subtask in
 * this window skipped the subtask and nothing was scheduled.
 *
 * The fake clock is paused across midnight so the user's action lands
 * deterministically inside that window instead of racing the tick.
 */

const DAY_1 = new Date('2026-06-15T10:00:00');
const DAY_1_LATE = new Date('2026-06-15T23:59:00');
const DAY_2 = new Date('2026-06-16T00:00:30');

test.describe('Add subtask to Today when its parent is overdue (#12313)', () => {
  test('remaining subtask is scheduled for Today right after the day rolls over', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const parentTitle = `${testPrefix}-Parent12313`;
    const doneSubTitle = `${testPrefix}-DoneSub12313`;
    const openSubTitle = `${testPrefix}-OpenSub12313`;

    await page.goto('about:blank');
    await page.clock.install({ time: DAY_1 });
    await page.goto('/');
    await workViewPage.waitForTaskList();

    // Day 1: parent in Today with two subtasks, one of them done.
    await workViewPage.addTask(parentTitle);
    const parent = taskPage.getTaskByText(parentTitle).first();
    await expect(parent).toBeVisible();
    await workViewPage.addSubTask(parent, doneSubTitle);
    await workViewPage.addSubTask(parent, openSubTitle);
    await taskPage.markTaskAsDone(
      parent.locator('.sub-tasks task').filter({ hasText: doneSubTitle }),
    );

    const openSub = parent
      .locator('.sub-tasks task')
      .filter({ hasText: openSubTitle })
      .first();
    await openSub.click({ button: 'right' });
    const todayBtn = page
      .locator('.mat-mdc-menu-content .quick-access .quick-option')
      .filter({ has: page.locator('mat-icon', { hasText: 'wb_sunny' }) })
      .first();
    await waitForMenuSettled(page);

    // Midnight passes, but no app timer has run since: the parent is overdue
    // while still in the stored Today order. Choose "Today" in that state.
    await page.clock.pauseAt(DAY_1_LATE);
    await page.clock.setSystemTime(DAY_2);
    await todayBtn.click();

    // Let the app process the day change: the parent moves to Overdue and the
    // subtask must now be in Today on its own.
    await page.clock.resume();
    await expect(
      page.locator('.overdue-tasks task-title', { hasText: parentTitle }),
    ).toBeVisible({ timeout: 30000 });
    await expect(
      page.locator('.tour-undoneList task-title', { hasText: openSubTitle }),
    ).toBeVisible();
  });
});
