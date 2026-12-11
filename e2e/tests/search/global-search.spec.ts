import { expect, test } from '../../fixtures/test.fixture';
import { openSearch, SEARCH, searchFor, searchResult } from '../../utils/search-helpers';

test.describe('Global Search', () => {
  test('opens over the current view from the shortcut and focuses the field', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();

    await openSearch(page);

    // The view behind stays where it was.
    await expect(page).toHaveURL(/\/#\/tag\/TODAY\/tasks/);
    await expect(page.locator(SEARCH.HINT)).toContainText('including done work');
  });

  test('finds an existing task and navigates to it', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const taskName = `${testPrefix}-UniqueSearchResult`;
    await workViewPage.addTask(taskName);

    await searchFor(page, taskName);
    const result = searchResult(page, taskName);
    await expect(result).toHaveCount(1);
    await result.click();

    await expect(page.locator(SEARCH.PANEL)).toHaveCount(0);
    await expect(page).toHaveURL(/\/#\/tag\/TODAY\/tasks/);
    await expect(taskPage.getTaskByText(taskName)).toBeVisible();
  });

  test('goes to a task with the arrow keys and Enter', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const first = `${testPrefix}-Keyboard alpha`;
    const second = `${testPrefix}-Keyboard beta`;
    await workViewPage.addTask(first);
    await workViewPage.addTask(second);

    const input = await searchFor(page, `${testPrefix}-Keyboard`);
    await expect(page.locator(SEARCH.RESULT)).toHaveCount(2);
    const active = page.locator(`${SEARCH.RESULT}.is-active`);
    await expect(active).toHaveCount(1);
    const firstActive = (await active.textContent()) ?? '';
    await input.press('ArrowDown');
    await expect(active).not.toHaveText(firstActive);
    const target = firstActive.includes(first) ? second : first;
    await input.press('Enter');

    await expect(page.locator(SEARCH.PANEL)).toHaveCount(0);
    await expect(taskPage.getTaskByText(target)).toBeFocused();
  });

  test('closes with Escape and gives focus back', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const taskName = `${testPrefix}-KeepFocus`;
    await workViewPage.addTask(taskName);
    const task = taskPage.getTaskByText(taskName);
    await task.focus();
    await expect(task).toBeFocused();

    await openSearch(page);
    await page.keyboard.press('Escape');

    await expect(page.locator(SEARCH.PANEL)).toHaveCount(0);
    await expect(task).toBeFocused();
  });
});
