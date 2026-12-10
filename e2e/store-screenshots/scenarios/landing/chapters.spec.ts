/**
 * Homepage chapters for super-productivity.com (Boards, Focus, History), in
 * light and dark, continuing the hero's story (see `stageDay`).
 *
 * Desktop shots use the `landingChapters` project: a tighter window than the
 * hero (800×628 CSS at 2×), so task titles stay readable when the site shows
 * a chapter at ~650 px. The phone Boards shot is `chapters-phone.spec.ts`.
 * Run with `npm run screenshots:capture:landing` (no wallpaper).
 */
import { test } from '../../fixture';
import { applySideNavCollapsed, applyTheme, gotoAndSettle } from '../../helpers';
import type { Page } from '@playwright/test';
import { hideSnackbars, stageDay } from './landing-helpers';

const THEMES = ['light', 'dark'] as const;

/** Focus session on the running task, a few minutes into a Pomodoro. */
const stageFocus = async (page: Page): Promise<void> => {
  await page.locator('.focus-btn-wrapper button').first().click();
  await page.locator('focus-mode-main .play-button').click();
  // Skip the start countdown, then let the session run.
  await page.clock.runFor(6500);
  await page.locator('focus-mode-main focus-mode-task-tracking').waitFor();
  await page.clock.runFor(8 * 60_000);
  await page.waitForTimeout(400);
};

/** In-app navigation: a reload would drop the in-memory tracked time. */
const openHistory = async (page: Page): Promise<void> => {
  await page.evaluate(() => (location.hash = '#/tag/TODAY/history'));
  const week = page.locator('history .week').first();
  await week.waitFor();
  // Yesterday has the fullest day of the demo week.
  await week
    .locator('.day-toggle')
    .filter({ hasText: /^\s*Tue\b/ })
    .click();
  await page.waitForTimeout(600);
  await week.evaluate((el) => el.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(300);
};

test.describe('@screenshot landing chapters', () => {
  test.use({ locale: 'en', theme: 'light' });
  test.skip(
    process.env.SP_SCREENSHOT_BG_DISABLE !== '1',
    'website chapters: run `npm run screenshots:capture:landing`',
  );

  test('boards, focus and history, light and dark', async ({
    seededPage,
    screenshotMaster,
  }) => {
    test.setTimeout(6 * 60_000);
    const page = seededPage;
    await hideSnackbars(page);
    await applySideNavCollapsed(page, true);
    for (const theme of THEMES) {
      await applyTheme(page, theme);
      await stageDay(page);
      await page.evaluate(() => (location.hash = '#/boards/EISENHOWER_MATRIX'));
      await page.locator('board-panel').first().waitFor();
      await page.waitForTimeout(600);
      await screenshotMaster('landing-chapters', `boards-${theme}`);
      await openHistory(page);
      await screenshotMaster('landing-chapters', `history-${theme}`);
      await gotoAndSettle(page, '/#/tag/TODAY/tasks');
      await stageFocus(page);
      await screenshotMaster('landing-chapters', `focus-${theme}`);
    }
  });
});
