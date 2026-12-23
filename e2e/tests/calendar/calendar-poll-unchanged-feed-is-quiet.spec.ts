import type { Store } from '@ngrx/store';
import type { Page } from '@playwright/test';
import type { Task } from '../../../src/app/features/tasks/task.model';
import type { RootState } from '../../../src/app/root-store/root-state';
import { expect, test } from '../../fixtures/test.fixture';
import { readLocalOpEntries } from '../../utils/audit-error-paths-helpers';
import { scheduleTaskViaDetailPanel } from '../../utils/schedule-task-helper';
import { flushPendingWrites } from '../../utils/waits';

const URL = 'https://example.com/all-day-with-time.ics';
const NOW = new Date('2026-10-24T08:00:00Z');
const POLL_INTERVAL = '10:00';
test.use({ timezoneId: 'Europe/Berlin' });

const allDayEvent = (title: string, day: string, nextDay: string): string =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//SP E2E//EN',
    'BEGIN:VEVENT',
    'UID:all-day-with-time',
    `SUMMARY:${title}`,
    `DTSTART;VALUE=DATE:${day}`,
    `DTEND;VALUE=DATE:${nextDay}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

const getEventTask = (page: Page): Promise<Partial<Task> | undefined> =>
  page.evaluate(() => {
    const store = (window as Window & { __e2eTestHelpers: { store: Store<RootState> } })
      .__e2eTestHelpers.store;
    let state: RootState | undefined;
    store.subscribe((s) => (state = s)).unsubscribe();
    const task = Object.values(state!.tasks.entities).find(
      (t) => t?.issueType === 'ICAL',
    );
    return (
      task && {
        id: task.id,
        title: task.title,
        dueDay: task.dueDay,
        dueWithTime: task.dueWithTime,
      }
    );
  });

const countTaskOps = async (page: Page, taskId: string): Promise<number> => {
  await flushPendingWrites(page);
  return (await readLocalOpEntries(page)).filter((op) => op.entityId === taskId).length;
};

test('calendar poll writes nothing for an unchanged all-day event the user gave a time', async ({
  page,
  workViewPage,
  taskPage,
}) => {
  let icalBody = allDayEvent('All-day event', '20261024', '20261025');
  let feedRequests = 0;
  await page.route(URL, (route) => {
    feedRequests++;
    return route.fulfill({ status: 200, contentType: 'text/calendar', body: icalBody });
  });
  const poll = async (): Promise<void> => {
    const requestsBefore = feedRequests;
    await page.clock.fastForward(POLL_INTERVAL);
    await expect.poll(() => feedRequests).toBeGreaterThan(requestsBefore);
  };
  // A quiet poll leaves nothing to wait for, so a rename follows as a marker:
  // once it arrived, every write of the polls before it is in the op log too.
  const pollUntilRenamed = async (newBody: string, title: string): Promise<void> => {
    icalBody = newBody;
    await poll();
    await expect.poll(async () => (await getEventTask(page))?.title).toBe(title);
  };

  await workViewPage.waitForTaskList();
  await page.goto('about:blank');
  await page.clock.install({ time: NOW });
  await page.goto('/');
  await workViewPage.waitForTaskList();

  await page.locator('.e2e-toggle-issue-provider-panel').click();
  await page.locator('mat-tab-group .mat-mdc-tab').last().click();
  await page.getByRole('button', { name: 'Other (iCal)' }).click();
  const dialog = page.locator('mat-dialog-container');
  await dialog.locator('input[id*="icalUrl"]').fill(URL);
  await dialog.getByRole('checkbox', { name: /auto import events as tasks/i }).check();
  await dialog.locator('button[type="submit"]').click();
  await expect(dialog).toBeHidden();
  await page.keyboard.press('Escape');

  await expect
    .poll(async () => (await getEventTask(page))?.dueDay, { timeout: 15000 })
    .toBe('2026-10-24');
  // Only the wall-clock time is typed into the dialog.
  await scheduleTaskViaDetailPanel(
    page,
    taskPage.getTaskByText('All-day event'),
    new Date(2026, 9, 24, 14, 0),
  );
  const userTime = Date.parse('2026-10-24T12:00:00Z');
  await expect.poll(async () => (await getEventTask(page))?.dueWithTime).toBe(userTime);
  const taskId = (await getEventTask(page))!.id!;

  const opsAfterScheduling = await countTaskOps(page, taskId);
  await poll();
  await poll();
  await poll();
  await pollUntilRenamed(
    allDayEvent('Renamed event', '20261024', '20261025'),
    'Renamed event',
  );
  expect(await countTaskOps(page, taskId)).toBe(opsAfterScheduling + 1);
  expect((await getEventTask(page))!.dueWithTime).toBe(userTime);

  // A real move to another day still arrives, replaces the time, and is quiet after.
  icalBody = allDayEvent('Renamed event', '20261026', '20261027');
  await poll();
  await expect.poll(async () => (await getEventTask(page))?.dueDay).toBe('2026-10-26');
  expect((await getEventTask(page))!.dueWithTime).toBeNull();

  const opsAfterMove = await countTaskOps(page, taskId);
  await poll();
  await poll();
  await pollUntilRenamed(
    allDayEvent('Renamed again', '20261026', '20261027'),
    'Renamed again',
  );
  expect(await countTaskOps(page, taskId)).toBe(opsAfterMove + 1);
});
