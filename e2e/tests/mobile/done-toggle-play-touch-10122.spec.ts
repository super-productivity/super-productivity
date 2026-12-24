import { type Locator, type Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { touchPan } from '../../utils/touch-pan';
import { waitForMenuSettled } from '../../utils/waits';

/**
 * #10122: on touch, tapping the box at the left of a task row marks the task
 * done, except on the task being tracked: its triangle pauses tracking, as the
 * hover pause button is out of reach. A mouse click on the box always marks the
 * task done.
 */

// The shared add-task flow clicks with a mouse; a touch pointerdown switches
// the input intent back to touch, as a finger would.
const switchToTouch = async (page: Page): Promise<void> => {
  await page.evaluate(() =>
    window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' })),
  );
  await expect(page.locator('body')).toHaveClass(/isTouchPrimary/);
};

const switchToMouse = async (page: Page): Promise<void> => {
  await page.evaluate(() =>
    window.dispatchEvent(new PointerEvent('pointermove', { pointerType: 'mouse' })),
  );
  await expect(page.locator('body')).toHaveClass(/isMousePrimary/);
};

/** Swipes the row left and starts tracking from the task menu. */
const startTrackingFromMenu = async (page: Page, task: Locator): Promise<void> => {
  const rowBox = await task.boundingBox();
  if (!rowBox) throw new Error('task row has no bounding box');
  await touchPan(page, task, rowBox.width * -0.5);
  await page.getByRole('menuitem', { name: 'Start tracking time' }).tap();
  await expect(task).toHaveClass(/isCurrent/);
};

// A done row moves to the done list; its old copy stays in the DOM while the
// leave animation runs.
const expectDone = async (page: Page, title: string): Promise<void> => {
  await expect(page.locator('task.isDone', { hasText: title })).toHaveCount(1);
};

test.describe('Done box on touch #10122', () => {
  // isMobile makes Chromium report `pointer: coarse`, as on a phone or tablet.
  test.use({ viewport: { width: 1024, height: 900 }, hasTouch: true, isMobile: true });

  test('a tap completes a task that is not being tracked', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-Tick me off`;
    await workViewPage.addTask(title);
    const box = taskPage.getTaskByText(title).locator('done-toggle').first();
    await switchToTouch(page);
    await expect(box).toHaveRole('checkbox');
    await expect(box).toHaveAttribute('aria-checked', 'false');
    await expect(box.locator('.play-indicator')).toHaveCount(0);

    await box.tap();
    await expectDone(page, title);
    await expect(page.locator('task.isCurrent')).toHaveCount(0);
  });

  test('a tap on the running task pauses it without completing', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-Pause me`;
    await workViewPage.addTask(title);
    const task = taskPage.getTaskByText(title);
    const box = task.locator('done-toggle').first();
    await switchToTouch(page);
    await startTrackingFromMenu(page, task);

    await expect(box).toHaveRole('button');
    await expect(box).toHaveAccessibleName('Pause tracking time');
    await expect(box).not.toHaveAttribute('aria-checked');
    await box.tap();
    await expect(task).not.toHaveClass(/isCurrent/);
    await expect(task).not.toHaveClass(/isDone/);
    await expect(box).toHaveRole('checkbox');
  });

  test('follows live switches between mouse and touch', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-Hybrid`;
    await workViewPage.addTask(title);
    const task = taskPage.getTaskByText(title);
    const box = task.locator('done-toggle').first();
    await switchToTouch(page);
    await startTrackingFromMenu(page, task);

    // Mouse to touch: the tap's own pointerdown flips the intent first.
    await switchToMouse(page);
    await expect(box).toHaveRole('checkbox');
    await box.tap();
    await expect(page.locator('body')).toHaveClass(/isTouchPrimary/);
    await expect(task).not.toHaveClass(/isCurrent/);
    await expect(task).not.toHaveClass(/isDone/);

    // Touch to mouse: a click completes even the task being tracked.
    await startTrackingFromMenu(page, task);
    await switchToMouse(page);
    await expect(box).toHaveRole('checkbox');
    await box.click();
    await expectDone(page, title);
  });

  // Screen readers take one-finger swipes for themselves, and the triangle only
  // pauses, so the menu of the running task offers completing it by tap.
  test('the menu of the running task offers marking it done', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-Menu done`;
    await workViewPage.addTask(title);
    const task = taskPage.getTaskByText(title);
    await switchToTouch(page);
    await startTrackingFromMenu(page, task);

    // On touch, tapping the title opens the detail panel and its task menu.
    await task.locator('.title-and-tags-wrapper').first().tap();
    const moreBtn = page.locator('task-detail-panel .task-detail-more-btn');
    await moreBtn.tap();
    await waitForMenuSettled(page);
    await page.locator('.mat-mdc-menu-content .e2e-toggle-done-btn').tap();

    await expectDone(page, title);
  });

  test('swiping right still marks the task done', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-Swipe done`;
    await workViewPage.addTask(title);
    const task = taskPage.getTaskByText(title);
    await switchToTouch(page);

    const rowBox = await task.boundingBox();
    if (!rowBox) throw new Error('task row has no bounding box');
    // Start right of the done box, on the title.
    const offsetX = rowBox.width * 0.3;
    const halfHeight = rowBox.height / 2;
    await touchPan(page, task, rowBox.width * 0.5, {
      start: { x: rowBox.x + offsetX, y: rowBox.y + halfHeight },
    });
    await expectDone(page, title);
  });
});
