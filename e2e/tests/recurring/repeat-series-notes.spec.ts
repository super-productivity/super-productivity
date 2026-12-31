import { expect, test } from '../../fixtures/test.fixture';
import type { Page } from '@playwright/test';
import {
  getRepeatNotes,
  getRepeatSeriesView,
  openRecurDialog,
  saveRecurDialog,
  setRecurDefaultNotes,
} from '../../utils/recurring-task-helpers';
import { fillMarkdownEditor, openNotesEditor } from '../../utils/markdown-editor';
import { flushPendingWrites } from '../../utils/waits';

/**
 * Notes of a recurring task: every copy has its own, the series the default.
 * "Update all instances" gives a new default to the open copies that still have
 * the old one, and to nothing else. The first edit on a copy can become the
 * default with "Use from now on".
 */

const editNotesOfOpenTask = async (page: Page, notes: string): Promise<void> => {
  const editor = await openNotesEditor(page.locator('task-detail-panel'));
  await fillMarkdownEditor(editor, notes);
  await page.keyboard.press('Escape');
};

const copyNotes = async (page: Page, title: string): Promise<string[]> =>
  (await getRepeatNotes(page, title)).copies;

test('a new default can reach untouched open copies, an edit can become the default', async ({
  page,
  workViewPage,
  taskPage,
  testPrefix,
}) => {
  const title = `${testPrefix}-notes`;
  const undone = taskPage.getUndoneTasks().filter({ hasText: title });
  const snack = page.locator('snack-custom');

  const goToDay = async (day: string): Promise<void> => {
    await flushPendingWrites(page);
    await page.goto('about:blank');
    await page.clock.setSystemTime(new Date(`${day}T10:00:00`));
    await page.goto('/');
    await workViewPage.waitForTaskList();
    await expect
      .poll(
        async () => (await getRepeatSeriesView(page, title)).cfg?.lastTaskCreationDay,
        {
          timeout: 60000,
        },
      )
      .toBe(day);
  };

  await page.goto('about:blank');
  await page.clock.setSystemTime(new Date('2026-06-15T10:00:00'));
  await page.goto('/');
  await workViewPage.waitForTaskList();
  await workViewPage.addTask(title);
  await taskPage.openTaskDetail(undone.first());
  await openRecurDialog(page);
  await saveRecurDialog(page);

  // The open copy has no notes yet, as the series, so it can follow.
  await setRecurDefaultNotes(page, 'Default 0', 'Only future tasks');
  expect(await getRepeatNotes(page, title)).toEqual({
    series: 'Default 0',
    copies: [''],
  });
  await setRecurDefaultNotes(page, '', 'Only future tasks');
  await setRecurDefaultNotes(page, 'Default A', 'Update all instances');
  await expect.poll(() => copyNotes(page, title)).toEqual(['Default A']);

  // Once edited it keeps its own notes. The offer is not taken.
  await editNotesOfOpenTask(page, 'Default A and mine');
  await expect(snack).toContainText("Only this occurrence's notes changed");
  await setRecurDefaultNotes(page, 'Default B', 'Update all instances');
  await expect
    .poll(() => getRepeatNotes(page, title))
    .toEqual({ series: 'Default B', copies: ['Default A and mine'] });
  await page.keyboard.press('Escape');
  await taskPage.markTaskAsDone(undone.first());

  await goToDay('2026-06-16');
  await expect
    .poll(() => copyNotes(page, title))
    .toEqual(['Default A and mine', 'Default B']);

  await taskPage.openTaskDetail(undone.first());
  await editNotesOfOpenTask(page, 'Better notes');
  await snack.getByRole('button', { name: 'Use from now on' }).click();
  await page.keyboard.press('Escape');
  await taskPage.markTaskAsDone(undone.first());

  await goToDay('2026-06-17');
  await expect
    .poll(() => copyNotes(page, title))
    .toEqual(['Default A and mine', 'Better notes', 'Better notes']);
});
