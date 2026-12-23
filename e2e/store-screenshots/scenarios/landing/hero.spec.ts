/**
 * Homepage hero for super-productivity.com: the Today list mid-morning, one task
 * done and one timer running, in light and dark.
 *
 * Captured through the `landingHero` project (1000×720 CSS at 2×, see
 * playwright.store-screenshots.config.ts) — a compact window, so the UI stays
 * legible when the landing page scales it into its ~700 px column. Run with
 * `npm run screenshots:capture:landing`, which also drops the wallpaper so the
 * shot matches the site's plain surfaces.
 */
import { test } from '../../fixture';
import { applySideNavCollapsed, applyTheme } from '../../helpers';
import { stageDay } from './landing-helpers';

test.describe('@screenshot landing hero', () => {
  test.use({ locale: 'en', theme: 'light' });
  // The full store run keeps wallpapers on; the site needs the plain surface.
  test.skip(
    process.env.SP_SCREENSHOT_BG_DISABLE !== '1',
    'website hero: run `npm run screenshots:capture:landing`',
  );

  test('today list with a running timer, light and dark', async ({
    seededPage,
    screenshotMaster,
  }) => {
    const page = seededPage;
    // Icon rail only, like the app at a laptop width; the list gets the room.
    await applySideNavCollapsed(page, true);
    for (const theme of ['light', 'dark'] as const) {
      await applyTheme(page, theme);
      await stageDay(page);
      // Named like the site's files, so they copy over without renaming.
      await screenshotMaster(
        'landing-hero',
        theme === 'light' ? 'home-daily-plan' : 'home-daily-plan-dark',
      );
    }
  });
});
