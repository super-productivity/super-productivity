import { expect, test } from '../../fixtures/test.fixture';
import { Page } from '@playwright/test';
import {
  assertNoRuntimeBrowserErrors,
  attachPageErrorCollector,
  installDevErrorDialogHandler,
} from '../../utils/runtime-errors';

/** A new install, which starts with Focus mode, Views and more switched off. */
const openNewInstall = async (page: Page): Promise<void> => {
  await page.goto('/');
  await expect(page.locator('onboarding-hint')).toContainText(
    'Click + to add your first task',
  );
};

const mainFocusButton = 'main-header focus-button';

test.describe('Features a new install starts without', () => {
  test('the Focus mode key says it is switched off and switches it on', async ({
    isolatedContext,
  }) => {
    const page = await isolatedContext.newPage();
    const runtimeErrors = attachPageErrorCollector(page, 'dead focus key');
    installDevErrorDialogHandler(page, 'dead focus key');
    await openNewInstall(page);
    await expect(page.locator(mainFocusButton)).toHaveCount(0);

    await page.keyboard.press('f');

    const snack = page.locator('snack-custom');
    await expect(snack).toContainText('Focus mode is switched off.');
    await expect(page.locator('focus-mode-overlay')).toHaveCount(0);
    await snack.getByRole('button', { name: 'Switch on' }).click();

    await expect(page.locator('focus-mode-overlay')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator(mainFocusButton)).toBeVisible();
    assertNoRuntimeBrowserErrors(runtimeErrors, 'dead focus key');
    await page.close();
  });

  test('the settings search finds them by what they do', async ({ isolatedContext }) => {
    const page = await isolatedContext.newPage();
    const runtimeErrors = attachPageErrorCollector(page, 'settings search');
    installDevErrorDialogHandler(page, 'settings search');
    await openNewInstall(page);
    await page.goto('/#/config');

    const search = page.locator('.settings-search input');
    await search.fill('kanban');
    await expect(page.locator('mat-option')).toHaveText([/App Features.*› Views/]);

    // The settings of a switched-off feature come with its switch.
    await search.fill('pomodoro');
    await page
      .locator('mat-option')
      .filter({ hasText: /^\s*Focus Mode\s*Productivity/ })
      .click();
    const focusSection = page.locator('.section-focusMode');
    await expect(focusSection.locator('config-section .collapsible-panel')).toBeVisible();
    const focusSwitch = focusSection.getByRole('switch', {
      name: 'Focus mode',
      exact: true,
    });
    await expect(focusSwitch).toBeInViewport();
    await expect(focusSwitch).not.toBeChecked();
    await focusSwitch.click();

    await expect(focusSwitch).toBeChecked();
    await expect(page.locator(mainFocusButton)).toBeVisible();
    await expect(page.locator('snack-custom')).toHaveCount(0);
    assertNoRuntimeBrowserErrors(runtimeErrors, 'settings search');
    await page.close();
  });
});
