import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';

interface TaskDue {
  dueDay?: string | null;
  dueWithTime?: number | null;
}

const readDue = (page: Page, title: string): Promise<TaskDue> =>
  page.evaluate((taskTitle) => {
    type Root = {
      tasks: {
        entities: Record<
          string,
          { title: string; dueDay?: string | null; dueWithTime?: number | null }
        >;
      };
    };
    const store = (
      window as unknown as {
        __e2eTestHelpers: {
          store: {
            subscribe: (f: (root: Root) => void) => { unsubscribe: () => void };
          };
        };
      }
    ).__e2eTestHelpers.store;
    let root!: Root;
    store.subscribe((value) => (root = value)).unsubscribe();
    const task = Object.values(root.tasks.entities).find((t) =>
      t.title.startsWith(taskTitle),
    )!;
    return { dueDay: task.dueDay, dueWithTime: task.dueWithTime };
  }, title);

test.describe('Schedule: Shift-dropping a block', () => {
  test('onto a timed block plans the task for that day', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await page.getByRole('menuitem', { name: 'Schedule', exact: true }).click();
    // A day far enough ahead that no reminder pops up during the test.
    const col = page.locator('schedule-week .col:not(.end-of-day)[data-day]').last();
    const day = await col.getAttribute('data-day');

    const addTimedTask = async (title: string, heightShare: number): Promise<void> => {
      await col.click({
        position: {
          x: await col.evaluate((el) => el.clientWidth - 5),
          y: await col.evaluate((el, share) => el.clientHeight * share, heightShare),
        },
      });
      const input = page.getByRole('combobox', { name: 'Schedule task...' });
      // "1h" is short syntax for a one-hour estimate and leaves the title.
      await input.fill(`${title} 1h`);
      await input.press('Enter');
      await expect(
        page.locator('schedule-event.ScheduledTask').filter({ hasText: title }),
      ).toBeVisible();
    };
    await addTimedTask('Shift target', 0.3);
    await addTimedTask('Shift dragged', 0.5);

    const dragged = page
      .locator('schedule-event.ScheduledTask')
      .filter({ hasText: 'Shift dragged' });
    const target = page
      .locator('schedule-event.ScheduledTask')
      .filter({ hasText: 'Shift target' });
    await dragged.scrollIntoViewIfNeeded();
    const from = (await dragged.boundingBox())!;
    const to = (await target.boundingBox())!;
    const centerOf = (box: typeof to): { x: number; y: number } => {
      const halfWidth = box.width / 2;
      const halfHeight = box.height / 2;
      return { x: box.x + halfWidth, y: box.y + halfHeight };
    };
    const start = { x: centerOf(from).x, y: from.y + 10 };
    const end = centerOf(to);

    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x, start.y + 10, { steps: 3 });
    await page.keyboard.down('Shift');
    await page.mouse.move(end.x, end.y, { steps: 25 });
    await expect(page.locator('schedule-event.custom-drag-preview')).toBeVisible();
    await page.mouse.up();
    await page.keyboard.up('Shift');

    await expect
      .poll(async () => (await readDue(page, 'Shift dragged')).dueWithTime ?? null)
      .toBeNull();
    expect(await readDue(page, 'Shift dragged')).toEqual(
      expect.objectContaining({ dueDay: day }),
    );
    await expect(
      page.locator('schedule-event').filter({ hasText: 'Shift dragged' }),
    ).toBeVisible();
  });
});
