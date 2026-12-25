import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';

interface TestTask {
  id: string;
  title: string;
  dueDay?: string;
  dueWithTime?: number;
  remindAt?: number;
  deadlineDay?: string;
  timeEstimate: number;
}

const taskState = (
  page: Page,
  title: string,
  changes?: Partial<TestTask>,
): Promise<TestTask> =>
  page.evaluate(
    ({ title: taskTitle, changes: taskChanges }) => {
      type Root = { tasks: { entities: Record<string, TestTask> } };
      const store = (
        window as unknown as {
          __e2eTestHelpers: {
            store: {
              subscribe: (f: (root: Root) => void) => { unsubscribe: () => void };
              dispatch: (action: unknown) => void;
            };
          };
        }
      ).__e2eTestHelpers.store;
      let root!: Root;
      store.subscribe((value) => (root = value)).unsubscribe();
      const task = Object.values(root.tasks.entities).find(
        (item) => item.title === taskTitle,
      )!;
      if (taskChanges) {
        store.dispatch({
          type: '[Task Shared] updateTask',
          task: { id: task.id, changes: taskChanges },
          meta: {
            isPersistent: true,
            entityType: 'TASK',
            entityId: task.id,
            opType: 'UPD',
          },
        });
      }
      return task;
    },
    { title, changes },
  );

const centerOf = ({
  x,
  y,
  width,
  height,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
}): { x: number; y: number } => {
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  return { x: x + halfWidth, y: y + halfHeight };
};

const drag = async (page: Page, task: Locator, x: number, y: number): Promise<void> => {
  const box = (await task.boundingBox())!;
  const { x: fromX, y: fromY } = centerOf(box);
  await page.mouse.move(fromX, fromY);
  await page.mouse.down();
  await page.mouse.move(fromX + 7, fromY);
  await page.mouse.move(x, y, { steps: 7 });
  await page.mouse.up();
};

const cell = (page: Page, day: string): Locator =>
  page.locator(`schedule-month .month-day-cell[data-day="${day}"]`);

const moveToCell = async (page: Page, task: Locator, target: Locator): Promise<void> => {
  const box = (await target.boundingBox())!;
  const { x, y } = centerOf(box);
  await drag(page, task, x, y);
};

const getMonthDays = async (page: Page): Promise<string[]> => {
  await page.getByRole('menuitem', { name: 'Schedule', exact: true }).click();
  await page.getByRole('button', { name: 'View Month' }).click();
  const days = page.locator('schedule-month .month-day-cell:not(.other-month)[data-day]');
  await expect(days.first()).toBeVisible();
  const today = await page
    .locator('schedule-month .month-day-cell.today')
    .getAttribute('data-day');
  const getFutureDays = async (): Promise<string[]> =>
    (
      await days.evaluateAll((items) =>
        items.map((item) => item.getAttribute('data-day')!),
      )
    ).filter((day) => day > today!);
  let futureDays = await getFutureDays();
  if (futureDays.length < 2) {
    const before = await days.first().getAttribute('data-day');
    await page.getByRole('button', { name: 'Next Month' }).click();
    await expect(days.first()).not.toHaveAttribute('data-day', before!);
    futureDays = await getFutureDays();
  }
  return futureDays;
};

test.describe('Schedule month task drag', () => {
  test.use({ viewport: { width: 1280, height: 920 } });

  test('moves an untimed task to a different day, but not within its own cell or outside the grid', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    const title = `${testPrefix}-move plan`;
    await workViewPage.addTask(title);
    const [sourceDay, targetDay] = await getMonthDays(page);
    await taskState(page, title, { dueDay: sourceDay, timeEstimate: 60 * 60 * 1000 });
    const task = cell(page, sourceDay)
      .locator('schedule-event')
      .filter({ hasText: title });
    await expect(task).toBeVisible();
    await moveToCell(page, task, cell(page, sourceDay));
    expect((await taskState(page, title)).dueDay).toBe(sourceDay);
    await drag(page, task, 4, 4);
    await expect(task).toBeVisible();
    expect((await taskState(page, title)).dueDay).toBe(sourceDay);

    const target = cell(page, targetDay);
    await moveToCell(page, task, target);
    await expect(
      target.locator('schedule-event').filter({ hasText: title }),
    ).toBeVisible();
    await expect(task).toHaveCount(0);
    expect(await taskState(page, title)).toMatchObject({
      dueDay: targetDay,
      timeEstimate: 60 * 60 * 1000,
    });
    expect((await taskState(page, title)).dueWithTime).toBeUndefined();
  });

  test('moves a timed task without changing its clock time, reminder lead, estimate, or deadline', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    const title = `${testPrefix}-timed move`;
    await workViewPage.addTask(title);
    const [sourceDay, targetDay] = await getMonthDays(page);
    const dueWithTime = await page.evaluate(
      (day) => new Date(`${day}T09:30:00`).getTime(),
      sourceDay,
    );
    const leadMs = 30 * 60 * 1000;
    await taskState(page, title, {
      dueWithTime,
      remindAt: dueWithTime - leadMs,
      deadlineDay: sourceDay,
      timeEstimate: 75 * 60 * 1000,
    });
    const task = cell(page, sourceDay)
      .locator('schedule-event')
      .filter({ hasText: title });
    await expect(task).toBeVisible();
    const target = cell(page, targetDay);
    await moveToCell(page, task, target);
    await expect(
      target.locator('schedule-event').filter({ hasText: title }),
    ).toBeVisible();
    const newTime = await page.evaluate(
      (day) => new Date(`${day}T09:30:00`).getTime(),
      targetDay,
    );
    expect(await taskState(page, title)).toMatchObject({
      dueWithTime: newTime,
      remindAt: newTime - leadMs,
      deadlineDay: sourceDay,
      timeEstimate: 75 * 60 * 1000,
    });
    const deadlineBadge = cell(page, sourceDay).locator('.deadline-badge');
    await deadlineBadge.focus();
    await expect(deadlineBadge).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(deadlineBadge).not.toBeFocused();
  });

  test('keeps a late-night task visible when dropped on the last displayed day', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    const title = `${testPrefix}-late on final cell`;
    await page.evaluate(() => {
      const store = (
        window as unknown as {
          __e2eTestHelpers: { store: { dispatch: (action: unknown) => void } };
        }
      ).__e2eTestHelpers.store;
      store.dispatch({
        type: '[Global Config] Update Global Config Section',
        sectionKey: 'misc',
        sectionCfg: { startOfNextDayTime: '04:00' },
        isSkipSnack: true,
        meta: {
          isPersistent: true,
          entityType: 'GLOBAL_CONFIG',
          entityId: 'misc',
          opType: 'UPD',
        },
      });
    });
    await workViewPage.addTask(title);
    const [sourceDay] = await getMonthDays(page);
    const lastCell = page.locator('schedule-month .month-day-cell[data-day]').last();
    const targetDay = (await lastCell.getAttribute('data-day'))!;
    const atLateNight = (day: string): Promise<number> =>
      page.evaluate((date) => {
        const late = new Date(`${date}T02:00:00`);
        late.setDate(late.getDate() + 1);
        return late.getTime();
      }, day);
    await taskState(page, title, {
      dueWithTime: await atLateNight(sourceDay),
      timeEstimate: 60 * 60 * 1000,
    });
    const task = cell(page, sourceDay)
      .locator('schedule-event')
      .filter({ hasText: title });
    await expect(task).toBeVisible();
    await moveToCell(page, task, lastCell);
    const targetTimestamp = await atLateNight(targetDay);
    await expect
      .poll(async () => (await taskState(page, title)).dueWithTime)
      .toBe(targetTimestamp);
    await expect(
      lastCell.locator('schedule-event').filter({ hasText: title }),
    ).toBeVisible();
  });
});

test.describe('Schedule month on a hybrid device', () => {
  test.use({
    contextOptions: { hasTouch: true, viewport: { width: 1280, height: 920 } },
  });

  test('supports mouse drag but opens details without dragging by touch', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    const title = `${testPrefix}-hybrid task`;
    await workViewPage.addTask(title);
    const [sourceDay, targetDay] = await getMonthDays(page);
    await taskState(page, title, { dueDay: sourceDay, timeEstimate: 60 * 60 * 1000 });
    const sourceTask = cell(page, sourceDay)
      .locator('schedule-event')
      .filter({ hasText: title });
    const targetTask = cell(page, targetDay)
      .locator('schedule-event')
      .filter({ hasText: title });
    await expect(sourceTask).toBeVisible();
    await sourceTask.hover();
    await expect(sourceTask).not.toHaveClass(/cdk-drag-disabled/);
    await moveToCell(page, sourceTask, cell(page, targetDay));
    await expect(targetTask).toBeVisible();
    expect((await taskState(page, title)).dueDay).toBe(targetDay);

    await targetTask.tap();
    await expect(targetTask).toHaveClass(/cdk-drag-disabled/);
    await expect(page.locator('task-detail-panel')).toBeVisible();
    expect((await taskState(page, title)).dueDay).toBe(targetDay);
  });
});
