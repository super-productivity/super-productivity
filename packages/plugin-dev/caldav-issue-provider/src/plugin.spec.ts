import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  IssueProviderPluginDefinition,
  PluginHttp,
  PluginIssue,
  PluginSearchResult,
} from '@super-productivity/plugin-api';

let definition: IssueProviderPluginDefinition;
let mod: typeof import('./plugin');
const showSnack = vi.fn();

beforeAll(async () => {
  (globalThis as unknown as { PluginAPI: unknown }).PluginAPI = {
    registerIssueProvider: vi.fn((def: IssueProviderPluginDefinition) => {
      definition = def;
    }),
    translate: (key: string) => key,
    showSnack,
    formatDate: (ms: number, format: string) => `${format}:${ms}`,
  };
  mod = await import('./plugin');
});

const ORIGIN = 'https://dav.example.com';
const ROOT = `${ORIGIN}/remote.php/dav/`;
const PRINCIPAL = '/remote.php/dav/principals/users/me/';
const HOME = '/remote.php/dav/calendars/me/';
const CAL = `${HOME}tasks/`;

const cfg = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  resourceName: 'My Tasks',
  caldavUrl: ROOT,
  username: 'me',
  password: 'pw',
  categoryFilter: '',
  ...extra,
});

interface Todo {
  path: string;
  etag: string;
  body: string;
  /** The href the server answers with, when not the path. */
  href?: string;
}

const vtodo = (lines: string[]): string =>
  [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Test//EN',
    'BEGIN:VTODO',
    ...lines,
    'END:VTODO',
    'END:VCALENDAR',
    '',
  ].join('\r\n');

const todo = (uid: string, lines: string[] = [], etag = `"${uid}-1"`): Todo => ({
  path: `${CAL}${uid}.ics`,
  etag,
  body: vtodo([`UID:${uid}`, 'DTSTAMP:20260101T000000Z', ...lines]),
});

const BERLIN_VTIMEZONE = [
  'BEGIN:VTIMEZONE',
  'TZID:Europe/Berlin',
  'BEGIN:STANDARD',
  'DTSTART:19701025T030000',
  'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU',
  'TZOFFSETFROM:+0200',
  'TZOFFSETTO:+0100',
  'END:STANDARD',
  'BEGIN:DAYLIGHT',
  'DTSTART:19700329T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU',
  'TZOFFSETFROM:+0100',
  'TZOFFSETTO:+0200',
  'END:DAYLIGHT',
  'END:VTIMEZONE',
];

const esc = (v: string): string =>
  v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const ms = (responses: string): string =>
  `<?xml version="1.0"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav">${responses}</d:multistatus>`;

const resp = (href: string, props: string): string =>
  `<d:response><d:href>${href}</d:href><d:propstat><d:prop>${props}</d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`;

interface Server {
  todos: Todo[];
  puts: { url: string; body: string; headers: Record<string, string> }[];
  deletes: { url: string; headers: Record<string, string> }[];
  reports: string[];
  readOnly: boolean;
  noAcl?: boolean;
  reportStatus?: number;
  calendarName: string;
  failPut?: boolean;
  failDelete?: boolean;
  /** Calendar homes the principal names before the real one. */
  extraHomesFirst?: string[];
}

const createServer = (): { server: Server; http: PluginHttp } => {
  const server: Server = {
    todos: [],
    puts: [],
    deletes: [],
    reports: [],
    readOnly: false,
    calendarName: 'My Tasks',
  };
  const request = async (
    method: string,
    url: string,
    body?: unknown,
    options?: { headers?: Record<string, string> },
  ): Promise<unknown> => {
    const path = new URL(url).pathname;
    const headers = options?.headers ?? {};
    if (method === 'PROPFIND') {
      if (path === new URL(ROOT).pathname) {
        return ms(
          resp(
            path,
            `<d:current-user-principal><d:href>${PRINCIPAL}</d:href></d:current-user-principal>`,
          ),
        );
      }
      if (path === PRINCIPAL) {
        const homes = [...(server.extraHomesFirst ?? []), HOME];
        return ms(
          resp(
            path,
            `<c:calendar-home-set>${homes.map((h) => `<d:href>${h}</d:href>`).join('')}</c:calendar-home-set>`,
          ),
        );
      }
      if (path === HOME && headers['Depth'] === '1') {
        const privileges = server.readOnly
          ? '<d:current-user-privilege-set><d:privilege><d:read/></d:privilege></d:current-user-privilege-set>'
          : '<d:current-user-privilege-set><d:privilege><d:read/></d:privilege><d:privilege><d:write/></d:privilege></d:current-user-privilege-set>';
        return ms(
          resp(HOME, '<d:resourcetype><d:collection/></d:resourcetype>') +
            resp(
              `${HOME}other/`,
              '<d:displayname>Other</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype>',
            ) +
            (server.noAcl
              ? `<d:response><d:href>${CAL}</d:href><d:propstat><d:prop><d:displayname>${server.calendarName}</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat><d:propstat><d:prop><d:current-user-privilege-set/></d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat></d:response>`
              : resp(
                  CAL,
                  `<d:displayname>${server.calendarName}</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype>${privileges}`,
                )) +
            resp(
              'https://evil.example.com/elsewhere/',
              '<d:displayname>Elsewhere</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype>',
            ),
        );
      }
    }
    if (method === 'REPORT' && path === CAL) {
      if (server.reportStatus) {
        throw Object.assign(new Error('gone'), { status: server.reportStatus });
      }
      const query = String(body);
      server.reports.push(query);
      const uid = /<c:text-match[^>]*>([^<]+)</.exec(query)?.[1];
      const openOnly = query.includes('is-not-defined');
      const matching = server.todos.filter(
        (t) =>
          (!uid || t.body.includes(uid)) && (!openOnly || !/\r\nCOMPLETED:/.test(t.body)),
      );
      return ms(
        matching
          .map((t) =>
            resp(
              t.href ?? t.path,
              `<d:getetag>${esc(t.etag)}</d:getetag><c:calendar-data>${esc(t.body)}</c:calendar-data>`,
            ),
          )
          .join(''),
      );
    }
    throw Object.assign(new Error(`unhandled ${method} ${path}`), { status: 404 });
  };
  const http = {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    request: vi.fn(request),
    put: vi.fn(
      async (
        url: string,
        data: unknown,
        options?: { headers?: Record<string, string> },
      ) => {
        const headers = options?.headers ?? {};
        server.puts.push({ url, body: String(data), headers });
        const path = new URL(url).pathname;
        const existing = server.todos.find((t) => t.path === path);
        if (server.failPut || (existing && headers['If-None-Match'] === '*')) {
          throw Object.assign(new Error('Precondition failed'), { status: 412 });
        }
        const etag = `"put-${server.puts.length}"`;
        if (existing) {
          existing.body = String(data);
          existing.etag = etag;
        } else {
          server.todos.push({ path, body: String(data), etag });
        }
        return '';
      },
    ),
    delete: vi.fn(async (url: string, options?: { headers?: Record<string, string> }) => {
      server.deletes.push({ url, headers: options?.headers ?? {} });
      if (server.failDelete) {
        throw Object.assign(new Error('fail'), { status: 500 });
      }
      const path = new URL(url).pathname;
      server.todos = server.todos.filter((t) => t.path !== path);
      return '';
    }),
  } as unknown as PluginHttp;
  return { server, http };
};

let server: Server;
let http: PluginHttp;

beforeEach(() => {
  mod.resetCaches();
  showSnack.mockClear();
  ({ server, http } = createServer());
});

describe('registration', () => {
  it('keeps the CALDAV key, the ETag marker and the sync field names', () => {
    expect(definition.isLastUpdatedOpaque).toBe(true);
    const fields = definition.fieldMappings!.map((m) => `${m.taskField}:${m.issueField}`);
    expect(fields).toEqual([
      'isDone:completed',
      'title:summary',
      'notes:note',
      'dueWithTime:dtstart',
      'dueDay:dtstart',
      'deadlineWithTime:due',
      'deadlineDay:due',
    ]);
    // the former built-in defaults
    expect(definition.fieldMappings!.map((m) => m.defaultDirection).slice(0, 3)).toEqual([
      'pullOnly',
      'pullOnly',
      'off',
    ]);
    // Dates: off by default, and then only for the user's own date edits.
    const dateMappings = definition.fieldMappings!.slice(3);
    expect(
      dateMappings.every(
        (m) => m.isPullOnly && m.isDirectEditPush && m.defaultDirection === 'pullOnly',
      ),
    ).toBe(true);
    const toIssue = (field: string, value: unknown): unknown =>
      dateMappings
        .find((m) => m.taskField === field)!
        .toIssueValue(value, { issueId: 'a' });
    expect(toIssue('dueDay', '2026-09-25')).toBe('2026-09-25');
    // iCalendar times have no milliseconds: the baseline must equal the re-read.
    expect(toIssue('dueWithTime', Date.UTC(2026, 8, 25, 12, 0, 0, 123))).toBe(
      Date.UTC(2026, 8, 25, 12, 0, 0),
    );
    // An empty field says nothing about the date the other field of the pair holds.
    expect(toIssue('dueWithTime', null)).toBeUndefined();
    expect(toIssue('deadlineDay', undefined)).toBeUndefined();
  });

  it('accepts a server URL whatever the case of its scheme', () => {
    const urlField = definition.configFields.find((f) => f.key === 'caldavUrl')!;
    const pattern = new RegExp(urlField.pattern!);
    for (const url of [
      'https://dav.example.com/x/',
      'Https://dav.example.com',
      'dav.example.com:8443/',
    ]) {
      expect(pattern.test(url)).toBe(true);
    }
    expect(pattern.test('ftp://dav.example.com')).toBe(false);
  });

  it('sends basic auth and the X-Requested-With header', () => {
    expect(definition.getHeaders(cfg())).toEqual({
      Authorization: `Basic ${btoa('me:pw')}`,
      'X-Requested-With': 'SuperProductivity',
    });
    expect(definition.getHeaders(cfg({ password: '' }))).toEqual({});
  });
});

describe('hashEtag', () => {
  // values of the former built-in implementation, which linked tasks store
  it('matches the built-in hash', () => {
    expect(mod.hashEtag('')).toBe(0);
    expect(mod.hashEtag('"abc"')).toBe(34386722);
    expect(mod.hashEtag('"e2e-1"')).toBe(-1243839224);
  });
});

describe('poll interval', () => {
  it('defaults to 10 minutes and clamps the setting', () => {
    expect(definition.getPollIntervalMs!({})).toBe(600000);
    expect(definition.getPollIntervalMs!({ pollIntervalMinutes: 5 })).toBe(300000);
    expect(definition.getPollIntervalMs!({ pollIntervalMinutes: '15' })).toBe(900000);
    expect(definition.getPollIntervalMs!({ pollIntervalMinutes: 0.1 })).toBe(60000);
    expect(definition.getPollIntervalMs!({ pollIntervalMinutes: 999999 })).toBe(
      24 * 60 * 60000,
    );
    expect(definition.getPollIntervalMs!({ pollIntervalMinutes: 'x' })).toBe(600000);
  });
});

describe('mapping a VTODO', () => {
  const map = (lines: string[], etag = '"e"'): ReturnType<typeof mod.mapTodo> =>
    mod.mapTodo({ url: `${ORIGIN}${CAL}a.ics`, etag, data: todo('a', lines).body });

  it('reads completion from COMPLETED, STATUS or PERCENT-COMPLETE', () => {
    expect(map([]).completed).toBe(false);
    expect(map(['COMPLETED:20260102T000000Z']).completed).toBe(true);
    expect(map(['STATUS:COMPLETED']).completed).toBe(true);
    expect(map(['PERCENT-COMPLETE:100']).completed).toBe(true);
    expect(map(['PERCENT-COMPLETE:50']).completed).toBe(false);
  });

  it('encodes all-day dates as days and timed ones as timestamps', () => {
    const allDay = map(['DTSTART;VALUE=DATE:20261210', 'DUE;VALUE=DATE:20261212']);
    expect(allDay.dtstart).toBe('2026-12-10');
    expect(allDay.due).toBe('2026-12-12');
    const timed = map(['DTSTART:20261210T090000Z', 'DUE:20261212T170000Z']);
    expect(timed.dtstart).toBe(Date.UTC(2026, 11, 10, 9));
    expect(timed.due).toBe(Date.UTC(2026, 11, 12, 17));
    expect(timed.startLabel).toBe(`datetime:${Date.UTC(2026, 11, 10, 9)}`);
    expect(map([]).dtstart).toBeUndefined();
  });

  it('maps content, parent, recurrence, labels and the ETag marker', () => {
    const issue = map(
      [
        'SUMMARY:Buy milk',
        'DESCRIPTION:2 liters',
        'CATEGORIES:home,errand',
        'PRIORITY:1',
        'PERCENT-COMPLETE:40',
        'STATUS:IN-PROCESS',
        'LOCATION:Shop',
        'RELATED-TO;RELTYPE=CHILD:child-1',
        'RELATED-TO:parent-1',
        'RRULE:FREQ=WEEKLY',
      ],
      '"abc"',
    );
    expect(issue).toEqual(
      expect.objectContaining({
        id: 'a',
        title: 'Buy milk',
        summary: 'Buy milk',
        note: '2 liters',
        labels: ['home', 'errand'],
        priorityLabel: 'High (1)',
        percentLabel: '40%',
        statusLabel: 'In Process',
        location: 'Shop',
        parentId: 'parent-1',
        isRecurring: true,
        etag_hash: 34386722,
        lastUpdated: 34386722,
      }),
    );
    expect(issue.url).toBeUndefined();
  });

  it('marks VTODOs created for a task and ignores self references', () => {
    const uid = mod.taskIdToCaldavUid('task1');
    const issue = mod.mapTodo({
      url: `${ORIGIN}${CAL}x.ics`,
      etag: '"e"',
      data: todo(uid, [`RELATED-TO:${uid}`]).body,
    });
    expect(issue.createdForTaskId).toBe('task1');
    expect(issue.parentId).toBeUndefined();
    expect(mod.caldavUidToTaskId('foreign@x')).toBeNull();
  });
});

describe('date field mappings', () => {
  const mapping = (taskField: string) =>
    definition.fieldMappings!.find((m) => m.taskField === taskField)!;
  const ctx = { issueId: 'a' };

  it('fills the day or the time and clears the other', () => {
    expect(mapping('dueDay').toTaskValue('2026-12-10', ctx)).toBe('2026-12-10');
    expect(mapping('dueWithTime').toTaskValue('2026-12-10', ctx)).toBeNull();
    expect(mapping('dueWithTime').toTaskValue(123, ctx)).toBe(123);
    expect(mapping('dueDay').toTaskValue(123, ctx)).toBeNull();
    expect(mapping('deadlineDay').toTaskValue(undefined, ctx)).toBeNull();
  });
});

describe('calendar lookup and reads', () => {
  it('finds the calendar via principal and home by display name', async () => {
    server.todos.push(todo('a', ['SUMMARY:Alpha']), todo('b', ['SUMMARY:Beta']));
    const results = await definition.searchIssues('Al', cfg(), http);
    expect(results.map((r) => r.id)).toEqual(['a']);
    expect(server.reports[0]).toContain('is-not-defined');
  });

  it('finds the calendar by its URI when no display name matches', async () => {
    server.calendarName = 'Renamed';
    server.todos.push(todo('a'));
    const results = await definition.searchIssues(
      '',
      cfg({ resourceName: 'tasks' }),
      http,
    );
    expect(results.map((r) => r.id)).toEqual(['a']);
  });

  it('adds the trailing slash a server URL without one needs', async () => {
    server.todos.push(todo('a'));
    const results = await definition.searchIssues(
      '',
      cfg({ caldavUrl: ROOT.replace(/\/$/, '') }),
      http,
    );
    expect(results.map((r) => r.id)).toEqual(['a']);
  });

  it('reports a missing calendar', async () => {
    await expect(
      definition.searchIssues('', cfg({ resourceName: 'Nope' }), http),
    ).rejects.toThrow('ERR.CALENDAR_NOT_FOUND');
    expect(showSnack).toHaveBeenCalledWith(expect.objectContaining({ type: 'ERROR' }));
  });

  it('rejects an incomplete config without a request', async () => {
    await expect(
      definition.searchIssues('', cfg({ password: '' }), http),
    ).rejects.toThrow('ERR.NOT_CONFIGURED');
    expect(http.request).not.toHaveBeenCalled();
  });

  it('leaves out todos completed by STATUS or PERCENT-COMPLETE alone', async () => {
    server.todos.push(
      todo('a'),
      todo('b', ['STATUS:COMPLETED']),
      todo('c', ['PERCENT-COMPLETE:100']),
    );
    expect((await definition.searchIssues('', cfg(), http)).map((r) => r.id)).toEqual([
      'a',
    ]);
    const backlog = await definition.getNewIssuesForBacklog!(cfg(), http, {
      existingIssueIds: [],
    });
    expect(backlog.map((r) => r.id)).toEqual(['a']);
  });

  it('filters search by the category filter', async () => {
    server.todos.push(todo('a', ['CATEGORIES:work']), todo('b', ['CATEGORIES:home']));
    const results = await definition.searchIssues(
      '',
      cfg({ categoryFilter: 'work' }),
      http,
    );
    expect(results.map((r) => r.id)).toEqual(['a']);
  });

  it('refreshes by id regardless of completion and category', async () => {
    server.todos.push(
      todo('a', ['COMPLETED:20260102T000000Z', 'CATEGORIES:home']),
      todo('b'),
    );
    const issues = await definition.getByIds!(
      ['a'],
      cfg({ categoryFilter: 'work' }),
      http,
    );
    expect(issues.map((i) => i.id)).toEqual(['a']);
    expect(server.reports.at(-1)).not.toContain('is-not-defined');
  });

  it('gets one VTODO by exact UID even when the server ignores the filter', async () => {
    server.todos.push(todo('abc', ['SUMMARY:Exact']), todo('abcd', ['SUMMARY:Longer']));
    const issue = await definition.getById('abc', cfg(), http);
    expect(issue.title).toBe('Exact');
  });

  it('answers a deleted VTODO with a not-found that two-way sync skips', async () => {
    await expect(definition.getById('gone', cfg(), http)).rejects.toMatchObject({
      status: 404,
      isExpectedSyncSkip: true,
    });
  });

  it('does not report a missing calendar as a deleted VTODO', async () => {
    const error = await definition
      .getById('a', cfg({ resourceName: 'Nope' }), http)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as { status?: number }).status).toBeUndefined();
    expect(
      (error as { isExpectedSyncSkip?: boolean }).isExpectedSyncSkip,
    ).toBeUndefined();
  });

  it('keeps every request on the configured origin', async () => {
    expect(mod.resolveHref(ROOT, '/a/')).toBe(`${ORIGIN}/a/`);
    expect(mod.resolveHref(ROOT, 'http://dav.example.com:8443/a/?x=1')).toBe(
      `${ORIGIN}/a/?x=1`,
    );
    expect(mod.resolveHref(ROOT, 'https://evil.example.com/a/')).toBe(`${ORIGIN}/a/`);
    expect(
      new URL(mod.resolveHref(ROOT, 'http://x//attacker.example.net/a/')).origin,
    ).toBe(ORIGIN);
    expect(
      mod.resolveHref('https://caldav.icloud.com/', 'https://p42-caldav.icloud.com/a/'),
    ).toBe('https://p42-caldav.icloud.com/a/');

    // a proxy answering with absolute hrefs of another scheme and port
    server.todos.push({
      ...todo('a', ['SUMMARY:Alpha']),
      href: `http://dav.example.com:8443${CAL}a.ics`,
    });
    await definition.updateIssue!('a', { summary: 'New' }, cfg(), http);
    expect(server.puts[0].url).toBe(`${ORIGIN}${CAL}a.ics`);
    const urls = (http.request as ReturnType<typeof vi.fn>).mock.calls.map(
      (c) => c[1] as string,
    );
    expect(urls.every((url) => url.startsWith(`${ORIGIN}/`))).toBe(true);
  });

  it('keeps an item whose href names another host on the configured origin', async () => {
    server.todos.push(todo('a'), {
      ...todo('b', ['SUMMARY:Beta']),
      href: `http://x//attacker.example.net${CAL}b.ics`,
    });
    const results = await definition.searchIssues('', cfg(), http);
    expect(results.map((r) => r.id)).toEqual(['a', 'b']);
    await definition.deleteIssue!('b', cfg({ isDeleteOnServer: true }), http);
    expect(server.deletes.map((d) => new URL(d.url).origin)).toEqual([ORIGIN]);
  });

  it('looks in every calendar home, past one that fails', async () => {
    server.extraHomesFirst = ['/remote.php/dav/broken/'];
    server.todos.push(todo('a'));
    const results = await definition.searchIssues('', cfg(), http);
    expect(results.map((r) => r.id)).toEqual(['a']);
  });

  it('matches a calendar URI as sent or decoded', () => {
    const calendars = [
      { url: `${ORIGIN}${HOME}my%20list/`, readOnly: false, displayName: 'Other' },
    ];
    expect(mod.findCalendar(calendars, 'my list')).toBe(calendars[0]);
    expect(mod.findCalendar(calendars, 'my%20list')).toBe(calendars[0]);
    expect(mod.findCalendar(calendars, 'my')).toBeUndefined();
  });

  it('looks the calendar up again once it is gone, without a not-found', async () => {
    server.todos.push(todo('a'));
    await definition.getById('a', cfg(), http);
    server.reportStatus = 404;
    const error = await definition.getById('a', cfg(), http).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as { status?: number }).status).toBeUndefined();
    await expect(definition.getByIds!(['a'], cfg(), http)).rejects.not.toHaveProperty(
      'status',
    );
    const propfinds = (http.request as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c) => c[0] === 'PROPFIND',
    );
    // the first lookup, then a new one after the failed REPORT evicted it
    expect(propfinds).toHaveLength(6);
    server.reportStatus = undefined;
    expect((await definition.getById('a', cfg(), http)).id).toBe('a');
  });

  it('gives a REPORT of the whole calendar the longest timeout', async () => {
    await definition.getByIds!(['a'], cfg(), http);
    const report = (http.request as ReturnType<typeof vi.fn>).mock.calls.find(
      (c) => c[0] === 'REPORT',
    )!;
    expect(report[3]).toMatchObject({ timeout: 120_000 });
  });

  it('caches the calendar lookup', async () => {
    await definition.searchIssues('', cfg(), http);
    await definition.searchIssues('', cfg(), http);
    const propfinds = (http.request as ReturnType<typeof vi.fn>).mock.calls.filter(
      (c) => c[0] === 'PROPFIND',
    );
    expect(propfinds).toHaveLength(3);
  });
});

describe('calendar options', () => {
  const OTHER_HOME = '/remote.php/dav/calendars/shared/';
  const calendar = (href: string, name: string, comps?: string[]): string =>
    resp(
      href,
      `<d:displayname>${name}</d:displayname><d:resourcetype><d:collection/><c:calendar/></d:resourcetype>` +
        (comps
          ? `<c:supported-calendar-component-set>${comps.map((c) => `<c:comp name="${c}"/>`).join('')}</c:supported-calendar-component-set>`
          : ''),
    );

  const optionsServer = (homes: Record<string, string | Error>): PluginHttp =>
    ({
      request: vi.fn(async (method: string, url: string) => {
        const path = new URL(url).pathname;
        if (path === new URL(ROOT).pathname) {
          return ms(
            resp(
              path,
              `<d:current-user-principal><d:href>${PRINCIPAL}</d:href></d:current-user-principal>`,
            ),
          );
        }
        if (path === PRINCIPAL) {
          return ms(
            resp(
              path,
              `<c:calendar-home-set>${Object.keys(homes)
                .map((h) => `<d:href>${h}</d:href>`)
                .join('')}</c:calendar-home-set>`,
            ),
          );
        }
        const home = homes[path];
        if (method === 'PROPFIND' && home !== undefined) {
          if (home instanceof Error) {
            throw home;
          }
          return ms(
            resp(path, '<d:resourcetype><d:collection/></d:resourcetype>') + home,
          );
        }
        throw Object.assign(new Error(`unhandled ${method} ${path}`), { status: 404 });
      }),
    }) as unknown as PluginHttp;

  const field = (key: string): IssueProviderPluginDefinition['configFields'][number] =>
    definition.configFields.find((f) => f.key === key)!;
  const loadOptions = (
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<{ label: string; value: string }[]> =>
    field('resourceName').loadOptions!(config, http);

  it('offers the calendar as a select that also takes a typed name', () => {
    const resource = field('resourceName');
    expect(resource.type).toBe('select');
    expect(resource.allowCustomValue).toBe(true);
    expect(resource.required).toBe(true);
    const keys = definition.configFields.map((f) => f.key);
    expect(keys.indexOf('resourceName')).toBeGreaterThan(keys.indexOf('password'));
  });

  it('lists the task calendars of every home', async () => {
    const http = optionsServer({
      [HOME]:
        calendar(`${HOME}tasks/`, 'My Tasks', ['VTODO']) +
        calendar(`${HOME}events/`, 'Events', ['VEVENT']) +
        calendar(`${HOME}mixed/`, 'Mixed', ['VEVENT', 'VTODO']) +
        calendar(`${HOME}no%20name/`, ''),
      [OTHER_HOME]: calendar(`${OTHER_HOME}inbox/`, 'Inbox'),
    });
    expect(await loadOptions(cfg(), http)).toEqual([
      { label: 'My Tasks', value: 'My Tasks' },
      { label: 'Mixed', value: 'Mixed' },
      { label: 'no name', value: 'no name' },
      { label: 'Inbox', value: 'Inbox' },
    ]);
  });

  it('offers calendars that share a display name by their URI', async () => {
    const http = optionsServer({
      [HOME]: calendar(`${HOME}personal/`, 'Personal', ['VTODO']),
      [OTHER_HOME]:
        calendar(`${OTHER_HOME}personal_shared_by_bob/`, 'Personal', ['VTODO']) +
        calendar(`${OTHER_HOME}work/`, 'Work', ['VTODO']),
    });
    const options = await loadOptions(cfg(), http);
    expect(options).toEqual([
      { label: 'Personal (personal)', value: 'personal' },
      { label: 'Personal (personal_shared_by_bob)', value: 'personal_shared_by_bob' },
      { label: 'Work', value: 'Work' },
    ]);
    // every value finds its own calendar
    const calendars = [
      { url: `${ORIGIN}${HOME}personal/`, readOnly: false, displayName: 'Personal' },
      {
        url: `${ORIGIN}${OTHER_HOME}personal_shared_by_bob/`,
        readOnly: false,
        displayName: 'Personal',
      },
    ];
    expect(mod.findCalendar(calendars, options[1].value)).toBe(calendars[1]);
  });

  it('offers a task calendar by its URI when an event calendar has its name', async () => {
    const http = optionsServer({
      [HOME]:
        calendar(`${HOME}events/`, 'Work', ['VEVENT']) +
        calendar(`${HOME}tasks/`, 'Work', ['VTODO']),
    });
    const options = await loadOptions(cfg(), http);
    expect(options).toEqual([{ label: 'Work (tasks)', value: 'tasks' }]);
    // the lookup sees the event calendar too, and takes the first name match
    const calendars = [
      { url: `${ORIGIN}${HOME}events/`, readOnly: false, displayName: 'Work' },
      { url: `${ORIGIN}${HOME}tasks/`, readOnly: false, displayName: 'Work' },
    ];
    expect(mod.findCalendar(calendars, options[0].value)).toBe(calendars[1]);
  });

  it('skips a home that fails, and fails when every home does', async () => {
    const broken = Object.assign(new Error('forbidden'), { status: 403 });
    expect(
      await loadOptions(
        cfg(),
        optionsServer({ [OTHER_HOME]: broken, [HOME]: calendar(`${HOME}tasks/`, 'T') }),
      ),
    ).toEqual([{ label: 'T', value: 'T' }]);
    await expect(loadOptions(cfg(), optionsServer({ [HOME]: broken }))).rejects.toBe(
      broken,
    );
  });

  it('needs the URL and the login, but not the calendar', async () => {
    const http = optionsServer({ [HOME]: calendar(`${HOME}tasks/`, 'T') });
    await expect(loadOptions(cfg({ password: '' }), http)).rejects.toThrow(
      'ERR.NOT_CONFIGURED',
    );
    expect(http.request).not.toHaveBeenCalled();
    expect(await loadOptions(cfg({ resourceName: '' }), http)).toHaveLength(1);
  });
});

describe('backlog and subtasks', () => {
  beforeEach(() => {
    server.todos.push(
      todo('parent'),
      todo('child', ['RELATED-TO:parent']),
      todo('orphan', ['RELATED-TO:missing']),
    );
  });

  it('imports everything open without the subtask option', async () => {
    const results = await definition.getNewIssuesForBacklog!(cfg(), http, {
      existingIssueIds: [],
    });
    expect(results.map((r) => r.id)).toEqual(['parent', 'child', 'orphan']);
    expect(await definition.getSubTasks!('parent', cfg(), http)).toEqual([]);
  });

  it('holds children back until their open parent is imported', async () => {
    const c = cfg({ isAddSubTasks: true });
    const first = await definition.getNewIssuesForBacklog!(c, http, {
      existingIssueIds: [],
    });
    expect(first.map((r) => r.id)).toEqual(['parent', 'orphan']);
    const subTasks = await definition.getSubTasks!('parent', c, http);
    expect(subTasks.map((r: PluginSearchResult) => r.id)).toEqual(['child']);
    const later = await definition.getNewIssuesForBacklog!(c, http, {
      existingIssueIds: ['parent', 'orphan'],
    });
    expect(later.map((r) => r.id)).toEqual(['parent', 'child', 'orphan']);
    // one REPORT shared by the poll
    expect(server.reports).toHaveLength(1);
  });

  it('brings all open descendants with a todo, nearest level first', async () => {
    server.todos.push(
      todo('level4', ['RELATED-TO:level3']),
      todo('level3', ['RELATED-TO:child']),
      todo('done', ['RELATED-TO:child', 'STATUS:COMPLETED']),
      todo('below-done', ['RELATED-TO:done']),
    );
    const c = cfg({ isAddSubTasks: true });
    const ids = async (id: string): Promise<string[]> =>
      (await definition.getSubTasks!(id, c, http)).map((r) => r.id);
    expect(await ids('parent')).toEqual(['child', 'level3', 'level4']);
    expect(await ids('level3')).toEqual(['level4']);
  });

  it.each([false, true])(
    'lets the host import a cycle when isAddSubTasks is %s',
    async (isAddSubTasks) => {
      server.todos.push(todo('b', ['RELATED-TO:a']), todo('a', ['RELATED-TO:b']));
      const backlog = (existingIssueIds: string[]) =>
        definition.getNewIssuesForBacklog!(cfg({ isAddSubTasks }), http, {
          existingIssueIds,
        });

      const first = await backlog([]);
      expect(first.find((r) => r.id === 'a')).toMatchObject({ id: 'a' });
      expect(first.find((r) => r.id === 'a')?.parentId).toBeUndefined();
      expect((await backlog(['a'])).find((r) => r.id === 'b')?.parentId).toBe('a');
      expect((await backlog(['b'])).find((r) => r.id === 'a')?.parentId).toBe('b');
    },
  );

  it('ends on todos that name each other as parent', async () => {
    server.todos.push(todo('a', ['RELATED-TO:b']), todo('b', ['RELATED-TO:a']));
    const subTasks = await definition.getSubTasks!(
      'a',
      cfg({ isAddSubTasks: true }),
      http,
    );
    expect(subTasks.map((r) => r.id)).toEqual(['b']);
  });

  it('imports the open child of a parent completed by STATUS alone', async () => {
    server.todos.push(
      todo('done', ['STATUS:COMPLETED']),
      todo('done-child', ['RELATED-TO:done']),
    );
    const results = await definition.getNewIssuesForBacklog!(
      cfg({ isAddSubTasks: true }),
      http,
      { existingIssueIds: [] },
    );
    expect(results.map((r) => r.id)).toEqual(['parent', 'orphan', 'done-child']);
  });
});

describe('two-way sync writes', () => {
  it('pushes completion, title and notes with If-Match and a bumped sequence', async () => {
    server.todos.push(todo('a', ['SUMMARY:Old', 'SEQUENCE:2']));
    await definition.updateIssue!(
      'a',
      { completed: true, summary: 'New', note: 'Body' },
      cfg(),
      http,
    );
    expect(server.puts).toHaveLength(1);
    const put = server.puts[0];
    expect(put.url).toBe(`${ORIGIN}${CAL}a.ics`);
    expect(put.headers['If-Match']).toBe('"a-1"');
    expect(put.body).toContain('STATUS:COMPLETED');
    expect(put.body).toContain('PERCENT-COMPLETE:100');
    // UTC, as RFC 5545 requires
    expect(put.body).toMatch(/\r\nCOMPLETED:\d{8}T\d{6}Z\r\n/);
    expect(put.body).toMatch(/\r\nDTSTAMP:\d{8}T\d{6}Z\r\n/);
    expect(put.body).toMatch(/\r\nLAST-MODIFIED:\d{8}T\d{6}Z\r\n/);
    expect(put.body).toContain('SUMMARY:New');
    expect(put.body).toContain('DESCRIPTION:Body');
    expect(put.body).toContain('SEQUENCE:3');
  });

  it('reopens a STATUS-only completed todo', async () => {
    server.todos.push(todo('a', ['STATUS:COMPLETED']));
    await definition.updateIssue!('a', { completed: false }, cfg(), http);
    expect(server.puts[0].body).toContain('STATUS:NEEDS-ACTION');
  });

  it('writes nothing when nothing changed', async () => {
    server.todos.push(todo('a', ['SUMMARY:Same']));
    await definition.updateIssue!('a', { summary: 'Same', note: '' }, cfg(), http);
    expect(server.puts).toEqual([]);
  });

  it('never completes a recurring VTODO, but writes its other fields', async () => {
    server.todos.push(todo('a', ['SUMMARY:Old', 'RRULE:FREQ=DAILY']));
    await expect(
      definition.updateIssue!('a', { completed: true, summary: 'New' }, cfg(), http),
    ).rejects.toMatchObject({ isExpectedSyncSkip: true });
    expect(server.puts).toHaveLength(1);
    expect(server.puts[0].body).toContain('SUMMARY:New');
    expect(server.puts[0].body).not.toContain('STATUS:COMPLETED');
  });

  describe('dates (#10099, #7882)', () => {
    /** The DTSTART and DUE lines of the only PUT. */
    const writtenDates = (): string[] => {
      expect(server.puts).toHaveLength(1);
      return server.puts[0].body
        .slice(server.puts[0].body.indexOf('BEGIN:VTODO'))
        .split('\r\n')
        .filter((line) => /^(DTSTART|DUE)[;:]/.test(line))
        .sort();
    };
    const update = (changes: Record<string, unknown>): Promise<unknown> =>
      definition.updateIssue!('a', changes, cfg(), http);

    it('writes an all-day value as a date and a time in UTC', async () => {
      server.todos.push(todo('a'));
      await update({ due: '2026-09-25' });
      expect(writtenDates()).toEqual(['DUE;VALUE=DATE:20260925']);

      server.puts.length = 0;
      server.todos = [todo('a')];
      await update({ dtstart: Date.UTC(2026, 8, 25, 12, 0, 0) });
      expect(writtenDates()).toEqual(['DTSTART:20260925T120000Z']);
    });

    it('reads back exactly what it wrote', async () => {
      for (const value of ['2026-09-25', Date.UTC(2026, 8, 25, 12, 30, 0)]) {
        server.puts.length = 0;
        server.todos = [todo('a')];
        await update({ dtstart: value, due: value });
        server.todos = [{ ...todo('a'), body: server.puts[0].body }];
        const issue = await definition.getById('a', cfg(), http);
        expect(definition.extractSyncValues!(issue)).toMatchObject({
          dtstart: value,
          due: value,
        });
      }
    });

    it('drops the time zone of the value it replaces', async () => {
      server.todos.push({
        ...todo('a'),
        body: vtodo(['UID:a', 'DTSTART;TZID=Europe/Berlin:20260925T140000']).replace(
          'BEGIN:VTODO',
          [...BERLIN_VTIMEZONE, 'BEGIN:VTODO'].join('\r\n'),
        ),
      });
      await update({ dtstart: '2026-09-26' });
      expect(server.puts[0].body).toContain('\r\nDTSTART;VALUE=DATE:20260926\r\n');
      expect(server.puts[0].body).not.toContain('DTSTART;TZID');
    });

    it('leaves a date that is the same instant in another zone alone', async () => {
      const withZone = (): Todo => ({
        ...todo('a'),
        body: vtodo([
          'UID:a',
          'SUMMARY:Old',
          'DUE;TZID=Europe/Berlin:20260925T140000',
        ]).replace('BEGIN:VTODO', [...BERLIN_VTIMEZONE, 'BEGIN:VTODO'].join('\r\n')),
      });
      const sameInstant = Date.UTC(2026, 8, 25, 12, 0, 0);
      server.todos.push(withZone());
      await update({ due: sameInstant });
      expect(server.puts).toEqual([]);

      await update({ due: sameInstant, summary: 'New' });
      expect(writtenDates()).toEqual(['DUE;TZID=Europe/Berlin:20260925T140000']);
    });

    it('removes a cleared date and nothing else', async () => {
      server.todos.push(
        todo('a', ['DTSTART;VALUE=DATE:20260920', 'DUE;VALUE=DATE:20260925']),
      );
      await update({ due: null });
      expect(writtenDates()).toEqual(['DTSTART;VALUE=DATE:20260920']);
    });

    it('clears nothing for a value that is not a date', async () => {
      server.todos.push(todo('a', ['DUE;VALUE=DATE:20260925']));
      await update({ due: undefined, dtstart: undefined });
      await update({ due: 'soon' });
      expect(server.puts).toEqual([]);
    });

    it.each(['RRULE:FREQ=WEEKLY', 'RDATE;VALUE=DATE:20261002'])(
      'never changes a date of a recurring VTODO, but writes its other fields (%s)',
      async (recurrence) => {
        server.todos.push(
          todo('a', ['SUMMARY:Old', 'DTSTART;VALUE=DATE:20260925', recurrence]),
        );
        await expect(
          update({ dtstart: '2026-09-26', due: '2026-09-27', summary: 'New' }),
        ).rejects.toMatchObject({
          isExpectedSyncSkip: true,
          skippedFields: ['dtstart', 'due'],
        });
        expect(server.puts[0].body).toContain('SUMMARY:New');
        expect(writtenDates()).toEqual(['DTSTART;VALUE=DATE:20260925']);
      },
    );

    it('names completion as the skipped field of a recurring VTODO', async () => {
      server.todos.push(todo('a', ['RRULE:FREQ=DAILY']));
      await expect(update({ completed: true })).rejects.toMatchObject({
        skippedFields: ['completed'],
      });
    });

    // Strict servers refuse a todo whose dates differ in kind or that is due
    // before it starts, which would block its other fields too.
    it.each([
      ['a deadline of another kind', { due: Date.UTC(2026, 8, 25, 12) }],
      ['a deadline before the start', { due: '2026-09-19' }],
    ])('holds back %s', async (_name, changes) => {
      server.todos.push(todo('a', ['SUMMARY:Old', 'DTSTART;VALUE=DATE:20260920']));
      await expect(update({ ...changes, summary: 'New' })).rejects.toMatchObject({
        isExpectedSyncSkip: true,
        skippedFields: ['due'],
      });
      expect(server.puts[0].body).toContain('SUMMARY:New');
      expect(writtenDates()).toEqual(['DTSTART;VALUE=DATE:20260920']);
    });

    it('writes a held-back date together with the change that makes it fit', async () => {
      server.todos.push(todo('a', ['DTSTART;VALUE=DATE:20260920']));
      const due = Date.UTC(2026, 8, 25, 12);
      await update({ due, dtstart: Date.UTC(2026, 8, 20, 8) });
      expect(writtenDates()).toEqual([
        'DTSTART:20260920T080000Z',
        'DUE:20260925T120000Z',
      ]);
    });

    it('writes the one date of a pair that fits what the server has', async () => {
      server.todos.push(todo('a', ['DTSTART;VALUE=DATE:20260920']));
      await expect(
        update({ dtstart: Date.UTC(2026, 8, 21, 8), due: '2026-09-25' }),
      ).rejects.toMatchObject({ skippedFields: ['dtstart'] });
      expect(writtenDates()).toEqual([
        'DTSTART;VALUE=DATE:20260920',
        'DUE;VALUE=DATE:20260925',
      ]);
    });

    it('accepts a deadline on the start itself', async () => {
      server.todos.push(todo('a', ['DTSTART;VALUE=DATE:20260920']));
      await update({ due: '2026-09-20' });
      expect(writtenDates()).toHaveLength(2);
    });

    it('leaves the dates of a VTODO with a DURATION alone', async () => {
      server.todos.push(todo('a', ['DTSTART:20260920T080000Z', 'DURATION:PT1H']));
      await expect(update({ dtstart: null })).rejects.toMatchObject({
        skippedFields: ['dtstart'],
      });
      expect(server.puts).toEqual([]);
    });
  });

  it('refuses writes to a read-only calendar', async () => {
    server.readOnly = true;
    server.todos.push(todo('a'));
    await expect(
      definition.updateIssue!('a', { summary: 'x' }, cfg(), http),
    ).rejects.toThrow('ERR.CALENDAR_READ_ONLY');
    expect(server.puts).toEqual([]);
  });

  it('writes to a calendar of a server without ACL support', async () => {
    server.noAcl = true;
    server.todos.push(todo('a', ['SUMMARY:Old']));
    await definition.updateIssue!('a', { summary: 'New' }, cfg(), http);
    expect(server.puts).toHaveLength(1);
  });

  it('creates a VTODO named after the task UID without overwriting', async () => {
    const result = await definition.createIssue!(
      'New task',
      cfg({ categoryFilter: 'sp' }),
      http,
      { taskId: 't1' },
    );
    const uid = 'sp-todo-t1@super-productivity';
    expect(result.issueId).toBe(uid);
    expect((result.issueData as PluginIssue)['createdForTaskId']).toBe('t1');
    expect(server.puts[0].url).toBe(`${ORIGIN}${CAL}${encodeURIComponent(uid)}.ics`);
    expect(server.puts[0].headers['If-None-Match']).toBe('*');
    expect(server.puts[0].body).toContain('CATEGORIES:sp');
    expect(server.puts[0].body).toContain('SUMMARY:New task');

    // a repeated create finds the first one (412)
    const again = await definition.createIssue!('Other', cfg(), http, { taskId: 't1' });
    expect(again.issueId).toBe(uid);
    expect(server.todos).toHaveLength(1);
  });

  it('fails a create whose VTODO cannot be found afterwards', async () => {
    server.failPut = true;
    await expect(
      definition.createIssue!('x', cfg(), http, { taskId: 't2' }),
    ).rejects.toMatchObject({ status: 412 });
    await expect(definition.createIssue!('x', cfg(), http)).rejects.toThrow('task id');
  });

  it('deletes only when opted in, with If-Match', async () => {
    server.todos.push(todo('a'));
    await definition.deleteIssue!('a', cfg(), http);
    expect(server.deletes).toEqual([]);

    await definition.deleteIssue!('a', cfg({ isDeleteOnServer: true }), http);
    expect(server.deletes).toEqual([
      { url: `${ORIGIN}${CAL}a.ics`, headers: { 'If-Match': '"a-1"' } },
    ]);
    // already gone: silent
    await definition.deleteIssue!('a', cfg({ isDeleteOnServer: true }), http);
    expect(server.deletes).toHaveLength(1);
  });

  it('never deletes a recurring VTODO and reports a failed delete', async () => {
    server.todos.push(todo('r', ['RRULE:FREQ=DAILY']), todo('b'));
    await expect(
      definition.deleteIssue!('r', cfg({ isDeleteOnServer: true }), http),
    ).rejects.toMatchObject({ isExpectedSyncSkip: true });
    server.failDelete = true;
    await expect(
      definition.deleteIssue!('b', cfg({ isDeleteOnServer: true }), http),
    ).rejects.toMatchObject({ status: 500 });
  });
});
