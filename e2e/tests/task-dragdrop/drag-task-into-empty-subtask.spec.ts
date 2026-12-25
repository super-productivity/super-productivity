import type { Store } from '@ngrx/store';
import type { Page } from '@playwright/test';
import type { RootState } from '../../../src/app/root-store/root-state';
import { expect, test } from '../../fixtures/test.fixture';
import { dropTaskDrag, startTaskDrag } from '../../utils/task-multi-drag';
import { flushPendingWrites } from '../../utils/waits';

const state = (page: Page): Promise<RootState> =>
  page.evaluate(() => {
    const store = (window as Window & { __e2eTestHelpers: { store: Store<RootState> } })
      .__e2eTestHelpers.store;
    let result: RootState | undefined;
    store.subscribe((s) => (result = s)).unsubscribe();
    return result!;
  });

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

    const before = await state(page);
    const parentId = Object.values(before.tasks.entities).find((t) =>
      t?.title.endsWith('EmptyParent'),
    )!.id;
    const moverId = Object.values(before.tasks.entities).find((t) =>
      t?.title.endsWith('DragMover'),
    )!.id;

    await startTaskDrag(page, mover.locator('done-toggle').first());

    await dropTaskDrag(page, parent.locator('.inner-wrapper').first());

    await expect(subTasks.filter({ hasText: 'DragMover' })).toBeVisible({
      timeout: 5000,
    });
    await expect(subTasks).toHaveCount(1);

    await flushPendingWrites(page);
    await page.reload();
    await workViewPage.waitForTaskList();
    const after = await state(page);
    expect(after.tasks.entities[moverId]?.parentId).toBe(parentId);
    expect(after.tasks.entities[parentId]?.subTaskIds).toEqual([moverId]);
  });
});
