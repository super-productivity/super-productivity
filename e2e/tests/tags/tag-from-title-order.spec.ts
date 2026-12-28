import { expect, test } from '../../fixtures/test.fixture';
import { rowOf } from '../../utils/nested-subtask-sync';

// Tagging through the title of an existing task left the task out of the tag's
// own order, so the move shortcuts did nothing on the tag's page.
test('moves tasks that were tagged through their title on the tag page', async ({
  page,
  workViewPage,
  taskPage,
  testPrefix,
}) => {
  const client = { page, workView: workViewPage };
  const titles = ['A', 'B', 'C'].map((n) => `${n}-${testPrefix}`);
  await workViewPage.waitForTaskList();
  for (const title of titles) {
    await workViewPage.addTask(title);
  }
  for (const title of titles) {
    await rowOf(client, title).locator('task-title').click();
    const input = page.locator('task-title textarea');
    await input.fill(`${title} #ordertag`);
    await input.press('Enter');
    if (title === titles[0]) {
      // the tag is new: confirm its creation once
      await page.locator('mat-dialog-container button').last().click();
    }
    await expect(
      rowOf(client, title).locator('tag', { hasText: 'ordertag' }),
    ).toBeVisible();
  }

  await page.locator('magic-side-nav').getByText('ordertag', { exact: true }).click();
  // Today lists the same three tasks, so wait for the tag page itself
  await expect(page).toHaveURL(/#\/tag\/(?!TODAY)/);
  await expect(page.locator('page-title')).toContainText('ordertag');
  await expect(taskPage.getAllTasks()).toHaveCount(3);
  // Not the first one: creating the tag had put that task into the order.
  const moved = titles[1];
  await expect(async () => {
    await rowOf(client, moved).focus();
    await page.keyboard.press('Control+Alt+ArrowUp');
    await expect(taskPage.getAllTasks().first()).toContainText(moved, {
      timeout: 1000,
    });
  }).toPass({ timeout: 10000 });
});
