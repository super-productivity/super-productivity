import { Locator, Page } from '@playwright/test';
import { test, expect } from '../../fixtures/test.fixture';
import { WorkViewPage } from '../../pages/work-view.page';
import { addFamily, expectOutline, indent, rowOf } from '../../utils/nested-subtask-sync';
import { startTaskDrag } from '../../utils/task-multi-drag';
import { seedInboxTasks } from '../../utils/view-helpers';

const dragAsSubtask = async (
  page: Page,
  source: Locator,
  parent: Locator,
): Promise<void> => {
  await source.scrollIntoViewIfNeeded();
  const sourceBounds = (await source.boundingBox())!;
  const dragStartOffset = sourceBounds.width / 2;
  const dragStartX = sourceBounds.x + dragStartOffset;
  await startTaskDrag(page, source);
  const placeholder = page.locator('task.cdk-drag-placeholder');
  await expect
    .poll(async () => {
      const bounds = await parent.boundingBox();
      const slot = await placeholder.boundingBox();
      if (!bounds || !slot) return false;
      const parentBottom = bounds.y + bounds.height;
      if (slot.y >= parentBottom - 1 && slot.y <= parentBottom + 8) return true;
      await page.mouse.move(dragStartX, parentBottom - 3, { steps: 8 });
      return false;
    })
    .toBe(true);
  const slotBounds = (await placeholder.boundingBox())!;
  const slotMidpoint = slotBounds.height / 2;
  await page.mouse.move(dragStartX + 42, slotBounds.y + slotMidpoint, { steps: 8 });
  const hint = page.locator('.drag-subtask-msg');
  await expect(hint).toBeVisible();
  await expect(hint).toContainText(
    `Subtask of ${await parent.locator('task-title').innerText()}`,
  );
  const hintBounds = (await hint.boundingBox())!;
  const previewBounds = (await page.locator('.cdk-drag-preview').first().boundingBox())!;
  expect(hintBounds.y + hintBounds.height).toBeLessThanOrEqual(previewBounds.y);
  await expect(page.locator('.drag-subtask-target-outline')).toHaveCSS(
    'border-top-style',
    'dashed',
  );
  await page.mouse.up();
};

test('pulling right nests under the row immediately above the drop slot', async ({
  page,
  workViewPage,
}) => {
  await page.goto('/#/project/INBOX_PROJECT/tasks');
  await workViewPage.waitForTaskList();
  await seedInboxTasks(page, ['Parent A', 'Task B', 'Task C']);

  const rows = page.locator('.task-list-inner[data-list-id="PARENT"] > task');
  const parent = rows.filter({ has: page.getByText('Parent A', { exact: true }) });
  const middle = rows.filter({ has: page.getByText('Task B', { exact: true }) });
  const source = rows.nth(2).locator('done-toggle');
  await expect(rows.locator('task-title')).toHaveText(['Parent A', 'Task B', 'Task C']);
  const sourceBounds = (await source.boundingBox())!;
  const sourceHalfWidth = sourceBounds.width / 2;
  const startX = sourceBounds.x + sourceHalfWidth;
  const middleBounds = (await middle.boundingBox())!;
  const slotOffset = middleBounds.height * 0.25;
  const slotY = middleBounds.y + slotOffset;
  const hint = page.locator('.drag-subtask-msg');
  const outline = page.locator('.drag-subtask-target-outline');

  await startTaskDrag(page, source);
  await page.mouse.move(startX, slotY, { steps: 10 });
  await expect(hint).toHaveCount(0);
  await expect(outline).toHaveCount(0);

  await page.mouse.move(startX + 36, slotY, { steps: 8 });
  await expect(hint).toHaveText('Subtask of Parent A');
  await expect(outline).toBeVisible();

  await page.mouse.move(startX, slotY, { steps: 8 });
  await expect(hint).toHaveCount(0);
  await expect(outline).toHaveCount(0);
  await page.mouse.up();
  await expect(rows.locator('task-title')).toHaveText(['Parent A', 'Task C', 'Task B']);

  await dragAsSubtask(page, rows.nth(1).locator('done-toggle'), parent);
  await expect(parent.locator('.sub-tasks task-title')).toHaveText('Task C');
  await expect(rows).toHaveCount(2);
  await expect(middle.locator('.sub-tasks task')).toHaveCount(0);
});

test('nests a task and then reparents it by dragging right', async ({
  page,
  workViewPage,
}) => {
  await workViewPage.waitForTaskList();
  await workViewPage.addTask('First parent');
  await workViewPage.addTask('Second parent');
  await workViewPage.addTask('Dragged child');

  const row = (title: string): Locator =>
    page
      .locator('task')
      .filter({ has: page.locator('task-title', { hasText: title }) })
      .first();
  await dragAsSubtask(
    page,
    row('Dragged child').locator('done-toggle').first(),
    row('First parent'),
  );
  const originalChild = row('First parent')
    .locator('.sub-tasks task')
    .filter({ hasText: 'Dragged child' });
  await expect(originalChild).toHaveCount(1);

  await dragAsSubtask(
    page,
    originalChild.locator('done-toggle').first(),
    row('Second parent'),
  );
  await expect(originalChild).toHaveCount(0);
  await expect(
    row('Second parent').locator('.sub-tasks task').filter({ hasText: 'Dragged child' }),
  ).toHaveCount(1);
});

test('moves a nested subtask to a first-subtask target by dragging right', async ({
  page,
  workViewPage,
  testPrefix,
}) => {
  const client = { page, workView: workViewPage };
  const [root, middle, nested, target] = ['Root', 'Middle', 'Nested', 'Target'].map(
    (name) => `${name}-${testPrefix}`,
  );
  await workViewPage.waitForTaskList();
  await addFamily(client, root, [middle, nested]);
  await indent(client, nested);
  await workViewPage.addTask(target);
  await expectOutline(client, testPrefix, ['Root', '  Middle', '    Nested', 'Target']);

  const targetRow = rowOf(client, target);
  await dragAsSubtask(
    page,
    rowOf(client, nested).locator('done-toggle').first(),
    targetRow,
  );

  await expectOutline(client, testPrefix, ['Root', '  Middle', 'Target', '  Nested']);
});

test('short downward and upward drags reorder a row by one slot', async ({
  page,
  workViewPage,
}) => {
  await page.goto('/#/project/INBOX_PROJECT/tasks');
  await workViewPage.waitForTaskList();
  await seedInboxTasks(page, ['A', 'B', 'C', 'D', 'E', 'F']);

  const rows = page.locator('.task-list-inner[data-list-id="PARENT"] > task');
  await expect(rows).toHaveCount(6);
  const titles = rows.locator('task-title');
  const initialOrder = await titles.allTextContents();
  const reordered = [
    initialOrder[0],
    initialOrder[1],
    initialOrder[3],
    initialOrder[2],
    initialOrder[4],
    initialOrder[5],
  ];
  const dragOneSlot = async (
    source: Locator,
    destinationRow: Locator,
    destinationFraction: number,
  ): Promise<void> => {
    await source.scrollIntoViewIfNeeded();
    const sourceBounds = (await source.boundingBox())!;
    // Capture the destination before pickup to catch any drag-start layout shift.
    const destination = (await destinationRow.boundingBox())!;
    const sourceHalfWidth = sourceBounds.width / 2;
    const destinationOffset = destination.height * destinationFraction;

    await startTaskDrag(page, source);
    await page.mouse.move(
      sourceBounds.x + sourceHalfWidth,
      destination.y + destinationOffset,
      { steps: 10 },
    );
    await page.mouse.up();
  };

  await dragOneSlot(rows.nth(2).locator('done-toggle'), rows.nth(3), 0.75);
  await expect(titles).toHaveText(reordered);

  // The main row also has sorting space on either side of its midpoint.
  await dragOneSlot(rows.nth(3).locator('.first-line'), rows.nth(2), 0.35);
  await expect(titles).toHaveText(initialOrder);
  await dragOneSlot(rows.nth(2).locator('.first-line'), rows.nth(3), 0.65);
  await expect(titles).toHaveText(reordered);
});

test('vertical drags only reorder in a 500-task list', async ({ page, workViewPage }) => {
  await page.goto('/#/project/INBOX_PROJECT/tasks');
  await workViewPage.waitForTaskList();
  await seedInboxTasks(
    page,
    Array.from({ length: 500 }, (_, i) => 'Large list ' + i),
  );

  const rows = page.locator('.task-list-inner[data-list-id="PARENT"] > task');
  await expect(rows).toHaveCount(500);
  await expect(page.locator('.drag-subtask-msg')).toHaveCount(0);
  const first = await rows.nth(0).locator('task-title').innerText();
  const second = await rows.nth(1).locator('task-title').innerText();
  const firstRow = rows.filter({ has: page.locator('task-title', { hasText: first }) });
  const bounds = (await firstRow.boundingBox())!;
  const hoverOffset = bounds.height * 0.25;

  await startTaskDrag(page, rows.nth(1).locator('done-toggle'));
  await page.mouse.move(bounds.x + 12, bounds.y + hoverOffset, { steps: 15 });
  await expect(page.locator('.drag-subtask-msg')).toHaveCount(0);
  await expect(page.locator('.drag-subtask-target-outline')).toHaveCount(0);
  await page.mouse.up();

  await expect(rows.nth(0).locator('task-title')).toHaveText(second);
  await expect(rows).toHaveCount(500);
  expect((await firstRow.boundingBox())!.height).toBe(bounds.height);
});

test('rightward drags on a narrow screen do not create subtasks', async ({
  page,
  workViewPage,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/#/project/INBOX_PROJECT/tasks');
  await workViewPage.waitForTaskList();
  await seedInboxTasks(page, ['Mobile parent', 'Mobile dragged']);

  const rows = page.locator('.task-list-inner[data-list-id="PARENT"] > task');
  const parent = rows.nth(0);
  const source = rows.nth(1).locator('done-toggle');
  const sourceBounds = (await source.boundingBox())!;
  const dragStartOffset = sourceBounds.width / 2;
  const dragStartX = sourceBounds.x + dragStartOffset;
  const parentBounds = (await parent.boundingBox())!;
  const parentHalfHeight = parentBounds.height / 2;

  await startTaskDrag(page, source);
  await page.mouse.move(dragStartX + 42, parentBounds.y + parentHalfHeight, { steps: 8 });
  await expect(page.locator('.drag-subtask-msg')).toHaveCount(0);
  await expect(page.locator('.drag-subtask-target-outline')).toHaveCount(0);
  await page.mouse.up();

  await expect(rows).toHaveCount(2);
  await expect(page.locator('.sub-tasks task')).toHaveCount(0);
});

test.describe('Drag Task to change project and labels', () => {
  let workViewPage: WorkViewPage;

  test.beforeEach(async ({ page, testPrefix }) => {
    workViewPage = new WorkViewPage(page, testPrefix);

    // Wait for app to be ready
    await workViewPage.waitForTaskList();
  });

  test('should be able to move task to project by dragging to project link in magic-side-nav', async ({
    page,
    testPrefix,
    projectPage,
  }) => {
    // Create task
    await workViewPage.addTask('TestTask');
    await page.waitForSelector('task', { state: 'visible' });

    const project1NavItem = page
      .getByRole('menuitem')
      .filter({ hasText: `${testPrefix}-TestProject 1` });
    const project2NavItem = page
      .getByRole('menuitem')
      .filter({ hasText: `${testPrefix}-TestProject 2` });

    // Create projects using the page object (button-based, not keyboard shortcut)
    await projectPage.createProject('TestProject 1');
    await projectPage.createProject('TestProject 2');

    // Navigate back to Today view where the task lives
    // (project creation navigates to the new project)
    const todayNavItem = page.getByRole('menuitem').filter({ hasText: 'Today' });
    await todayNavItem.waitFor({ state: 'visible', timeout: 5000 });
    await todayNavItem.click();
    await page.waitForURL(/tag\/TODAY/);
    await page.waitForSelector('task', { state: 'visible', timeout: 10000 });

    // Expand the Projects section so project nav items are visible for drag targets
    const projectsGroup = page
      .locator('nav-list-tree')
      .filter({ hasText: 'Projects' })
      .locator('nav-item button')
      .first();
    const isExpanded = await projectsGroup.getAttribute('aria-expanded');
    if (isExpanded !== 'true') {
      await projectsGroup.click();
    }
    await project1NavItem.waitFor({ state: 'visible', timeout: 10000 });
    await project2NavItem.waitFor({ state: 'visible', timeout: 10000 });
    // Let nav settle before starting drag operations
    await page.waitForTimeout(300);

    // find drag handle of task
    const firstTask = page.locator('task').first();
    const dragHandle = firstTask.locator('done-toggle').first();
    const tagList = firstTask.locator('tag-list');

    // Drag and drop to first project - wait for tag to appear
    await dragHandle.dragTo(project1NavItem);
    await expect(tagList).toContainText(`${testPrefix}-TestProject 1`, {
      timeout: 5000,
    });

    // Drag and drop to second project - wait for tag change
    await dragHandle.dragTo(project2NavItem);
    await expect(tagList).not.toContainText(`${testPrefix}-TestProject 1`, {
      timeout: 5000,
    });
    await expect(tagList).toContainText(`${testPrefix}-TestProject 2`);

    // Drag and drop back to inbox - wait for tag change
    const inboxNavItem = page.getByRole('menuitem').filter({ hasText: 'Inbox' });
    await dragHandle.dragTo(inboxNavItem);
    await expect(tagList).not.toContainText(`${testPrefix}-TestProject 2`, {
      timeout: 5000,
    });
    await expect(tagList).toContainText('Inbox');
  });

  // #11210: tasks dragged from the planner were ignored by the side nav
  test('should move task to project when dragged from the planner to a project link', async ({
    page,
    testPrefix,
    projectPage,
    plannerPage,
  }) => {
    await projectPage.createProject('PlannerTarget');
    const projectNavItem = page
      .getByRole('menuitem')
      .filter({ hasText: `${testPrefix}-PlannerTarget` });

    const todayNavItem = page.getByRole('menuitem').filter({ hasText: 'Today' });
    await todayNavItem.click();
    await page.waitForURL(/tag\/TODAY/);
    await workViewPage.addTask('PlannerDragTask');
    await page.waitForSelector('task', { state: 'visible' });

    await plannerPage.navigateToPlanner();
    const plannerTask = page.locator('planner-task').filter({
      hasText: 'PlannerDragTask',
    });
    await plannerTask.waitFor({ state: 'visible', timeout: 10000 });
    await projectNavItem.waitFor({ state: 'visible', timeout: 10000 });

    await plannerTask.dragTo(projectNavItem);

    await projectPage.navigateToProjectByName('PlannerTarget');
    await expect(page.locator('task').filter({ hasText: 'PlannerDragTask' })).toBeVisible(
      { timeout: 10000 },
    );
  });

  test('should be able to add and remove tags by dragging task to the tag link in magic-side-nav', async ({
    page,
    testPrefix,
  }) => {
    // Create task
    await workViewPage.addTask('TestTask');
    await page.waitForSelector('task', { state: 'visible' });

    // create two tags
    const dialogSelector = 'dialog-create-tag';
    const tagNameInput = page.locator(`${dialogSelector} input[type="text"]`).first();
    const tagDialog = page.locator(dialogSelector);
    const tagMenu = page
      .locator('nav-item')
      .filter({ hasText: 'Tags' })
      .locator('button');
    const createTagBtn = page
      .locator('li.nav-item')
      .filter({ hasText: 'Tags' })
      .locator('button')
      .filter({ hasText: 'add' });

    const tag1NavItem = page
      .getByRole('menuitem')
      .filter({ hasText: `${testPrefix}-Tag1` });
    const tag2NavItem = page
      .getByRole('menuitem')
      .filter({ hasText: `${testPrefix}-Tag2` });

    const saveTag = async (name: string, navItem: Locator): Promise<void> => {
      await tagMenu.hover();
      await createTagBtn.waitFor({ state: 'visible', timeout: 3000 });
      await createTagBtn.click();
      await tagDialog.waitFor({ state: 'visible', timeout: 10000 });
      await tagNameInput.waitFor({ state: 'visible', timeout: 5000 });
      // fill() can land before the ngModel binding is live, so re-assert.
      await expect(async () => {
        await tagNameInput.fill(name);
        // Short timeout: the default (20 s) outlasts toPass, so fill never retried.
        await expect(tagNameInput).toHaveValue(name, { timeout: 1000 });
      }).toPass({ timeout: 5000 });
      const saveBtn = tagDialog.getByRole('button', { name: 'Save' });
      await saveBtn.waitFor({ state: 'visible', timeout: 5000 });
      await expect(saveBtn).toBeEnabled({ timeout: 5000 });
      await saveBtn.click();
      await tagDialog.waitFor({ state: 'hidden', timeout: 10000 });
      await navItem.waitFor({ state: 'visible', timeout: 10000 });
    };

    await saveTag(`${testPrefix}-Tag1`, tag1NavItem);
    await saveTag(`${testPrefix}-Tag2`, tag2NavItem);

    // find drag handle of task
    const firstTask = page.locator('task').first();
    const dragHandle = firstTask.locator('done-toggle').first();
    const tagList = firstTask.locator('tag-list');

    // Drag and drop to first tag - wait for tag to appear
    await dragHandle.dragTo(tag1NavItem);
    await expect(tagList).toContainText(`${testPrefix}-Tag1`, { timeout: 5000 });

    // Drag and drop to second tag - wait for tag to appear
    await dragHandle.dragTo(tag2NavItem);
    await expect(tagList).toContainText(`${testPrefix}-Tag1`);
    await expect(tagList).toContainText(`${testPrefix}-Tag2`, { timeout: 5000 });

    // Drag and drop again to first tag to remove it - wait for tag to disappear
    await dragHandle.dragTo(tag1NavItem);
    await expect(tagList).not.toContainText(`${testPrefix}-Tag1`, { timeout: 5000 });
    await expect(tagList).toContainText(`${testPrefix}-Tag2`);
  });
});
