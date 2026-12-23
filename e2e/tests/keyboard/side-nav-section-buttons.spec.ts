import { expect, test } from '../../fixtures/test.fixture';

/**
 * With a mouse, a side menu section shows only its + at rest. The keyboard has
 * to reach every button of the section all the same.
 */
test('the buttons of a side menu section come with keyboard focus', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  const header = page
    .locator('magic-side-nav nav-list-tree .g-multi-btn-wrapper')
    .filter({ hasText: 'Projects' });
  const createFolder = header.getByRole('button', { name: 'Create project folder' });
  const createProject = header.getByRole('button', {
    name: 'Create project',
    exact: true,
  });
  await expect(createFolder).toHaveCSS('opacity', '0');
  await expect(createProject).toHaveCSS('opacity', '1');

  await createProject.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(createFolder).toBeFocused();
  await expect(createFolder).toHaveCSS('opacity', '1');
  await page.keyboard.press('Tab');
  await expect(createProject).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('dialog-create-project')).toBeVisible();
});
