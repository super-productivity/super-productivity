/**
 * Pictures for the wiki page `docs/wiki/1.01-First-Steps.md`: one walk through a
 * new install, in the page's order. Not a store asset. They land in
 * `_master/wikiFirstSteps/en/light/`, named like the files in
 * `docs/wiki/assets/`, so they copy over without renaming.
 *
 * No seed: the page describes what a new user sees. A ring marks what to click.
 */
import * as path from 'path';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { dispatchInPage, gotoAndSettle } from '../../helpers';
import { MASTER_DIR_WEB, SCREENSHOT_BASE_DATE } from '../../matrix';

const OUT_DIR = path.join(MASTER_DIR_WEB, 'wikiFirstSteps', 'en', 'light');
/** The size of the `wikiFirstSteps` project; the day summary needs more height. */
const WINDOW = { width: 920, height: 620 };
const MAIN_TASK = 'Write grant application';

test.use({ colorScheme: 'light', locale: 'en-US' });

type Shot = {
  /** What to put a ring around. */
  ring?: Locator[];
  /** Keep only the top of the window, down to here. */
  height?: number;
};

const shoot = async (page: Page, name: string, shot: Shot = {}): Promise<void> => {
  const boxes = await Promise.all((shot.ring ?? []).map((el) => el.boundingBox()));
  await page.evaluate((rects) => {
    // Keyboard focus draws an outline of its own, which would compete with the ring.
    const focused = document.activeElement as HTMLElement | null;
    if (focused?.closest('task, task-detail-panel')) focused.blur();
    for (const rect of rects) {
      if (!rect) throw new Error('Nothing to put a ring around');
      const left = Math.max(rect.x - 5, 2);
      const top = Math.max(rect.y - 5, 2);
      const right = Math.min(rect.x + rect.width + 5, window.innerWidth - 2);
      const bottom = Math.min(rect.y + rect.height + 5, window.innerHeight - 2);
      const ring = document.createElement('div');
      ring.className = 'e2e-ring';
      ring.style.cssText =
        `position:fixed;left:${left}px;top:${top}px;` +
        `width:${right - left}px;height:${bottom - top}px;` +
        'box-sizing:border-box;border:3px solid #e5006d;border-radius:12px;' +
        'pointer-events:none;z-index:100000';
      document.body.appendChild(ring);
    }
  }, boxes);
  await page.screenshot({
    path: path.join(OUT_DIR, `${name}.png`),
    ...(shot.height && {
      clip: { x: 0, y: 0, width: WINDOW.width, height: shot.height },
    }),
    animations: 'disabled',
    caret: 'hide',
  });
  await page.evaluate(() =>
    document.querySelectorAll('.e2e-ring').forEach((el) => el.remove()),
  );
};

/** Waits for panels, row controls and menus to finish moving. */
const settle = (page: Page): Promise<void> => page.waitForTimeout(700);

/** Types a task into the open add bar and waits until its short syntax is read. */
const typeTask = async (page: Page, text: string): Promise<void> => {
  await page.keyboard.type(text);
  await settle(page);
};

test('first steps on a new install', async ({ page }) => {
  await page.clock.install({ time: SCREENSHOT_BASE_DATE });
  await gotoAndSettle(page, '/');
  // The browser's storage warning would cover the list.
  await page.addStyleTag({
    content: '.mat-mdc-snack-bar-container { display: none !important; }',
  });
  const addBar = page.locator('add-task-bar.global');
  const tasks = page.locator('task');
  const mainTask = tasks.filter({ hasText: MAIN_TASK });

  await expect(page.locator('.first-task-options')).toBeVisible();
  await shoot(page, '1.01-First-Steps-welcome');

  await page.keyboard.press('Shift+A');
  await expect(addBar).toBeVisible();
  await typeTask(page, 'Buy milk');
  await page.keyboard.press('Enter');
  await expect(tasks).toHaveCount(1);
  await typeTask(page, 'Book a dentist appointment');
  await page.keyboard.press('Enter');
  await expect(tasks).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(addBar).toBeHidden();
  await page.locator('onboarding-hint .close-btn').click();
  await settle(page);
  await shoot(page, '1.01-First-Steps-create-task', {
    ring: [page.locator('.tour-addBtn')],
    height: 300,
  });

  await page.keyboard.press('Shift+A');
  await expect(addBar).toBeVisible();
  await typeTask(page, `${MAIN_TASK} #admin 2h`);
  await shoot(page, '1.01-First-Steps-finish-task-creation', { height: 300 });
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Ok', exact: true }).click();
  await expect(tasks).toHaveCount(3);
  await page.keyboard.press('Escape');
  await expect(addBar).toBeHidden();

  await mainTask.hover();
  await settle(page);
  await shoot(page, '1.01-First-Steps-start-time-tracking', {
    ring: [page.locator('.tour-playBtn'), mainTask.locator('.start-task-btn')],
    height: 300,
  });

  await mainTask.locator('.start-task-btn').click();
  await expect(mainTask).toHaveClass(/isCurrent/);
  // Minute by minute: much faster than every tick, and the timer counts them all.
  for (let minute = 0; minute < 31; minute++) await page.clock.fastForward(60 * 1000);
  await page.mouse.move(600, 560);
  await settle(page);
  await shoot(page, '1.01-First-Steps-pause-time-tracking', {
    ring: [page.locator('.tour-playBtn')],
    height: 300,
  });
  await page.locator('.tour-playBtn').click();

  await mainTask.hover();
  await settle(page);
  await shoot(page, '1.01-First-Steps-task-details', {
    ring: [mainTask.locator('.show-additional-info-btn')],
    height: 300,
  });
  await mainTask.locator('.show-additional-info-btn').click();
  await expect(page.locator('task-detail-panel')).toBeVisible();
  await settle(page);
  await shoot(page, '1.01-First-Steps-task-details-1');
  await mainTask.locator('.show-additional-info-btn').click();
  await expect(page.locator('task-detail-panel')).toBeHidden();

  await tasks.filter({ hasText: 'Buy milk' }).click({
    button: 'right',
    position: { x: 200, y: 20 },
  });
  const deleteEntry = page.getByRole('menuitem', { name: /^Delete task/i });
  await expect(deleteEntry).toBeVisible();
  await settle(page);
  await shoot(page, '1.01-First-Steps-delete-task', { ring: [deleteEntry] });
  await page.keyboard.press('Escape');
  await page.mouse.move(600, 560);
  await settle(page);

  const settings = page
    .locator('magic-side-nav nav-item')
    .filter({ hasText: 'Settings' });
  await shoot(page, '1.01-First-Steps-settings-sync-1', {
    ring: [settings],
  });
  await settings.click();
  const syncTab = page.getByRole('tab', { name: /sync/i });
  await syncTab.click();
  await settle(page);
  await shoot(page, '1.01-First-Steps-settings-sync-2', { ring: [syncTab] });

  // Off on a new install; the page says where to switch it on.
  await dispatchInPage(page, {
    type: '[Global Config] Update Global Config Section',
    sectionKey: 'appFeatures',
    sectionCfg: { isFinishDayEnabled: true },
    isSkipSnack: true,
    meta: {
      isPersistent: true,
      entityType: 'GLOBAL_CONFIG',
      entityId: 'appFeatures',
      opType: 'UPDATE',
    },
  });
  await page.evaluate(() => (location.hash = '#/tag/TODAY/tasks'));
  await mainTask.hover();
  await mainTask.locator('done-toggle').click();
  await expect(page.locator('task.isDone')).toHaveCount(1);
  await page.mouse.move(600, 560);
  await settle(page);
  const finishDay = page.locator('.e2e-finish-day');
  await shoot(page, '1.01-First-Steps-finish-day-0', { ring: [finishDay] });
  await finishDay.click();
  await expect(page.locator('daily-summary')).toBeVisible();
  await page.setViewportSize({ ...WINDOW, height: 860 });
  await settle(page);
  await shoot(page, '1.01-First-Steps-finish-day-1');
  await page.getByRole('tab', { name: /^2\./ }).click();
  await settle(page);
  await shoot(page, '1.01-First-Steps-finish-day-2');

  await page.setViewportSize(WINDOW);
  await page.evaluate(() => (location.hash = '#/tag/TODAY/tasks'));
  await expect(finishDay).toBeVisible();
  await page.locator('magic-side-nav').getByText('Help', { exact: true }).click();
  await settle(page);
  await shoot(page, '1.01c-First-Steps_Additional-Resources-app-help');
});
