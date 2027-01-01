import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import type { TaskPage } from '../../pages/task.page';
import type { WorkViewPage } from '../../pages/work-view.page';
import {
  createDragSection,
  dropTaskDrag,
  startTaskDrag,
} from '../../utils/task-multi-drag';
import { flushPendingWrites } from '../../utils/waits';

const section = (page: Page, name: string): Locator =>
  page
    .locator('.section-container')
    .filter({ has: page.locator('.collapsible-title', { hasText: name }) });

const row = (page: Page, name: string): Locator =>
  page
    .locator('task:not(.cdk-drag-preview)')
    .filter({ has: page.locator('task-title', { hasText: name }) })
    .last();

/** The section's own rows; subtasks are rows of a list inside these. */
const mainRows = (page: Page, name: string): Locator =>
  section(page, name).locator('.task-list-inner[data-list-id="PARENT"] > task');

const moveOver = async (
  page: Page,
  target: Locator,
  edge: 'top' | 'bottom',
): Promise<void> => {
  // Rows make room while the pointer travels, so aim again once it is there.
  for (const steps of [25, 5]) {
    const box = await target.boundingBox();
    if (!box) throw new Error('Missing drop target');
    const halfWidth = box.width / 2;
    const y = edge === 'top' ? box.y + 4 : box.y + box.height - 4;
    await page.mouse.move(box.x + halfWidth, y, { steps });
  }
};

test.describe('Dragging a subtask out of its parent into a section', () => {
  /** Sections Left (Parent with Child, Sibling) and Right (Other) in the open list. */
  const fillSections = async (
    page: Page,
    workViewPage: WorkViewPage,
    taskPage: TaskPage,
  ): Promise<void> => {
    await workViewPage.addTask('Parent');
    await workViewPage.addSubTask(taskPage.getTaskByText('Parent'), 'Child');
    await page.keyboard.press('Escape');
    await workViewPage.addTask('Sibling');
    await workViewPage.addTask('Other');
    await page.keyboard.press('Escape');
    await createDragSection(page, 'Left');
    await createDragSection(page, 'Right');
    for (const [task, target] of [
      ['Sibling', 'Left'],
      ['Other', 'Right'],
    ]) {
      await startTaskDrag(page, row(page, task).locator('done-toggle'));
      await dropTaskDrag(page, section(page, target).locator('task-list').first());
      await expect(mainRows(page, target)).toHaveText([new RegExp(task)]);
    }
    await startTaskDrag(
      page,
      taskPage.getTaskByText('Parent').first().locator('done-toggle').first(),
    );
    await moveOver(page, row(page, 'Sibling'), 'top');
    await page.mouse.up();
    await expect(mainRows(page, 'Left')).toHaveText([/Parent/, /Sibling/]);
    // The preview holds a copy of the subtask until its animation ends.
    await expect(page.locator('.cdk-drag-preview')).toHaveCount(0);
  };

  const expectAfterReload = async (
    page: Page,
    expected: Record<string, RegExp[]>,
  ): Promise<void> => {
    await expect(page.locator('.cdk-drag-preview')).toHaveCount(0);
    for (const isReloaded of [false, true]) {
      if (isReloaded) {
        await flushPendingWrites(page);
        await page.reload();
      }
      for (const [name, titles] of Object.entries(expected)) {
        await expect(mainRows(page, name)).toHaveText(titles);
      }
      await expect(page.locator('.no-section task')).toHaveCount(0);
      await expect(page.locator('.sub-tasks task')).toHaveCount(0);
    }
  };

  test.describe('in a project', () => {
    test.beforeEach(async ({ page, workViewPage, taskPage, projectPage }) => {
      await workViewPage.waitForTaskList();
      await projectPage.createProject('Subtask sections');
      await projectPage.navigateToProjectByName('Subtask sections');
      await fillSections(page, workViewPage, taskPage);
    });

    test('lands below a task of the same section', async ({ page }) => {
      await startTaskDrag(page, row(page, 'Child').locator('done-toggle'));
      await moveOver(page, row(page, 'Sibling'), 'bottom');
      await page.mouse.up();
      await expectAfterReload(page, {
        Left: [/Parent/, /Sibling/, /Child/],
        Right: [/Other/],
      });
    });

    test('lands above a task of another section', async ({ page }) => {
      await startTaskDrag(page, row(page, 'Child').locator('done-toggle'));
      await moveOver(page, row(page, 'Other'), 'top');
      await page.mouse.up();
      await expectAfterReload(page, {
        Left: [/Parent/, /Sibling/],
        Right: [/Child/, /Other/],
      });
    });

    test('is appended to a collapsed section', async ({ page }) => {
      const header = section(page, 'Right').locator('.collapsible-header');
      await header.locator('.collapsible-title').click();
      await expect(mainRows(page, 'Right')).toHaveCount(0);
      await startTaskDrag(page, row(page, 'Child').locator('done-toggle'));
      await moveOver(page, header, 'bottom');
      await page.mouse.up();
      await expect(header).toContainText('(2)');
      await header.locator('.collapsible-title').click();
      await expectAfterReload(page, {
        Left: [/Parent/, /Sibling/],
        Right: [/Other/, /Child/],
      });
    });
  });

  test('stays in Today, in the section it was dropped into', async ({
    page,
    workViewPage,
    taskPage,
  }) => {
    await workViewPage.waitForTaskList();
    await fillSections(page, workViewPage, taskPage);
    await startTaskDrag(page, row(page, 'Child').locator('done-toggle'));
    await moveOver(page, row(page, 'Other'), 'top');
    await page.mouse.up();
    await expectAfterReload(page, {
      Left: [/Parent/, /Sibling/],
      Right: [/Child/, /Other/],
    });
  });
});
