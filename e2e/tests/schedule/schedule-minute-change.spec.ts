import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { waitForMenuSettled } from '../../utils/waits';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
// In the morning, so all tasks fit into the rest of the day. Tomorrow, because the
// reminder worker keeps the real clock and would report a task placed before it.
const MORNING = new Date();
MORNING.setDate(MORNING.getDate() + 1);
MORNING.setHours(9, 0, 5, 0);

const readDueWithTime = (page: Page, title: string): Promise<number> =>
  page.evaluate((taskTitle) => {
    type Root = {
      tasks: { entities: Record<string, { title: string; dueWithTime?: number }> };
    };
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
    const task = Object.values(root.tasks.entities).find((t) =>
      t.title.endsWith(taskTitle),
    )!;
    return task.dueWithTime ?? 0;
  }, title);

test.describe('Schedule: when the minute changes', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  // Once the tracked task has used up its estimate, the tasks after it start later
  // with every minute.
  test('an open menu and a drag go on', async ({ page, workViewPage }) => {
    await page.clock.install({ time: MORNING });
    await page.goto('/#/tag/TODAY/tasks');
    await page.reload();
    await workViewPage.waitForTaskList();
    // A new task goes to the top of the list.
    await workViewPage.addTask('Follows 30m');
    await workViewPage.addTask('Dragged 30m');
    await workViewPage.addTask('Tracked 1m');
    const tracked = page.locator('task').filter({ hasText: 'Tracked' });
    await tracked.hover();
    await tracked.locator('.start-task-btn').click();
    await page.clock.runFor(2 * MINUTE);

    await page.getByRole('menuitem', { name: 'Schedule', exact: true }).click();
    const blocks = page.locator('schedule-week schedule-event:not(.custom-drag-preview)');
    const dragged = blocks.filter({ hasText: 'Dragged' });
    const follows = blocks.filter({ hasText: 'Follows' });
    await expect(follows).toBeVisible();
    const letAMinutePass = async (): Promise<void> => {
      // Its tooltip starts with its times.
      const before = (await follows.getAttribute('title'))!;
      await page.clock.runFor(MINUTE);
      await expect(follows).not.toHaveAttribute('title', before);
    };

    await dragged.click({ button: 'right' });
    await waitForMenuSettled(page);
    const menu = page.locator('.mat-mdc-menu-panel');
    await expect(menu).toBeVisible();
    await letAMinutePass();
    await expect(menu).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);

    await dragged.evaluate((el) => el.scrollIntoView({ block: 'center' }));
    const box = (await dragged.boundingBox())!;
    const grid = (await page.locator('schedule-week .grid-container').boundingBox())!;
    const hour = grid.height / 24;
    const grab = { x: box.x + 40, y: box.y + 5 };
    const drop = { x: grab.x, y: grab.y + hour + hour };
    await page.mouse.move(grab.x, grab.y);
    await page.mouse.down();
    await page.mouse.move(grab.x, grab.y + hour, { steps: 10 });
    const preview = page.locator('schedule-event.custom-drag-preview');
    await expect(preview).toBeVisible();
    await letAMinutePass();
    await page.mouse.move(drop.x, drop.y, { steps: 10 });
    await page.mouse.up();
    await expect(preview).toHaveCount(0);
    await expect
      .poll(() => readDueWithTime(page, 'Dragged'))
      .toBeGreaterThan(MORNING.getTime() + HOUR);
  });
});
