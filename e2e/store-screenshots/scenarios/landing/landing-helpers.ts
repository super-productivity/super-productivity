import * as fs from 'fs';
import * as path from 'path';
import type { Page } from '@playwright/test';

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
