import { expect, test } from '../../fixtures/test.fixture';
import { openRecurDialog, saveRecurDialog } from '../../utils/recurring-task-helpers';
import { flushPendingWrites } from '../../utils/waits';
import { scheduleTaskViaDetailPanel } from '../../utils/schedule-task-helper';

/**
 * #12135: a tag added to one occurrence of a repeating task was gone on the
 * next one, since new occurrences take their tags from the series. Adding a
 * tag now offers "Use from now on"; taking it must carry the tag to the next
 * occurrence.
 * Moving clock (setSystemTime), as in #6230: the create effect debounces.
 */
test.describe('Repeat Task - apply occurrence tag to series (#12135)', () => {
  test('next occurrence keeps a tag applied to the series from the snack', async ({
    page,
    workViewPage,
    taskPage,
    tagPage,
    testPrefix,
  }) => {
    const taskTitle = `${testPrefix}-RepeatTag`;
    const tagName = `${testPrefix}-SeriesTag`;

    await page.goto('about:blank');
    await page.clock.setSystemTime(new Date('2026-06-15T10:00:00'));
    await page.goto('/');
    await workViewPage.waitForTaskList();

    await workViewPage.addTask(taskTitle);
    const undone = taskPage.getUndoneTasks().filter({ hasText: taskTitle });
    await expect(undone.first()).toBeVisible({ timeout: 10000 });

    await taskPage.openTaskDetail(undone.first());
    await openRecurDialog(page);
    await saveRecurDialog(page);
    await page.keyboard.press('Escape');

    await tagPage.assignTagToTask(undone.first(), tagName);
    const snack = page.locator('snack-custom');
    await expect(snack).toContainText(`Only this occurrence changed: +${tagName}`);
    await snack.getByRole('button', { name: 'Use from now on' }).click();

    await taskPage.markTaskAsDone(undone.first());
    await expect(undone).toHaveCount(0, { timeout: 10000 });
    await flushPendingWrites(page);

    await page.clock.setSystemTime(new Date('2026-06-16T10:00:00'));
    await page.reload();
    await workViewPage.waitForTaskList();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));

    await expect(undone.first()).toBeVisible({ timeout: 60000 });
    await expect(tagPage.getTagOnTask(undone.first(), tagName)).toBeVisible();
  });

  // #12089: the time and reminder of the next occurrence come from the series.
  // A 12-hour locale, so the offer must show the time as the app does.
  test.describe('in a 12-hour locale', () => {
    test.use({ locale: 'en-US' });

    test('next occurrence keeps a time applied to the series from the snack', async ({
      page,
      workViewPage,
      taskPage,
      testPrefix,
    }) => {
      const taskTitle = `${testPrefix}-RepeatTime`;

      await page.goto('about:blank');
      await page.clock.setSystemTime(new Date('2026-06-15T10:00:00'));
      await page.goto('/');
      await workViewPage.waitForTaskList();

      await workViewPage.addTask(taskTitle);
      const undone = taskPage.getUndoneTasks().filter({ hasText: taskTitle });
      await expect(undone.first()).toBeVisible({ timeout: 10000 });

      await taskPage.openTaskDetail(undone.first());
      await openRecurDialog(page);
      await saveRecurDialog(page);
      await page.keyboard.press('Escape');

      await scheduleTaskViaDetailPanel(
        page,
        undone.first(),
        new Date('2026-06-15T14:00:00'),
      );
      const snack = page.locator('snack-custom');
      await expect(snack).toContainText(
        'Only this occurrence is set to 2:00 PM with a reminder when it starts',
      );
      await snack.getByRole('button', { name: 'Use from now on' }).click();

      await taskPage.markTaskAsDone(undone.first());
      await expect(undone).toHaveCount(0, { timeout: 10000 });
      await flushPendingWrites(page);

      await page.clock.setSystemTime(new Date('2026-06-16T10:00:00'));
      await page.reload();
      await workViewPage.waitForTaskList();
      await page.evaluate(() => window.dispatchEvent(new Event('focus')));

      await expect(undone.first()).toBeVisible({ timeout: 60000 });
      // the time badge sits on the reminder button, shown only with a reminder
      const reminderBtn = undone.first().locator('.schedule-btn');
      await expect(reminderBtn).toContainText('2:00 PM');
      await expect(reminderBtn.locator('mat-icon')).toHaveText('alarm');
    });
  });
});
