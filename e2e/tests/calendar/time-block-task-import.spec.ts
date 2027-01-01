import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import { ImportPage } from '../../pages/import.page';
import { addCalendarProvider, stubCalendar } from '../../utils/caldav-events-stub';

// A Monday.
const NOW = '2026-06-15T15:00:00';
const TODOIST_TASKS = [
  { content: 'Overdue', date: '2026-06-12' },
  { content: 'Overdue daily', date: '2026-06-12', rule: 'every day' },
  // Due on a Friday: starting to repeat moves it to 7 June, which is past too.
  { content: 'Overdue on Sundays', date: '2026-06-05', rule: 'every sunday' },
  { content: 'Overdue at 10', date: '2026-06-12T10:00:00' },
  // With a time, repeating starts today at the earliest.
  { content: 'Overdue daily at 10', date: '2026-06-12T10:00:00', rule: 'every day' },
  { content: 'Today daily', date: '2026-06-15', rule: 'every day' },
  { content: 'Wednesday', date: '2026-06-17' },
  { content: 'Thursday at 10', date: '2026-06-18T10:00:00' },
];

/** The local day (YYYYMMDD) of an event's start: a day, or a time in UTC. */
const localDay = (start: string): string => {
  const [, y, mo, d, h, mi] = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)/.exec(start) ?? [];
  if (!y) return start;
  const date = new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi));
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((n) => `${n}`.padStart(2, '0'))
    .join('');
};

/** Todoist's sync API: all tasks at first, then no changes. */
const stubTodoist = async (page: Page): Promise<void> => {
  let isFullSync = true;
  await page.route('https://api.todoist.com/**', async (route) => {
    const items = TODOIST_TASKS.map(({ content, date, rule }, i) => ({
      id: `${i + 1}`,
      project_id: 'p1',
      content,
      child_order: i,
      due: { date, is_recurring: !!rule, string: rule ?? '' },
    }));
    await route.fulfill({
      headers: {
        ['access-control-allow-origin']: '*',
        ['access-control-allow-headers']: '*',
      },
      json: {
        sync_token: 'synthetic',
        full_sync: isFullSync,
        projects: isFullSync ? [{ id: 'p1', name: 'Todoist stub' }] : [],
        items: isFullSync ? items : [],
      },
    });
    isFullSync = false;
  });
};

const importFromTodoist = async (page: Page): Promise<void> => {
  await new ImportPage(page).navigateToImportPage();
  await page.locator('file-imex button', { hasText: 'Import from Todoist' }).click();
  const frame = page.frameLocator('plugin-index iframe');
  await frame.getByLabel('Todoist API token').fill('synthetic-only-not-a-credential');
  await frame.getByRole('button', { name: 'Load preview' }).click();
  await frame.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(frame.getByRole('heading', { name: 'Import finished' })).toBeVisible({
    timeout: 30_000,
  });
};

test('importing tasks adds calendar events only from today on', async ({
  page,
  workViewPage,
  testPrefix,
}) => {
  test.setTimeout(120_000);
  await page.goto('about:blank');
  await page.clock.setSystemTime(new Date(NOW));
  await page.goto('/');
  const { events } = await stubCalendar(page);
  await stubTodoist(page);
  await workViewPage.waitForTaskList();
  await addCalendarProvider(page, { isAutoTimeBlockAllDay: true });

  await importFromTodoist(page);

  // Its event is written after those of the import, so once it is there, no
  // other one is still to come.
  await page.goto('/#/tag/TODAY/tasks');
  await workViewPage.waitForTaskList();
  await workViewPage.addTask('Added last');
  const eventDays = (): string[] =>
    [...events.values()]
      .map((ics) => {
        const title = /^SUMMARY:(.*)$/m.exec(ics)?.[1].trim();
        const start = /^DTSTART.*:(\w+)/m.exec(ics)?.[1] ?? '';
        return `${localDay(start)} ${title}`;
      })
      .sort();
  const lastEvent = `20260615 ${testPrefix}-Added last`;
  await expect.poll(eventDays, { timeout: 15_000 }).toContain(lastEvent);
  expect(eventDays()).toEqual(
    [
      lastEvent,
      '20260615 Overdue daily at 10',
      '20260615 Today daily',
      '20260617 Wednesday',
      '20260618 Thursday at 10',
    ].sort(),
  );
});
