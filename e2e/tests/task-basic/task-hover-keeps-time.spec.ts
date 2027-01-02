import { expect, test } from '../../fixtures/test.fixture';

test.describe('Task row hover', () => {
  test('keeps the time readout next to the hover controls (#8686)', async ({
    page,
    workViewPage,
  }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Task with an estimate t30m');

    const row = page.locator('task .first-line').first();
    await row.hover();
    const controls = row.locator('task-hover-controls');
    const time = row.locator('.time-wrapper');

    await expect(controls).toBeVisible();
    await expect(time).toBeVisible();
    const controlsBox = (await controls.boundingBox())!;
    const timeBox = (await time.boundingBox())!;
    expect(controlsBox.x + controlsBox.width).toBeLessThanOrEqual(timeBox.x + 1);
  });
});
