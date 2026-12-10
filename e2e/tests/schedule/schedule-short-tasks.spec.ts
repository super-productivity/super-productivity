import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { touchPan } from '../../utils/touch-pan';
import { waitForMenuSettled, waitForStatePersistence } from '../../utils/waits';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
// In the morning, so all tasks fit into the rest of the day. Tomorrow, because the
// reminder worker keeps the real clock and would report a task placed before it.
const MORNING = new Date();
MORNING.setDate(MORNING.getDate() + 1);
MORNING.setHours(9, 0, 5, 0);
const AN_HOUR_LATER = MORNING.getTime() + HOUR;
// The swipe pager also renders the neighbouring days (inert) once touched.
const CURRENT_PAGE = '.page:not([inert])';

// Title and minutes in the order of the day. No estimate counts as 10 minutes.
const TASKS: [title: string, minutes: number, shortSyntax: string][] = [
  ['Check mail', 5, '5m'],
  ['Stretch', 5, '5m'],
  ['Pay invoice', 5, '5m'],
  ['Reply to Dana', 15, '15m'],
  ['Write report', 10, ''],
  ['Draft talk', 45, '45m'],
  ['Water plants', 5, '5m'],
];

type WorkView = {
  waitForTaskList: () => Promise<void>;
  addTask: (title: string) => Promise<void>;
};
type TaskTimes = { timeEstimate: number; dueWithTime?: number };

const readTask = (page: Page, title: string): Promise<TaskTimes> =>
  page.evaluate((taskTitle) => {
    type Root = { tasks: { entities: Record<string, TaskTimes & { title: string }> } };
    const { store } = (
      window as unknown as {
        __e2eTestHelpers: {
          store: {
            subscribe: (f: (root: Root) => void) => { unsubscribe: () => void };
          };
        };
      }
    ).__e2eTestHelpers;
    let root!: Root;
    store.subscribe((value) => (root = value)).unsubscribe();
    const { timeEstimate, dueWithTime } = Object.values(root.tasks.entities).find((t) =>
      t.title.endsWith(taskTitle),
    )!;
    return { timeEstimate, dueWithTime };
  }, title);

const addTasks = async (page: Page, workViewPage: WorkView): Promise<void> => {
  await page.clock.install({ time: MORNING });
  await page.goto('/#/tag/TODAY/tasks');
  await page.reload();
  await workViewPage.waitForTaskList();
  // A new task goes to the top of the list.
  for (const [title, , shortSyntax] of [...TASKS].reverse()) {
    await workViewPage.addTask(`${title} ${shortSyntax}`.trim());
  }
  await waitForStatePersistence(page);
};

const eventOf = (dayPanel: Locator, title: string): Locator =>
  dayPanel
    .locator(`${CURRENT_PAGE} schedule-event:not(.custom-drag-preview)`)
    .filter({ hasText: title });

const boxOf = async (el: Locator): Promise<{ y: number; height: number }> =>
  (await el.boundingBox())!;

// Playwright retries a click on a task that a neighbour's resize edge covers, and
// scrolls it to another spot each time, down to the lower end of the window. A drag
// with the raw mouse needs room below it.
const centeredBoxOf = async (
  el: Locator,
): Promise<{ x: number; y: number; height: number }> => {
  await el.evaluate((node) => node.scrollIntoView({ block: 'center' }));
  return (await el.boundingBox())!;
};

const rowHeightOf = async (dayPanel: Locator): Promise<number> => {
  const { height } = await boxOf(dayPanel.locator(`${CURRENT_PAGE} .grid-container`));
  return height / (24 * 12);
};

const expectSeparateBlocksOnTheirTime = async (dayPanel: Locator): Promise<void> => {
  await expect(eventOf(dayPanel, 'Water plants')).toBeVisible();
  await expect(async () => {
    const rowHeight = await rowHeightOf(dayPanel);
    const first = await boxOf(eventOf(dayPanel, TASKS[0][0]));
    let minutesBefore = 0;
    let previousEnd = 0;
    for (const [title, minutes] of TASKS) {
      const box = await boxOf(eventOf(dayPanel, title));
      const startOffset = (minutesBefore / 5) * rowHeight;
      expect(Math.abs(box.y - first.y - startOffset), `${title} start`).toBeLessThan(1);
      expect(box.y, `${title} is clear of the task before`).toBeGreaterThan(previousEnd);
      previousEnd = box.y + box.height;
      minutesBefore += minutes;
    }
  }).toPass();
};

test.describe('Schedule: short tasks that follow each other', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('are separate blocks that can be used with the mouse', async ({
    page,
    workViewPage,
  }) => {
    await addTasks(page, workViewPage);
    await page.locator('.e2e-toggle-schedule-day-panel').first().click();
    const dayPanel = page.locator('right-panel schedule-day-panel');
    await expectSeparateBlocksOnTheirTime(dayPanel);

    // Between two other 5m tasks.
    const shortEvent = eventOf(dayPanel, 'Stretch');
    await shortEvent.click({ button: 'right' });
    await waitForMenuSettled(page);
    await expect(page.locator('.mat-mdc-menu-panel')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.mat-mdc-menu-panel')).toHaveCount(0);

    // Its lower edge resizes it. Dragged from 9:10 to 9:20, its end snaps to the
    // quarter hour, 9:15.
    const rowHeight = await rowHeightOf(dayPanel);
    await shortEvent.hover();
    const box = await centeredBoxOf(shortEvent);
    const lowerEdge = { x: box.x + 40, y: box.y + box.height - 1.5 };
    const twoRows = 2 * rowHeight;
    await page.mouse.move(lowerEdge.x, lowerEdge.y);
    await page.mouse.down();
    await page.mouse.move(lowerEdge.x, lowerEdge.y + twoRows, { steps: 8 });
    await page.mouse.up();
    await expect
      .poll(async () => (await readTask(page, 'Stretch')).timeEstimate)
      .toBe(10 * MINUTE);

    // The rest of it moves it.
    const moved = eventOf(dayPanel, 'Pay invoice');
    await expect(moved).toBeVisible();
    const start = await centeredBoxOf(moved);
    const grab = { x: start.x + 40, y: start.y + 2 };
    const twoHours = 24 * rowHeight;
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x, grab.y + twoHours, { steps: 25 });
    await expect(dayPanel.locator('schedule-event.custom-drag-preview')).toBeInViewport();
    await page.mouse.up();
    await expect
      .poll(async () => (await readTask(page, 'Pay invoice')).dueWithTime ?? 0)
      .toBeGreaterThan(AN_HOUR_LATER);

    // Its center can be on the resize edge already.
    await eventOf(dayPanel, 'Check mail').click();
    await expect(
      page.locator('task-detail-panel').filter({ hasText: 'Check mail' }),
    ).toBeVisible();
  });
});

test.describe('Schedule on a touch phone: short tasks that follow each other', () => {
  // isMobile makes Chromium report `pointer: coarse`, which starts the app in
  // touch intent: the long-press drag delay only applies then (see #9675).
  test.use({ viewport: { width: 1024, height: 900 }, hasTouch: true, isMobile: true });

  test('are separate blocks that can be used by touch', async ({
    page,
    workViewPage,
  }) => {
    await addTasks(page, workViewPage);
    // Back to touch intent, as on a real phone (the seeding used the mouse).
    await page.setViewportSize({ width: 390, height: 844 });
    await page.reload();
    await page.getByRole('button', { name: 'Panels', exact: true }).tap();
    await waitForMenuSettled(page);
    await page.locator('.e2e-toggle-schedule-day-panel').tap();
    const dayPanel = page.locator('bottom-panel-container schedule-day-panel');
    await expectSeparateBlocksOnTheirTime(dayPanel);

    // A long press opens the menu.
    // Android fires contextmenu while the finger is down; CDP touch does not.
    const pressed = eventOf(dayPanel, 'Stretch');
    await touchPan(page, pressed, 0, {
      holdMs: 700,
      steps: 0,
      beforeRelease: () =>
        pressed.dispatchEvent('contextmenu', { bubbles: true, cancelable: true }),
    });
    await waitForMenuSettled(page);
    await expect(page.locator('.mat-mdc-menu-panel')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('.mat-mdc-menu-panel')).toHaveCount(0);

    // A long press that moves on drags.
    await touchPan(page, eventOf(dayPanel, 'Pay invoice'), 0, {
      deltaY: 24 * (await rowHeightOf(dayPanel)),
      holdMs: 700,
    });
    await expect
      .poll(async () => (await readTask(page, 'Pay invoice')).dueWithTime ?? 0)
      .toBeGreaterThan(AN_HOUR_LATER);

    // Tapped between its neighbours: the browser picks the target for a finger, and
    // must not pick the block next to it.
    await eventOf(dayPanel, 'Stretch').tap();
    await expect(
      page.locator('task-detail-panel').filter({ hasText: 'Stretch' }),
    ).toBeVisible();
  });
});
