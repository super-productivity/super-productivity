import { expect, test } from '../../fixtures/test.fixture';
import { waitForMenuSettled } from '../../utils/waits';

/**
 * #10835: the task detail panel's ⋮ (more actions) button was only rendered
 * below the xs breakpoint, so touch devices wider than that (phone in
 * landscape, tablets) had no visible way to reach the task menu.
 */

const VIEWPORTS = [
  { name: 'phone portrait', width: 390, height: 844 },
  { name: 'phone landscape', width: 844, height: 390 },
  { name: 'tablet', width: 800, height: 1280 },
];

for (const vp of VIEWPORTS) {
  test.describe(`Task detail menu on touch (${vp.name}) #10835`, () => {
    // isMobile makes Chromium report `pointer: coarse`, which puts detect-it in
    // touchOnly mode, as on an Android/iOS device. The viewport starts
    // desktop-sized so the shared add-task flow works, then shrinks.
    test.use({ viewport: { width: 1024, height: 900 }, hasTouch: true, isMobile: true });

    test('shows the more-actions button and opens the task menu', async ({
      page,
      workViewPage,
      taskPage,
      testPrefix,
    }) => {
      await workViewPage.waitForTaskList();
      const title = `${testPrefix}-Menu Task`;
      await workViewPage.addTask(title);
      const task = taskPage.getTaskByText(title);
      await page.setViewportSize({ width: vp.width, height: vp.height });

      // The shared add-task flow clicks with a mouse; a touch pointerdown
      // switches the input intent back to touch, as a finger would.
      await page.evaluate(() =>
        window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' })),
      );
      await expect(page.locator('body')).toHaveClass(/isTouchPrimary/);

      // On touch, tapping the title opens the detail panel.
      await task.locator('.title-and-tags-wrapper').first().tap();
      await expect(page.locator('task-detail-panel .task-title-wrapper')).toBeVisible();
      const moreBtn = page.locator('task-detail-panel .task-detail-more-btn');
      await expect(moreBtn).toBeVisible();

      await moreBtn.tap();
      await waitForMenuSettled(page);
      await expect(page.locator('.mat-mdc-menu-content').first()).toBeVisible();
    });
  });
}

test.describe('Task detail menu on desktop #10835', () => {
  test.use({ viewport: { width: 1280, height: 900 } });

  test('keeps the side panel header free of the more-actions button', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-Desktop Task`;
    await workViewPage.addTask(title);
    await taskPage.openTaskDetail(taskPage.getTaskByText(title));

    await expect(page.locator('task-detail-panel .task-title-wrapper')).toBeVisible();
    await expect(page.locator('task-detail-panel .task-detail-more-btn')).toHaveCount(0);
  });
});

test.describe('Quick time shortcuts on touch', () => {
  test.use({ viewport: { width: 1024, height: 900 }, hasTouch: true, isMobile: true });

  test('schedules a task by holding a date and dragging to a time', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-Quick time drag`;
    await workViewPage.addTask(title);
    const task = taskPage.getTaskByText(title);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.evaluate(() =>
      window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' })),
    );

    await task.locator('.title-and-tags-wrapper').first().tap();
    await expect(page.locator('task-detail-panel .task-title-wrapper')).toBeVisible();
    await page.locator('task-detail-panel .task-detail-more-btn').tap();
    await waitForMenuSettled(page);

    const timeRow = page.locator('.mat-mdc-menu-content .quick-time-access');
    await expect(timeRow).toBeHidden();
    const tomorrow = page
      .locator('.mat-mdc-menu-content .quick-access:not(.quick-time-access)')
      .getByRole('button', { name: 'Tomorrow', exact: true });
    const sourceBox = (await tomorrow.boundingBox())!;
    await page.mouse.move(
      sourceBox.x + Math.floor(sourceBox.width / 2),
      sourceBox.y + Math.floor(sourceBox.height / 2),
    );
    // Moving the mouse sets input intent to mouse; restore touch intent so the
    // CDK drag uses its 500ms touch hold before starting.
    await page.evaluate(() =>
      window.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch' })),
    );
    await expect(page.locator('body')).toHaveClass(/isTouchPrimary/);
    await page.mouse.down();
    // cdkDragStartDelay is 500ms for touch; the hold distinguishes a drag from a tap.
    await page.waitForTimeout(600);
    await expect(timeRow).toBeVisible();

    const morning = timeRow.getByRole('button', { name: 'Morning', exact: true });
    const targetBox = (await morning.boundingBox())!;
    await page.mouse.move(
      targetBox.x + Math.floor(targetBox.width / 2),
      targetBox.y + Math.floor(targetBox.height / 2),
      { steps: 10 },
    );
    await page.mouse.up();
    await expect(timeRow).toBeHidden();

    await page.waitForFunction(
      () => !!(window as unknown as { __e2eTestHelpers?: unknown }).__e2eTestHelpers,
    );
    const readDueWithTime = (): Promise<number | null> =>
      page.evaluate((taskTitle) => {
        type Root = {
          tasks: {
            entities: Record<string, { title: string; dueWithTime?: number }>;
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
        return (
          Object.values(root.tasks.entities).find((candidate) =>
            candidate.title.endsWith(taskTitle),
          )?.dueWithTime ?? null
        );
      }, title);
    await expect.poll(readDueWithTime).not.toBeNull();
    expect(new Date((await readDueWithTime())!).getHours()).toBe(9);
  });
});
