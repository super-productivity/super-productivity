import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import {
  addProvider,
  type CaldavStub,
  currentProjectId,
  stubCaldav,
  tasksTitled,
} from '../../utils/caldav-vtodo-stub';
import { waitForDialogSettled } from '../../utils/waits';

/**
 * CalDAV task provider, opt-in date push (#10099, #7882): the planned date and
 * the deadline a user sets or clears on a linked task are written to its VTODO
 * as DTSTART and DUE; with the date settings at their default they are not.
 */

// Pinned, so a planned time has one known UTC value.
test.use({ timezoneId: 'Europe/Berlin' });
const NOW = '2030-06-16T12:00:00';

const openDialog = async (
  page: Page,
  taskId: string,
  key: 's' | 'Shift+s',
): Promise<ReturnType<Page['locator']>> => {
  const dialog = page.locator(key === 's' ? 'dialog-schedule-task' : 'dialog-deadline');
  await expect(page.locator('mat-dialog-container')).toHaveCount(0);
  const row = page.locator(`task[id="t-${taskId}"]`);
  await row.focus();
  await row.press(key);
  await expect(dialog).toBeVisible();
  await waitForDialogSettled(page);
  return dialog;
};

const pickDay = (dialog: ReturnType<Page['locator']>, day: number): Promise<void> =>
  dialog
    .locator('.mat-calendar-body-cell')
    .filter({ hasText: new RegExp(`^\\s*${day}\\s*$`) })
    .click();

const planForDay = async (page: Page, taskId: string, day: number): Promise<void> => {
  const dialog = await openDialog(page, taskId, 's');
  await pickDay(dialog, day);
  await dialog.locator('[data-test-id="schedule-submit-btn"]').click();
};

const setDeadlineDay = async (page: Page, taskId: string, day: number): Promise<void> => {
  const dialog = await openDialog(page, taskId, 'Shift+s');
  await pickDay(dialog, day);
  await dialog.getByRole('button', { name: 'Set deadline', exact: true }).click();
};

/** The DTSTART and DUE lines of the todo as the server has it. */
const serverDates = (stub: CaldavStub): string[] =>
  stub.todos[0].body.split('\r\n').filter((line) => /^(DTSTART|DUE)[;:]/.test(line));

test.describe('CalDAV VTODO date push (#10099, #7882)', () => {
  test.beforeEach(async ({ page, workViewPage }) => {
    await page.goto('about:blank');
    await page.clock.setSystemTime(new Date(NOW));
    await page.goto('/');
    await workViewPage.waitForTaskList();
  });

  test('writes planned dates and deadlines the user sets and clears', async ({
    page,
    workViewPage,
    projectPage,
    testPrefix,
  }) => {
    const stub = await stubCaldav(page);
    await projectPage.createAndGoToTestProject();
    await addProvider(page, await currentProjectId(page), {
      createOnServer: true,
      twoWaySync: { dueWithTime: 'both', deadlineWithTime: 'both' },
    });
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-VTODO dates`;
    await workViewPage.addTask(title);
    await expect
      .poll(async () => (await tasksTitled(page, title)).map((t) => t.issueType))
      .toEqual(['CALDAV']);
    const [{ id }] = await tasksTitled(page, title);
    expect(serverDates(stub)).toEqual([]);

    // --- All-day values keep no time and no zone ---
    await planForDay(page, id, 20);
    await expect.poll(() => serverDates(stub)).toEqual(['DTSTART;VALUE=DATE:20300620']);
    await setDeadlineDay(page, id, 25);
    await expect
      .poll(() => serverDates(stub))
      .toEqual(['DTSTART;VALUE=DATE:20300620', 'DUE;VALUE=DATE:20300625']);

    // --- Clearing the deadline leaves the planned date alone ---
    const deadlineDialog = await openDialog(page, id, 'Shift+s');
    await deadlineDialog
      .getByRole('button', { name: 'Remove deadline', exact: true })
      .click();
    await expect.poll(() => serverDates(stub)).toEqual(['DTSTART;VALUE=DATE:20300620']);

    // --- 14:30 in Berlin (CEST) ---
    const timeDialog = await openDialog(page, id, 's');
    await timeDialog.locator('input[type="time"]').fill('14:30');
    await page.keyboard.press('Tab');
    await timeDialog.locator('[data-test-id="schedule-submit-btn"]').click();
    await expect.poll(() => serverDates(stub)).toEqual(['DTSTART:20300620T123000Z']);

    const unplanDialog = await openDialog(page, id, 's');
    await unplanDialog.locator('[data-test-id="schedule-unschedule-btn"]').click();
    await expect.poll(() => serverDates(stub)).toEqual([]);

    // The create and one write per edit.
    expect(stub.puts).toHaveLength(6);
  });

  test('writes no date with the date settings at their default', async ({
    page,
    workViewPage,
    projectPage,
    testPrefix,
  }) => {
    const stub = await stubCaldav(page);
    await projectPage.createAndGoToTestProject();
    await addProvider(page, await currentProjectId(page), {
      createOnServer: true,
      twoWaySync: { title: 'both' },
    });
    await workViewPage.waitForTaskList();
    const title = `${testPrefix}-VTODO no dates`;
    await workViewPage.addTask(title);
    await expect
      .poll(async () => (await tasksTitled(page, title)).map((t) => t.issueType))
      .toEqual(['CALDAV']);
    const [{ id }] = await tasksTitled(page, title);

    await planForDay(page, id, 20);
    await setDeadlineDay(page, id, 25);
    // Pushes run in order: once the title is there, a date would be too.
    const newTitle = `${title} renamed`;
    const row = page.locator(`task[id="t-${id}"]`);
    await row.locator('task-title').click();
    await row.locator('textarea').fill(newTitle);
    await page.keyboard.press('Tab');
    await expect
      .poll(() => stub.todos[0].body.includes(`SUMMARY:${newTitle}`))
      .toBe(true);

    expect(serverDates(stub)).toEqual([]);
    expect(stub.puts).toHaveLength(2);
  });
});
