import { type Locator, type Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { cssSelectors } from '../../constants/selectors';
import { type TaskPage } from '../../pages/task.page';
import { type WorkViewPage } from '../../pages/work-view.page';
import { openNotesEditor } from '../../utils/markdown-editor';

const { DETAIL_PANEL, DETAIL_PANEL_BTN } = cssSelectors;

/**
 * Issue #10405: a note edit was lost when switching to another task straight
 * from the note editor. CodeMirror reports blur 10ms late, and the save rides
 * on that blur — a quick click on another task re-pointed the detail panel at
 * that task first, so the editor's document was replaced before it committed.
 *
 * Run: npm run e2e:file e2e/tests/task-detail/note-kept-on-task-switch-10405.spec.ts -- --retries=0
 */

const EDITED_NOTE = 'edited note of task A';

const notesEditor = (page: Page): Locator =>
  page.locator(DETAIL_PANEL).locator('inline-markdown').first().locator('.cm-content');

// A task without notes shows the placeholder row, or the unsaved stock
// template when the editor stays open across the switch; either way task A's
// text must not appear.
const expectEmptyNotes = async (page: Page): Promise<void> => {
  const panel = page.locator(DETAIL_PANEL);
  await expect(
    panel
      .locator('task-detail-item')
      .filter({ has: page.locator('mat-icon', { hasText: 'chat_bubble_outline' }) }),
  ).toContainText(/Notes|What do I want\?/);
  await expect(panel).not.toContainText(EDITED_NOTE);
};

// TaskPage.openTaskDetail looks the toggle up page-wide, which is ambiguous
// once a second row is hovered or selected; scope it to the row instead.
const selectTask = async (page: Page, task: Locator, title: string): Promise<void> => {
  await task.hover();
  await task.locator(DETAIL_PANEL_BTN).click();
  await expect(page.locator(DETAIL_PANEL)).toContainText(title);
};

const replaceNote = async (page: Page, text: string): Promise<void> => {
  // Fresh tasks show a placeholder row; opening it mounts the editor with the
  // stock notes template, which the select-all below replaces.
  const editor = (await openNotesEditor(page.locator(DETAIL_PANEL))).locator(
    '.cm-content',
  );
  await editor.click();
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type(text);
};

/** Task B holds a checklist note; task A ends up selected in the detail panel. */
const setUpTasks = async (
  page: Page,
  workViewPage: WorkViewPage,
  taskPage: TaskPage,
): Promise<{ taskA: Locator; taskB: Locator }> => {
  await workViewPage.waitForTaskList();
  await workViewPage.addTask('Task B 10405');
  await workViewPage.addTask('Task A 10405');
  const taskA = taskPage.getTaskByText('Task A 10405').first();
  const taskB = taskPage.getTaskByText('Task B 10405').first();

  await selectTask(page, taskB, 'Task B 10405');
  await replaceNote(page, '- [ ] checklist item');
  await notesEditor(page).blur();

  await selectTask(page, taskA, 'Task A 10405');
  // Only shown while the row is not selected (the close button takes its place).
  await expect(taskB.locator('.checklist-progress-btn')).toBeVisible();
  return { taskA, taskB };
};

const expectEditKeptOnTaskA = async (page: Page, taskA: Locator): Promise<void> => {
  // Re-select task A and read its note back from the store-driven panel.
  await selectTask(page, taskA, 'Task A 10405');
  await expect(notesEditor(page)).toContainText(EDITED_NOTE);
};

test.describe('Note edit survives a task switch (#10405)', () => {
  test('keeps the edit when clicking another task’s checklist progress button', async ({
    page,
    workViewPage,
    taskPage,
  }) => {
    const { taskA, taskB } = await setUpTasks(page, workViewPage, taskPage);

    await replaceNote(page, EDITED_NOTE);
    // Straight from the editor, no blur first; a 0ms click is the losing race.
    await taskB.locator('.checklist-progress-btn').click({ delay: 0 });
    await expect(page.locator(DETAIL_PANEL)).toContainText('Task B 10405');
    // ...and the edit must not have been written onto task B either.
    await expect(notesEditor(page)).toContainText('checklist item');
    await expect(notesEditor(page)).not.toContainText(EDITED_NOTE);

    await expectEditKeptOnTaskA(page, taskA);
  });

  test('keeps the edit when clicking another task’s title', async ({
    page,
    workViewPage,
    taskPage,
  }) => {
    const { taskA, taskB } = await setUpTasks(page, workViewPage, taskPage);

    await replaceNote(page, EDITED_NOTE);
    await taskB.locator('task-title').click({ delay: 0 });
    await expect(page.locator(DETAIL_PANEL)).toContainText('Task B 10405');
    await expect(notesEditor(page)).toContainText('checklist item');
    await expect(notesEditor(page)).not.toContainText(EDITED_NOTE);

    await expectEditKeptOnTaskA(page, taskA);
  });

  // Two fresh tasks both show the stock template, so the panel's note binding
  // does not change on the switch — the editor must still drop task A's text
  // instead of committing it onto task C on the late blur.
  test('keeps the edit on its own task when both tasks show the same note', async ({
    page,
    workViewPage,
    taskPage,
  }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Task C 10405');
    await workViewPage.addTask('Task A 10405');
    const taskA = taskPage.getTaskByText('Task A 10405').first();
    const taskC = taskPage.getTaskByText('Task C 10405').first();
    await selectTask(page, taskA, 'Task A 10405');

    await replaceNote(page, EDITED_NOTE);
    await taskC.locator('task-title').click({ delay: 0 });
    await expect(page.locator(DETAIL_PANEL)).toContainText('Task C 10405');
    // A positive check: `not.toContainText` passes on any transient frame
    // (e.g. mid panel animation), this one only once task C's empty note is
    // shown, which is the placeholder row rather than an editor.
    await expectEmptyNotes(page);

    // Closing the panel commits whatever the editor still holds onto task C.
    await taskC.hover();
    await taskC.locator(DETAIL_PANEL_BTN).click();
    await expect(page.locator(DETAIL_PANEL)).not.toBeVisible();

    await expectEditKeptOnTaskA(page, taskA);
    // ...and task C was not written to behind the panel's back either.
    await selectTask(page, taskC, 'Task C 10405');
    await expectEmptyNotes(page);
  });

  test('keeps the edit when clicking another task’s body', async ({
    page,
    workViewPage,
    taskPage,
  }) => {
    const { taskA, taskB } = await setUpTasks(page, workViewPage, taskPage);

    await replaceNote(page, EDITED_NOTE);
    // The row itself, away from the title and its buttons: focusing the row
    // re-targets the open panel on mousedown (task.component onFocus, #6578).
    const box = await taskB.boundingBox();
    if (!box) throw new Error('task B row has no box');
    // Empty space right of the tag line, clear of the done toggle and title.
    await taskB.click({
      delay: 0,
      position: { x: Math.round(box.width * 0.6), y: Math.round(box.height - 6) },
    });
    await expect(page.locator(DETAIL_PANEL)).toContainText('Task B 10405');
    await expect(notesEditor(page)).toContainText('checklist item');
    await expect(notesEditor(page)).not.toContainText(EDITED_NOTE);

    await expectEditKeptOnTaskA(page, taskA);
  });
});
