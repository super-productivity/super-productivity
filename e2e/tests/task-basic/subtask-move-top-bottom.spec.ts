import { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { WorkViewPage } from '../../pages/work-view.page';
import { TaskPage } from '../../pages/task.page';
import { flushPendingWrites, waitForMenuSettled } from '../../utils/waits';

// Move to top/bottom for subtasks via keyboard and context menu (#9460, #6650),
// and via context menu for top-level tasks in the project backlog.

const seedParentWithSubTasks = async (
  workViewPage: WorkViewPage,
  taskPage: TaskPage,
  parentTitle: string,
): Promise<{ parent: Locator; subTasks: Locator }> => {
  await workViewPage.waitForTaskList();
  await workViewPage.addTask(parentTitle);
  const parent = taskPage.getTaskByText(parentTitle);

  await workViewPage.addSubTask(parent, 'Sub A');
  await workViewPage.addSubTask(parent, 'Sub B');
  await workViewPage.addSubTask(parent, 'Sub C');

  const subTasks = taskPage.getSubTasks(parent);
  await expect(subTasks).toHaveCount(3);
  await expect(subTasks.locator('task-title')).toHaveText([/Sub A/, /Sub B/, /Sub C/]);
  return { parent, subTasks };
};

// Move to top/bottom live in the context menu's "More" submenu.
const clickReorderItem = async (page: Page, name: RegExp): Promise<void> => {
  const panels = page.locator('.mat-mdc-menu-panel');
  await expect(panels).toHaveCount(1);
  await waitForMenuSettled(page);
  await panels.getByRole('menuitem', { name: /^more$/i }).click();
  await expect(panels).toHaveCount(2);
  await waitForMenuSettled(page);
  await panels.last().getByRole('menuitem', { name }).click();
};

test.describe('Subtask move to top/bottom', () => {
  test('moves focused subtask to top and bottom of siblings via keyboard', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const { subTasks } = await seedParentWithSubTasks(
      workViewPage,
      taskPage,
      `${testPrefix}-Parent`,
    );

    const subC = subTasks.filter({ hasText: 'Sub C' });
    await subC.focus();
    await expect(subC).toBeFocused();

    await page.keyboard.press('Control+Alt+ArrowUp');
    await expect(subTasks.locator('task-title')).toHaveText([/Sub C/, /Sub A/, /Sub B/]);

    // the component re-focuses the moved task asynchronously
    await expect(subC).toBeFocused();
    await page.keyboard.press('Control+Alt+ArrowDown');
    await expect(subTasks.locator('task-title')).toHaveText([/Sub A/, /Sub B/, /Sub C/]);
  });

  for (const isDone of [false, true]) {
    test(`moves ${isDone ? 'completed' : 'unfinished'} detail-panel subtask to top and bottom of siblings via keyboard`, async ({
      page,
      workViewPage,
      taskPage,
      testPrefix,
    }) => {
      const { parent, subTasks } = await seedParentWithSubTasks(
        workViewPage,
        taskPage,
        `${testPrefix}-Parent`,
      );
      if (isDone) {
        await taskPage.markTaskAsDone(subTasks.filter({ hasText: 'Sub C' }));
        await parent.locator('.toggle-sub-tasks-btn').first().click();
        await expect(subTasks.filter({ hasText: 'Sub C' })).toBeHidden();
      }

      await parent.focus();
      await page.keyboard.press('i');
      const panel = page.locator('task-detail-panel');
      // Let the panel's deferred open-time auto-focus land first; under load it
      // can fire after subC.focus() below and steal focus from it.
      await expect
        .poll(async () =>
          page.evaluate(() => !!document.activeElement?.closest('task-detail-panel')),
        )
        .toBe(true);
      const toggle = panel.locator('.subtasks-toggle');
      await expect(toggle).toHaveAttribute('aria-expanded', 'false');
      await toggle.click();
      if (isDone) {
        await panel.locator('.expand-tasks-btn').click();
      }
      const panelSubTasks = panel.locator('task');
      const subC = panelSubTasks.filter({ hasText: 'Sub C' });
      await expect(panelSubTasks.locator('task-title')).toHaveText([
        /Sub A/,
        /Sub B/,
        /Sub C/,
      ]);
      await expect(subC).toBeVisible();
      await subC.focus();
      await expect(subC).toBeFocused();
      await page.keyboard.press('Control+Alt+ArrowUp');
      await expect(panelSubTasks.locator('task-title')).toHaveText([
        /Sub C/,
        /Sub A/,
        /Sub B/,
      ]);
      await expect(subC).toBeFocused();
      await page.keyboard.press('Control+Alt+ArrowDown');
      await expect(panelSubTasks.locator('task-title')).toHaveText([
        /Sub A/,
        /Sub B/,
        /Sub C/,
      ]);
    });
  }

  test('moves a subtask shown on its own in Today within Today via keyboard', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    // The parent stays unscheduled, so Today shows Sub B without it.
    await page.goto('/#/project/INBOX_PROJECT/tasks');
    const { subTasks } = await seedParentWithSubTasks(
      workViewPage,
      taskPage,
      `${testPrefix}-Parent`,
    );
    const subB = subTasks.filter({ hasText: 'Sub B' });
    await subB.focus();
    await page.keyboard.press('Shift+T');

    await page.goto('/#/tag/TODAY/tasks');
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Other');
    const todayTitles = page.locator('work-view task task-title');
    await expect(todayTitles).toHaveCount(2);
    const subBInToday = page.locator('work-view task').filter({ hasText: 'Sub B' });

    await subBInToday.focus();
    await page.keyboard.press('Control+Alt+ArrowDown');
    await expect(todayTitles).toHaveText([/Other/, /Sub B/]);
    await expect(subBInToday).toBeFocused();
    await page.keyboard.press('Control+Alt+ArrowUp');
    await expect(todayTitles).toHaveText([/Sub B/, /Other/]);

    await flushPendingWrites(page);
    await page.reload();
    await workViewPage.waitForTaskList();
    await expect(todayTitles).toHaveText([/Sub B/, /Other/]);

    // Its siblings keep their order.
    await page.goto('/#/project/INBOX_PROJECT/tasks');
    await workViewPage.waitForTaskList();
    await expect(subTasks.locator('task-title')).toHaveText([/Sub A/, /Sub B/, /Sub C/]);
  });

  test('moves a subtask to top and bottom of siblings via the context menu', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    const { subTasks } = await seedParentWithSubTasks(
      workViewPage,
      taskPage,
      `${testPrefix}-Parent`,
    );

    const subC = subTasks.filter({ hasText: 'Sub C' });
    await subC.locator('task-title').click({ button: 'right' });
    await clickReorderItem(page, /move to top/i);
    await expect(subTasks.locator('task-title')).toHaveText([/Sub C/, /Sub A/, /Sub B/]);

    await subC.locator('task-title').click({ button: 'right' });
    await clickReorderItem(page, /move to bottom/i);
    await expect(subTasks.locator('task-title')).toHaveText([/Sub A/, /Sub B/, /Sub C/]);
  });

  test('moves a backlog task to the bottom of the backlog via the context menu', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    // tasks land in the default Inbox project
    await workViewPage.addTask('BL One');
    await workViewPage.addTask('BL Two');
    await workViewPage.addTask('BL Three');

    // Enable the backlog and move the just-created tasks into it via the store
    // (there is no UI shortcut for bulk-seeding backlog state).
    await page.evaluate(() => {
      type EntityState = {
        ids: string[];
        entities: Record<string, { taskIds: string[] }>;
      };
      const store = (
        window as unknown as {
          __e2eTestHelpers: {
            store: {
              dispatch: (a: unknown) => void;
              subscribe: (fn: (v: unknown) => void) => { unsubscribe: () => void };
            };
          };
        }
      ).__e2eTestHelpers.store;
      let rootState!: Record<string, EntityState>;
      store
        .subscribe((v) => {
          rootState = v as Record<string, EntityState>;
        })
        .unsubscribe();

      for (const pid of rootState.projects.ids) {
        const project = rootState.projects.entities[pid];
        if (!project.taskIds.length) {
          continue;
        }
        store.dispatch({
          type: '[Project] Update Project',
          project: {
            id: pid,
            changes: {
              isEnableBacklog: true,
              backlogTaskIds: project.taskIds,
              taskIds: [],
            },
          },
        });
      }
    });

    // hash-only navigation to the Inbox project page (no full page reload, so
    // the dispatched state stays live); backlogPos=50 opens the backlog split
    await page.goto('/#/project/INBOX_PROJECT/tasks?backlogPos=50');

    const backlog = page.locator('.backlog');
    await expect(backlog).toBeVisible();

    const backlogTasks = backlog.locator('task');
    await expect(backlogTasks).toHaveCount(3);

    const firstTitle = await backlogTasks.first().locator('task-title').innerText();
    await backlogTasks.first().locator('task-title').click({ button: 'right' });
    await clickReorderItem(page, /move to bottom/i);

    await expect(backlogTasks.last().locator('task-title')).toHaveText(firstTitle);
    await expect(backlogTasks.first().locator('task-title')).not.toHaveText(firstTitle);
  });
});
