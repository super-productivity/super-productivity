import { expect, test } from '../../fixtures/test.fixture';
import { ensureGlobalAddTaskBarOpen } from '../../utils/element-helpers';

// Moving down the #tag suggestions and then typing until only one tag matches
// left the highlight past the end of the shorter list, so Enter closed the list
// and inserted nothing.
test.describe('Add task bar: #tag suggestions narrowed after ArrowDown', () => {
  test('Enter inserts the tag that still matches', async ({
    page,
    workViewPage,
    tagPage,
  }) => {
    await workViewPage.waitForTaskList();
    await tagPage.createTag('errands');
    await tagPage.createTag('email');

    const input = await ensureGlobalAddTaskBarOpen(page);
    await input.click();
    await input.pressSequentially('Buy milk #e');

    const items = page.locator('mention-list li');
    await expect(items).toHaveText(['email', 'errands']);

    await input.press('ArrowDown');
    await expect(items.nth(1)).toHaveClass(/active/);

    await input.pressSequentially('r');
    await expect(items).toHaveText(['errands']);

    await input.press('Enter');

    await expect(input).toHaveValue('Buy milk #errands ');
  });
});
