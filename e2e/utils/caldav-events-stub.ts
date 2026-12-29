import { expect, type Page } from '@playwright/test';
import {
  enablePluginWithVerification,
  waitForPluginManagementInit,
} from '../helpers/plugin-test.helpers';
import { dispatch } from './caldav-vtodo-stub';

/**
 * A CalDAV server for the CalDAV Events plugin, stubbed with page.route on the
 * app's own origin, and a provider that writes time blocks to it.
 */

const DAV_ROOT = '/e2e-caldav-events/';
export const CALENDAR_PATH = `${DAV_ROOT}calendars/e2e/blocks/`;
const PROVIDER_ID = 'caldav-events-e2e';

/** The calendar server: its events by path, and every write in order. */
export const stubCalendar = async (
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

export const addCalendarProvider = async (
  page: Page,
  extraConfig: Record<string, unknown> = {},
): Promise<void> => {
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
        ...extraConfig,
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
  // The settings stay in the DOM while the page change animates: a test that
  // opens them again right away would find two settings pages.
  await expect(page.locator('config-page')).toHaveCount(0);
};
