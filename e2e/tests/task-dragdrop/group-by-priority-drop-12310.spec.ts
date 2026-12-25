import { expect, test } from '../../fixtures/test.fixture';
import type { Locator, Page } from '@playwright/test';
import { startTaskDrag } from '../../utils/task-multi-drag';
import { flushPendingWrites } from '../../utils/waits';

/**
 * #12310: in a list grouped by priority, dropping a task into another priority
 * group left its priority unchanged, so it went back to its old group. Tag
 * groups already retag a dropped task and keep the drop position (#11921).
 */

const groupByPriority = async (page: Page): Promise<void> => {
  await page.locator('.task-filter-btn').click();
  const groupByItem = page.locator('.mat-mdc-menu-item', { hasText: 'Group By' });
  await expect(groupByItem).toBeVisible();
  await groupByItem.click();
  const priorityOption = page
    .locator('.mat-mdc-menu-item', { hasText: 'Priority' })
    .last();
  await expect(priorityOption).toBeVisible();
  await priorityOption.click();
  await page.keyboard.press('Escape');
};

test.describe('Group by priority drop (#12310)', () => {
  test('sets the priority of the group a task is dropped into, at the drop position', async ({
    page,
    workViewPage,
    projectPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    await projectPage.createProject('Prioritized');
    await projectPage.navigateToProjectByName('Prioritized');

    const high = ['H1', 'H2', 'H3'].map((n) => `${testPrefix}-${n}`);
    const low = `${testPrefix}-Low`;
    // p1 is High, p3 is Low (Todoist style).
    for (const name of high) await workViewPage.addTask(`${name} p1`);
    await workViewPage.addTask(`${low} p3`);

    await groupByPriority(page);

    const group = (title: string): Locator =>
      page
        .locator('work-view collapsible')
        .filter({ has: page.locator('.collapsible-title', { hasText: title }) });
    const highTitles = group('High').locator('task .task-title');
    await expect(highTitles).toHaveCount(3);
    await expect(group('Low').locator('task .task-title')).toHaveText([low]);
    const before = await highTitles.allTextContents();

    const row = (name: string): Locator =>
      page
        .locator('task:not(.cdk-drag-preview)')
        .filter({ has: page.locator('task-title', { hasText: name }) })
        .first();

    // Drop onto the upper edge of the High group's second row.
    await startTaskDrag(page, row(low).locator('done-toggle'));
    // Resolved once: after the drag enters the group, CDK's placeholder is also
    // a `task` and would shift a re-evaluated nth(1).
    const targetRow = await group('High')
      .locator('task:not(.cdk-drag-placeholder)')
      .nth(1)
      .elementHandle();
    const box = await targetRow?.boundingBox();
    if (!targetRow || !box) throw new Error('Missing drop row');
    const halfWidth = box.width / 2;
    const x = box.x + halfWidth;
    await page.mouse.move(x, box.y + 4, { steps: 25 });
    const entered = await targetRow.boundingBox();
    if (entered) await page.mouse.move(x, entered.y + 4, { steps: 5 });
    await page.mouse.up();

    const expected = [before[0], low, before[1], before[2]];
    await expect(highTitles).toHaveText(expected);
    await expect(group('Low')).toHaveCount(0);

    await flushPendingWrites(page);
    await page.reload();
    await workViewPage.waitForTaskList();
    await expect(highTitles).toHaveText(expected);
    await expect(group('Low')).toHaveCount(0);
  });
});
