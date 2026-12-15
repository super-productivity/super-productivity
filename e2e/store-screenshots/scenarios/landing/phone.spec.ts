/**
 * Website phone shot: Today list, light and dark (`landingPhone` project).
 * Opt-in: SP_SCREENSHOT_LANDING_SCENES=1; SP_SCREENSHOT_BG_DIR serves local wallpapers.
 */
import { test } from '../../fixture';
import { applyTheme, gotoAndSettle } from '../../helpers';
import {
  hideSnackbars,
  LANDING_SCENES_ENABLED,
  markDone,
  routeWallpapers,
} from './landing-helpers';

test.describe('@screenshot landing phone', () => {
  test.use({ locale: 'en', theme: 'light' });
  test.skip(!LANDING_SCENES_ENABLED, 'website phone: set SP_SCREENSHOT_LANDING_SCENES=1');

  test('today on phone', async ({ seededPage, screenshotMaster }) => {
    const page = seededPage;
    await routeWallpapers(page);
    await hideSnackbars(page);
    for (const theme of ['light', 'dark'] as const) {
      await applyTheme(page, theme);
      await gotoAndSettle(page, '/#/tag/TODAY/tasks');
      await page.locator('task').first().waitFor({ state: 'visible' });
      await markDone(page, 'Water balcony plants');
      await page.mouse.move(0, 0);
      await page.waitForTimeout(800);
      await screenshotMaster('phone-today', 'today');
    }
  });
});
