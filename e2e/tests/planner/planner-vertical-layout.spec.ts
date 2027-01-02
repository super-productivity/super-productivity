import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { startTaskDrag } from '../../utils/task-multi-drag';

const layoutOption = (page: Page, name: string): Locator =>
  page.locator('planner compact-segmented-control').getByRole('radio', { name });

const card = (page: Page, title: string): Locator =>
  page.locator('planner-task').filter({ hasText: title });

const day = (page: Page, index: number): Locator =>
  page.locator('planner-day').nth(index);

const boxOf = async (
  el: Locator,
): Promise<{ x: number; y: number; width: number; height: number }> => {
  const box = await el.boundingBox();
  if (!box) throw new Error('Element has no bounds');
  return box;
};

// Retried, since the page slides in when it opens.
const expectStacked = (page: Page): Promise<void> =>
  expect(async () => {
    const [first, second] = [await boxOf(day(page, 0)), await boxOf(day(page, 1))];
    expect(second.x).toBeCloseTo(first.x);
    expect(second.y).toBeGreaterThan(first.y + 1);
  }).toPass();

const expectSideBySide = (page: Page): Promise<void> =>
  expect(async () => {
    const [first, second] = [await boxOf(day(page, 0)), await boxOf(day(page, 1))];
    expect(second.y).toBeCloseTo(first.y);
    expect(second.x).toBeGreaterThan(first.x + 1);
  }).toPass();

test.describe('Planner vertical layout', () => {
  test('stacks the days on demand and remembers the choice', async ({
    page,
    workViewPage,
    plannerPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-Task`;
    await workViewPage.addTask(title);
    await plannerPage.navigateToPlanner();
    await expect(card(page, title)).toBeVisible();
    await expectSideBySide(page);

    await layoutOption(page, 'Vertical').click();
    await expectStacked(page);
    const header = await boxOf(day(page, 0).locator('header'));
    const row = await boxOf(card(page, title));
    expect(row.y).toBeGreaterThanOrEqual(header.y + header.height);
    expect(row.width).toBeCloseTo(header.width);

    await page.reload();
    await expect(card(page, title)).toBeVisible();
    await expect(layoutOption(page, 'Vertical')).toBeChecked();
    await expectStacked(page);

    // A small screen keeps its own layout.
    await page.setViewportSize({ width: 500, height: 800 });
    await expect(page.locator('planner-calendar-nav')).toBeVisible();
    await expect(page.locator('planner compact-segmented-control')).toHaveCount(0);
    await expect(page.locator('planner-plan-view')).not.toHaveClass(/isVertical/);
    await expectStacked(page);

    await page.setViewportSize({ width: 1280, height: 800 });
    await layoutOption(page, 'Columns').click();
    await expectSideBySide(page);
  });

  test('moves the focus through the days as one list', async ({
    page,
    workViewPage,
    plannerPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const todaySecond = `${testPrefix}-Today second`;
    const todayFirst = `${testPrefix}-Today first`;
    const tomorrowAllDay = `${testPrefix}-Tomorrow all day`;
    const tomorrowTimed = `${testPrefix}-Tomorrow timed`;
    await workViewPage.addTask(todaySecond);
    await workViewPage.addTask(todayFirst);
    await workViewPage.addTask(`${tomorrowAllDay} @tomorrow`, false, null);
    await workViewPage.addTask(`${tomorrowTimed} @tomorrow 12:00`, false, null);
    await plannerPage.navigateToPlanner();
    await layoutOption(page, 'Vertical').click();

    const press = async (key: string, expected: string): Promise<void> => {
      await page.keyboard.press(key);
      await expect(card(page, expected)).toBeFocused();
    };
    await card(page, todayFirst).focus();
    await press('ArrowDown', todaySecond);
    await press('ArrowDown', tomorrowAllDay);
    await press('j', tomorrowTimed);
    await press('ArrowUp', tomorrowAllDay);
    await press('k', todaySecond);
    // From the second card of a day: to the first one of the other day.
    await press('ArrowRight', tomorrowAllDay);
    await press('ArrowDown', tomorrowTimed);
    await press('ArrowLeft', todayFirst);

    await page.keyboard.press('Control+Shift+ArrowRight');
    await expect(day(page, 1).locator('planner-task')).toHaveCount(3);
    await expect(day(page, 1).locator(card(page, todayFirst))).toBeFocused();
  });

  test('takes a task dragged to the day below', async ({
    page,
    workViewPage,
    plannerPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const moved = `${testPrefix}-Moved`;
    const above = `${testPrefix}-Above`;
    await workViewPage.addTask(moved);
    await workViewPage.addTask(`${above} @tomorrow`, false, null);
    await plannerPage.navigateToPlanner();
    await layoutOption(page, 'Vertical').click();
    await expectStacked(page);

    await startTaskDrag(page, card(page, moved));
    const addBtn = await boxOf(day(page, 1).locator('add-task-inline'));
    const halfWidth = addBtn.width / 2;
    const halfHeight = addBtn.height / 2;
    await page.mouse.move(addBtn.x + halfWidth, addBtn.y + halfHeight, { steps: 25 });
    await page.mouse.up();

    await expect(day(page, 1).locator('planner-task')).toHaveText([
      new RegExp(above),
      new RegExp(moved),
    ]);
    await expect(day(page, 0).locator('planner-task')).toHaveCount(0);
    await expect(page.locator('mat-dialog-container')).toHaveCount(0);
  });

  test('shows timed tasks in the same list, with the time at the end', async ({
    page,
    workViewPage,
    plannerPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const first = `${testPrefix}-First`;
    const second = `${testPrefix}-Second`;
    const timed = `${testPrefix}-Timed`;
    await workViewPage.addTask(`${first} @tomorrow`, false, null);
    await workViewPage.addTask(`${second} @tomorrow`, false, null);
    await workViewPage.addTask(`${timed} @tomorrow 15:30`, false, null);
    await plannerPage.navigateToPlanner();
    await layoutOption(page, 'Vertical').click();
    await expectStacked(page);

    const tomorrow = day(page, 1);
    const rows = tomorrow.locator('planner-task');
    const addBtn = tomorrow.locator('add-task-inline');
    await expect(rows).toHaveCount(3);
    await expect(rows.last()).toContainText(timed);
    await expect(tomorrow.locator('.section-title')).toHaveCount(0);
    await expect(tomorrow.locator('.row-time')).toContainText('15:30');
    const [above, below] = [await boxOf(rows.nth(1)), await boxOf(rows.nth(2))];
    expect(below.x).toBeCloseTo(above.x);
    expect(below.width).toBeCloseTo(above.width);
    expect(below.y - above.y - above.height).toBeLessThan(3);
    const addBox = await boxOf(addBtn);
    expect(addBox.y).toBeGreaterThanOrEqual(below.y + below.height);

    // An untimed task released below the timed one stays untimed, as the last one.
    const title = (await rows.first().textContent())!.includes(first) ? first : second;
    const other = title === first ? second : first;
    await startTaskDrag(page, card(page, title));
    const halfWidth = addBox.width / 2;
    const halfHeight = addBox.height / 2;
    await page.mouse.move(addBox.x + halfWidth, addBox.y + halfHeight, { steps: 25 });
    await page.mouse.up();
    await expect(rows).toHaveText([
      new RegExp(other),
      new RegExp(title),
      new RegExp(timed),
    ]);
    await expect(page.locator('mat-dialog-container')).toHaveCount(0);

    await tomorrow.locator('.row-time').click();
    await expect(page.locator('dialog-schedule-task')).toBeVisible();
  });
});
