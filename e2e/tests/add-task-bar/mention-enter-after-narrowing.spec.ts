import { expect, test } from '../../fixtures/test.fixture';
import { ensureGlobalAddTaskBarOpen } from '../../utils/element-helpers';

test.describe('Add task bar: #tag suggestions after ArrowDown and more typing', () => {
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

  test('the first tag is highlighted in view after the list changes', async ({
    page,
    workViewPage,
    tagPage,
  }) => {
    await workViewPage.waitForTaskList();
    // more matches than the list shows without scrolling, before and after `o`
    const workTags = Array.from({ length: 12 }, (_, i) => `work${10 + i}`);
    for (const name of ['wash', ...workTags]) {
      await tagPage.createTag(name);
    }

    const input = await ensureGlobalAddTaskBarOpen(page);
    await input.click();
    await input.pressSequentially('Buy milk #w');

    const items = page.locator('mention-list li');
    await expect(items).toHaveCount(workTags.length + 1);
    for (let i = 0; i < workTags.length; i++) {
      await input.press('ArrowDown');
    }
    await expect(items.last()).toHaveClass(/active/);
    await expect(items.first()).not.toBeInViewport();

    await input.pressSequentially('o');
    await expect(items).toHaveCount(workTags.length);

    await expect(items.first()).toHaveClass(/active/);
    await expect(items.first()).toBeInViewport();
    await input.press('Enter');
    await expect(input).toHaveValue('Buy milk #work10 ');
  });
});
