import { expect, type Page, type Route } from '@playwright/test';

/**
 * A CalDAV server for the CalDAV Todo plugin, stubbed with page.route on the
 * app's own origin, and helpers to bind a project to it.
 */

const DAV_ROOT = '/e2e-caldav-vtodo/';
const PRINCIPAL_PATH = `${DAV_ROOT}principals/e2e/`;
const HOME_PATH = `${DAV_ROOT}calendars/e2e/`;
export const CALENDAR_PATH = `${HOME_PATH}tasks/`;
const CALENDAR_NAME = 'E2E Tasks';
export const CATEGORY = 'sp-e2e';

interface StoredTodo {
  path: string;
  body: string;
  etag: string;
}

export interface CaldavStub {
  todos: StoredTodo[];
  puts: { path: string; ifNoneMatch?: string; body: string }[];
  deletes: { path: string; ifMatch?: string }[];
}

const escapeXml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const multistatus = (responses: string): string =>
  '<?xml version="1.0" encoding="utf-8"?>' +
  '<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">' +
  responses +
  '</d:multistatus>';

const okResponse = (href: string, props: string): string =>
  `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop>` +
  '<d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>';

const todoResponse = (todo: StoredTodo): string =>
  okResponse(
    todo.path,
    '<d:getcontenttype>text/calendar; charset=utf-8</d:getcontenttype>' +
      `<d:getetag>${escapeXml(todo.etag)}</d:getetag>` +
      `<cal:calendar-data>${escapeXml(todo.body)}</cal:calendar-data>`,
  );

/**
 * Enough CalDAV for the CalDAV Todo plugin: principal discovery, the calendar
 * home, VTODO REPORTs (narrowed by a UID text-match), PUT with If-None-Match
 * and DELETE.
 */
export const stubCaldav = async (page: Page): Promise<CaldavStub> => {
  const stub: CaldavStub = { todos: [], puts: [], deletes: [] };
  const davHeaders = {
    DAV: '1, 2, 3, calendar-access',
  };
  await page.route(`**${DAV_ROOT}**`, async (route: Route) => {
    const req = route.request();
    const method = req.method();
    const path = decodeURIComponent(new URL(req.url()).pathname);
    const depth = req.headers()['depth'];
    const xml = (body: string): Promise<void> =>
      route.fulfill({
        status: 207,
        contentType: 'application/xml; charset=utf-8',
        headers: davHeaders,
        body,
      });
    const todo = stub.todos.find((t) => t.path === path);

    if (method === 'PUT') {
      const body = req.postData() ?? '';
      const ifNoneMatch = req.headers()['if-none-match'];
      stub.puts.push({ path, ifNoneMatch, body });
      if (todo && ifNoneMatch === '*') {
        return route.fulfill({ status: 412, body: '' });
      }
      const etag = `"e2e-${stub.puts.length}"`;
      if (todo) {
        todo.body = body;
        todo.etag = etag;
      } else {
        stub.todos.push({ path, body, etag });
      }
      return route.fulfill({ status: 201, headers: { ETag: etag }, body: '' });
    }
    if (method === 'DELETE') {
      stub.deletes.push({ path, ifMatch: req.headers()['if-match'] });
      stub.todos = stub.todos.filter((t) => t.path !== path);
      return route.fulfill({ status: 204, body: '' });
    }
    if (method === 'REPORT' && path === CALENDAR_PATH) {
      const query = req.postData() ?? '';
      const uidMatch = /<[^>]*text-match[^>]*>([^<]+)</.exec(query)?.[1];
      const todos = uidMatch
        ? stub.todos.filter((t) => t.body.includes(`UID:${uidMatch}`))
        : stub.todos;
      return xml(multistatus(todos.map(todoResponse).join('')));
    }
    if (method === 'PROPFIND') {
      if (path === DAV_ROOT) {
        return xml(
          multistatus(
            okResponse(
              DAV_ROOT,
              `<d:current-user-principal><d:href>${PRINCIPAL_PATH}</d:href></d:current-user-principal>`,
            ),
          ),
        );
      }
      if (path === PRINCIPAL_PATH) {
        return xml(
          multistatus(
            okResponse(
              PRINCIPAL_PATH,
              '<d:displayname>e2e</d:displayname>' +
                `<cal:calendar-home-set><d:href>${HOME_PATH}</d:href></cal:calendar-home-set>`,
            ),
          ),
        );
      }
      if (path === HOME_PATH && depth === '1') {
        return xml(
          multistatus(
            okResponse(HOME_PATH, '<d:resourcetype><d:collection/></d:resourcetype>') +
              okResponse(
                CALENDAR_PATH,
                `<d:displayname>${CALENDAR_NAME}</d:displayname>` +
                  '<d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>' +
                  '<cal:supported-calendar-component-set><cal:comp name="VTODO"/>' +
                  '</cal:supported-calendar-component-set>',
              ),
          ),
        );
      }
    }
    console.log(`[CaldavStub] Unhandled ${method} ${path} depth=${depth}`);
    return route.fulfill({ status: 404, body: '' });
  });
  return stub;
};

export const foreignTodo = (
  uid: string,
  summary: string,
  parentUid?: string,
): StoredTodo => ({
  path: `${CALENDAR_PATH}${uid}.ics`,
  etag: `"${uid}"`,
  body: [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//E2E//EN',
    'BEGIN:VTODO',
    `UID:${uid}`,
    'DTSTAMP:20260101T000000Z',
    `SUMMARY:${summary}`,
    `CATEGORIES:${CATEGORY}`,
    ...(parentUid ? [`RELATED-TO:${parentUid}`] : []),
    'STATUS:NEEDS-ACTION',
    'END:VTODO',
    'END:VCALENDAR',
    '',
  ].join('\r\n'),
});

export const dispatch = (page: Page, action: Record<string, unknown>): Promise<void> =>
  page.evaluate((a) => {
    (
      window as unknown as {
        __e2eTestHelpers: { store: { dispatch: (x: unknown) => void } };
      }
    ).__e2eTestHelpers.store.dispatch(a);
  }, action);

export interface StateTask {
  id: string;
  title: string;
  issueId?: string;
  issueType?: string;
}

export const tasksTitled = (page: Page, title: string): Promise<StateTask[]> =>
  page.evaluate((t) => {
    let tasks: StateTask[] = [];
    (
      window as unknown as {
        __e2eTestHelpers: {
          store: {
            subscribe: (
              fn: (s: { tasks: { entities: Record<string, StateTask> } }) => void,
            ) => { unsubscribe: () => void };
          };
        };
      }
    ).__e2eTestHelpers.store
      .subscribe((s) => {
        tasks = Object.values(s.tasks.entities).filter((task) => task.title === t);
      })
      .unsubscribe();
    return tasks;
  }, title);

export const currentProjectId = async (page: Page): Promise<string> => {
  await expect(page).toHaveURL(/\/project\/[^/]+\/tasks/);
  return /\/project\/([^/]+)\/tasks/.exec(page.url())![1];
};

export const addProvider = async (
  page: Page,
  projectId: string,
  serverWrites:
    | {
        createOnServer?: boolean;
        deleteOnServer?: boolean;
        twoWaySync?: Record<string, string>;
      }
    | undefined,
  extraConfig: Record<string, unknown> = {},
): Promise<void> => {
  const id = `caldav-e2e-${Date.now()}`;
  const provider = {
    id,
    issueProviderKey: 'CALDAV',
    isEnabled: true,
    isAutoPoll: true,
    isAutoAddToBacklog: true,
    isIntegratedAddTaskBar: false,
    defaultProjectId: projectId,
    pinnedSearch: null,
    pluginId: 'caldav-issue-provider',
    pluginConfig: {
      resourceName: CALENDAR_NAME,
      caldavUrl: new URL(page.url()).origin + DAV_ROOT,
      username: 'synthetic-user',
      password: 'synthetic-only-not-a-credential',
      categoryFilter: CATEGORY,
      ...extraConfig,
      ...(serverWrites
        ? {
            isAutoCreateIssues: !!serverWrites.createOnServer,
            isDeleteOnServer: !!serverWrites.deleteOnServer,
            ...(serverWrites.twoWaySync ? { twoWaySync: serverWrites.twoWaySync } : {}),
          }
        : {}),
    },
  };
  // The plugin is enabled once a provider of its key exists. Until its code has
  // registered, a new task finds no adapter and is never uploaded.
  const isRegistered = page.waitForEvent('console', {
    predicate: (msg) =>
      msg
        .text()
        .includes("caldav-issue-provider registered issue provider under 'CALDAV'"),
    timeout: 60000,
  });
  await dispatch(page, {
    type: '[IssueProvider/API] Add IssueProvider',
    issueProvider: provider,
    meta: {
      isPersistent: true,
      entityType: 'ISSUE_PROVIDER',
      entityId: id,
      opType: 'CRT',
    },
  });
  await isRegistered;
};
