import * as fs from 'fs';
import * as path from 'path';
import type { Page } from '@playwright/test';
import { addTrackedTime, dispatchInPage, gotoAndSettle } from '../../helpers';

/** Gate for the optional website scenes/phone specs, so full store runs skip them. */
export const LANDING_SCENES_ENABLED = process.env.SP_SCREENSHOT_LANDING_SCENES === '1';

/**
 * Serves local wallpapers from SP_SCREENSHOT_BG_DIR for `https://bg.local/<file>`
 * background URLs, so wallpaper scenes can be captured offline. No-op when unset.
 */
export const routeWallpapers = async (page: Page): Promise<void> => {
  const dir = process.env.SP_SCREENSHOT_BG_DIR;
  if (!dir) return;
  await page.context().route('https://bg.local/**', async (route) => {
    // basename keeps the lookup inside `dir`
    const file = path.join(dir, path.basename(new URL(route.request().url()).pathname));
    await route.fulfill({
      body: fs.readFileSync(file),
      contentType: 'image/jpeg',
      // HTTP header names are kebab-case.
      // eslint-disable-next-line @typescript-eslint/naming-convention
      headers: { 'access-control-allow-origin': '*' },
    });
  });
};

/** Hides the "browser may clear storage" snackbar that appears a few seconds after boot. */
export const hideSnackbars = async (page: Page): Promise<void> => {
  // Init script covers reloads (theme switches); the style tag covers the current page.
  await page.addInitScript(() => {
    const css = document.createElement('style');
    css.textContent =
      '.mat-mdc-snack-bar-container, snack-custom{display:none !important}';
    document.addEventListener('DOMContentLoaded', () => document.head.appendChild(css));
  });
  await page.addStyleTag({
    content: '.mat-mdc-snack-bar-container, snack-custom{display:none !important}',
  });
};

export const markDone = async (page: Page, title: string): Promise<void> => {
  const task = page.locator('task').filter({ hasText: title }).first();
  // Done state is persisted, so it survives the theme reload; only toggle once.
  if (await task.evaluate((el) => el.classList.contains('isDone'))) return;
  await task.hover();
  await task.locator('done-toggle').click();
  await page.locator('task.isDone').filter({ hasText: title }).first().waitFor();
};

export const startTimer = async (page: Page, taskId: string): Promise<void> => {
  const task = page.locator(`task[data-task-id="${taskId}"]`).first();
  if (await task.evaluate((el) => el.classList.contains('isCurrent'))) return;
  await task.hover();
  await task.locator('.start-task-btn').click();
  await page.locator(`task.isCurrent[data-task-id="${taskId}"]`).waitFor();
  // The click leaves keyboard focus on the row, which draws a selection outline.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
};

/** The homepage story: one task's timer running mid-morning, one task done. */
export const RUNNING_TASK = 't-pr-review';
const DONE_TASK_TITLE = 'Water balcony plants';

/**
 * Tracked time behind every homepage shot: today's work (the hero's "Working
 * today") plus earlier days of the week for the work history. Past days go to
 * tasks outside the Today list, so the hero's time badges stay as they are, and
 * for a task with subtasks, to the subtasks, as the timer would record it.
 */
const TRACKED_TIME = [
  { taskId: RUNNING_TASK, minutesByDay: [[0, 15]] },
  { taskId: 't-water-plants', minutesByDay: [[0, 9]] },
  { taskId: 't-quarterly-plan-sub-1', minutesByDay: [[-2, 40]] },
  { taskId: 't-quarterly-plan-sub-2', minutesByDay: [[-1, 45]] },
  {
    taskId: 't-release-notes',
    minutesByDay: [
      [-2, 35],
      [-1, 25],
    ],
  },
  { taskId: 't-research-1', minutesByDay: [[-2, 20]] },
  { taskId: 't-team-1on1', minutesByDay: [[-1, 20]] },
  { taskId: 't-onboarding-doc', minutesByDay: [[-1, 50]] },
] as const;

/**
 * In-memory Eisenhower tags. The seed tags only three tasks, so the matrix's
 * last quadrant overflows while the others stay nearly empty; a filled-in
 * matrix is also what real use looks like. The planning task's subtasks are
 * folded, as the desktop board shows them (phones list them otherwise).
 */
const TASK_CHANGES = [
  {
    id: 't-release-handoff',
    changes: { tagIds: ['tag-deep-work', 'EM_URGENT', 'EM_IMPORTANT'] },
  },
  { id: 't-book-flight', changes: { tagIds: ['EM_URGENT'] } },
  { id: 't-release-notes', changes: { tagIds: ['EM_URGENT'] } },
  { id: 't-renew-passport', changes: { tagIds: ['EM_IMPORTANT'] } },
  { id: 't-onboarding-doc', changes: { tagIds: ['EM_IMPORTANT'] } },
  { id: 't-research-1', changes: { tagIds: ['EM_IMPORTANT'] } },
  { id: 't-quarterly-plan', changes: { _hideSubTasksMode: 2 } },
] as const;

/** How long the timer has been running at capture time ("Without break"). */
const SESSION_MS = 12 * 60_000;

/**
 * Stages the homepage story on the Today list. Task edits and tracked time are
 * kept in memory only, so this runs again after every reload (theme switch).
 */
export const stageDay = async (page: Page): Promise<void> => {
  await gotoAndSettle(page, '/#/tag/TODAY/tasks');
  await page.locator('task').first().waitFor({ state: 'visible' });
  await markDone(page, DONE_TASK_TITLE);
  await addTrackedTime(page, TRACKED_TIME);
  for (const task of TASK_CHANGES) {
    await dispatchInPage(page, {
      type: '[Task Shared] updateTask',
      task,
      meta: { isPersistent: false },
    });
  }
  // Dispatched, not clicked: phones have no hover start button.
  await dispatchInPage(page, { type: '[Task] SetCurrentTask', id: RUNNING_TASK });
  await page.locator(`task.isCurrent[data-task-id="${RUNNING_TASK}"]`).waitFor();
  // Keyboard focus on a row draws a selection outline.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.clock.runFor(SESSION_MS);
  await page.waitForTimeout(500);
};

/** In-app navigation: a reload would drop the in-memory tracked time. */
export const openHistory = async (page: Page): Promise<void> => {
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
