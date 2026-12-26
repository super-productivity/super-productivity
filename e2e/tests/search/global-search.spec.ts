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

  test('completes consecutive results without closing search or changing the query', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const query = `${testPrefix}-Finish`;
    const first = `${query} first`;
    const second = `${query} second`;
    await workViewPage.addTask(first);
    await workViewPage.addTask(second);

    const input = await searchFor(page, query);
    const menu = page.getByRole('menu');
    const markCompleted = menu.getByRole('menuitem', { name: 'Mark as completed' });

    await searchResult(page, first).click({ button: 'right' });
    await markCompleted.click();
    await expect(menu).toBeHidden();
    await expect(searchResult(page, first)).toHaveCount(0);
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(query);

    await input.press('Shift+F10');
    await markCompleted.press('Enter');
    await expect(menu).toBeHidden();
    await expect(input).toBeFocused();
    await expect(input).toHaveValue(query);
    await expect(page.locator(SEARCH.DONE_TOGGLE)).toHaveAttribute(
      'aria-expanded',
      'true',
    );
    await expect(page.locator(`${SEARCH.RESULT}.is-done`)).toHaveCount(2);
    await expect(page).toHaveURL(/\/#\/tag\/TODAY\/tasks/);

    await input.press('ContextMenu');
    await expect(
      menu.getByRole('menuitem', { name: 'Mark as not completed' }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(input).toBeFocused();
    await input.press('q');
    await expect(input).toHaveValue(query + 'q');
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

  test.describe('on a touch screen', () => {
    test.use({
      contextOptions: {
        hasTouch: true,
        isMobile: true,
        viewport: { width: 390, height: 844 },
      },
    });

    test('completes a result through the long-press menu', async ({
      page,
      workViewPage,
      testPrefix,
    }) => {
      await workViewPage.waitForTaskList();
      const title = `${testPrefix}-Touch search result`;
      await page
        .locator('mobile-bottom-nav')
        .getByRole('button', { name: 'Add new task', exact: true })
        .tap();
      await workViewPage.addTask(title);
      const input = await searchFor(page, title);

      const row = searchResult(page, title);
      await expect(row).toBeVisible();
      const bounds = (await row.boundingBox())!;
      const touch = await page.context().newCDPSession(page);
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [
          {
            x: bounds.x + Math.floor(bounds.width / 2),
            y: bounds.y + Math.floor(bounds.height / 2),
          },
        ],
      });
      const markCompleted = page.getByRole('menuitem', { name: 'Mark as completed' });
      await expect(markCompleted).toBeVisible();
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });

      await markCompleted.tap();
      await expect(row).toHaveClass(/is-done/);
      await expect(input).toHaveValue(title);
      await expect(page).toHaveURL(/\/#\/tag\/TODAY\/tasks/);
    });
  });
});
