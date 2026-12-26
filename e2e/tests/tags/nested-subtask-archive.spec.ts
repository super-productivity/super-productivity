import { expect, test } from '../../fixtures/test.fixture';
import { addFamily, indent, rowOf } from '../../utils/nested-subtask-sync';

test('archives the only completed tagged child while it is nested under an open task', async ({
  page,
  workViewPage,
  tagPage,
}) => {
  const client = { page, workView: workViewPage };
  await workViewPage.waitForTaskList();
  await tagPage.createTag('Red');
  await workViewPage.gotoInbox();
  await addFamily(client, 'Root', ['Middle #Red', 'Child #Red']);
  const child = rowOf(client, 'Child');
  const middle = rowOf(client, 'Middle');
  await expect(tagPage.getTagOnTask(child, 'Red')).toBeVisible();
  await indent(client, 'Child');

  await tagPage.tagsGroup.getByText('Red', { exact: true }).first().click();
  await expect(page.locator('page-title .page-title-text')).toHaveText('Red');
  await expect(rowOf(client, 'Root')).toHaveCount(0);
  await child.press('d');
  await expect(child).toHaveClass(/isDone/);
  const archive = page.locator('.e2e-move-done-to-archive');
  await expect(archive).toBeVisible();
  await expect(page.locator('task-list[listModelId="DONE"]')).toHaveCount(0);
  await archive.click();
  await expect(archive).toHaveCount(0);

  // Archiving a tagged subtask removes its tag and keeps it in its family.
  await workViewPage.gotoInbox();
  // Until the tag page has animated out, its Middle row is in the page too;
  // Root shows only in the Inbox, so it proves the Inbox rows are there.
  await expect(rowOf(client, 'Root')).toHaveCount(1);
  await expect(middle).toHaveCount(1);
  await expect(middle.locator('task-title', { hasText: 'Child' })).toBeVisible();
  await expect(child).toHaveClass(/isDone/);
  await expect(tagPage.getTagOnTask(child, 'Red')).toHaveCount(0);
  await expect(tagPage.getTagOnTask(middle, 'Red')).toBeVisible();
});
