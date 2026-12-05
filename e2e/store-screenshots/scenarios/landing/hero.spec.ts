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
import {
  addTrackedTime,
  applySideNavCollapsed,
  applyTheme,
  gotoAndSettle,
} from '../../helpers';
import type { Page } from '@playwright/test';

const RUNNING_TASK = 't-pr-review';
const DONE_TASK_TITLE = 'Water balcony plants';

/** Earlier work today, so "Working today" and the running task's progress bar aren't empty. */
const TRACKED_TODAY = [
  { taskId: RUNNING_TASK, minutesByDay: [[0, 15]] as const },
  { taskId: 't-water-plants', minutesByDay: [[0, 9]] as const },
];
/** How long the timer has been running at capture time ("Without break"). */
const SESSION_MS = 12 * 60_000;

const markDone = async (page: Page, title: string): Promise<void> => {
  const task = page.locator('task').filter({ hasText: title }).first();
  // Done state is persisted, so it survives the theme reload; only toggle once.
  if (await task.evaluate((el) => el.classList.contains('isDone'))) return;
  await task.hover();
  await task.locator('done-toggle').click();
  await page.locator('task.isDone').filter({ hasText: title }).first().waitFor();
};

const startTimer = async (page: Page): Promise<void> => {
  const task = page.locator(`task[data-task-id="${RUNNING_TASK}"]`).first();
  if (await task.evaluate((el) => el.classList.contains('isCurrent'))) return;
  await task.hover();
  await task.locator('.start-task-btn').click();
  await page.locator(`task.isCurrent[data-task-id="${RUNNING_TASK}"]`).waitFor();
  // The click leaves keyboard focus on the row, which draws a selection outline.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
};

/** Tracked time is kept in memory only, so it is re-applied after every reload. */
const stageDay = async (page: Page): Promise<void> => {
  await gotoAndSettle(page, '/#/tag/TODAY/tasks');
  await page.locator('task').first().waitFor({ state: 'visible' });
  await markDone(page, DONE_TASK_TITLE);
  await addTrackedTime(page, TRACKED_TODAY);
  await startTimer(page);
  await page.clock.runFor(SESSION_MS);
  await page.waitForTimeout(500);
};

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
