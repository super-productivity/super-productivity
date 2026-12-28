import { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { addFamily, indent, openInbox, rowOf } from '../../utils/nested-subtask-sync';
import { flushPendingWrites } from '../../utils/waits';

// A subtask whose `nestedUnderId` points at a sibling renders inside that
// sibling's row (display-only third level), and survives a reload. Phase 1a
// has no UI to set the link yet, so the test dispatches the same update op a
// newer client would sync in.

const taskIdOf = async (task: Locator): Promise<string> =>
  (await task.getAttribute('id'))!.replace(/^t-/, '');

const nestUnder = async (
  page: Page,
  childId: string,
  middleId: string,
): Promise<void> => {
  await page.evaluate(
    ({ childId: id, middleId: nestedUnderId }) => {
      const helpers = (
        window as unknown as {
          __e2eTestHelpers?: { store: { dispatch: (a: unknown) => void } };
        }
      ).__e2eTestHelpers;
      if (!helpers) {
        throw new Error('E2E test helpers are not exposed');
      }
      helpers.store.dispatch({
        type: '[Task Shared] updateTask',
        task: { id, changes: { nestedUnderId } },
        meta: { isPersistent: true, entityType: 'TASK', entityId: id, opType: 'UPD' },
      });
    },
    { childId, middleId },
  );
};

test.describe('Nested subtask display', () => {
  test('shows a nested subtask inside its middle task, also after reload', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const childTitle = `${testPrefix}-Child`;
    await workViewPage.waitForTaskList();
    await workViewPage.addTask(`${testPrefix}-Parent`);
    const parent = taskPage.getTaskByText(`${testPrefix}-Parent`);
    await workViewPage.addSubTask(parent, `${testPrefix}-Middle`);
    await workViewPage.addSubTask(parent, childTitle);
    await workViewPage.addSubTask(parent, `${testPrefix}-Sibling`);

    const subTasks = taskPage.getSubTasks(parent);
    await expect(subTasks).toHaveCount(3);
    const middle = subTasks.filter({ hasText: `${testPrefix}-Middle` });
    const child = subTasks.filter({ hasText: childTitle });
    await nestUnder(page, await taskIdOf(child), await taskIdOf(middle));

    const expectNested = async (): Promise<void> => {
      const nested = taskPage.getSubTasks(middle);
      await expect(nested).toHaveCount(1);
      await expect(nested.locator('task-title')).toHaveText(new RegExp(childTitle));
      // rendered once, inside the middle task, not again at the second level
      await expect(page.locator('task-title', { hasText: childTitle })).toHaveCount(1);
    };
    await expectNested();

    await flushPendingWrites(page);
    await page.reload();
    await workViewPage.waitForTaskList();
    await expectNested();

    // ArrowLeft collapses the middle task like any parent
    await middle.focus();
    await page.keyboard.press('ArrowLeft');
    await expect(page.locator('task-title', { hasText: childTitle })).toBeHidden();
  });

  test('shows an open nested subtask as open when its middle task is finished', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    const client = { page, workView: workViewPage };
    const [root, middle, child] = ['R', 'M', 'G'].map((n) => `${n}-${testPrefix}`);
    await workViewPage.waitForTaskList();
    await openInbox(client);
    await addFamily(client, root, [middle, child]);
    await indent(client, child);

    await rowOf(client, middle).focus();
    await page.keyboard.press('d');
    await expect(rowOf(client, middle)).toHaveClass(/isDone/);

    const titleOf = (title: string): Locator =>
      rowOf(client, title).locator('.display-value').first();
    await expect(titleOf(middle)).toHaveCSS('text-decoration-line', 'line-through');
    await expect(titleOf(child)).toHaveCSS('text-decoration-line', 'none');
  });

  test('keeps the title readable when a nested row with badges gets narrow', async ({
    page,
    workViewPage,
    testPrefix,
  }) => {
    const client = { page, workView: workViewPage };
    const [root, middle, child] = ['R', 'M', 'G'].map((n) => `${n}-${testPrefix}`);
    await workViewPage.waitForTaskList();
    await openInbox(client);
    await addFamily(client, root, [middle, `${child} 120h 30m/240h 30m @tomorrow 5pm`]);
    await indent(client, child);
    const row = rowOf(client, child);
    await expect(row.locator('.time-val')).toHaveCount(2);
    await expect(row.locator('.schedule-btn')).toBeVisible();

    // Wider than a phone, but the open side nav leaves the row only ~260px.
    await page.setViewportSize({ width: 640, height: 900 });
    const widthOf = async (el: Locator): Promise<number> =>
      (await el.boundingBox())?.width ?? 0;
    await expect.poll(() => widthOf(row)).toBeLessThan(300);
    // Beside the badges the title had 81px, about ten characters a line.
    await expect.poll(() => widthOf(row.locator('task-title'))).toBeGreaterThan(110);
  });
});
