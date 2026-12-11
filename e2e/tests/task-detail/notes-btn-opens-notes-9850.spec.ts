import { expect, test } from '../../fixtures/test.fixture';
import { openNotesEditor } from '../../utils/markdown-editor';
import { cssSelectors } from '../../constants/selectors';

const { DETAIL_PANEL, DETAIL_PANEL_BTN } = cssSelectors;

/**
 * Issue #9850: on a phone the notes icon on a task row opened the detail panel
 * bottom sheet with every section collapsed, so reaching the note took a second
 * tap on "Notes". The icon now opens the panel with the notes section expanded
 * (the same target the checklist badge and the N shortcut use).
 *
 * Run: npm run e2e:file e2e/tests/task-detail/notes-btn-opens-notes-9850.spec.ts -- --retries=0
 */

// Below the 600px breakpoint the detail panel renders as the mobile bottom sheet.
const PHONE = { width: 480, height: 800 };
const NOTE_TEXT = 'Note reachable in one tap 9850';

test.describe('Notes icon opens the notes section (#9850)', () => {
  test('should expand the notes section when tapping the notes icon on a phone', async ({
    page,
    workViewPage,
    taskPage,
  }) => {
    await workViewPage.waitForTaskList();
    await workViewPage.addTask('Task with a note');

    const task = taskPage.getTaskByText('Task with a note').first();
    await taskPage.openTaskDetail(task);

    const detailPanel = page.locator(DETAIL_PANEL);
    // A fresh task shows a notes placeholder row; opening it mounts the inline
    // editor so the note can be typed; blur persists it. The editor
    // is CodeMirror (#9910), so type into it rather than filling a textarea —
    // and Tab still blurs, because the list-indent binding declines outside a
    // list and lets the browser's default focus move through.
    const noteMarkdown = await openNotesEditor(detailPanel);
    const editor = noteMarkdown.locator('.cm-content');
    await editor.click();
    await page.keyboard.type(NOTE_TEXT);
    await editor.press('Tab');
    await expect(noteMarkdown).toContainText(NOTE_TEXT);

    // Close the panel again; on desktop the row button shows the close icon.
    await task.locator(DETAIL_PANEL_BTN).click();
    await expect(detailPanel).not.toBeVisible();

    await page.setViewportSize(PHONE);

    await task.locator(DETAIL_PANEL_BTN).click();
    await expect(detailPanel).toBeVisible();
    // The notes section is no longer a collapsible expansion panel; the
    // equivalent of "expanded" is the editor being visible with the saved note.
    const notesItem = detailPanel.locator('task-detail-item', {
      has: page.locator('inline-markdown'),
    });
    await expect(notesItem.locator('inline-markdown')).toBeVisible();
    await expect(notesItem.locator('inline-markdown')).toContainText(NOTE_TEXT);
  });
});
