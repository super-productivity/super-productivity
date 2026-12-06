/**
 * Website marketing scenes (wallpaper on), light and dark. Captured through the
 * `landingScenes` (1280×800 @2×) and `landingCalm` (1000×720 @2×) projects.
 * Opt-in: SP_SCREENSHOT_LANDING_SCENES=1. SCENES=today,planner,… limits the run;
 * SP_SCREENSHOT_BG_DIR serves local wallpapers for bg.local URLs.
 */
import { test } from '../../fixture';
import {
  addTrackedTime,
  applySideNavCollapsed,
  applyTheme,
  gotoAndSettle,
  openNotesPanel,
  openTaskDetailPanel,
  resetView,
  scrollScheduleUp,
} from '../../helpers';
import {
  hideSnackbars,
  LANDING_SCENES_ENABLED,
  markDone,
  routeWallpapers,
  startTimer,
} from './landing-helpers';
import type { Page } from '@playwright/test';

const RUNNING_TASK = 't-pr-review';
const DONE_TASK_TITLE = 'Water balcony plants';
const WANTED = (process.env.SCENES ?? 'today,planner,focus,notes,detail,board').split(
  ',',
);

const stageToday = async (page: Page): Promise<void> => {
  await gotoAndSettle(page, '/#/tag/TODAY/tasks');
  await page.locator('task').first().waitFor({ state: 'visible' });
  await markDone(page, DONE_TASK_TITLE);
  await addTrackedTime(page, [
    { taskId: RUNNING_TASK, minutesByDay: [[0, 15]] },
    { taskId: 't-water-plants', minutesByDay: [[0, 9]] },
  ]);
  await startTimer(page, RUNNING_TASK);
  await page.clock.runFor(12 * 60_000);
  await page.waitForTimeout(800);
};

const stageFocus = async (page: Page): Promise<void> => {
  await gotoAndSettle(page, '/#/tag/TODAY/tasks');
  const first = page.locator('task').first();
  await first.waitFor({ state: 'visible' });
  await first.hover();
  await first.locator('.start-task-btn').click();
  await page.waitForTimeout(200);
  await page.locator('.focus-btn-wrapper button').first().click();
  await page.locator('focus-mode-overlay, focus-mode-main').first().waitFor();
  await page.locator('focus-mode-main .play-button').click();
  await page.clock.runFor(6500);
  await page.locator('focus-mode-main focus-mode-task-tracking').waitFor();
  await page.clock.runFor(8 * 60_000);
  await page.waitForTimeout(400);
};

test.describe('@screenshot landing scenes', () => {
  test.use({ locale: 'en', theme: 'light' });
  test.skip(
    !LANDING_SCENES_ENABLED,
    'website scenes: set SP_SCREENSHOT_LANDING_SCENES=1',
  );

  test('scenes', async ({ seededPage, screenshotMaster }) => {
    test.setTimeout(10 * 60_000);
    const page = seededPage;
    await routeWallpapers(page);
    await hideSnackbars(page);
    await applySideNavCollapsed(page, true);
    for (const theme of ['light', 'dark'] as const) {
      await applyTheme(page, theme);
      if (WANTED.includes('today')) {
        await stageToday(page);
        await screenshotMaster('scene-today', 'today');
        await resetView(page);
      }
      if (WANTED.includes('planner')) {
        await gotoAndSettle(page, '/#/planner');
        await page.locator('planner, planner-day').first().waitFor();
        await screenshotMaster('scene-planner', 'planner');
        await gotoAndSettle(page, '/#/schedule');
        await page.locator('schedule, schedule-week').first().waitFor();
        await scrollScheduleUp(page);
        await screenshotMaster('scene-schedule', 'schedule');
        await resetView(page);
      }
      if (WANTED.includes('notes')) {
        await gotoAndSettle(page, '/#/project/work/tasks');
        await page.locator('task').first().waitFor();
        await openNotesPanel(page);
        await page.waitForTimeout(600);
        await screenshotMaster('scene-notes', 'notes');
        await resetView(page);
      }
      if (WANTED.includes('detail')) {
        await gotoAndSettle(page, '/#/project/work/tasks');
        await page
          .locator('task')
          .filter({ hasText: 'Draft Q3 planning outline' })
          .waitFor();
        await openTaskDetailPanel(page, 't-quarterly-plan');
        await page.waitForTimeout(600);
        await screenshotMaster('scene-detail', 'detail');
        await resetView(page);
      }
      if (WANTED.includes('board')) {
        await gotoAndSettle(page, '/#/boards/EISENHOWER_MATRIX');
        await page.locator('board-panel, .panel, mat-card').first().waitFor();
        await screenshotMaster('scene-board', 'board');
        await resetView(page);
      }
      if (WANTED.includes('focus')) {
        await stageFocus(page);
        await screenshotMaster('scene-focus', 'focus');
        await resetView(page);
      }
    }
  });
});
