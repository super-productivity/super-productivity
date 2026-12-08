import { expect, test } from '../../fixtures/test.fixture';

test('searches from a project menu and switches scope without losing the query', async ({
  page,
  workViewPage,
  taskPage,
  projectPage,
}) => {
  await workViewPage.waitForTaskList();
  await workViewPage.addTask('Needle Inbox');
  await projectPage.createProject('Search Scope');
  await projectPage.navigateToProjectByName('Search Scope');
  await workViewPage.addTask('Needle Project');
  await workViewPage.addTask('Needle Completed');
  await taskPage.markTaskAsDone(taskPage.getTaskByText('Needle Completed'));
  await projectPage.openProjectContextMenu('Search Scope');
  await page.getByRole('menuitem', { name: 'Search in project' }).click();
  await expect(page).toHaveURL(/search\?projectId=/);

  const query = page.locator('search-page .search-field input');
  const scope = page.getByRole('combobox', { name: 'Project', exact: true });
  const results = page.locator('search-page .task-title');
  await expect(query).toBeFocused();
  await query.fill('Needle');
  await expect(results).toHaveText([/Needle Project/]);
  await page
    .getByRole('checkbox', { name: 'Include completed and archived tasks' })
    .check();
  await expect(results).toHaveCount(2);
  await expect(results.filter({ hasText: 'Needle Inbox' })).toHaveCount(0);

  await scope.focus();
  await scope.press('Enter');
  await page.keyboard.press('Home');
  await page.keyboard.press('Enter');
  await expect(query).toHaveValue('Needle');
  await expect(results).toHaveCount(3);
  await page.goBack();
  await expect(scope).toContainText('Search Scope');
  await expect(results).toHaveCount(2);
  await expect(query).toHaveValue('Needle');

  await page.setViewportSize({ width: 390, height: 844 });
  await scope.click();
  await page.getByRole('option', { name: 'Inbox', exact: true }).click();
  await expect(results).toHaveText([/Needle Inbox/]);
  await page.reload();
  await expect(scope).toContainText('Inbox');
  await expect(query).toBeFocused();
  await query.fill('Needle');
  await expect(results).toHaveText([/Needle Inbox/]);
  await results.first().click();
  await expect(taskPage.getTaskByText('Needle Inbox')).toBeVisible();
});

test('finds archived tasks within a project and keeps an unavailable scope empty', async ({
  page,
  workViewPage,
  taskPage,
  projectPage,
}) => {
  await workViewPage.waitForTaskList();
  await workViewPage.addTask('Scoped result in Inbox');
  await projectPage.createProject('Archive Scope');
  await projectPage.navigateToProjectByName('Archive Scope');
  await workViewPage.addTask('Scoped result in archive');
  await taskPage.markTaskAsDone(taskPage.getTaskByText('Scoped result in archive'));
  await page.locator('.e2e-move-done-to-archive').click();
  await expect(taskPage.getTaskByText('Scoped result in archive')).toHaveCount(0);
  await projectPage.openProjectContextMenu('Archive Scope');
  await page.getByRole('menuitem', { name: 'Search in project' }).click();

  const query = page.locator('search-page .search-field input');
  const results = page.locator('search-page .task-title');
  const hiddenCompleted = page.locator('search-page .e2e-completed-hidden');
  await expect(query).toBeFocused();
  await query.fill('Scoped result');
  await expect(results).toHaveCount(0);
  await expect(hiddenCompleted).toBeVisible();
  await page
    .getByRole('checkbox', { name: 'Include completed and archived tasks' })
    .check();
  await expect(results).toHaveText([/Scoped result in archive/]);
  await page.locator('search-page .view-details-btn').click();
  await expect(page.locator('dialog-view-archived-task')).toContainText(
    'Scoped result in archive',
  );
  await page.keyboard.press('Escape');

  await page.goto('/#/search?projectId=missing-project');
  await query.fill('Scoped result');
  await page
    .getByRole('checkbox', { name: 'Include completed and archived tasks' })
    .uncheck();
  const scope = page.getByRole('combobox', { name: 'Project', exact: true });
  await expect(scope).toContainText('Unavailable project');
  await expect(results).toHaveCount(0);
  await expect(hiddenCompleted).toHaveCount(0);
  await scope.click();
  await page.getByRole('option', { name: 'All projects', exact: true }).click();
  await expect(results).toHaveText([/Scoped result in Inbox/]);
});
