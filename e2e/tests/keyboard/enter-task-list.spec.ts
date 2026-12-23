import { expect, test } from '../../fixtures/test.fixture';

/** Without a focused task, J and K did nothing; W was the only short way in. */
test('J and K enter the task list, and return to where it was left', async ({
  page,
  workViewPage,
  taskPage,
}) => {
  await workViewPage.waitForTaskList();
  await workViewPage.addTask('First entered');
  await workViewPage.addTask('Second entered');
  await page.reload();
  await workViewPage.waitForTaskList();

  const firstTask = taskPage.getAllTasks().first();
  const secondTask = taskPage.getAllTasks().nth(1);
  await expect(secondTask).toBeVisible();

  await page.keyboard.press('j');
  await expect(firstTask).toBeFocused();
  await page.keyboard.press('j');
  await expect(secondTask).toBeFocused();
  // From task to task, J focuses the row once more in a timeout, which undoes an
  // Escape that comes sooner than anyone can press it.
  await page.evaluate(() => new Promise((resolve) => setTimeout(resolve)));

  await page.keyboard.press('Escape');
  await expect(secondTask).not.toBeFocused();
  await page.keyboard.press('k');
  await expect(secondTask).toBeFocused();

  // A click on a page leaves the focus in the side nav.
  await page.locator('magic-side-nav').getByText('Inbox', { exact: true }).click();
  await expect(page).toHaveURL(/INBOX_PROJECT/);
  await expect(page.locator('magic-side-nav :focus')).toBeVisible();
  await expect(taskPage.getAllTasks()).toHaveCount(2);
  await page.keyboard.press('j');
  await expect(firstTask).toBeFocused();
});

/** The panel follows the focused row, so another row would replace its task. */
test('J goes to the task of the open detail panel', async ({
  page,
  workViewPage,
  taskPage,
}) => {
  await workViewPage.waitForTaskList();
  await workViewPage.addTask('Focused before');
  await workViewPage.addTask('Shown in the panel');
  const shownTask = taskPage.getTaskByText('Shown in the panel');
  await taskPage.getTaskByText('Focused before').focus();
  await taskPage.openTaskDetail(shownTask);
  const panel = page.locator('task-detail-panel');
  const focusedInPanel = panel.locator(':focus');
  await expect(focusedInPanel).toBeVisible();

  await page.keyboard.press('j');
  await expect(focusedInPanel).toBeVisible();

  await focusedInPanel.blur();
  await page.keyboard.press('j');
  await expect(shownTask).toBeFocused();
  await expect(panel).toContainText('Shown in the panel');
});
