import { expect, test } from '../../fixtures/test.fixture';
import { ensureGlobalAddTaskBarOpen } from '../../utils/element-helpers';

const TAG_CHIP = 'add-task-bar.global .tags-display .tag-item .tag-title';

// #12207: deleting a whole #tag word from the add-task bar at once (select it,
// then delete) left its tag on the chip and on the new task. Deleting it one
// character at a time cleared it, through the "#sho" parse in between.
test.describe('Add task bar: #tag deleted at once (#12207)', () => {
  test('creates the task without the tag whose #word was deleted', async ({
    page,
    workViewPage,
    taskPage,
    tagPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();

    const tagName = `${testPrefix}-shop`;
    await tagPage.createTag(tagName);

    const title = `${testPrefix} Buy milk`;
    const input = await ensureGlobalAddTaskBarOpen(page);
    await input.click();
    await input.fill(`${title} #${tagName}`);
    await expect(page.locator(TAG_CHIP).filter({ hasText: tagName })).toBeVisible();

    // fill() replaces the whole value in one input event, as deleting a
    // selection does
    await input.fill(title);
    await expect(page.locator(TAG_CHIP)).toHaveCount(0);

    await input.press('Enter');

    const task = taskPage.getTaskByText(title);
    await expect(task).toBeVisible();
    await expect(tagPage.getTagOnTask(task, tagName)).toHaveCount(0);
  });
});
