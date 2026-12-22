import { expect, test } from '../../fixtures/test.fixture';
import { startComposing, pressSafariImeEnter } from '../../utils/ime';

test('confirming an IME candidate with Enter keeps the subtask draft open', async ({
  page,
  workViewPage,
  taskPage,
}) => {
  await workViewPage.waitForTaskList();
  await workViewPage.addTask('Parent task');
  const parent = taskPage.getTaskByText('Parent task');
  await parent.focus();
  await page.keyboard.press('a');
  const input = parent.locator('.e2e-add-subtask-input');
  await expect(input).toBeFocused();

  const ime = await startComposing(page, '日本');
  await ime.pressEnter();
  await expect(input).toHaveValue('日本');
  await ime.commit();
  await pressSafariImeEnter(input);
  await expect(input).toHaveValue('日本');
  await expect(parent.locator('.sub-tasks task')).toHaveCount(0);

  await page.keyboard.insertText('の予定');
  await input.press('Enter');
  await expect(parent.locator('.sub-tasks task')).toHaveCount(1);
  await expect(parent.locator('.sub-tasks task task-title')).toContainText('日本の予定');
});
