import type { Page } from '@playwright/test';
import type { Store } from '@ngrx/store';
import type { RootState } from '../../../src/app/root-store/root-state';
import { expect, test } from '../../fixtures/test.fixture';

type E2eWindow = typeof window & { __e2eTestHelpers: { store: Store<RootState> } };

const readState = (page: Page): Promise<RootState> =>
  page.evaluate(() => {
    let state!: RootState;
    (window as E2eWindow).__e2eTestHelpers.store
      .subscribe((s) => (state = s))
      .unsubscribe();
    return state;
  });

// Enter on a button nested in a detail row must only press that button; the
// row's own Enter handler used to also open the row's editor dialog.
test('Enter on the deadline remove button removes it without opening the dialog', async ({
  page,
  workViewPage,
  taskPage,
}) => {
  await workViewPage.waitForTaskList();
  await workViewPage.addTask('Deadline remove task');
  const task = Object.values((await readState(page)).tasks.entities).find((t) =>
    t?.title.includes('Deadline remove task'),
  )!;
  await page.evaluate((taskId) => {
    (window as E2eWindow).__e2eTestHelpers.store.dispatch({
      type: '[Task Shared] setDeadline',
      taskId,
      deadlineDay: '2099-06-20',
      meta: { isPersistent: true, entityType: 'TASK', entityId: taskId, opType: 'UPD' },
    });
  }, task.id);

  await taskPage.openTaskDetail(taskPage.getTaskByText('Deadline remove task'));
  // Opening the panel focuses its first item behind delay(50) + 150ms timers.
  // On a loaded runner they can fire inside press(), between its focus and its
  // keydown, and the Enter then goes to that item instead of the button.
  await expect(page.locator('task-detail-panel task-detail-item').first()).toBeFocused();
  const removeBtn = page.locator('task-detail-panel button.remove-btn');
  await removeBtn.press('Enter');

  // The dialog would open synchronously on keydown, so once the button is gone
  // a stray dialog is already in the DOM.
  await expect(removeBtn).toHaveCount(0);
  await expect
    .poll(async () => (await readState(page)).tasks.entities[task.id]?.deadlineDay)
    .toBeUndefined();
  await expect(page.locator('dialog-deadline')).toHaveCount(0);
});
