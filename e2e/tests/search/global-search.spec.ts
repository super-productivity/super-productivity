import { expect, test } from '../../fixtures/test.fixture';

const openGlobalSearch = async (page: import('@playwright/test').Page): Promise<void> => {
  await page.keyboard.press('Shift+F');
  await expect(page).toHaveURL(/\/#\/search$/);
  await expect(page.locator('search-page')).toBeVisible();
  // Filling before init binds `[formControl]` gets wiped by its initial writeValue('');
  // the page focuses the input only after init.
  await expect(page.locator('search-page .search-field input')).toBeFocused();
};

test.describe('Global Search', () => {
  test('opens from the configured keyboard shortcut and focuses the search field', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();

    await openGlobalSearch(page);

    await expect(page.locator('search-page .search-field input')).toBeFocused();
  });

  test('completes consecutive results without leaving search or losing the query', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const first = `${testPrefix}-first`;
    const second = `${testPrefix}-second`;
    await workViewPage.addTask(first);
    await workViewPage.addTask(second);

    await openGlobalSearch(page);
    const search = page.locator('search-page');
    const query = search.getByRole('textbox');
    const rows = search.locator('mat-list-item');
    await query.fill(testPrefix);
    const firstRow = rows.filter({ hasText: first });
    const secondRow = rows.filter({ hasText: second });
    const menu = page.getByRole('menu');
    const markCompleted = menu.getByRole('menuitem', { name: 'Mark as completed' });

    await firstRow.click({ button: 'right' });
    await markCompleted.click();
    await expect(menu).toBeHidden();
    await expect(firstRow).toHaveCount(0);
    await expect(query).toHaveValue(testPrefix);
    await expect(page).toHaveURL(/\/#\/search$/);

    await search
      .getByRole('checkbox', { name: 'Include completed and archived tasks' })
      .check();
    await expect(firstRow.locator('.task-done')).toBeVisible();
    await secondRow.press('q');
    await markCompleted.press('Enter');
    await expect(menu).toBeHidden();
    await expect(secondRow.locator('.task-done')).toBeVisible();
    await expect(secondRow).toBeFocused();

    await firstRow.press('ContextMenu');
    await expect(
      menu.getByRole('menuitem', { name: 'Mark as not completed' }),
    ).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(query).toHaveValue(testPrefix);
    await expect(page).toHaveURL(/\/#\/search$/);
  });

  test('finds an existing task and navigates to it with Enter', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const taskName = `${testPrefix}-UniqueSearchResult`;
    await workViewPage.addTask(taskName);

    await openGlobalSearch(page);
    await page.locator('search-page .search-field input').fill(taskName);

    const result = page
      .locator('search-page mat-list-item')
      .filter({ hasText: taskName });
    await expect(result).toHaveCount(1);
    await result.press('Enter');

    await expect(page).toHaveURL(/\/#\/tag\/TODAY\/tasks/);
    await expect(taskPage.getTaskByText(taskName)).toBeVisible();
  });

  test.describe('on a touch screen', () => {
    test.use({
      contextOptions: {
        hasTouch: true,
        isMobile: true,
        viewport: { width: 390, height: 844 },
      },
    });

    test('opens the task menu with a long press and completes the result', async ({
      page,
      workViewPage,
      testPrefix,
    }) => {
      await workViewPage.waitForTaskList();
      const title = `${testPrefix}-touch-result`;
      await page
        .locator('mobile-bottom-nav')
        .getByRole('button', { name: 'Add new task', exact: true })
        .tap();
      await workViewPage.addTask(title);
      await openGlobalSearch(page);

      const search = page.locator('search-page');
      const query = search.getByRole('textbox');
      await query.fill(title);
      const row = search.locator('mat-list-item').filter({ hasText: title });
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
      await expect(row).toHaveCount(0);
      await expect(query).toHaveValue(title);
      await expect(page).toHaveURL(/\/#\/search$/);
    });
  });
});
