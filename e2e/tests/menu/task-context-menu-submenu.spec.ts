import type { Locator } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';

/**
 * MatMenu opens a submenu level with its trigger, offset by the parent's first
 * menu item's distance from the top, and counts only items that are direct
 * children of the menu. Content above that item (the task menu's date,
 * priority and tag rows; the bulk menu's title) used to push every submenu up
 * by its height.
 */

/** A submenu that fits opens level with its trigger's top; one flipped above
 * it, level with its trigger's bottom. */
const expectSubmenuLevelWith = async (
  trigger: Locator,
  submenu: Locator,
): Promise<void> => {
  // Polled: the boxes are read while the submenu may still be animating in.
  await expect
    .poll(async () => {
      const t = (await trigger.boundingBox())!;
      const s = (await submenu.boundingBox())!;
      return Math.min(Math.abs(s.y - t.y), Math.abs(s.y + s.height - (t.y + t.height)));
    })
    .toBeLessThan(2);
};

test.describe('Task menu submenus', () => {
  // Room for the Estimate submenu below its trigger: one that doesn't fit is
  // pushed up into view, which isn't what's under test.
  test.use({ viewport: { width: 1280, height: 1000 } });

  test('a context menu submenu opens level with its trigger', async ({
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

    await expectSubmenuLevelWith(trigger, menus.nth(1));
  });

  test('a bulk menu submenu opens level with its trigger', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const titles = [`${testPrefix}-Bulk A`, `${testPrefix}-Bulk B`];
    for (const title of titles) {
      await workViewPage.addTask(title);
    }
    for (const title of titles) {
      await taskPage.getTaskByText(title).click({ modifiers: ['Control'] });
    }
    await page
      .locator('task-multi-select-bar .bar')
      .getByRole('button', { name: 'Actions' })
      .click();

    const menus = page.locator('.mat-mdc-menu-panel');
    const trigger = menus.first().getByRole('menuitem', { name: /Priority/ });
    await trigger.hover();
    await expect(menus).toHaveCount(2);

    await expectSubmenuLevelWith(trigger, menus.nth(1));
  });
});
