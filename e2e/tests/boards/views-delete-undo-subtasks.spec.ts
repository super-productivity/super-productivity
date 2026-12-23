import { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { TaskPage } from '../../pages/task.page';
import { WorkViewPage } from '../../pages/work-view.page';
import { createView } from '../../utils/view-helpers';
import { flushPendingWrites } from '../../utils/waits';
import {
  expectRecentlyDeletedStoredCount,
  openRecentlyDeleted,
  RECENTLY_DELETED,
} from '../../utils/recently-deleted-helpers';

interface SplitFamily {
  /** The done main task's row lists its done subtask only. */
  expectSplitFamily: () => Promise<void>;
  deleteMain: () => Promise<void>;
}

/**
 * A main task with a done and an open subtask, itself done, in a list view:
 * the open subtask is a row of its own and left out of the main task's row.
 */
const setupSplitFamily = async (
  page: Page,
  { workViewPage, taskPage }: { workViewPage: WorkViewPage; taskPage: TaskPage },
  testPrefix: string,
): Promise<SplitFamily> => {
  const main = `${testPrefix}-Main`;
  const doneSub = `${testPrefix}-Sub finished`;
  const openSub = `${testPrefix}-Sub open`;
  const taskRow = (scope: Page | Locator, title: string): Locator =>
    scope.locator('task').filter({ hasText: title });

  await workViewPage.gotoInbox();
  await workViewPage.addTask(main);
  const inboxMain = taskRow(page, main).first();
  await workViewPage.addSubTask(inboxMain, doneSub);
  await workViewPage.addSubTask(inboxMain, openSub);
  await taskPage.markTaskAsDone(taskRow(page.locator('.sub-tasks'), doneSub));

  await createView(page, { title: `${testPrefix}-All`, sections: [{}] });
  const panel = page.locator('boards board-panel');
  const mainRow = taskRow(panel.locator('task-list.done-rows'), main).first();
  await taskRow(panel, main).first().locator('done-toggle').first().click();

  const expectSplitFamily = async (): Promise<void> => {
    await expect(mainRow.locator('.sub-tasks task')).toHaveCount(1);
    await expect(mainRow.locator('.sub-tasks task')).toContainText(doneSub);
    await expect(taskRow(panel, openSub)).toHaveCount(1);
  };
  await expectSplitFamily();

  return {
    expectSplitFamily,
    deleteMain: async () => {
      await mainRow.focus();
      await page.keyboard.press('Backspace');
      await page.locator('dialog-confirm button[e2e="confirmBtn"]').click();
      // No subtask stays behind without its main task.
      await expect(taskRow(panel, testPrefix)).toHaveCount(0);
    },
  };
};

test.describe('Deleting a done main task whose open subtask is its own row', () => {
  test('Undo brings all subtasks back, also after a reload', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const family = await setupSplitFamily(page, { workViewPage, taskPage }, testPrefix);

    await family.deleteMain();
    await page.locator('snack-custom button.action').click();
    await family.expectSplitFamily();

    await flushPendingWrites(page);
    await page.reload();
    await family.expectSplitFamily();
  });

  test('Recently deleted keeps all subtasks', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const family = await setupSplitFamily(page, { workViewPage, taskPage }, testPrefix);

    await family.deleteMain();
    await expectRecentlyDeletedStoredCount(page, 1);
    await openRecentlyDeleted(page);
    await expect(page.locator(RECENTLY_DELETED.ENTRY)).toContainText('+2 subtasks');
  });
});
