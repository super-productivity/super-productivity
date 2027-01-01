import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import {
  addFamily,
  expectOutline,
  indent,
  openInbox,
  rowOf,
} from '../../utils/nested-subtask-sync';
import { touchPan } from '../../utils/touch-pan';

type DropOptions = { at?: number; isCancelled?: boolean };

/** Long-presses the row of `source` and takes it to `at` (0 top, 1 bottom) of `target`. */
const dragWithFinger = async (
  page: Page,
  [source, target]: [string, Locator],
  { at = 0.5, isCancelled }: DropOptions = {},
): Promise<void> => {
  // The setup used a mouse; a finger on the page switches back to touch.
  await page.evaluate(() =>
    window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' })),
  );
  await expect(page.locator('body')).toHaveClass(/isTouchPrimary/);
  const line = rowOf({ page }, source).locator('.first-line').first();
  const from = await line.boundingBox();
  const to = await target.boundingBox();
  if (!from || !to) throw new Error('Missing row or drop target');
  const halfHeight = from.height / 2;
  const offset = { x: to.width / 2, y: to.height * at };
  const start = { x: from.x + 120, y: from.y + halfHeight };
  await touchPan(page, line, to.x + offset.x - start.x, {
    start,
    deltaY: to.y + offset.y - start.y,
    steps: 25,
    // Longer than DRAG_DELAY_FOR_TOUCH; before that a move scrolls the page.
    holdMs: 700,
    beforeRelease: () => expect(page.locator('.cdk-drag-preview')).toBeAttached(),
    isCancelled,
  });
  await expect(page.locator('.cdk-drag-preview, .cdk-drag-placeholder')).toHaveCount(0);
};

test.describe('Dragging tasks with a finger', () => {
  // isMobile makes Chromium report `pointer: coarse`, as on Android and iOS. The
  // viewport stays desktop-sized so the shared add-task flow works.
  test.use({ viewport: { width: 1024, height: 900 }, hasTouch: true, isMobile: true });

  // Which subtask list takes a drop depends on the pointer position the app tracks
  // itself, so it has to follow a finger as it follows the mouse.
  test('moves a subtask into a group and to another main task', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    const client = { page, workView: workViewPage };
    const id = (name: string): string => `${name}-${testPrefix}`;
    await workViewPage.waitForTaskList();
    await addFamily(client, id('R'), ['M', 'G', 'H', 'X'].map(id));
    await indent(client, id('G'));
    await indent(client, id('H'));
    await addFamily(client, id('Q'), ['S'].map(id));

    const drag = (source: string, target: string, isCancelled = false): Promise<void> =>
      dragWithFinger(
        page,
        [id(source), rowOf(client, id(target)).locator('.first-line').first()],
        { at: 0.2, isCancelled },
      );

    // The system takes over the touch, e.g. for a call: nothing was dropped.
    const before = ['Q', '  S', 'R', '  M', '    G', '    H', '  X'];
    await drag('X', 'H', true);
    await expectOutline(client, testPrefix, before);

    await drag('X', 'H');
    const inGroup = ['Q', '  S', 'R', '  M', '    G', '    X', '    H'];
    await expectOutline(client, testPrefix, inGroup);
    await drag('X', 'S');
    const inOther = ['Q', '  X', '  S', 'R', '  M', '    G', '    H'];
    await expectOutline(client, testPrefix, inOther);
  });

  test('moves a task to a project only if the touch was not cancelled', async ({
    page,
    workViewPage,
    projectPage,
    testPrefix,
  }) => {
    const client = { page, workView: workViewPage };
    const title = `T-${testPrefix}`;
    await workViewPage.waitForTaskList();
    await projectPage.createProject('Drag target');
    await openInbox(client);
    await workViewPage.addTask(title);
    const project = page
      .locator('nav-item[data-project-id]')
      .filter({ hasText: 'Drag target' })
      .first();
    await expect(project).toBeVisible();

    await dragWithFinger(page, [title, project], { isCancelled: true });
    await expectOutline(client, testPrefix, ['T']);
    await dragWithFinger(page, [title, project]);
    await expectOutline(client, testPrefix, []);
  });

  test('schedules a task in the day panel only if the touch was not cancelled', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    const client = { page, workView: workViewPage };
    const title = `T-${testPrefix}`;
    await workViewPage.waitForTaskList();
    await openInbox(client);
    await workViewPage.addTask(title);
    await page.locator('.e2e-toggle-schedule-day-panel').first().click();
    const dayPanel = page.locator('schedule-day-panel');
    await expect(dayPanel.locator('schedule-week')).toBeVisible();
    const scheduled = dayPanel.locator('schedule-event').filter({ hasText: title });
    // The panel is as tall as the day and scrolled to the current time, so its own
    // middle (noon) can be off screen; its scroll container never is.
    const visibleDay = page.locator('.side-inner').filter({ has: dayPanel });

    await dragWithFinger(page, [title, visibleDay], { isCancelled: true });
    await expect(scheduled).toHaveCount(0);
    await dragWithFinger(page, [title, visibleDay]);
    await expect(scheduled).toHaveCount(1);
  });
});
