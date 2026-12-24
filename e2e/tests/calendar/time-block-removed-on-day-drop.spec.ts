import type { Locator, Page } from '@playwright/test';
import { expect, test } from '../../fixtures/test.fixture';
import {
  enablePluginWithVerification,
  waitForPluginManagementInit,
} from '../../helpers/plugin-test.helpers';
import { dispatch, tasksTitled } from '../../utils/caldav-vtodo-stub';

const TITLE = 'Write the quarterly report';
const DAV_ROOT = '/e2e-caldav-events/';
const CALENDAR_PATH = `${DAV_ROOT}calendars/e2e/blocks/`;
const PROVIDER_ID = 'caldav-events-e2e';
const DRAG_SETTLE_MS = 50;

/** The calendar server: its events by path, and every write in order. */
const stubCalendar = async (
  page: Page,
): Promise<{ events: Map<string, string>; writes: string[] }> => {
  const events = new Map<string, string>();
  const writes: string[] = [];
  await page.route(`**${DAV_ROOT}**`, async (route) => {
    const req = route.request();
    const path = decodeURIComponent(new URL(req.url()).pathname);
    if (req.method() === 'PUT') {
      writes.push(`PUT ${path}`);
      events.set(path, req.postData() ?? '');
      return route.fulfill({ status: 201, body: '' });
    }
    if (req.method() === 'DELETE') {
      writes.push(`DELETE ${path}`);
      return route.fulfill({ status: events.delete(path) ? 204 : 404, body: '' });
    }
    return route.fulfill({
      status: 207,
      contentType: 'application/xml; charset=utf-8',
      body: '<?xml version="1.0"?><d:multistatus xmlns:d="DAV:"></d:multistatus>',
    });
  });
  return { events, writes };
};

const addCalendarProvider = async (page: Page): Promise<void> => {
  const isRegistered = page.waitForEvent('console', {
    predicate: (msg) =>
      msg.text().includes('caldav-calendar-provider registered issue provider'),
    timeout: 30000,
  });
  expect(await waitForPluginManagementInit(page)).toBe(true);
  expect(await enablePluginWithVerification(page, 'CalDAV Events')).toBe(true);
  await isRegistered;
  await dispatch(page, {
    type: '[IssueProvider/API] Add IssueProvider',
    issueProvider: {
      id: PROVIDER_ID,
      issueProviderKey: 'plugin:caldav-calendar-provider',
      isEnabled: true,
      isAutoPoll: false,
      isAutoAddToBacklog: false,
      isIntegratedAddTaskBar: false,
      defaultProjectId: null,
      pinnedSearch: null,
      pluginId: 'caldav-calendar-provider',
      pluginConfig: {
        serverUrl: new URL(page.url()).origin + DAV_ROOT,
        username: 'synthetic-user',
        password: 'synthetic-only-not-a-credential',
        isAutoTimeBlock: true,
        timeBlockCalendarId: CALENDAR_PATH,
      },
    },
    meta: {
      isPersistent: true,
      entityType: 'ISSUE_PROVIDER',
      entityId: PROVIDER_ID,
      opType: 'CRT',
    },
  });
  await page.goto('/#/tag/TODAY/tasks');
};

const enableTrayMode = (page: Page): Promise<void> =>
  dispatch(page, {
    type: '[Global Config] Update Global Config Section',
    sectionKey: 'schedule',
    sectionCfg: { untimedTaskPlacement: 'tray' },
    isSkipSnack: true,
    meta: {
      isPersistent: true,
      entityType: 'GLOBAL_CONFIG',
      entityId: 'schedule',
      opType: 'UPD',
    },
  });

const centerOf = async (target: Locator): Promise<{ x: number; y: number }> => {
  await expect(target).toBeVisible();
  const { x, y, width, height } = (await target.boundingBox())!;
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  return { x: x + halfWidth, y: y + halfHeight };
};

const dragTo = async (
  page: Page,
  source: Locator,
  to: { x: number; y: number },
): Promise<void> => {
  const from = await centerOf(source);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + 10, from.y + 10, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 15 });
  await page.waitForTimeout(DRAG_SETTLE_MS);
};

test('dropping a timed task on a day removes its block from the calendar', async ({
  page,
  workViewPage,
  testPrefix,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  const calendar = await stubCalendar(page);
  await workViewPage.waitForTaskList();
  await addCalendarProvider(page);
  await workViewPage.waitForTaskList();
  await workViewPage.addTask(TITLE);
  await enableTrayMode(page);
  const [task] = await tasksTitled(page, `${testPrefix}-${TITLE}`);
  const blockPath = `${CALENDAR_PATH}sp-${task.id}@super-productivity.ics`;
  await page.getByRole('menuitem', { name: 'Schedule', exact: true }).click();

  const week = page.locator('schedule schedule-week');
  const event = week
    .locator('schedule-event:not(.custom-drag-preview)')
    .filter({ hasText: TITLE });
  const chip = week.locator('schedule-tray .chip').filter({ hasText: TITLE });
  const cells = week.locator('schedule-tray .tray-cell');
  const tomorrow = (await cells.nth(1).getAttribute('data-tray-day'))!;

  // Give it a time: the app writes the block.
  const column = await centerOf(
    week.locator(`.col[data-day="${tomorrow}"]:not(.end-of-day)`),
  );
  await dragTo(page, chip, { x: column.x, y: 500 });
  await page.mouse.up();
  await expect(event).toHaveCount(1);
  await expect.poll(() => [...calendar.events.keys()]).toEqual([blockPath]);

  // Drop it on the day header: the task keeps the day and loses the time.
  const dayHeader = week.locator(`.week-header .day[data-tray-day="${tomorrow}"]`);
  await dragTo(page, event, await centerOf(dayHeader));
  await expect(dayHeader).toHaveClass(/drag-over/);
  await page.mouse.up();
  await expect(chip).toBeVisible();
  await expect(event).toHaveCount(0);

  await expect.poll(() => [...calendar.events.keys()]).toEqual([]);
  expect(calendar.writes).toEqual([`PUT ${blockPath}`, `DELETE ${blockPath}`]);
});
