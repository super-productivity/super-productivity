import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import {
  addCalendarProvider,
  CALENDAR_PATH,
  stubCalendar,
} from '../../utils/caldav-events-stub';
import { dispatch, tasksTitled } from '../../utils/caldav-vtodo-stub';

const TITLE = 'Write the quarterly report';
const DRAG_SETTLE_MS = 50;

const enableTrayMode = (page: Page): Promise<void> =>
  dispatch(page, {
    type: '[Global Config] Update Global Config Section',
    sectionKey: 'schedule',
    sectionCfg: { untimedTaskPlacement: 'tray' },
    isSkipSnack: true,
    meta: {
      isPersistent: true,
      entityType: 'GLOBAL_CONFIG',
      entityId: 'schedule',
      opType: 'UPD',
    },
  });

const centerOf = async (target: Locator): Promise<{ x: number; y: number }> => {
  await expect(target).toBeVisible();
  const { x, y, width, height } = (await target.boundingBox())!;
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  return { x: x + halfWidth, y: y + halfHeight };
};

const dragTo = async (
  page: Page,
  source: Locator,
  to: { x: number; y: number },
): Promise<void> => {
  const from = await centerOf(source);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 10, from.y + 10, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 15 });
  await page.waitForTimeout(DRAG_SETTLE_MS);
};

test('dropping a timed task on a day removes its block from the calendar', async ({
  page,
  workViewPage,
  testPrefix,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const calendar = await stubCalendar(page);
  await workViewPage.waitForTaskList();
  await addCalendarProvider(page);
  await workViewPage.waitForTaskList();
  await workViewPage.addTask(TITLE);
  await enableTrayMode(page);
  const [task] = await tasksTitled(page, `${testPrefix}-${TITLE}`);
  const blockPath = `${CALENDAR_PATH}sp-${task.id}@super-productivity.ics`;
  await page.getByRole('menuitem', { name: 'Schedule', exact: true }).click();

  const week = page.locator('schedule schedule-week');
  const event = week
    .locator('schedule-event:not(.custom-drag-preview)')
    .filter({ hasText: TITLE });
  const chip = week.locator('schedule-tray .chip').filter({ hasText: TITLE });
  const cells = week.locator('schedule-tray .tray-cell');
  const tomorrow = (await cells.nth(1).getAttribute('data-tray-day'))!;

  // Give it a time: the app writes the block.
  const column = await centerOf(
    week.locator(`.col[data-day="${tomorrow}"]:not(.end-of-day)`),
  );
  await dragTo(page, chip, { x: column.x, y: 500 });
  await page.mouse.up();
  await expect(event).toHaveCount(1);
  await expect.poll(() => [...calendar.events.keys()]).toEqual([blockPath]);

  // Drop it on the day header: the task keeps the day and loses the time.
  const dayHeader = week.locator(`.week-header .day[data-tray-day="${tomorrow}"]`);
  await dragTo(page, event, await centerOf(dayHeader));
  await expect(dayHeader).toHaveClass(/drag-over/);
  await page.mouse.up();
  await expect(chip).toBeVisible();
  await expect(event).toHaveCount(0);

  await expect.poll(() => [...calendar.events.keys()]).toEqual([]);
  expect(calendar.writes).toEqual([`PUT ${blockPath}`, `DELETE ${blockPath}`]);
});
