import { test, expect } from '../../fixtures/test.fixture';

test.describe('Subtask inline input', () => {
  test('keeps the draft input focused for rapid subtask creation', async ({
    page,
    workViewPage,
    taskPage,
  }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Parent task');

    const parentTask = taskPage.getTaskByText('Parent task');
    await expect(parentTask).toBeVisible();

    await parentTask.focus();
    await page.keyboard.press('a');

    const draftInput = parentTask.locator('.e2e-add-subtask-input');
    await expect(draftInput).toBeVisible();
    await expect(draftInput).toBeFocused();

    await draftInput.fill('1 subtask');
    await page.keyboard.press('Enter');

    await expect(parentTask.locator('.sub-tasks task')).toHaveCount(1);
    await expect(parentTask.locator('.sub-tasks task task-title')).toContainText([
      '1 subtask',
    ]);
    await expect(draftInput).toBeVisible();
    await expect(draftInput).toBeFocused();
    await expect(draftInput).toHaveValue('');

    await draftInput.fill('2 subtask');
    await page.keyboard.press('Enter');

    await expect(parentTask.locator('.sub-tasks task')).toHaveCount(2);
    await expect(parentTask.locator('.sub-tasks task task-title')).toContainText([
      '1 subtask',
      '2 subtask',
    ]);
    await expect(draftInput).toBeFocused();

    await page.keyboard.press('Escape');

    await expect(parentTask.locator('.e2e-add-subtask-input')).toHaveCount(0);
    await expect(parentTask.locator('.sub-tasks task')).toHaveCount(2);
  });

  test('cancels a typed draft subtask on Escape', async ({
    page,
    workViewPage,
    taskPage,
  }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Parent task');

    const parentTask = taskPage.getTaskByText('Parent task');
    await expect(parentTask).toBeVisible();

    await parentTask.focus();
    await page.keyboard.press('a');

    const draftInput = parentTask.locator('.e2e-add-subtask-input');
    await expect(draftInput).toBeFocused();

    await draftInput.fill('Canceled subtask');
    await page.keyboard.press('Escape');

    await expect(parentTask.locator('.e2e-add-subtask-input')).toHaveCount(0);
    await expect(parentTask.locator('.sub-tasks task')).toHaveCount(0);
    await expect(parentTask).not.toContainText('Canceled subtask');
    // Escape returns focus to the task row so keyboard navigation continues.
    await expect(parentTask).toBeFocused();
  });

  test('returns focus to the originating subtask on Escape', async ({
    page,
    workViewPage,
    taskPage,
  }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Parent task');

    const parentTask = taskPage.getTaskByText('Parent task');
    await expect(parentTask).toBeVisible();

    // Create one subtask, then close the draft input.
    await parentTask.focus();
    await page.keyboard.press('a');
    const draftInput = parentTask.locator('.e2e-add-subtask-input');
    await draftInput.fill('First subtask');
    await page.keyboard.press('Enter');
    await expect(parentTask.locator('.sub-tasks task')).toHaveCount(1);
    await page.keyboard.press('Escape');
    await expect(parentTask.locator('.e2e-add-subtask-input')).toHaveCount(0);

    // Now open the draft from the subtask, then cancel: focus must return to the
    // subtask it was opened from, not the parent row.
    const subTask = parentTask.locator('.sub-tasks task').first();
    await subTask.focus();
    await page.keyboard.press('a');
    await expect(parentTask.locator('.e2e-add-subtask-input')).toBeFocused();

    await page.keyboard.press('Escape');

    await expect(parentTask.locator('.e2e-add-subtask-input')).toHaveCount(0);
    await expect(subTask).toBeFocused();
  });

  // On desktop (this suite runs mouse-primary Chrome), click-away neither
  // commits nor discards a draft with text: commit-on-blur is scoped to touch
  // (#8791/#8856), and losing focus must not throw typed text away.
  test('keeps a typed draft when it loses focus on desktop', async ({
    page,
    workViewPage,
    taskPage,
  }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Parent task');

    const parentTask = taskPage.getTaskByText('Parent task');
    await expect(parentTask).toBeVisible();

    await parentTask.focus();
    await page.keyboard.press('a');

    const draftInput = parentTask.locator('.e2e-add-subtask-input');
    await expect(draftInput).toBeFocused();

    await draftInput.fill('Blurred subtask');
    await page.locator('body').click({ position: { x: 10, y: 10 } });

    await expect(draftInput).toHaveValue('Blurred subtask');
    await expect(draftInput).not.toBeFocused();
    await expect(parentTask.locator('.sub-tasks task')).toHaveCount(0);

    // ...and the draft can still be committed after coming back to it.
    await draftInput.click();
    await page.keyboard.press('Enter');
    await expect(parentTask.locator('.sub-tasks task')).toHaveCount(1);
  });

  test('discards an empty draft when it loses focus on desktop', async ({
    page,
    workViewPage,
    taskPage,
  }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Parent task');

    const parentTask = taskPage.getTaskByText('Parent task');
    await expect(parentTask).toBeVisible();

    await parentTask.focus();
    await page.keyboard.press('a');
    await expect(parentTask.locator('.e2e-add-subtask-input')).toBeFocused();

    await page.locator('body').click({ position: { x: 10, y: 10 } });

    await expect(parentTask.locator('.e2e-add-subtask-input')).toHaveCount(0);
    await expect(parentTask.locator('.sub-tasks task')).toHaveCount(0);
  });

  // With a typed draft open in the detail panel, clicking the panel's "Add
  // subtask" button again adds the typed subtask (like the draft's own submit
  // button) and keeps the draft open and focused for the next one.
  test('adds the typed draft when "Add subtask" is clicked again in the detail panel', async ({
    page,
    workViewPage,
    taskPage,
  }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Parent task');

    await taskPage.openTaskDetail(taskPage.getTaskByText('Parent task'));
    const panel = page.locator('task-detail-panel');
    // Let the panel's deferred open-time auto-focus land first (see
    // planner-add-subtask-from-detail.spec.ts).
    await expect
      .poll(async () =>
        page.evaluate(() => !!document.activeElement?.closest('task-detail-panel')),
      )
      .toBe(true);

    // The sub-task section starts collapsed; expand it to reveal the button.
    await panel
      .locator('mat-expansion-panel-header')
      .filter({ hasText: 'Subtasks' })
      .click();

    const addSubtaskBtn = panel.locator('.add-btn-wrapper button');
    await addSubtaskBtn.click();

    const draftInput = panel.locator('.e2e-add-subtask-input');
    await expect(draftInput).toBeFocused();
    await draftInput.fill('First subtask');

    await addSubtaskBtn.click();

    await expect(panel.locator('.sub-tasks task task-title')).toHaveText([
      'First subtask',
    ]);
    await expect(draftInput).toHaveValue('');
    await expect(draftInput).toBeFocused();

    await draftInput.fill('Second subtask');
    await addSubtaskBtn.click();

    await expect(panel.locator('.sub-tasks task task-title')).toHaveText([
      'First subtask',
      'Second subtask',
    ]);
  });
});
