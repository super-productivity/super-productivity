import { expect, test } from '../../fixtures/test.fixture';
import { ensureGlobalAddTaskBarOpen } from '../../utils/element-helpers';

/**
 * With touch, the floating add-task bar is at the bottom of the screen, where
 * messages show as well. "Created task …" is still there while the next title is
 * typed, so it has to keep clear of the bar, also when its choices open.
 */
const DEVICES = {
  // As much as the keyboard leaves of it
  phone: { width: 390, height: 540 },
  tablet: { width: 800, height: 700 },
};

test.describe('Messages while the add-task bar is at the bottom', () => {
  for (const [device, viewport] of Object.entries(DEVICES)) {
    test(`show above it on a ${device}`, async ({ page, workViewPage }) => {
      await workViewPage.waitForTaskList();
      // Headless Chromium has a fine pointer, for which the service that sets the
      // class bails out
      await page.evaluate(() => document.body.classList.add('isTouchPrimary'));

      const input = await ensureGlobalAddTaskBarOpen(page);
      await page.setViewportSize(viewport);
      await input.pressSequentially('Call Anna @tomorrow ');
      await input.press('Enter');
      const message = page.locator('mat-snack-bar-container', { hasText: 'Call Anna' });
      await expect(message).toBeVisible();
      await input.pressSequentially('Buy milk @');

      const bar = page.locator('add-task-bar.global');
      await expect(bar.locator('add-task-bar-panel .choice').first()).toBeVisible();
      await expect(async () => {
        const [barBox, messageBox] = await Promise.all([
          bar.boundingBox(),
          message.boundingBox({ timeout: 1000 }),
        ]);
        expect(messageBox!.y + messageBox!.height).toBeLessThanOrEqual(barBox!.y);
      }).toPass({ timeout: 5000 });
    });
  }
});
