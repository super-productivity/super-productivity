import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { dropTaskDrag, startTaskDrag } from '../../utils/task-multi-drag';

// Regression test for #12245 / PR #12263: dragging a top-level task onto a
// task that initially has no subtasks should convert it into a subtask.
const disableAnimations = async (page: Page): Promise<void> => {
  await expect
    .poll(() =>
      page.evaluate(() => {
        const store = (
          window as unknown as {
            __e2eTestHelpers?: { store?: { dispatch: (a: unknown) => void } };
          }
        ).__e2eTestHelpers?.store;
        if (!store) return false;
        store.dispatch({
          type: '[Global Config] Update Global Config Section',
          sectionKey: 'misc',
          sectionCfg: { isDisableAnimations: true },
          isSkipSnack: true,
        });
        return true;
      }),
    )
    .toBe(true);
  await expect(page.locator('body.isDisableAnimations')).toBeVisible();
};

test.describe('Drag task into empty subtask list (#12245)', () => {
  test('converts a top-level task to a subtask when dropped onto a task with no subtasks', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();

    await workViewPage.addTask('EmptyParent');
    const parent = page.locator('task').filter({ hasText: 'EmptyParent' }).first();
    await expect(parent).toBeVisible();

    await workViewPage.addTask('DragMover');
    const mover = page.locator('task').filter({ hasText: 'DragMover' }).first();
    await expect(mover).toBeVisible();

    const subTasks = parent.locator('.sub-tasks task');
    await expect(subTasks).toHaveCount(0);

    await disableAnimations(page);

    await startTaskDrag(page, mover.locator('done-toggle').first());

    const emptyDropTarget = parent.locator('.sub-tasks .task-list-inner').first();
    await expect(emptyDropTarget).toBeVisible({ timeout: 5000 });
    await dropTaskDrag(page, emptyDropTarget);

    await expect(subTasks.filter({ hasText: 'DragMover' })).toBeVisible({
      timeout: 5000,
    });
    await expect(subTasks).toHaveCount(1);
  });
});
