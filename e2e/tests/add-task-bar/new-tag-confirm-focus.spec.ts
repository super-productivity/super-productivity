import { expect, test } from '../../fixtures/test.fixture';
import { ensureGlobalAddTaskBarOpen } from '../../utils/element-helpers';

test('confirms new short-syntax tags with Enter (#9869)', async ({
  page,
  workViewPage,
  taskPage,
  tagPage,
  testPrefix,
}) => {
  await workViewPage.waitForTaskList();
  const title = `${testPrefix} Buy milk`;
  const tagName = `${testPrefix}-shopping`;
  const input = await ensureGlobalAddTaskBarOpen(page);
  await input.fill(`${title} #${tagName}`);
  await input.press('Enter');

  const dialog = page.locator('dialog-confirm');
  const confirmButton = dialog.locator('[e2e="confirmBtn"]');
  const cancelButton = dialog.getByRole('button', { name: 'Cancel', exact: true });
  await expect(confirmButton).toBeFocused();

  await page.keyboard.press('ArrowLeft');
  await expect(cancelButton).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(confirmButton).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(dialog).toBeHidden();
  const task = taskPage.getTaskByText(title);
  await expect(task).toBeVisible();
  await expect(tagPage.getTagOnTask(task, tagName)).toBeVisible();
});
