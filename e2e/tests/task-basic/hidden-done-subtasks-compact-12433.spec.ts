import { expect, test } from '../../fixtures/test.fixture';

// #12433: the "+ N done subtasks" placeholder took about as much height as a
// subtask row, so hiding one done subtask saved almost nothing.
test.describe('Hidden done subtasks placeholder', () => {
  test('is clearly shorter than a subtask row (#12433)', async ({
    page,
    workViewPage,
    taskPage,
    testPrefix,
  }) => {
    await workViewPage.waitForTaskList();
    const parentTitle = `${testPrefix}-Parent`;
    await workViewPage.addTask(parentTitle);
    const parent = taskPage.getTaskByText(parentTitle);
    await workViewPage.addSubTask(parent, 'Done sub');
    await workViewPage.addSubTask(parent, 'Open sub');

    const subTasks = taskPage.getSubTasks(parent);
    await taskPage.markTaskAsDone(subTasks.filter({ hasText: 'Done sub' }));

    // Toggle until the "hide done" mode shows the placeholder.
    const placeholder = parent.locator('.expand-tasks-btn');
    for (let attempt = 0; attempt < 3; attempt++) {
      if (await placeholder.isVisible()) break;
      await parent.hover();
      await parent.locator('.toggle-sub-tasks-btn').first().click();
    }
    await expect(placeholder).toBeVisible();

    const placeholderBox = (await placeholder.boundingBox())!;
    const openSubBox = (await subTasks.filter({ hasText: 'Open sub' }).boundingBox())!;
    expect(placeholderBox.height).toBeLessThan(openSubBox.height * 0.75);
    await expect(page.locator('.expand-tasks-btn')).toHaveCount(1);
  });
});
