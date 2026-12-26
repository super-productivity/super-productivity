import { expect, test } from '../../fixtures/test.fixture';
import { searchFor, searchResult } from '../../utils/search-helpers';
import type { Locator, Page } from '@playwright/test';

/**
 * A jump to an existing task whose row is hidden in the view already on screen
 * used to end in "Could not focus the task. Did you delete it?". The view must
 * open what hides the row instead, also when the URL already names the task.
 *
 * Tasks and the section are seeded via dispatch, as in
 * `global-search-backlog.spec.ts`; everything after the seed is real UI.
 */
const ERROR_TEXT = 'Could not focus the task';

type SeedTask = { id: string; isBacklog?: boolean; day?: string };

const dispatchAll = (page: Page, actions: object[]): Promise<void> =>
  page.evaluate((list) => {
    const { store } = (
      window as unknown as {
        __e2eTestHelpers: { store: { dispatch: (a: unknown) => void } };
      }
    ).__e2eTestHelpers;
    list.forEach((action) => store.dispatch(action));
  }, actions);

const seedTasks = (page: Page, projectId: string, tasks: SeedTask[]): Promise<void> =>
  dispatchAll(page, [
    {
      type: '[Project] Update Project',
      project: { id: projectId, changes: { isEnableBacklog: true } },
    },
    ...tasks.map(({ id, isBacklog = false, day }) => ({
      type: '[Task Shared] addTask',
      task: {
        id,
        title: id,
        projectId,
        subTaskIds: [],
        timeSpentOnDay: day ? { [day]: 600000 } : {},
        timeSpent: day ? 600000 : 0,
        timeEstimate: 0,
        isDone: !!day,
        ...(day ? { doneOn: Date.now() } : {}),
        tagIds: [],
        created: Date.now(),
        attachments: [],
      },
      workContextId: projectId,
      workContextType: 'PROJECT',
      isAddToBacklog: isBacklog,
      isAddToBottom: true,
    })),
  ]);

const searchAndOpen = async (page: Page, term: string): Promise<void> => {
  await searchFor(page, term);
  await expect(searchResult(page, term)).toHaveCount(1);
  await searchResult(page, term).click();
};

const expectRevealed = async (page: Page, row: Locator): Promise<void> => {
  await expect(row).toBeVisible();
  await expect(page.getByText(ERROR_TEXT)).toHaveCount(0);
};

test.describe('Jump to a task hidden in the current view', () => {
  let projectId: string;

  test.beforeEach(async ({ page, workViewPage, projectPage }) => {
    await workViewPage.waitForTaskList();
    await projectPage.createAndGoToTestProject();
    projectId = /\/project\/([^/?]+)/.exec(page.url())?.[1] ?? '';
    expect(projectId).toBeTruthy();
  });

  test('the tracked-task pill opens a collapsed section, again and again', async ({
    page,
    testPrefix,
  }) => {
    const taskId = `${testPrefix}-tracked`;
    const title = `${testPrefix}-Section`;
    await seedTasks(page, projectId, [{ id: taskId }]);
    await dispatchAll(page, [
      {
        type: '[Section] Add Section',
        section: {
          id: 'section-id',
          contextId: 'TODAY',
          contextType: 'TAG',
          title,
          taskIds: [],
          isExpanded: false,
        },
      },
      {
        type: '[Section] Add Task to Section',
        sectionId: 'section-id',
        taskId,
        afterTaskId: null,
        sourceSectionId: null,
      },
      // Tracking plans the task for today, so the pill jumps to Today.
      { type: '[Task] SetCurrentTask', id: taskId },
    ]);
    await page.goto('/#/tag/TODAY/tasks');
    await expect(page.locator('collapsible').filter({ hasText: title })).toBeVisible();
    const row = page.locator(`task[data-task-id="${taskId}"]`);
    const pill = page.locator('.current-task-title');
    await expect(pill).toBeVisible();
    await expect(row).toHaveCount(0);

    await pill.click();
    await expectRevealed(page, row);

    await page
      .locator('collapsible')
      .filter({ hasText: title })
      .locator('.collapsible-header')
      .first()
      .click();
    await expect(row).toHaveCount(0);
    await pill.click();
    await expectRevealed(page, row);
  });

  test('a repeated search opens a backlog closed in between', async ({
    page,
    testPrefix,
  }) => {
    const taskId = `${testPrefix}-backlog`;
    await seedTasks(page, projectId, [{ id: taskId, isBacklog: true }]);
    const row = page.locator(`task[data-task-id="${taskId}"]`);

    await searchAndOpen(page, taskId);
    await expect(row).toBeVisible();
    await page.locator('split button').click();
    await expect(row).toHaveCount(0);

    await searchAndOpen(page, taskId);
    await expectRevealed(page, row);
  });

  test('a repeated search opens a done panel closed in between', async ({
    page,
    testPrefix,
  }) => {
    const taskId = `${testPrefix}-done`;
    await seedTasks(page, projectId, [{ id: taskId, day: '2026-02-10' }]);
    const row = page.locator(`task[data-task-id="${taskId}"]`);

    await searchAndOpen(page, taskId);
    await expect(row).toBeVisible();
    await page
      .locator('collapsible')
      .filter({ has: page.locator('.tour-doneList') })
      .locator('.collapsible-header')
      .click();
    await expect(row).toHaveCount(0);

    await searchAndOpen(page, taskId);
    await expectRevealed(page, row);
  });

  test('search opens the day of another archived task, also once closed again', async ({
    page,
    projectPage,
    testPrefix,
  }) => {
    const taskId = `${testPrefix}-archived`;
    const otherId = `${testPrefix}-other`;
    await seedTasks(page, projectId, [
      { id: taskId, day: '2026-02-10' },
      { id: otherId, day: '2026-03-03' },
    ]);
    await projectPage.archiveDoneTasks();
    await expect(page.locator('task')).toHaveCount(0);
    const row = page.locator(`#t-${taskId}`);

    await searchAndOpen(page, otherId);
    await expect(page.locator(`#t-${otherId}`)).toBeVisible();
    await searchAndOpen(page, taskId);
    await expect(row).toBeVisible();
    await page.locator('history .day-toggle[aria-controls$="2026-02-10"]').click();
    await expect(row).toHaveCount(0);

    await searchAndOpen(page, taskId);
    await expectRevealed(page, row);
  });
});
