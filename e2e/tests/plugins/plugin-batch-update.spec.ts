import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import {
  callPluginApi,
  enablePluginWithVerification,
  getCITimeoutMultiplier,
  waitForPluginAssets,
  waitForPluginManagementInit,
} from '../../helpers/plugin-test.helpers';
import { flushPendingWrites } from '../../utils/waits';

const PROJECT_ID = 'INBOX_PROJECT';
const PROJECT_URL = `/#/project/${PROJECT_ID}/tasks?backlogPos=50`;

interface PluginTask {
  id: string;
  isDone: boolean;
  doneOn?: number;
  parentId?: string | null;
  subTaskIds: string[];
}

/** A task without a due day, so that only its completion date can put it in a summary. */
const addTask = async (page: Page, title: string, parentId?: string): Promise<string> =>
  (await callPluginApi(
    page,
    'addTask',
    parentId ? { title, parentId } : { title, projectId: PROJECT_ID },
  )) as string;

const batchUpdate = async (
  page: Page,
  operations: unknown[],
): Promise<Record<string, string>> => {
  const result = await callPluginApi(page, 'batchUpdateForProject', {
    projectId: PROJECT_ID,
    operations,
  });
  return (result as { createdTaskIds: Record<string, string> }).createdTaskIds;
};

const getTask = async (page: Page, id: string): Promise<PluginTask | undefined> =>
  ((await callPluginApi(page, 'getTasks')) as PluginTask[]).find((t) => t.id === id);

const openProject = async (page: Page): Promise<void> => {
  await page.goto(PROJECT_URL);
  await expect(page.locator('work-view')).toBeVisible();
};

/** The app rebuilds its state from the stored operations. */
const reload = async (page: Page): Promise<void> => {
  await flushPendingWrites(page);
  await page.reload();
};

const row = (page: Page, id: string): Locator =>
  page.locator(`task[data-task-id="${id}"]`);

test.describe('Plugin API batchUpdateForProject', () => {
  test.beforeEach(async ({ page, workViewPage }) => {
    const timeoutMultiplier = getCITimeoutMultiplier();
    test.setTimeout(90000 * timeoutMultiplier);
    await workViewPage.waitForTaskList();
    expect(await waitForPluginAssets(page)).toBe(true);
    expect(await waitForPluginManagementInit(page)).toBe(true);
    expect(
      await enablePluginWithVerification(
        page,
        'API Test Plugin',
        10000 * timeoutMultiplier,
      ),
    ).toBe(true);
  });

  test('completing the tracked task stops the timer and dates the task', async ({
    page,
    testPrefix,
  }) => {
    const title = `${testPrefix}-completed by plugin`;
    const id = await addTask(page, title);
    await openProject(page);
    // The button exists only while the task is hovered, so hover again on a retry.
    await expect(async () => {
      await row(page, id).hover();
      await row(page, id).locator('.start-task-btn').click({ timeout: 2000 });
    }).toPass();
    await expect(page.locator('play-button .play-btn')).toContainText('pause');

    await batchUpdate(page, [{ type: 'update', taskId: id, updates: { isDone: true } }]);

    await expect(page.locator('play-button .play-btn')).toContainText('play_arrow');
    const doneOn = (await getTask(page, id))?.doneOn;
    expect(doneOn).toBeGreaterThan(0);

    await reload(page);
    expect((await getTask(page, id))?.doneOn).toBe(doneOn);
  });

  test('a task completed by a batch is in the daily summary', async ({
    page,
    testPrefix,
  }) => {
    const title = `${testPrefix}-completed by plugin`;
    const id = await addTask(page, title);
    await batchUpdate(page, [
      { type: 'update', taskId: id, updates: { isDone: true } },
      { type: 'create', tempId: 'temp-1', data: { title: `${title} too`, isDone: true } },
    ]);

    await page.goto('/#/tag/TODAY/daily-summary');
    await expect(page.locator('daily-summary')).toBeVisible();
    const summary = page.locator('.summary-table');
    await expect(summary.getByText(title, { exact: true })).toBeVisible();
    await expect(summary.getByText(`${title} too`, { exact: true })).toBeVisible();
  });

  test('backlog tasks stay only in the backlog', async ({ page, testPrefix }) => {
    const regularId = await addTask(page, `${testPrefix}-regular`);
    const backlogId = await addTask(page, `${testPrefix}-backlog`);
    await callPluginApi(page, 'updateProject', PROJECT_ID, {
      isEnableBacklog: true,
      taskIds: [regularId],
      backlogTaskIds: [backlogId],
    });

    await batchUpdate(page, [
      { type: 'update', taskId: regularId, updates: { notes: 'changed' } },
    ]);

    const expectOneRowEach = async (): Promise<void> => {
      await openProject(page);
      await expect(page.locator('.backlog').locator(row(page, backlogId))).toBeVisible();
      await expect(row(page, regularId)).toHaveCount(1);
      await expect(row(page, backlogId)).toHaveCount(1);
    };
    await expectOneRowEach();
    await reload(page);
    await expectOneRowEach();
  });

  test('a subtask moved out of a parent survives the delete of that parent', async ({
    page,
    testPrefix,
  }) => {
    const parentId = await addTask(page, `${testPrefix}-parent`);
    const subTaskId = await addTask(page, `${testPrefix}-moved`, parentId);

    await batchUpdate(page, [
      { type: 'update', taskId: subTaskId, updates: { parentId: null } },
      { type: 'delete', taskId: parentId },
    ]);

    const expectOnlyTheMovedTask = async (): Promise<void> => {
      await openProject(page);
      await expect(row(page, subTaskId)).toBeVisible();
      await expect(row(page, parentId)).toHaveCount(0);
    };
    await expectOnlyTheMovedTask();
    await reload(page);
    await expectOnlyTheMovedTask();
  });

  test('a task moved below a parent from the same batch stays there', async ({
    page,
    testPrefix,
  }) => {
    const movedId = await addTask(page, `${testPrefix}-moved`);

    const created = await batchUpdate(page, [
      { type: 'create', tempId: 'temp-1', data: { title: `${testPrefix}-new` } },
      {
        type: 'create',
        tempId: 'temp-2',
        data: { title: `${testPrefix}-new child`, parentId: 'temp-1' },
      },
      { type: 'update', taskId: movedId, updates: { parentId: 'temp-1' } },
    ]);

    const expectBothBelowTheNewTask = async (): Promise<void> => {
      await openProject(page);
      const subTasks = row(page, created['temp-1']).locator('.sub-tasks task');
      await expect(subTasks).toHaveCount(2);
      await expect(subTasks.first()).toHaveAttribute('data-task-id', created['temp-2']);
      await expect(subTasks.last()).toHaveAttribute('data-task-id', movedId);
    };
    await expectBothBelowTheNewTask();
    await reload(page);
    await expectBothBelowTheNewTask();
  });

  test('a subtask that a large batch lists before creating it appears once', async ({
    page,
    testPrefix,
  }) => {
    const parentId = await addTask(page, `${testPrefix}-parent`);

    const created = await batchUpdate(page, [
      { type: 'update', taskId: parentId, updates: { subTaskIds: ['temp-sub'] } },
      // enough to push the last operation into a second action
      ...Array.from({ length: 50 }, (_, i) => ({
        type: 'update',
        taskId: parentId,
        updates: { notes: `note ${i}` },
      })),
      {
        type: 'create',
        tempId: 'temp-sub',
        data: { title: `${testPrefix}-sub`, parentId },
      },
    ]);

    expect((await getTask(page, parentId))?.subTaskIds).toEqual([created['temp-sub']]);
    await openProject(page);
    await expect(row(page, created['temp-sub'])).toHaveCount(1);
  });
});
