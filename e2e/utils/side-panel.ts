import { expect, type Locator, type Page } from '@playwright/test';

/**
 * A right panel the desktop header can toggle. Plugins are named by their
 * button label, which is what their menu item shows.
 */
export type SidePanel = 'schedule' | 'issues' | 'notes' | { plugin: string };

const ITEM: Record<Exclude<SidePanel, { plugin: string }>, string> = {
  schedule: '.e2e-toggle-schedule-day-panel',
  issues: '.e2e-toggle-issue-provider-panel',
  notes: '.e2e-toggle-notes-btn',
};

/** The header button that lists the panels, or closes the open one. */
export const sidePanelTrigger = (page: Page): Locator =>
  page.locator('desktop-panel-buttons .e2e-side-panel-trigger');

const loneToggle = (page: Page, panel: SidePanel): Locator =>
  typeof panel === 'string'
    ? page.locator(`desktop-panel-buttons ${ITEM[panel]}`)
    : page.locator(
        'desktop-panel-buttons button.panel-btn:has(plugin-icon):not(.e2e-side-panel-trigger)',
      );

const menuItem = (page: Page, panel: SidePanel): Locator => {
  const menu = page.locator('.side-panel-menu');
  return typeof panel === 'string'
    ? menu.locator(ITEM[panel])
    : menu.getByRole('menuitemcheckbox', { name: panel.plugin });
};

/**
 * Does what clicking the panel's own header toggle used to: opens the panel,
 * or closes it when it is the one open. Desktop only -- below 600px the
 * toggles live in the bottom nav.
 *
 * With several panels enabled the header has one button for all of them: it
 * lists them while none is open and closes the open one otherwise, so opening
 * a panel while another is open takes a close first.
 */
export const toggleSidePanel = async (page: Page, panel: SidePanel): Promise<void> => {
  const trigger = sidePanelTrigger(page);
  const lone = loneToggle(page, panel);
  await trigger.or(lone).first().waitFor({ state: 'visible', timeout: 10_000 });

  if (await lone.isVisible()) {
    await lone.click();
    return;
  }

  const openId = await trigger.getAttribute('data-open-panel');
  if (openId) {
    await trigger.click();
    if (openId === (typeof panel === 'string' ? panel : 'plugin')) {
      return;
    }
    await expect(trigger).not.toHaveAttribute('data-open-panel');
  }

  await trigger.click();
  await menuItem(page, panel).click();
};
