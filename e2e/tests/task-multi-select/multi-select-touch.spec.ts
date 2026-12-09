import { type Locator } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { waitForMenuSettled } from '../../utils/waits';

/**
 * Touch selection mode: entered from the task context menu (there is no
 * modifier key on touch), rows show a ring instead of the done toggle, a tap
 * toggles, the bar's ✕ leaves the mode.
 */

const BAR = 'task-multi-select-bar .bar';

test.describe('Task multi-select (touch)', () => {
  // isMobile makes Chromium report `pointer: coarse`, which puts detect-it in
  // touchOnly mode and InputIntentService in 'touch' intent from bootstrap.
  // The viewport stays desktop-sized so the shared add-task flow works.
  test.use({ viewport: { width: 1024, height: 900 }, hasTouch: true, isMobile: true });

  test('the context menu enters selection mode, taps toggle, ✕ leaves', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const first = `${testPrefix}-Touch One`;
    const second = `${testPrefix}-Touch Two`;
    await workViewPage.addTask(first);
    await workViewPage.addTask(second);
    const a = taskPage.getTaskByText(first);
    const b = taskPage.getTaskByText(second);
    const bar = page.locator(BAR);

    // The shared add-task flow clicks with a mouse, which switches the input
    // intent to 'mouse' on this hybrid-detected device; a touch pointerdown
    // (what InputIntentService listens for) switches it back, as a finger would.
    await page.evaluate(() =>
      window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' })),
    );
    await expect(page.locator('body')).toHaveClass(/isTouchPrimary/);

    // Open the row's context menu (the keyboard route to the same menu that
    // swipe-left opens) and pick the touch entry point. Menu items are inert
    // for 300ms after a touch open (#4436); tap() waits that out.
    await a.focus();
    await expect(a).toBeFocused();
    await page.keyboard.press('q');
    await waitForMenuSettled(page);
    await page
      .locator('.mat-mdc-menu-content')
      .getByRole('button', { name: 'Select several tasks' })
      .tap();

    await expect(bar).toContainText('1 selected');
    await expect(a).toHaveClass(/isTouchSelectionMode/);
    await expect(a.locator('.select-ring.isOn')).toHaveCount(1);
    await expect(b.locator('.select-ring')).toHaveCount(1);
    await expect(page.locator('task done-toggle')).toHaveCount(0);

    await b.tap();
    await expect(bar).toContainText('2 selected');
    await expect(b.locator('.select-ring.isOn')).toHaveCount(1);

    // Deselecting the last task ends the mode.
    await a.tap();
    await expect(bar).toContainText('1 selected');
    await b.tap();
    await expect(bar).toBeHidden();
    await expect(page.locator('task .select-ring')).toHaveCount(0);
    await expect(page.locator('task done-toggle')).toHaveCount(2);

    // A completed action ends the mode as well.
    await a.focus();
    await page.keyboard.press('q');
    await waitForMenuSettled(page);
    await page
      .locator('.mat-mdc-menu-content')
      .getByRole('button', { name: 'Select several tasks' })
      .tap();
    await b.tap();
    await expect(bar).toContainText('2 selected');
    await bar.getByRole('button', { name: 'Actions' }).tap();
    await waitForMenuSettled(page);
    await page
      .locator('.mat-mdc-menu-content button', { hasText: 'Mark as completed' })
      .tap();
    await expect(
      page.locator('.task-list-inner[data-id="DONE"] > task.isDone'),
    ).toHaveCount(2);
    await expect(bar).toBeHidden();
    await expect(page.locator('task .select-ring')).toHaveCount(0);
    await expect(page.locator('.mat-mdc-menu-panel')).toHaveCount(0);
  });

  test('the tag menu stays open for several toggles and ends the mode on close (#11943)', async ({
    page,
    workViewPage,
    taskPage,
    tagPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const tagOne = `${testPrefix}-Tag One`;
    const tagTwo = `${testPrefix}-Tag Two`;
    await tagPage.createTag(tagOne);
    await tagPage.createTag(tagTwo);
    const first = `${testPrefix}-Tags One`;
    const second = `${testPrefix}-Tags Two`;
    await workViewPage.addTask(first);
    await workViewPage.addTask(second);
    const a = taskPage.getTaskByText(first);
    const b = taskPage.getTaskByText(second);
    const bar = page.locator(BAR);
    const panels = page.locator('.mat-mdc-menu-panel');

    await page.evaluate(() =>
      window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' })),
    );
    await expect(page.locator('body')).toHaveClass(/isTouchPrimary/);
    await a.focus();
    await page.keyboard.press('q');
    await waitForMenuSettled(page);
    await page
      .locator('.mat-mdc-menu-content')
      .getByRole('button', { name: 'Select several tasks' })
      .tap();
    await b.tap();
    await expect(bar).toContainText('2 selected');

    await bar.getByRole('button', { name: 'Actions' }).tap();
    await waitForMenuSettled(page);
    await page.locator('.mat-mdc-menu-content button', { hasText: 'Toggle tags' }).tap();
    await waitForMenuSettled(page);
    const tagButton = (title: string): Locator =>
      page.locator('.mat-mdc-menu-content button', { hasText: title });

    // The first toggle used to end the mode, which removed the bar and closed
    // the bulk menu, while the tag submenu stayed on screen with no way out.
    await tagButton(tagOne).tap();
    await expect(a.locator('tag', { hasText: tagOne })).toBeVisible();
    await expect(b.locator('tag', { hasText: tagOne })).toBeVisible();
    await expect(bar).toContainText('2 selected');
    await expect(panels).toHaveCount(2);

    await tagButton(tagTwo).tap();
    await expect(a.locator('tag', { hasText: tagTwo })).toBeVisible();
    await expect(b.locator('tag', { hasText: tagTwo })).toBeVisible();

    // Tapping outside closes the menu; that ends the mode, as any completed
    // action does.
    await page.touchscreen.tap(5, 5);
    await expect(panels).toHaveCount(0);
    await expect(bar).toBeHidden();
    await expect(page.locator('task .select-ring')).toHaveCount(0);
  });

  test('removing the tag of the current view from every selected task closes the tag menu (#11943)', async ({
    page,
    workViewPage,
    taskPage,
    tagPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const tag = `${testPrefix}-View Tag`;
    await tagPage.createTag(tag);
    const first = `${testPrefix}-View One`;
    const second = `${testPrefix}-View Two`;
    await workViewPage.addTask(first);
    await workViewPage.addTask(second);
    await tagPage.assignTagToTask(taskPage.getTaskByText(first), tag);
    await tagPage.assignTagToTask(taskPage.getTaskByText(second), tag);
    const bar = page.locator(BAR);
    const panels = page.locator('.mat-mdc-menu-panel');
    const enterTouchSelection = async (): Promise<void> => {
      await page.evaluate(() =>
        window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' })),
      );
      await expect(page.locator('body')).toHaveClass(/isTouchPrimary/);
      await taskPage.getTaskByText(first).focus();
      await page.keyboard.press('q');
      await waitForMenuSettled(page);
      await page
        .locator('.mat-mdc-menu-content')
        .getByRole('button', { name: 'Select several tasks' })
        .tap();
      await taskPage.getTaskByText(second).tap();
      await expect(bar).toContainText('2 selected');
    };

    // The work view re-mounts its content on a context switch, and the old rows
    // stay in the DOM until their fade-out ends. Before that, the old row alone
    // matches the locator, so a count check can pass on it, and a menu opened
    // from it closes when it unmounts. Wait for that exact element to go.
    const oldRow = await taskPage.getTaskByText(first).elementHandle();
    await page.locator('[role="treeitem"]').filter({ hasText: tag }).first().click();
    await expect(page).toHaveURL(/#\/tag\//);
    // 'hidden' is not enough: a collapsing row counts as hidden while still attached.
    await page.waitForFunction((el) => !el?.isConnected, oldRow);
    await expect(taskPage.getTaskByText(first)).toHaveCount(1);
    await expect(taskPage.getTaskByText(second)).toHaveCount(1);

    await enterTouchSelection();
    await bar.getByRole('button', { name: 'Actions' }).tap();
    await waitForMenuSettled(page);
    await page.locator('.mat-mdc-menu-content button', { hasText: 'Toggle tags' }).tap();
    await waitForMenuSettled(page);

    // The tag is removed from both tasks, so they leave the view, the selection
    // empties and the bar goes away while the menus are open. The tag submenu
    // must not stay behind.
    await page.locator('.mat-mdc-menu-content button', { hasText: tag }).tap();
    await expect(taskPage.getTaskByText(first)).toBeHidden();
    await expect(taskPage.getTaskByText(second)).toBeHidden();
    await expect(bar).toBeHidden();
    await expect(panels).toHaveCount(0);

    // Nothing is left pending: closing the bulk menu without an action keeps
    // the next touch selection.
    await page.goto('/#/tag/TODAY/tasks');
    await workViewPage.waitForTaskList();
    await expect(taskPage.getTaskByText(first)).toHaveCount(1);
    await expect(taskPage.getTaskByText(second)).toHaveCount(1);
    await enterTouchSelection();
    await bar.getByRole('button', { name: 'Actions' }).tap();
    await waitForMenuSettled(page);
    await page.touchscreen.tap(5, 5);
    await expect(panels).toHaveCount(0);
    await expect(bar).toContainText('2 selected');
  });

  test('mobile planner swipe menu enables tap selection and pauses dragging', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const first = `${testPrefix}-Planner One`;
    const second = `${testPrefix}-Planner Two`;
    await workViewPage.addTask(first);
    await workViewPage.addTask(second);
    await page.locator('magic-side-nav a[href="#/planner"]').click();
    await page.setViewportSize({ width: 390, height: 844 });
    const a = page.locator('planner-task').filter({ hasText: first });
    const b = page.locator('planner-task').filter({ hasText: second });
    await expect(a).toBeVisible();
    await a.scrollIntoViewIfNeeded();

    // Use native touch input for menu entry and disabled swipe behavior.
    const swipe = async (task: Locator, direction: 'left' | 'right'): Promise<void> => {
      await task.scrollIntoViewIfNeeded();
      const box = await task.boundingBox();
      if (!box) throw new Error('Planner task has no bounding box');
      const cdp = await page.context().newCDPSession(page);
      const sign = direction === 'left' ? -1 : 1;
      const startOffset = box.width * (direction === 'left' ? 0.8 : 0.3);
      const halfHeight = box.height / 2;
      const x = box.x + startOffset;
      const y = box.y + halfHeight;
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x, y }],
      });
      for (let step = 1; step <= 5; step++) {
        const distance = sign * box.width * 0.1 * step;
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x: x + distance, y }],
        });
      }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await cdp.detach();
    };
    await swipe(a, 'left');
    await waitForMenuSettled(page);
    await page
      .locator('.mat-mdc-menu-content')
      .getByRole('button', { name: 'Select several tasks' })
      .tap();

    const bar = page.locator(BAR);
    await expect(bar).toContainText('1 selected');
    await expect(a).toHaveClass(/isMultiSelected/);
    await expect(a).toHaveClass(/cdk-drag-disabled/);
    await expect(b).toHaveClass(/cdk-drag-disabled/);
    await expect(a.locator('done-toggle')).toHaveCount(0);
    await expect(b.locator('done-toggle')).toHaveCount(0);
    await swipe(b, 'right');
    // Swipe completion and the task-done animation dispatch after 200ms each.
    await page.waitForTimeout(600);
    await expect(b).not.toHaveClass(/isDone/);
    await expect(bar).toContainText('1 selected');
    await b.locator('.title').tap();
    await expect(bar).toContainText('2 selected');
    await expect(b).toHaveClass(/isMultiSelected/);
    await expect(page.locator('task-detail-panel')).toBeHidden();

    await a.locator('.title').tap();
    await expect(bar).toContainText('1 selected');
    await b.locator('.title').tap();
    await expect(bar).toBeHidden();
    await expect(a).not.toHaveClass(/cdk-drag-disabled/);
    await expect(b).not.toHaveClass(/cdk-drag-disabled/);
    await expect(a.locator('done-toggle')).toBeVisible();
    await expect(page.locator('task-detail-panel')).toBeHidden();
  });
});
