import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { flushPendingWrites } from '../../utils/waits';

const editTitle = async (page: Page, title: string): Promise<void> => {
  await page.locator('task task-title .display-value').click();
  const input = page.locator('task task-title textarea');
  await input.fill(title);
  await input.press('Enter');
  await expect(page.locator('task task-title .display-value')).toHaveText(title);
  await flushPendingWrites(page);
};

// #12126: editing the title of a task that starts with a numeric #word (as tasks
// imported from an issue provider do) removed all its tags.
test.describe('Short syntax: numeric #word in an edited title (#12126)', () => {
  test('keeps the tags of a task whose title starts with a numeric #', async ({
    page,
    workViewPage,
    taskPage,
    tagPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();

    const tagName = `${testPrefix}-example`;
    await tagPage.createTag(tagName);

    // addTask() prefixes the title, so the numeric #word is put first by an edit.
    await workViewPage.addTask('Example task');
    await editTitle(page, '#5401 Example task');

    const task = taskPage.getTaskByText('#5401 Example task');
    await tagPage.assignTagToTask(task, tagName);
    await expect(tagPage.getTagOnTask(task, tagName)).toBeVisible();

    await editTitle(page, '#5401 Example task edited');

    await expect(tagPage.getTagOnTask(task, tagName)).toBeVisible();
  });
});
