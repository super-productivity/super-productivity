/**
 * Homepage Boards and History chapters on a phone (`landingChaptersPhone` project), light and
 * dark: the site's closer crop below 640 px. Same story as `chapters.spec.ts`.
 * Run with `npm run screenshots:capture:landing` (no wallpaper).
 */
import { test } from '../../fixture';
import { applyTheme } from '../../helpers';
import { hideSnackbars, openHistory, stageDay } from './landing-helpers';

test.describe('@screenshot landing chapters phone', () => {
  test.use({ locale: 'en', theme: 'light' });
  test.skip(
    process.env.SP_SCREENSHOT_BG_DISABLE !== '1',
    'website chapters: run `npm run screenshots:capture:landing`',
  );

  test('boards and history on a phone, light and dark', async ({
    seededPage,
    screenshotMaster,
  }) => {
    const page = seededPage;
    await hideSnackbars(page);
    for (const theme of ['light', 'dark'] as const) {
      await applyTheme(page, theme);
      await stageDay(page);
      // In-app navigation: a reload would drop the in-memory story.
      await page.evaluate(() => (location.hash = '#/boards/EISENHOWER_MATRIX'));
      await page.locator('board-panel').first().waitFor();
      await page.waitForTimeout(800);
      await screenshotMaster('landing-chapters-phone', `boards-${theme}`);
      await openHistory(page);
      await screenshotMaster('landing-chapters-phone', `history-${theme}`);
    }
  });
});
