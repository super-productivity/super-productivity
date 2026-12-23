import { type Page } from '@playwright/test';
import { expect, test as base } from '../../fixtures/test.fixture';
import { liveTimeTrackingDays, timeSheetRow } from '../../utils/time-sheet';
import { skipOnboardingForE2E, waitForAppReady } from '../../utils/waits';
import {
  assertNoRuntimeBrowserErrors,
  attachPageErrorCollector,
  installDevErrorDialogHandler,
} from '../../utils/runtime-errors';

/**
 * Finishing a day moves the start and end of work of earlier days from the live
 * state into the archive. The time sheet kept using the archive as it was read at
 * app start, so those days lost both times until a restart.
 */

const DAY_1 = '2026-06-15';
const DAY_2 = '2026-06-16';

// The fake clock must precede Angular bootstrap so RxJS timers and Date.now()
// share one clock.
const test = base.extend({
  page: async ({ isolatedContext }, use) => {
    const page = await isolatedContext.newPage();
    const errors = attachPageErrorCollector(page, 'time-sheet');
    installDevErrorDialogHandler(page, 'time-sheet');
    await page.clock.install({ time: new Date(`${DAY_1}T09:00:00`) });
    await page.addInitScript(skipOnboardingForE2E);
    try {
      await page.goto('/');
      await waitForAppReady(page);
      await use(page);
      assertNoRuntimeBrowserErrors(errors, 'time-sheet');
    } finally {
      await page.close();
    }
  },
});

const trackTask = async (page: Page, title: string, duration: string): Promise<void> => {
  const task = page.locator('task', { hasText: title }).first();
  // The button exists only while the task is hovered, so hover again on a retry.
  await expect(async () => {
    await task.hover();
    await task.locator('.start-task-btn').click({ timeout: 2000 });
  }).toPass();
  await expect(task).toHaveClass(/\bisCurrent\b/);
  // Ordinary ticks record the start of work, and after the jump its new end.
  await page.clock.runFor(2000);
  await page.clock.fastForward(duration);
  await page.clock.runFor(2000);
  await page.locator('.tour-playBtn').first().click();
  await expect(task).not.toHaveClass(/\bisCurrent\b/);
};

test('the time sheet keeps start and end of earlier days after finishing a day', async ({
  page,
  workViewPage,
  taskPage,
}) => {
  await workViewPage.waitForTaskList();
  await workViewPage.addTask('Write report');
  await trackTask(page, 'Write report', '02:00:00');
  await page.clock.fastForward('22:00:00');
  await expect(page.locator('.overdue-tasks')).toContainText('Write report');
  await workViewPage.addTask('Call Anna');
  await trackTask(page, 'Call Anna', '01:00:00');

  const before = await timeSheetRow(page, 'Write report');
  expect(before.slice(0, 3)).toEqual([DAY_1, '09:00', '11:00']);

  await page.goto('/#/tag/TODAY/tasks');
  await workViewPage.waitForTaskList();
  await taskPage.markTaskAsDone(taskPage.getTaskByText('Call Anna'));
  await page.locator('.e2e-finish-day').click();
  await page.waitForURL(/daily-summary/);
  await page
    .locator('daily-summary button[mat-flat-button][color="primary"]:last-of-type')
    .click();
  await page.waitForURL(/tag\/TODAY\/tasks/);
  // The day has really left the live state, so only the archive knows it now.
  expect(await liveTimeTrackingDays(page)).toEqual([DAY_2]);

  expect(await timeSheetRow(page, 'Write report')).toEqual(before);
});
