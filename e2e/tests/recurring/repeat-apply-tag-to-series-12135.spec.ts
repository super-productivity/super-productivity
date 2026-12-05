import { expect, test } from '../../fixtures/test.fixture';
import { openRecurDialog, saveRecurDialog } from '../../utils/recurring-task-helpers';
import { flushPendingWrites } from '../../utils/waits';

/**
 * #12135: a tag added to one occurrence of a repeating task was gone on the
 * next one, since new occurrences take their tags from the series. Adding a
 * tag now offers "Apply to all"; taking it must carry the tag to the next
 * occurrence.
 * Moving clock (setSystemTime), as in #6230: the create effect debounces.
 */
test.describe('Repeat Task - apply occurrence tag to series (#12135)', () => {
  test('next occurrence keeps a tag applied to all from the snack', async ({
    page,
    workViewPage,
    taskPage,
    tagPage,
    testPrefix,
  }) => {
    const taskTitle = `${testPrefix}-RepeatTag`;
    const tagName = `${testPrefix}-SeriesTag`;

    await page.clock.setSystemTime(new Date('2026-06-15T10:00:00'));
    await page.reload();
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
    await expect(snack).toContainText('Tags changed for this occurrence only');
    await snack.getByRole('button', { name: 'Apply to all' }).click();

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
});
