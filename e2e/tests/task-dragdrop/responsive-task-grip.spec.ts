import { expect, test } from '../../fixtures/test.fixture';
import { dropTaskDrag, startTaskDrag } from '../../utils/task-multi-drag';

test('wide work-view grips leave title width unchanged and move tasks to and from backlog', async ({
  page,
  projectPage,
  workViewPage,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await workViewPage.waitForTaskList();
  await projectPage.createAndGoToTestProject();
  const projectId = page.url().split('/project/')[1].split('/')[0];

  await page.evaluate((id) => {
    const { store } = (
      window as unknown as {
        __e2eTestHelpers: { store: { dispatch: (action: unknown) => void } };
      }
    ).__e2eTestHelpers;

    store.dispatch({
      type: '[Project] Update Project',
      project: { id, changes: { isEnableBacklog: true } },
    });

    for (let index = 0; index < 103; index++) {
      store.dispatch({
        type: '[Task Shared] addTask',
        task: {
          id: 'grip-task-' + index,
          title: 'Drag grip example ' + index,
          projectId: id,
          subTaskIds: [],
          timeSpentOnDay: {},
          timeSpent: 0,
          timeEstimate: 0,
          isDone: false,
          tagIds: [],
          created: Date.now(),
          attachments: [],
        },
        workContextId: id,
        workContextType: 'PROJECT',
        isAddToBacklog: index >= 100,
        isAddToBottom: true,
      });
    }
  }, projectId);

  const main = page.locator('task-list.tour-undoneList');
  const backlog = page.locator('backlog task-list');
  const moved = page.locator('task[data-task-id="grip-task-0"]');
  const mainTarget = page.locator('task[data-task-id="grip-task-1"]');
  const backlogTarget = page.locator('task[data-task-id="grip-task-100"]');
  const grip = moved.locator('.task-drag-grip');

  await expect(main.locator('task')).toHaveCount(100);
  await page.locator('.backlog split button').dblclick();
  await expect(backlog.locator('task')).toHaveCount(3);

  await expect(grip).toBeVisible();
  await expect(backlogTarget.locator('.task-drag-grip')).toBeVisible();
  await expect(grip).toHaveCSS('cursor', 'grab');
  await expect(grip).toHaveAttribute('aria-hidden', 'true');
  expect(
    await moved.evaluate((row) => {
      const indicator = row.querySelector<HTMLElement>('.task-drag-grip')!;
      const title = row.querySelector('.title-and-tags-wrapper')!;
      const before = title.getBoundingClientRect().width;
      const rowRect = row.getBoundingClientRect();
      const gripRect = indicator.getBoundingClientRect();
      indicator.style.display = 'none';
      const after = title.getBoundingClientRect().width;
      indicator.style.removeProperty('display');
      return Math.abs(before - after) < 0.1 && gripRect.right <= rowRect.left;
    }),
  ).toBe(true);

  // Resize the same desktop window, rather than switching platforms.
  await page.setViewportSize({ width: 1100, height: 900 });
  await expect(grip).toHaveCSS('display', 'none');
  await expect(backlogTarget.locator('.task-drag-grip')).toHaveCSS('display', 'none');
  await page.setViewportSize({ width: 1920, height: 1080 });
  await expect(grip).toBeVisible();

  await startTaskDrag(page, grip);
  await dropTaskDrag(page, backlogTarget);
  await expect(backlog.locator('task[data-task-id="grip-task-0"]')).toBeVisible();
  await expect(page.locator('.cdk-drag-preview')).toHaveCount(0);

  await startTaskDrag(
    page,
    backlog.locator('task[data-task-id="grip-task-0"] .task-drag-grip'),
  );
  await dropTaskDrag(page, mainTarget);
  await expect(main.locator('task[data-task-id="grip-task-0"]')).toBeVisible();
  await expect(page.locator('.cdk-drag-preview')).toHaveCount(0);
});

test('a grip on a selected task starts the existing group drag', async ({
  page,
  workViewPage,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await workViewPage.waitForTaskList();
  for (const title of [
    'Review project notes',
    'Plan the next release',
    'Update the documentation',
  ]) {
    await workViewPage.addTask(title);
  }
  const rows = page.locator('task:not(.cdk-drag-preview)');
  const titles = rows.locator('task-title');
  const before = await titles.allTextContents();
  await rows
    .nth(1)
    .locator('task-title')
    .click({ modifiers: ['ControlOrMeta'] });
  await rows
    .nth(2)
    .locator('task-title')
    .click({ modifiers: ['ControlOrMeta'] });
  await expect(page.locator('task-multi-select-bar')).toContainText('2 selected');
  await startTaskDrag(page, rows.nth(2).locator('.task-drag-grip'));
  await expect(page.locator('.multi-task-drag-preview')).toContainText('2 selected');
  await dropTaskDrag(page, rows.first(), true);
  await expect(page.locator('.cdk-drag-preview')).toHaveCount(0);
  await expect(titles).toHaveText([before[1], before[2], before[0]]);
});

test('does not put a grip over the controls of nested subtask lists', async ({
  page,
  workViewPage,
  taskPage,
}) => {
  await page.setViewportSize({ width: 1920, height: 1080 });
  await workViewPage.waitForTaskList();
  await workViewPage.addTask('Parent');
  const parent = taskPage.getTaskByText('Parent');
  await workViewPage.addSubTask(parent, 'Child');
  await expect(parent.locator('.first-line .task-drag-grip').first()).toBeVisible();
  await expect(parent.locator('.sub-tasks task')).toHaveCount(1);
  await expect(parent.locator('.sub-tasks task .task-drag-grip')).toHaveCount(0);
});

test.describe('touch input', () => {
  test.use({ hasTouch: true, viewport: { width: 1920, height: 1080 } });

  test('keeps the grip hidden even on a wide touch device', async ({
    page,
    workViewPage,
    taskPage,
  }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Touch task');
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
    await expect(
      taskPage.getTaskByText('Touch task').locator('.task-drag-grip'),
    ).toHaveCSS('display', 'none');
  });
});
