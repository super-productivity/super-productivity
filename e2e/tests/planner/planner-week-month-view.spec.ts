import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { startTaskDrag } from '../../utils/task-multi-drag';

// The second Wednesday of next month: it has past days in its week, past weeks before
// it and weeks to come after it. Not a past date, because the reminder worker keeps
// the real clock and would report a timed task as due.
const TODAY = new Date();
TODAY.setMonth(TODAY.getMonth() + 1, 8);
TODAY.setDate(8 + ((3 - TODAY.getDay() + 7) % 7));
TODAY.setHours(9, 0, 0, 0);

const dayStr = (offset: number): string => {
  const d = new Date(TODAY);
  d.setDate(d.getDate() + offset);
  const pad = (nr: number): string => String(nr).padStart(2, '0');
  return [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join('-');
};

test.describe('Planner week and month', () => {
  const day = (page: Page, offset: number): Locator =>
    page.locator(`planner-day[data-day="${dayStr(offset)}"]`);
  const pastDay = (page: Page, offset: number): Locator =>
    page.locator(`[data-past-day="${dayStr(offset)}"]`);

  const dropOn = async (page: Page, source: Locator, target: Locator): Promise<void> => {
    await startTaskDrag(page, source);
    const box = await target.boundingBox();
    if (!box) throw new Error('Missing drop target');
    const halfWidth = box.width / 2;
    const halfHeight = box.height / 2;
    await page.mouse.move(box.x + halfWidth, box.y + halfHeight, { steps: 25 });
    await page.mouse.up();
    await expect(page.locator('.cdk-drag-preview')).toBeHidden();
  };

  test.beforeEach(async ({ page, workViewPage }) => {
    await page.clock.install({ time: TODAY });
    await page.goto('/#/tag/TODAY/tasks');
    await page.reload();
    await workViewPage.waitForTaskList();
  });

  test('shows the calendar week, pages to the next one and is remembered', async ({
    page,
    plannerPage,
  }) => {
    await plannerPage.navigateToPlanner();
    await page.locator('.e2e-planner-week-view-btn').click();

    // Monday and Tuesday are over.
    await expect(page.locator('[data-past-day]')).toHaveCount(2);
    await expect(page.locator('planner-day')).toHaveCount(5);
    await expect(page.locator('.e2e-planner-previous-btn')).toBeDisabled();

    await page.locator('.e2e-planner-next-btn').click();
    await expect(page.locator('[data-past-day]')).toHaveCount(0);
    await expect(page.locator('planner-day')).toHaveCount(7);
    await expect(day(page, 5)).toBeVisible();

    await page.reload();
    await expect(page.locator('planner-range-view planner-day')).toHaveCount(5);
    await page.locator('.e2e-planner-days-view-btn').click();
    await expect(page.locator('planner-plan-view')).toBeVisible();
  });

  test('moves a task to another week of the month', async ({
    page,
    workViewPage,
    plannerPage,
    testPrefix,
  }) => {
    const title = `${testPrefix}-Report`;
    await workViewPage.addTask(title);
    await plannerPage.navigateToPlanner();
    await page.locator('.e2e-planner-month-view-btn').click();
    const card = page.locator('planner-task').filter({ hasText: title });
    await expect(day(page, 0).locator(card)).toBeVisible();

    // The number of the day is part of the day, too.
    await dropOn(page, card, day(page, 8).locator('header'));

    await expect(day(page, 8).locator('planner-task')).toHaveText([new RegExp(title)]);
    await expect(day(page, 0).locator('planner-task')).toHaveCount(0);
  });

  test('leaves a timed task its time on another day of the month', async ({
    page,
    workViewPage,
    plannerPage,
    testPrefix,
  }) => {
    const title = `${testPrefix}-Dentist`;
    await workViewPage.addTask(`${title} @tomorrow 3pm`, false, null);
    await plannerPage.navigateToPlanner();
    await page.locator('.e2e-planner-month-view-btn').click();
    const card = page.locator('planner-task').filter({ hasText: title });

    await dropOn(page, card, day(page, 7));

    const item = day(page, 7).locator('.scheduled-item').filter({ hasText: title });
    await expect(item.locator('.time-time')).toHaveText('15:00');
    await expect(page.locator('mat-dialog-container')).toHaveCount(0);
  });

  test('keeps a task where it is when it is released on a day that is over', async ({
    page,
    workViewPage,
    plannerPage,
    testPrefix,
  }) => {
    const title = `${testPrefix}-Groceries`;
    await workViewPage.addTask(title);
    await plannerPage.navigateToPlanner();
    await page.locator('.e2e-planner-month-view-btn').click();
    const card = page.locator('planner-task').filter({ hasText: title });
    await dropOn(page, card, day(page, 8));
    await expect(day(page, 8).locator(card)).toBeVisible();

    // The way there leads over other days.
    await dropOn(page, card, pastDay(page, -7));

    await expect(day(page, 8).locator(card)).toBeVisible();
    await expect(page.locator('planner-task')).toHaveCount(1);
  });
});
