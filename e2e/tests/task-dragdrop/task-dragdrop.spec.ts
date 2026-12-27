import { Locator, Page } from '@playwright/test';
import { test, expect } from '../../fixtures/test.fixture';
import { WorkViewPage } from '../../pages/work-view.page';
import { addFamily, expectOutline, indent, rowOf } from '../../utils/nested-subtask-sync';
import { startTaskDrag } from '../../utils/task-multi-drag';
import { seedInboxTasks } from '../../utils/view-helpers';

const FIRST_SUBTASK_TARGET = '[data-first-subtask-drop-target]';

const hoverFirstSubtaskTarget = async (page: Page, parent: Locator): Promise<void> => {
  const target = parent.locator(FIRST_SUBTASK_TARGET);
  await expect
    .poll(async () => {
      const bounds = await parent.locator('.first-line').first().boundingBox();
      if (!bounds) return false;
      const halfHeight = bounds.height / 2;
      // Approach via the handle so a previously visible strip cannot obstruct it.
      await page.mouse.move(bounds.x + 12, bounds.y + halfHeight);
      return target.isVisible();
    })
    .toBe(true);
  await expect(page.locator(FIRST_SUBTASK_TARGET)).toHaveCount(1);
};

const dropOnFirstSubtaskTarget = async (page: Page, target: Locator): Promise<void> => {
  // Moving from the row into its overlay keeps that same target visible.
  await expect
    .poll(async () => {
      const bounds = await target.boundingBox();
      if (!bounds) return false;
      const halfHeight = bounds.height / 2;
      const x = bounds.x + 12;
      const y = bounds.y + halfHeight;
      await page.mouse.move(x, y);
      return target.evaluate(
        (element, point) =>
          element.contains(
            document
              .elementsFromPoint(point.x, point.y)
              .find(
                (candidate) =>
                  !candidate.closest('.cdk-drag-preview, .cdk-drag-placeholder'),
              ) ?? null,
          ),
        { x, y },
      );
    })
    .toBe(true);
  const targets = page.locator(FIRST_SUBTASK_TARGET);
  await expect(targets).toHaveCount(1);
  await page.mouse.up();
  await expect(targets).toHaveCount(0);
};

test('nests a task and then reparents it using first-subtask targets', async ({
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
  const targets = page.locator(FIRST_SUBTASK_TARGET);
  const dropOnParent = async (title: string): Promise<void> => {
    const parent = row(title);
    const initialHeight = (await parent.boundingBox())!.height;
    await hoverFirstSubtaskTarget(page, parent);
    const target = parent.locator(FIRST_SUBTASK_TARGET);
    const parentTitleBounds = (await parent
      .locator('.first-line')
      .first()
      .boundingBox())!;
    const targetBounds = (await target.boundingBox())!;
    expect(targetBounds.height).toBeGreaterThanOrEqual(24);
    expect(targetBounds.width).toBeGreaterThan(parentTitleBounds.width / 2);
    expect(targetBounds.y).toBeGreaterThanOrEqual(
      parentTitleBounds.y + parentTitleBounds.height,
    );
    expect((await parent.boundingBox())!.height).toBe(initialHeight);
    await expect(target).toHaveCSS('outline-style', 'dashed');

    await dropOnFirstSubtaskTarget(page, target);
  };

  await expect(targets).toHaveCount(0);
  await startTaskDrag(page, row('Dragged child').locator('done-toggle').first());
  await expect(targets).toHaveCount(0);
  await hoverFirstSubtaskTarget(page, row('Second parent'));
  await dropOnParent('First parent');
  const originalChild = row('First parent')
    .locator('.sub-tasks task')
    .filter({ hasText: 'Dragged child' });
  await expect(originalChild).toHaveCount(1);

  await startTaskDrag(page, originalChild.locator('done-toggle').first());
  await dropOnParent('Second parent');
  await expect(originalChild).toHaveCount(0);
  await expect(
    row('Second parent').locator('.sub-tasks task').filter({ hasText: 'Dragged child' }),
  ).toHaveCount(1);
});

test('moves a nested subtask onto a first-subtask target', async ({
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
  await startTaskDrag(page, rowOf(client, nested).locator('done-toggle').first());
  await hoverFirstSubtaskTarget(page, targetRow);
  await dropOnFirstSubtaskTarget(page, targetRow.locator(FIRST_SUBTASK_TARGET));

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

test('first-subtask targets leave sorting usable in a 500-task list', async ({
  page,
  workViewPage,
}) => {
  await page.goto('/#/project/INBOX_PROJECT/tasks');
  await workViewPage.waitForTaskList();
  await seedInboxTasks(
    page,
    Array.from({ length: 500 }, (_, i) => 'Large list ' + i),
  );

  const rows = page.locator('.task-list-inner[data-list-id="PARENT"] > task');
  const targets = page.locator('[data-first-subtask-drop-target]');
  await expect(rows).toHaveCount(500);
  await expect(targets).toHaveCount(0);
  const first = await rows.nth(0).locator('task-title').innerText();
  const second = await rows.nth(1).locator('task-title').innerText();
  const firstTitle = page.locator('task-title').getByText(first, { exact: true });
  const firstRow = rows.filter({ has: firstTitle });
  const bounds = (await firstRow.boundingBox())!;

  await startTaskDrag(page, rows.nth(1).locator('done-toggle'));
  const hoverY = bounds.height * 0.75;
  await page.mouse.move(bounds.x + 12, bounds.y + hoverY);
  await expect(firstRow.locator('[data-first-subtask-drop-target]')).toBeVisible();
  await expect(targets).toHaveCount(1);
  expect((await firstRow.boundingBox())!.height).toBe(bounds.height);
  const halfWidth = bounds.width / 2;
  await page.mouse.move(bounds.x + halfWidth, bounds.y + 2, { steps: 15 });
  expect(await targets.count()).toBeLessThanOrEqual(1);
  await page.mouse.up();

  await expect(rows.nth(0).locator('task-title')).toHaveText(second);
  await expect(rows).toHaveCount(500);
  await expect(targets).toHaveCount(0);
  expect((await firstRow.boundingBox())!.height).toBe(bounds.height);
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
