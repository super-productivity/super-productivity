import { expect, test } from '../../fixtures/test.fixture';
import {
  gotoHashRoute,
  openRecurDialog,
  saveRecurDialog,
} from '../../utils/recurring-task-helpers';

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
  const menu = page.locator('.mat-mdc-menu-panel');

  // The project's Recurring Tasks panel
  const preview = page.locator('repeat-cfg-preview').filter({ hasText: title });
  await preview.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Pause' }).click();
  await expect(preview.locator('.paused-icon')).toBeVisible();
  await preview.click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Resume' }).click();
  await expect(preview.locator('.paused-icon')).toHaveCount(0);

  await page.getByRole('button', { name: 'All recurring tasks', exact: true }).click();

  const row = page
    .locator('scheduled-list-page .repeat-task-cfg')
    .filter({ hasText: title });
  const stateIcon = row.locator('.repeat-text-and-icon mat-icon');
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

test('skips, separates and pauses days from planner previews', async ({
  page,
  workViewPage,
  taskPage,
  testPrefix,
}) => {
  const title = `${testPrefix}-planner-menu`;
  await workViewPage.waitForTaskList();
  await workViewPage.addTask(title);
  await taskPage.openTaskDetail(taskPage.getTaskByText(title).first());
  await openRecurDialog(page);
  await saveRecurDialog(page);
  await page.keyboard.press('Escape');

  const projections = page
    .locator('planner-repeat-projection')
    .filter({ hasText: title });
  const tasks = page.locator('planner-task').filter({ hasText: title });
  const menu = page.locator('.mat-mdc-menu-panel');
  await gotoHashRoute(page, '/#/planner', projections.first());
  const projectionCount = await projections.count();
  await expect(tasks).toHaveCount(1);

  await projections.first().click({ button: 'right' });
  await menu.getByRole('menuitem', { name: /^Skip for / }).click();
  await page
    .locator('mat-dialog-container')
    .getByRole('button', { name: 'Skip', exact: true })
    .click();
  await expect(projections).toHaveCount(projectionCount - 1);
  await expect(tasks).toHaveCount(1);

  await projections.first().click({ button: 'right' });
  await menu.getByRole('menuitem', { name: /^Separate task for / }).click();
  await expect(projections).toHaveCount(projectionCount - 2);
  await expect(tasks).toHaveCount(2);

  await projections.first().click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Pause' }).click();
  // A paused series projects no upcoming days.
  await expect(projections).toHaveCount(0);
});

test('skips a day from its schedule preview', async ({
  page,
  workViewPage,
  taskPage,
  testPrefix,
}) => {
  const title = `${testPrefix}-schedule-menu`;
  await workViewPage.waitForTaskList();
  await workViewPage.addTask(title);
  await taskPage.openTaskDetail(taskPage.getTaskByText(title).first());
  await openRecurDialog(page);
  await saveRecurDialog(page);
  await page.keyboard.press('Escape');

  // Previews carry the repeat icon; today's real task does not.
  const previews = page
    .locator('schedule-event')
    .filter({ hasText: title })
    .filter({ has: page.locator('.ico', { hasText: 'repeat' }) });
  await gotoHashRoute(page, '/#/schedule', previews.first());
  const previewCount = await previews.count();

  await previews.first().click({ button: 'right' });
  await page
    .locator('.mat-mdc-menu-panel')
    .getByRole('menuitem', { name: /^Skip for / })
    .click();
  await page
    .locator('mat-dialog-container')
    .getByRole('button', { name: 'Skip', exact: true })
    .click();
  await expect(previews).toHaveCount(previewCount - 1);
});
