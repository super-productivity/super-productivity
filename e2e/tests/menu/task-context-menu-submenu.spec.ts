import { expect, test } from '../../fixtures/test.fixture';

/**
 * MatMenu opens a submenu level with its trigger, offset by the parent's first
 * menu item's distance from the top. The task menu's date, priority and tag
 * rows come first; when its first item was nested inside their wrapper,
 * MatMenu took the first item below the rows instead, and every submenu
 * opened that much higher than its trigger.
 */
test.describe('Task context menu submenus', () => {
  // Room for the Estimate submenu below its trigger: one that doesn't fit is
  // pushed up into view, which isn't what's under test.
  test.use({ viewport: { width: 1280, height: 1000 } });

  test('a submenu opens level with its trigger', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-Submenu`;
    await workViewPage.addTask(title);
    await taskPage.getTaskByText(title).click({ button: 'right' });

    const menus = page.locator('.mat-mdc-menu-panel');
    const trigger = menus.first().getByRole('menuitem', { name: /Estimate/ });
    await trigger.hover();
    await expect(menus).toHaveCount(2);

    // Polled: the boxes are read while the submenu may still be animating in.
    await expect
      .poll(async () => {
        const triggerBox = (await trigger.boundingBox())!;
        const submenuBox = (await menus.nth(1).boundingBox())!;
        return Math.abs(submenuBox.y - triggerBox.y);
      })
      .toBeLessThan(2);
  });
});
