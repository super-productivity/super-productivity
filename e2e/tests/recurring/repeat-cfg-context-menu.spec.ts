import { expect, test } from '../../fixtures/test.fixture';
import { openRecurDialog, saveRecurDialog } from '../../utils/recurring-task-helpers';

test('pauses, resumes and deletes a series from its context menu', async ({
  page,
  workViewPage,
  taskPage,
  testPrefix,
}) => {
  const title = `${testPrefix}-ctx-menu`;
  await workViewPage.waitForTaskList();
  await workViewPage.addTask(title);
  await taskPage.openTaskDetail(taskPage.getTaskByText(title).first());
  await openRecurDialog(page);
  await saveRecurDialog(page);
  await page.keyboard.press('Escape');

  // In-app navigation: a hash page.goto can be rewritten back to Today mid-bootstrap.
  await page.locator('magic-side-nav').getByText('Inbox', { exact: true }).click();
  await page.getByRole('button', { name: 'All recurring tasks', exact: true }).click();

  const row = page
    .locator('scheduled-list-page .repeat-task-cfg')
    .filter({ hasText: title });
  const stateIcon = row.locator('.repeat-text-and-icon mat-icon');
  const menu = page.locator('.mat-mdc-menu-panel');
  await expect(stateIcon).toHaveText('repeat');

  await row.locator('.repeat-text').click({ button: 'right' });
  await expect(menu.getByRole('menuitem')).toContainText(['Edit', 'Pause', 'Delete']);
  await menu.getByRole('menuitem', { name: 'Pause' }).click();
  await expect(stateIcon).toHaveText('pause');

  await row.locator('.repeat-text').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Resume' }).click();
  await expect(stateIcon).toHaveText('repeat');

  await row.locator('.repeat-text').click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Delete' }).click();
  await page
    .locator('mat-dialog-container')
    .getByRole('button', { name: 'Remove completely' })
    .click();
  await expect(row).toHaveCount(0);
});
