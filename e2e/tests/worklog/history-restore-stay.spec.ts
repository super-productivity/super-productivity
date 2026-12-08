import { expect, test } from '../../fixtures/test.fixture';
import { waitForStatePersistence } from '../../utils/waits';

test('restores consecutive archived tasks without leaving History', async ({
  page,
  workViewPage,
  taskPage,
  testPrefix,
}) => {
  await workViewPage.waitForTaskList();
  const titles = [`${testPrefix}-First`, `${testPrefix}-Second`];
  for (const title of titles) {
    await workViewPage.addTask(`${title} 10m/1h`);
    await taskPage.markTaskAsDone(taskPage.getTaskByText(title));
  }
  await page.locator('.e2e-finish-day').click();
  await page.waitForURL(/daily-summary/);
  await Promise.all([
    page.waitForURL(/#\/tag\/TODAY\/tasks/),
    page
      .locator('daily-summary button[mat-flat-button][color="primary"]:last-of-type')
      .click(),
  ]);
  await workViewPage.waitForTaskList();
  await page.goto('/#/tag/TODAY/history');

  const monthToggle = page.locator('history .month-toggle').first();
  const dayToggle = page.locator('history .day-toggle').first();
  await dayToggle.click();
  const rows = page.locator('history tr[worklogTaskRow]');
  await expect(rows).toHaveCount(2);
  const total = page.locator('history .total-time strong');
  await expect(total).toHaveText('20m');
  const firstRestore = rows
    .filter({ hasText: titles[0] })
    .getByRole('button', { name: 'Restore task from archive', exact: true });

  // 取消确认后，仍可从原来的历史行重试。
  await firstRestore.click();
  await page.locator('dialog-confirm').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('dialog-confirm')).toHaveCount(0);
  await expect(firstRestore).toBeFocused();
  await expect(page).toHaveURL(/#\/tag\/TODAY\/history$/);

  for (const title of titles) {
    const row = rows.filter({ hasText: title });
    const restore = row.getByRole('button', {
      name: 'Restore task from archive',
      exact: true,
    });
    await restore.focus();
    const position = await row.boundingBox();
    await page.keyboard.press('Enter');
    await page.locator('dialog-confirm [e2e="confirmBtn"]').click();
    await expect(page.locator('dialog-confirm')).toHaveCount(0);
    await expect(restore).toHaveCount(0);
    await expect(page).toHaveURL(/#\/tag\/TODAY\/history$/);
    await expect(monthToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(dayToggle).toHaveAttribute('aria-expanded', 'true');
    await expect(rows).toHaveCount(2);
    await expect(total).toHaveText('20m');
    await expect(row.locator('td.worked .value-wrapper')).toHaveText('0:10');
    expect((await row.boundingBox())!.y).toBeCloseTo(position!.y, 0);
    if (title === titles[0]) {
      await page.keyboard.press('Tab');
      await expect(rows.filter({ hasText: titles[1] })).toBeFocused();
    }
  }

  // 恢复的任务及工时经过重新加载仍存在。
  await waitForStatePersistence(page);
  await page.goto('/#/tag/TODAY/tasks');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await workViewPage.waitForTaskList();
  for (const title of titles) {
    const task = taskPage.getUndoneTasks().filter({ hasText: title });
    await expect(task).toBeVisible();
    await expect(task.locator('.time-val').first()).toHaveText('10m');
  }
});
