import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import type { IssueProviderPluginDefinition } from '@super-productivity/plugin-api';

let definition: IssueProviderPluginDefinition;

beforeAll(async () => {
  (globalThis as any).PluginAPI = {
    registerIssueProvider: vi.fn((def: IssueProviderPluginDefinition) => {
      definition = def;
    }),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };
  await import('./plugin');
});

describe('CalDAV Calendar Plugin', () => {
  describe('fieldMappings', () => {
    const ctx = { issueId: 'event-1' };

    describe('title <-> summary', () => {
      it('should pass title through to issue (toIssueValue)', () => {
        const mapping = definition.fieldMappings!.find((m) => m.taskField === 'title')!;
        expect(mapping.toIssueValue('My Event', ctx)).toBe('My Event');
      });

      it('should strip [DONE] prefix from summary (toTaskValue)', () => {
        const mapping = definition.fieldMappings!.find((m) => m.taskField === 'title')!;
        expect(mapping.toTaskValue('[DONE] My Event', ctx)).toBe('My Event');
      });

      it('should return summary as-is when no [DONE] prefix', () => {
        const mapping = definition.fieldMappings!.find((m) => m.taskField === 'title')!;
        expect(mapping.toTaskValue('My Event', ctx)).toBe('My Event');
      });

      it('should return (No title) for empty summary', () => {
        const mapping = definition.fieldMappings!.find((m) => m.taskField === 'title')!;
        expect(mapping.toTaskValue('', ctx)).toBe('(No title)');
      });
    });

    describe('notes <-> description', () => {
      it('should pass notes to issue', () => {
        const mapping = definition.fieldMappings!.find((m) => m.taskField === 'notes')!;
        expect(mapping.toIssueValue('some notes', ctx)).toBe('some notes');
      });

      it('should pass description to task', () => {
        const mapping = definition.fieldMappings!.find((m) => m.taskField === 'notes')!;
        expect(mapping.toTaskValue('some desc', ctx)).toBe('some desc');
      });

      it('should return empty string for falsy values', () => {
        const mapping = definition.fieldMappings!.find((m) => m.taskField === 'notes')!;
        expect(mapping.toIssueValue('', ctx)).toBe('');
        expect(mapping.toTaskValue('', ctx)).toBe('');
      });
    });

    describe('dueWithTime <-> start_dateTime', () => {
      it('should convert ms timestamp to UTC ISO string (toIssueValue)', () => {
        const mapping = definition.fieldMappings!.find(
          (m) => m.taskField === 'dueWithTime',
        )!;
        const ts = new Date('2026-03-20T10:00:00Z').getTime();
        const result = mapping.toIssueValue(ts, ctx) as string;
        expect(new Date(result).getTime()).toBe(ts);
      });

      it('should convert ISO string to ms timestamp (toTaskValue)', () => {
        const mapping = definition.fieldMappings!.find(
          (m) => m.taskField === 'dueWithTime',
        )!;
        const iso = '2026-03-20T10:00:00Z';
        expect(mapping.toTaskValue(iso, ctx)).toBe(new Date(iso).getTime());
      });

      it('should return null for falsy toIssueValue and undefined for falsy toTaskValue', () => {
        const mapping = definition.fieldMappings!.find(
          (m) => m.taskField === 'dueWithTime',
        )!;
        expect(mapping.toIssueValue(0, ctx)).toBeNull();
        expect(mapping.toTaskValue('', ctx)).toBeUndefined();
      });

      it('should declare dueDay as mutually exclusive', () => {
        const mapping = definition.fieldMappings!.find(
          (m) => m.taskField === 'dueWithTime',
        )!;
        expect(mapping.mutuallyExclusive).toEqual(['dueDay']);
      });
    });

    describe('timeEstimate <-> duration_ms', () => {
      it('should pass number through both directions', () => {
        const mapping = definition.fieldMappings!.find(
          (m) => m.taskField === 'timeEstimate',
        )!;
        expect(mapping.toIssueValue(3600000, ctx)).toBe(3600000);
        expect(mapping.toTaskValue(1800000, ctx)).toBe(1800000);
      });

      it('should return 0 for falsy values', () => {
        const mapping = definition.fieldMappings!.find(
          (m) => m.taskField === 'timeEstimate',
        )!;
        expect(mapping.toIssueValue(0, ctx)).toBe(0);
        expect(mapping.toTaskValue(0, ctx)).toBe(0);
      });
    });

    describe('dueDay <-> start_date', () => {
      it('should pass date string through both directions', () => {
        const mapping = definition.fieldMappings!.find((m) => m.taskField === 'dueDay')!;
        expect(mapping.toIssueValue('2026-03-20', ctx)).toBe('2026-03-20');
        expect(mapping.toTaskValue('2026-03-20', ctx)).toBe('2026-03-20');
      });

      it('should return null for falsy toIssueValue and undefined for falsy toTaskValue', () => {
        const mapping = definition.fieldMappings!.find((m) => m.taskField === 'dueDay')!;
        expect(mapping.toIssueValue('', ctx)).toBeNull();
        expect(mapping.toTaskValue('', ctx)).toBeUndefined();
      });

      it('should declare dueWithTime as mutually exclusive', () => {
        const mapping = definition.fieldMappings!.find((m) => m.taskField === 'dueDay')!;
        expect(mapping.mutuallyExclusive).toEqual(['dueWithTime']);
      });
    });
  });

  describe('extractSyncValues', () => {
    it('should normalize timed event to UTC ISO', () => {
      const issue = {
        id: 'e1',
        title: 'Meeting',
        body: 'notes',
        start: '20260320T120000Z',
        end: '20260320T130000Z',
        startParams: '',
      };

      const result = definition.extractSyncValues!(issue as any);

      expect(result.start_dateTime).toBe('2026-03-20T12:00:00.000Z');
      expect(result.duration_ms).toBe(3600000);
      expect(result.summary).toBe('Meeting');
      expect(result.description).toBe('notes');
    });

    it('should extract all-day event fields', () => {
      const issue = {
        id: 'e1',
        title: 'Holiday',
        body: '',
        start: '20260320',
        end: '20260321',
        startParams: 'VALUE=DATE',
      };

      const result = definition.extractSyncValues!(issue as any);

      expect(result.start_date).toBe('2026-03-20');
      expect(result.start_dateTime).toBeUndefined();
      expect(result.duration_ms).toBe(0);
    });

    it('should handle missing start/end gracefully', () => {
      const issue = { id: 'e1', title: 'Bare', body: '' };

      const result = definition.extractSyncValues!(issue as any);

      expect(result.start_dateTime).toBeUndefined();
      expect(result.start_date).toBeUndefined();
      expect(result.duration_ms).toBe(0);
    });

    it('should use DURATION property when available', () => {
      const issue = {
        id: 'e1',
        title: 'Event with duration',
        body: '',
        start: '20260320T100000Z',
        startParams: '',
        duration: 'PT2H30M',
      };

      const result = definition.extractSyncValues!(issue as any);

      expect(result.start_dateTime).toBe('2026-03-20T10:00:00.000Z');
      expect(result.duration_ms).toBe(2 * 60 * 60 * 1000 + 30 * 60 * 1000);
    });

    // Regression for #8564: the "+ add to schedule" flow passes the
    // PluginSearchResult shape (epoch-ms `start`/`duration`, `isAllDay` flag),
    // not the iCal-string shape getById returns. This used to throw
    // `n.slice is not a function` inside parseIcalDateTime.
    it('should handle numeric (PluginSearchResult) timed event without throwing', () => {
      const startMs = Date.UTC(2026, 2, 20, 12, 0, 0);
      const issue = {
        id: 'e1',
        title: 'Meeting',
        body: 'notes',
        start: startMs,
        dueWithTime: startMs,
        duration: 30 * 60 * 1000,
        isAllDay: false,
      };

      const result = definition.extractSyncValues!(issue as any);

      expect(result.start_dateTime).toBe('2026-03-20T12:00:00.000Z');
      expect(result.start_date).toBeUndefined();
      expect(result.duration_ms).toBe(30 * 60 * 1000);
      expect(result.summary).toBe('Meeting');
    });

    it('should handle numeric (PluginSearchResult) all-day event', () => {
      // All-day occurrences are stamped at local midnight.
      const startMs = new Date(2026, 2, 20, 0, 0, 0).getTime();
      const issue = {
        id: 'e1',
        title: 'Holiday',
        body: '',
        start: startMs,
        duration: 0,
        isAllDay: true,
      };

      const result = definition.extractSyncValues!(issue as any);

      expect(result.start_date).toBe('2026-03-20');
      expect(result.start_dateTime).toBeUndefined();
      expect(result.duration_ms).toBe(0);
    });

    it('should not throw or seed a corrupt baseline on a non-finite numeric start', () => {
      const issue = { id: 'e1', title: 'Broken', body: '', start: NaN, isAllDay: false };

      const result = definition.extractSyncValues!(issue as any);

      expect(result.start_dateTime).toBeUndefined();
      expect(result.start_date).toBeUndefined();
      expect(result.duration_ms).toBe(0);
    });
  });

  describe('updateIssue', () => {
    let mockHttp: {
      get: any;
      post: any;
      put: any;
      patch: any;
      delete: any;
      request: any;
    };
    const cfg = {
      serverUrl: 'https://cloud.example.com/dav',
      username: 'user',
      password: 'pass',
    };

    const sampleIcal = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:event-1',
      'DTSTART:20260320T100000Z',
      'DTEND:20260320T110000Z',
      'SUMMARY:Original Title',
      'DESCRIPTION:Original notes',
      'DTSTAMP:20260320T090000Z',
      'LAST-MODIFIED:20260320T090000Z',
      'SEQUENCE:0',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    beforeEach(() => {
      mockHttp = {
        get: vi.fn().mockResolvedValue(sampleIcal),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
        request: vi.fn(),
      };
    });

    it('should update summary when title changes', async () => {
      await definition.updateIssue!(
        'event-1',
        { summary: 'New Title' },
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.get).toHaveBeenCalledTimes(1);
      expect(mockHttp.put).toHaveBeenCalledTimes(1);
      const [, body] = mockHttp.put.mock.calls[0];
      expect(body).toContain('SUMMARY:New Title');
    });

    it('should update description when notes change', async () => {
      await definition.updateIssue!(
        'event-1',
        { description: 'New notes' },
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.put).toHaveBeenCalledTimes(1);
      const [, body] = mockHttp.put.mock.calls[0];
      expect(body).toContain('DESCRIPTION:New notes');
    });

    it('should update DTSTART/DTEND for timed event changes', async () => {
      const startIso = '2026-03-20T14:00:00.000Z';
      await definition.updateIssue!(
        'event-1',
        { start_dateTime: startIso, duration_ms: 3600000 },
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.put).toHaveBeenCalledTimes(1);
      const [, body] = mockHttp.put.mock.calls[0];
      expect(body).toContain('DTSTART:20260320T140000Z');
      expect(body).toContain('DTEND:20260320T150000Z');
    });

    it('should update DTSTART/DTEND for all-day event changes', async () => {
      await definition.updateIssue!(
        'event-1',
        { start_date: '2026-03-25' },
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.put).toHaveBeenCalledTimes(1);
      const [, body] = mockHttp.put.mock.calls[0];
      expect(body).toContain('DTSTART;VALUE=DATE:20260325');
      expect(body).toContain('DTEND;VALUE=DATE:20260326');
    });

    it('should update end when only duration changes', async () => {
      await definition.updateIssue!(
        'event-1',
        { duration_ms: 7200000 },
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.get).toHaveBeenCalledTimes(1);
      expect(mockHttp.put).toHaveBeenCalledTimes(1);
      const [, body] = mockHttp.put.mock.calls[0];
      expect(body).toContain('DTEND:20260320T120000Z');
    });

    it('should not call put when no recognized fields changed', async () => {
      await definition.updateIssue!(
        'event-1',
        { unknown_field: 'value' },
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.put).not.toHaveBeenCalled();
    });

    it('should strip DURATION when setting DTEND (RFC 5545 mutual exclusion)', async () => {
      const icalWithDuration = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:event-1',
        'DTSTART:20260320T100000Z',
        'DURATION:PT1H',
        'SUMMARY:Duration Event',
        'DTSTAMP:20260320T090000Z',
        'LAST-MODIFIED:20260320T090000Z',
        'SEQUENCE:0',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n');
      mockHttp.get = vi.fn().mockResolvedValue(icalWithDuration);

      await definition.updateIssue!(
        'event-1',
        { start_dateTime: '2026-03-20T14:00:00.000Z', duration_ms: 3600000 },
        cfg as any,
        mockHttp as any,
      );

      const [, body] = mockHttp.put.mock.calls[0];
      expect(body).toContain('DTEND:');
      expect(body).not.toContain('DURATION:');
    });

    it('should convert to all-day event when start_dateTime is null (unschedule)', async () => {
      await definition.updateIssue!(
        'event-1',
        { start_dateTime: null },
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.put).toHaveBeenCalledTimes(1);
      const [, body] = mockHttp.put.mock.calls[0];
      expect(body).toContain('DTSTART;VALUE=DATE:');
      expect(body).toContain('DTEND;VALUE=DATE:');
    });

    it('should bump SEQUENCE on update', async () => {
      await definition.updateIssue!(
        'event-1',
        { summary: 'Updated' },
        cfg as any,
        mockHttp as any,
      );

      const [, body] = mockHttp.put.mock.calls[0];
      expect(body).toContain('SEQUENCE:1');
    });
  });

  describe('createIssue', () => {
    it('should create an all-day event with PUT', async () => {
      const mockHttp = {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
        request: vi.fn(),
      };

      const result = await definition.createIssue!(
        'New Task',
        {
          serverUrl: 'https://cloud.example.com/dav',
          username: 'user',
          password: 'pass',
          writeCalendarId: '/dav/calendars/user/default/',
        } as any,
        mockHttp as any,
      );

      expect(mockHttp.put).toHaveBeenCalledTimes(1);
      const [url, body, opts] = mockHttp.put.mock.calls[0];
      expect(url).toContain('/dav/calendars/user/default/');
      expect(url).toMatch(/\.ics$/);
      expect(body).toContain('SUMMARY:New Task');
      expect(body).toContain('DTSTART;VALUE=DATE:');
      expect(body).toContain('DTEND;VALUE=DATE:');
      expect(opts.headers['If-None-Match']).toBe('*');
      expect(result.issueId).toBeDefined();
      expect(result.issueData.title).toBe('New Task');
    });
  });

  describe('deleteIssue', () => {
    it('should call DELETE on the event URL', async () => {
      const mockHttp = {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
        request: vi.fn(),
      };

      await definition.deleteIssue!(
        '/dav/calendars/user/default/::/dav/calendars/user/default/event-uid.ics',
        {
          serverUrl: 'https://cloud.example.com/dav',
          username: 'user',
          password: 'pass',
        } as any,
        mockHttp as any,
      );

      expect(mockHttp.delete).toHaveBeenCalledTimes(1);
      const [url] = mockHttp.delete.mock.calls[0];
      expect(url).toContain('event-uid.ics');
    });
  });

  describe('iCloud partition event URLs', () => {
    const config = {
      serverUrl: 'https://caldav.icloud.com/',
    };
    const calendarHref = 'https://p148-caldav.icloud.com/123456/calendars/work/';
    const eventHref = '/123456/calendars/work/event.ics';
    const issueId = `${calendarHref}::${eventHref}`;
    const eventUrl = `https://p148-caldav.icloud.com${eventHref}`;
    const ical = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:event',
      'DTSTART:20260320T100000Z',
      'DTEND:20260320T110000Z',
      'SUMMARY:Partition event',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const makeHttp = () => ({
      get: vi.fn().mockResolvedValue(ical),
      put: vi.fn(),
      delete: vi.fn(),
    });

    it('gets the event from its partition host', async () => {
      const http = makeHttp();

      await definition.getById!(issueId, config as any, http as any);

      expect(http.get).toHaveBeenCalledWith(eventUrl, { responseType: 'text' });
    });

    it('preserves escaped backslashes and decodes text escapes in event fields', async () => {
      const http = makeHttp();
      http.get.mockResolvedValue(
        [
          'BEGIN:VEVENT',
          String.raw`SUMMARY:C:\\new\\notes`,
          String.raw`DESCRIPTION:C:\\Next\\,\\;\nline\Nend\,\;`,
          'END:VEVENT',
        ].join('\r\n'),
      );

      const event = await definition.getById!(issueId, config as any, http as any);

      expect(event.title).toBe(String.raw`C:\new\notes`);
      expect(event.body).toBe(String.raw`C:\Next\,\;` + '\nline\nend,;');
    });

    it('links to the event on its partition host', () => {
      expect(definition.getIssueLink!(issueId, config as any)).toBe(eventUrl);
    });

    it('updates the event on its partition host', async () => {
      const http = makeHttp();

      await definition.updateIssue!(
        issueId,
        { summary: 'Updated' },
        config as any,
        http as any,
      );

      expect(http.get).toHaveBeenCalledWith(eventUrl, { responseType: 'text' });
      expect(http.put).toHaveBeenCalledWith(
        eventUrl,
        expect.any(String),
        expect.any(Object),
      );
    });

    it('deletes the event from its partition host', async () => {
      const http = makeHttp();

      await definition.deleteIssue!(issueId, config as any, http as any);

      expect(http.delete).toHaveBeenCalledWith(eventUrl, { responseType: 'text' });
    });
  });

  describe('getHeaders', () => {
    it('should return Basic auth header', async () => {
      const headers = await definition.getHeaders({
        username: 'user',
        password: 'pass',
      } as any);

      // UTF-8 safe encoding: TextEncoder → btoa
      const expected =
        'Basic ' + btoa(String.fromCodePoint(...new TextEncoder().encode('user:pass')));
      expect(headers.Authorization).toBe(expected);
    });

    it('should return empty headers when credentials are missing', () => {
      const headers = definition.getHeaders({} as any);
      expect(headers).toEqual({});
    });
  });

  describe('getNewIssuesForBacklog (Nextcloud XML parsing)', () => {
    const NEXTCLOUD_REPORT_RESPONSE = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>/remote.php/dav/calendars/admin/personal/event1.ics</d:href>
    <d:propstat>
      <d:prop>
        <d:getetag>"abc123"</d:getetag>
        <cal:calendar-data>BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:event1-uid
DTSTART:20260320T100000Z
DTEND:20260320T110000Z
SUMMARY:Test Meeting
DESCRIPTION:A test event
STATUS:CONFIRMED
END:VEVENT
END:VCALENDAR</cal:calendar-data>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`;

    it('should parse Nextcloud REPORT response into events', async () => {
      // Pin "now" so the canned DTSTART:20260320T100000Z falls inside the sync window.
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-03-15T00:00:00Z'));
      try {
        const mockHttp = {
          get: vi.fn(),
          post: vi.fn(),
          put: vi.fn(),
          patch: vi.fn(),
          delete: vi.fn(),
          request: vi.fn().mockResolvedValue(NEXTCLOUD_REPORT_RESPONSE),
        };

        const events = await definition.getNewIssuesForBacklog!(
          {
            serverUrl: 'https://example.com/dav',
            username: 'admin',
            password: 'pass',
            readCalendarIds: ['/remote.php/dav/calendars/admin/personal/'],
          } as any,
          mockHttp as any,
        );

        expect(events.length).toBe(1);
        expect(events[0].title).toBe('Test Meeting');
        expect(events[0].description).toBe('A test event');
        expect(events[0].isAllDay).toBe(false);
        expect(events[0].start).toBeDefined();
        // Compound ID should contain the event href from REPORT, not the UID
        expect(events[0].id).toContain('event1.ics');
      } finally {
        vi.useRealTimers();
      }
    });

    it('skips time-block events Super Productivity wrote itself (#9830)', async () => {
      // When the time-block calendar is also a read calendar, the REPORT returns
      // the mirror of each scheduled task; it must not show up as a second entry.
      const withOwnTimeBlock = NEXTCLOUD_REPORT_RESPONSE.replace(
        '</d:multistatus>',
        `  <d:response>
    <d:href>/remote.php/dav/calendars/admin/personal/sp-task1%40super-productivity.ics</d:href>
    <d:propstat>
      <d:prop>
        <d:getetag>"def456"</d:getetag>
        <cal:calendar-data>BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:sp-task1@super-productivity
DTSTART:20260320T120000Z
DTEND:20260320T130000Z
SUMMARY:Scheduled task
END:VEVENT
END:VCALENDAR</cal:calendar-data>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`,
      );
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-03-15T00:00:00Z'));
      try {
        const mockHttp = { request: vi.fn().mockResolvedValue(withOwnTimeBlock) };
        const cfg = {
          serverUrl: 'https://example.com/dav',
          readCalendarIds: ['/remote.php/dav/calendars/admin/personal/'],
        } as any;

        const events = await definition.getNewIssuesForBacklog!(cfg, mockHttp as any);
        expect(events.map((e) => e.title)).toEqual(['Test Meeting']);

        const found = await definition.searchIssues('task', cfg, mockHttp as any);
        expect(found).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    it('returns successful calendar events when another selected calendar fails', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-03-15T00:00:00Z'));
      const pluginLog = (globalThis as any).PluginAPI.log;
      pluginLog.warn.mockClear();
      try {
        const mockHttp = {
          get: vi.fn(),
          post: vi.fn(),
          put: vi.fn(),
          patch: vi.fn(),
          delete: vi.fn(),
          request: vi.fn(async (_method: string, url: string) => {
            if (url.endsWith('/broken/')) {
              throw Object.assign(new Error('Forbidden'), { status: 403 });
            }
            return NEXTCLOUD_REPORT_RESPONSE;
          }),
        };

        const events = await definition.getNewIssuesForBacklog!(
          {
            serverUrl: 'https://example.com/dav',
            username: 'admin',
            password: 'pass',
            readCalendarIds: [
              '/remote.php/dav/calendars/admin/personal/',
              '/remote.php/dav/calendars/admin/broken/',
            ],
          } as any,
          mockHttp as any,
        );

        expect(events).toHaveLength(1);
        expect(events[0].title).toBe('Test Meeting');
        expect(pluginLog.warn).toHaveBeenCalledWith(
          '[CalDAV] Failed to query calendar 2/2 (HTTP 403)',
        );
        expect(pluginLog.warn).not.toHaveBeenCalledWith(
          expect.stringContaining('/remote.php/dav/calendars/admin/broken/'),
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('rejects partial results for ambiguous failures so the host keeps its cache', async () => {
      const failure = Object.assign(new Error('Bad gateway'), { status: 502 });
      const mockHttp = {
        request: vi.fn(async (_method: string, url: string) => {
          if (url.endsWith('/unavailable/')) throw failure;
          return NEXTCLOUD_REPORT_RESPONSE;
        }),
      };

      await expect(
        definition.getNewIssuesForBacklog!(
          {
            serverUrl: 'https://example.com/dav',
            readCalendarIds: ['/calendars/work/', '/calendars/unavailable/'],
          } as any,
          mockHttp as any,
        ),
      ).rejects.toBe(failure);
    });

    it('returns events from every successfully queried calendar', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-03-15T00:00:00Z'));
      try {
        const mockHttp = {
          request: vi.fn().mockResolvedValue(NEXTCLOUD_REPORT_RESPONSE),
        };

        const events = await definition.getNewIssuesForBacklog!(
          {
            serverUrl: 'https://example.com/dav',
            username: 'admin',
            password: 'pass',
            readCalendarIds: ['/calendars/work/', '/calendars/personal/'],
          } as any,
          mockHttp as any,
        );

        expect(events).toHaveLength(2);
        expect(events.map((event) => event.id)).toEqual(
          expect.arrayContaining([
            expect.stringContaining('/calendars/work/::'),
            expect.stringContaining('/calendars/personal/::'),
          ]),
        );
        expect(mockHttp.request).toHaveBeenCalledTimes(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('queries a discovered iCloud calendar on its partition host', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-03-15T00:00:00Z'));
      try {
        const request = vi.fn().mockResolvedValue(NEXTCLOUD_REPORT_RESPONSE);
        const events = await definition.getNewIssuesForBacklog!(
          {
            serverUrl: 'https://caldav.icloud.com/',
            username: 'user@icloud.com',
            password: 'app-password',
            readCalendarIds: ['https://p148-caldav.icloud.com/123456/calendars/home/'],
          } as any,
          { request } as any,
        );

        expect(events).toHaveLength(1);
        expect(request).toHaveBeenCalledWith(
          'REPORT',
          'https://p148-caldav.icloud.com/123456/calendars/home/',
          expect.any(String),
          expect.objectContaining({ responseType: 'text' }),
        );
      } finally {
        vi.useRealTimers();
      }
    });

    it('still rejects when every selected calendar fails', async () => {
      const pluginLog = (globalThis as any).PluginAPI.log;
      pluginLog.warn.mockClear();
      const failure = Object.assign(new Error('Bad request'), { status: 400 });
      const mockHttp = {
        request: vi.fn().mockRejectedValue(failure),
      };

      await expect(
        definition.getNewIssuesForBacklog!(
          {
            serverUrl: 'https://example.com/dav',
            username: 'admin',
            password: 'pass',
            readCalendarIds: ['/calendars/one/', '/calendars/two/'],
          } as any,
          mockHttp as any,
        ),
      ).rejects.toBe(failure);
      expect(pluginLog.warn).toHaveBeenCalledTimes(2);
    });

    // Regression coverage for issue #7492 — recurring CalDAV events parsed as one event.
    describe('RRULE expansion (issue #7492)', () => {
      const wrapMultistatus = (icsBody: string, eventPath = 'weekly.ics'): string =>
        `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>/remote.php/dav/calendars/admin/personal/${eventPath}</d:href>
    <d:propstat>
      <d:prop>
        <d:getetag>"rec123"</d:getetag>
        <cal:calendar-data>${icsBody}</cal:calendar-data>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`;

      const cfg = {
        serverUrl: 'https://example.com/dav',
        username: 'admin',
        password: 'pass',
        readCalendarIds: ['/remote.php/dav/calendars/admin/personal/'],
        syncRangeWeeks: '8',
      };

      const callBacklog = async (icsBody: string, eventPath?: string) => {
        const mockHttp = {
          get: vi.fn(),
          post: vi.fn(),
          put: vi.fn(),
          patch: vi.fn(),
          delete: vi.fn(),
          request: vi.fn().mockResolvedValue(wrapMultistatus(icsBody, eventPath)),
        };
        return definition.getNewIssuesForBacklog!(cfg as any, mockHttp as any);
      };

      beforeEach(() => {
        // Pin "now" so DTSTART:20260105T100000Z falls inside the 8-week sync window.
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
      });

      afterEach(() => {
        vi.useRealTimers();
      });

      it('expands FREQ=WEEKLY;COUNT=4 into four occurrences', async () => {
        const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:weekly-uid
DTSTART:20260105T100000Z
DTEND:20260105T110000Z
RRULE:FREQ=WEEKLY;COUNT=4
SUMMARY:Weekly Standup
END:VEVENT
END:VCALENDAR`;

        const events = await callBacklog(ics);

        expect(events.length).toBe(4);
        expect(new Set(events.map((e) => e.title))).toEqual(new Set(['Weekly Standup']));
        // Compound IDs must be unique per occurrence so the UI can deduplicate.
        expect(new Set(events.map((e) => e.id)).size).toBe(4);
        const expectedStarts = [
          Date.parse('2026-01-05T10:00:00Z'),
          Date.parse('2026-01-12T10:00:00Z'),
          Date.parse('2026-01-19T10:00:00Z'),
          Date.parse('2026-01-26T10:00:00Z'),
        ];
        expect(events.map((e) => e.start).sort()).toEqual(expectedStarts);
        expect(events.every((e) => e.duration === 60 * 60 * 1000)).toBe(true);
      });

      it('honors EXDATE to skip cancelled occurrences', async () => {
        const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:weekly-uid
DTSTART:20260105T100000Z
DTEND:20260105T110000Z
RRULE:FREQ=WEEKLY;COUNT=4
EXDATE:20260112T100000Z
SUMMARY:Weekly Standup
END:VEVENT
END:VCALENDAR`;

        const events = await callBacklog(ics);

        expect(events.length).toBe(3);
        expect(events.map((e) => e.start)).not.toContain(
          Date.parse('2026-01-12T10:00:00Z'),
        );
      });

      it('applies a RECURRENCE-ID override to a single occurrence', async () => {
        const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:weekly-uid
DTSTART:20260105T100000Z
DTEND:20260105T110000Z
RRULE:FREQ=WEEKLY;COUNT=4
SUMMARY:Weekly Standup
END:VEVENT
BEGIN:VEVENT
UID:weekly-uid
RECURRENCE-ID:20260112T100000Z
DTSTART:20260112T140000Z
DTEND:20260112T150000Z
SUMMARY:Rescheduled Standup
END:VEVENT
END:VCALENDAR`;

        const events = await callBacklog(ics);

        expect(events.length).toBe(4);
        const overridden = events.find(
          (e) => e.start === Date.parse('2026-01-12T14:00:00Z'),
        );
        expect(overridden?.title).toBe('Rescheduled Standup');
        // The original 10:00 slot for Jan 12 must be gone.
        expect(events.map((e) => e.start)).not.toContain(
          Date.parse('2026-01-12T10:00:00Z'),
        );
      });

      it('skips a cancelled RECURRENCE-ID instance', async () => {
        const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:weekly-uid
DTSTART:20260105T100000Z
DTEND:20260105T110000Z
RRULE:FREQ=WEEKLY;COUNT=4
SUMMARY:Weekly Standup
END:VEVENT
BEGIN:VEVENT
UID:weekly-uid
RECURRENCE-ID:20260119T100000Z
DTSTART:20260119T100000Z
STATUS:CANCELLED
SUMMARY:Weekly Standup
END:VEVENT
END:VCALENDAR`;

        const events = await callBacklog(ics);

        expect(events.length).toBe(3);
        expect(events.map((e) => e.start)).not.toContain(
          Date.parse('2026-01-19T10:00:00Z'),
        );
      });

      it('still emits a single result for non-recurring events', async () => {
        const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:single-uid
DTSTART:20260105T100000Z
DTEND:20260105T110000Z
SUMMARY:One-Off Meeting
END:VEVENT
END:VCALENDAR`;

        const events = await callBacklog(ics, 'single.ics');

        expect(events.length).toBe(1);
        expect(events[0].title).toBe('One-Off Meeting');
      });

      it('limits an unbounded RRULE to occurrences inside the sync window', async () => {
        const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:daily-uid
DTSTART:20260105T100000Z
DTEND:20260105T110000Z
RRULE:FREQ=DAILY
SUMMARY:Daily Forever
END:VEVENT
END:VCALENDAR`;

        const events = await callBacklog(ics);

        // 8-week window from 2026-01-01T00:00 ends 2026-02-26T00:00 (exclusive).
        // Recurrence DTSTART is 2026-01-05T10:00; daily occurrences fall on
        // Jan 5..31 (27 days) + Feb 1..25 (25 days) = 52 occurrences.
        expect(events.length).toBe(52);
      });

      it('keeps an in-progress event visible (rangeStart anchored to start of day)', async () => {
        // Pin "now" to mid-morning so a 09:00 → 10:00 meeting is in progress.
        vi.setSystemTime(new Date('2026-01-15T09:30:00Z'));

        const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:in-progress-uid
DTSTART:20260115T090000Z
DTEND:20260115T100000Z
SUMMARY:Standup In Progress
END:VEVENT
END:VCALENDAR`;

        const events = await callBacklog(ics, 'in-progress.ics');

        expect(events.length).toBe(1);
        expect(events[0].title).toBe('Standup In Progress');
      });

      it('expands a master with DTSTART years in the past without hitting the safety cap', async () => {
        // The master event began two years before the sync window; only the
        // occurrences inside the window should be emitted, not the years of
        // skipped iterations counted toward MAX_OCCURRENCES_PER_EVENT.
        const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:long-running-uid
DTSTART:20240105T100000Z
DTEND:20240105T110000Z
RRULE:FREQ=WEEKLY
SUMMARY:Long-Running Weekly
END:VEVENT
END:VCALENDAR`;

        const events = await callBacklog(ics, 'long-running.ics');

        // 8-week window from 2026-01-01 with weekly recurrence anchored to a
        // 2024 Monday: occurrences fall on Jan 5, 12, 19, 26, Feb 2, 9, 16, 23
        // (8 in window). Pre-fix, ~104 past iterations from 2024 would be
        // counted toward the 1000 cap — fine here, but the regression risk is
        // a higher-frequency rule. We assert the simple weekly case still
        // resolves correctly.
        expect(events.length).toBe(8);
      });

      it('caps a high-frequency unbounded RRULE with far-past DTSTART instead of spinning', async () => {
        // FREQ=MINUTELY anchored two years before the window would step through
        // ~1.05M pre-window occurrences one-by-one. The pre-window skip branch
        // (`!overlapsRange(...) → continue`) doesn't count toward the emitted cap,
        // so without an absolute bound this pins the thread at 100% CPU (the app
        // freeze). MAX_ITERATIONS_PER_EVENT must stop it.
        const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:minutely-uid
DTSTART:20240101T100000Z
DTEND:20240101T101500Z
RRULE:FREQ=MINUTELY
SUMMARY:Runaway Minutely
END:VEVENT
END:VCALENDAR`;

        const events = await callBacklog(ics, 'minutely.ics');

        // Pre-fix the iterator reaches the window and emits (100 = the
        // getNewIssuesForBacklog maxResults cap); with the bound in place it
        // never gets there, so 0 is proof the cap fired. The generous timeout
        // is only a backstop against the pre-fix multi-second spin.
        expect(events.length).toBe(0);
      }, 10000);
    });

    describe('parseCompoundId / toCompoundId (W2 — server-controlled href safety)', () => {
      // A hostile or quirky CalDAV server returns an href containing what
      // looks like the old occurrence suffix (`::<digits>`). After fix, the
      // occurrence delimiter is `#occ=<digits>` so the server-controlled path
      // segment is never silently stripped.
      it('does not strip a "::<digits>" tail from a server-supplied href', async () => {
        vi.setSystemTime(new Date('2026-01-15T09:30:00Z'));

        const HOSTILE_RESPONSE = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>/remote.php/dav/calendars/admin/personal/event::1234567890123</d:href>
    <d:propstat>
      <d:prop>
        <d:getetag>"abc"</d:getetag>
        <cal:calendar-data>BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:hostile-uid
DTSTART:20260115T090000Z
DTEND:20260115T100000Z
SUMMARY:Quirky Path
END:VEVENT
END:VCALENDAR</cal:calendar-data>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`;

        const mockHttp = {
          get: vi.fn(),
          post: vi.fn(),
          put: vi.fn(),
          patch: vi.fn(),
          delete: vi.fn(),
          request: vi.fn().mockResolvedValue(HOSTILE_RESPONSE),
        };

        const events = await definition.getNewIssuesForBacklog!(
          {
            serverUrl: 'https://example.com/dav',
            username: 'admin',
            password: 'pass',
            readCalendarIds: ['/remote.php/dav/calendars/admin/personal/'],
          } as any,
          mockHttp as any,
        );

        expect(events.length).toBe(1);
        // The full server-supplied path must round-trip through getIssueLink.
        expect(events[0].id).toContain('event::1234567890123');
        const link = definition.getIssueLink!(events[0].id, {
          serverUrl: 'https://example.com/dav',
        } as any);
        expect(link).toContain('event::1234567890123');
      });
    });

    // Follow-up to #10200: the REPORT window (and the client-side occurrence
    // filter) started at UTC midnight, so outside UTC an event from earlier in
    // the user's local day dropped out mid-day. The window must start at the
    // user's LOCAL start of day (or 2h ago, if earlier). Each case pins TZ for
    // this process, so the result is the same on CI (UTC) and locally.
    describe('query window start (time-range)', () => {
      afterEach(() => {
        vi.useRealTimers();
        vi.unstubAllEnvs();
      });

      const toIcal = (iso: string): string =>
        iso.replace(/[-:]/g, '').replace(/\.\d{3}/, '');

      const fetchWindow = async (ics: string) => {
        const mockHttp = {
          get: vi.fn(),
          post: vi.fn(),
          put: vi.fn(),
          patch: vi.fn(),
          delete: vi.fn(),
          request: vi.fn().mockResolvedValue(`<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>/remote.php/dav/calendars/admin/personal/earlier.ics</d:href>
    <d:propstat>
      <d:prop>
        <d:getetag>"e1"</d:getetag>
        <cal:calendar-data>${ics}</cal:calendar-data>
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`),
        };
        const events = await definition.getNewIssuesForBacklog!(
          {
            serverUrl: 'https://example.com/dav',
            username: 'admin',
            password: 'pass',
            readCalendarIds: ['/remote.php/dav/calendars/admin/personal/'],
            syncRangeWeeks: '2',
          } as any,
          mockHttp as any,
        );
        return { events, mockHttp };
      };

      it.each([
        {
          label: 'UTC: 15:00-16:00 meeting, polled at 16:05',
          tz: 'UTC',
          offsetMin: 0,
          now: '2026-05-14T16:05:00Z',
          eventStart: '2026-05-14T15:00:00Z',
          eventEnd: '2026-05-14T16:00:00Z',
          expectedStart: '20260514T000000Z',
        },
        {
          // UTC midnight equals the event's end, so a UTC anchor drops it.
          label: 'America/Los_Angeles: 16:00-17:00 meeting, polled at 17:01',
          tz: 'America/Los_Angeles',
          offsetMin: 420,
          now: '2026-05-15T00:01:00Z',
          eventStart: '2026-05-14T23:00:00Z',
          eventEnd: '2026-05-15T00:00:00Z',
          expectedStart: '20260514T070000Z',
        },
        {
          // The meeting is still running, but it started before UTC midnight.
          label: 'America/Los_Angeles: 16:30-17:30 meeting in progress, polled at 17:01',
          tz: 'America/Los_Angeles',
          offsetMin: 420,
          now: '2026-05-15T00:01:00Z',
          eventStart: '2026-05-14T23:30:00Z',
          eventEnd: '2026-05-15T00:30:00Z',
          expectedStart: '20260514T070000Z',
        },
        {
          // UTC midnight falls between the event's end and the poll.
          label: 'Australia/Brisbane: 08:00-09:00 meeting, polled at 10:01',
          tz: 'Australia/Brisbane',
          offsetMin: -600,
          now: '2026-05-15T00:01:00Z',
          eventStart: '2026-05-14T22:00:00Z',
          eventEnd: '2026-05-14T23:00:00Z',
          expectedStart: '20260514T140000Z',
        },
        {
          // Local midnight is after the event's start; the 2h lookback keeps it.
          label: 'America/Los_Angeles: 23:00-23:30 meeting, polled at 00:30 next day',
          tz: 'America/Los_Angeles',
          offsetMin: 420,
          now: '2026-05-15T07:30:00Z',
          eventStart: '2026-05-15T06:00:00Z',
          eventEnd: '2026-05-15T06:30:00Z',
          expectedStart: '20260515T053000Z',
        },
      ])(
        'keeps an event from earlier: $label',
        async ({ tz, offsetMin, now, eventStart, eventEnd, expectedStart }) => {
          vi.stubEnv('TZ', tz);
          vi.useFakeTimers();
          vi.setSystemTime(new Date(now));
          // Guard: fail loudly if the runtime ignored the TZ override.
          expect(new Date(now).getTimezoneOffset()).toBe(offsetMin);
          const ics = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:earlier-uid
DTSTART:${toIcal(eventStart)}
DTEND:${toIcal(eventEnd)}
SUMMARY:Earlier Meeting
END:VEVENT
END:VCALENDAR`;
          const { events, mockHttp } = await fetchWindow(ics);

          expect(events.map((e) => e.title)).toEqual(['Earlier Meeting']);
          const body = mockHttp.request.mock.calls[0][2] as string;
          expect(body).toContain(`<c:time-range start="${expectedStart}"`);
        },
      );

      // CalDAV time-range matches by overlap, so the server returns an event
      // that began before the window but is still running; the client-side
      // filter must keep it too (like the Google provider's end-time filter).
      // Window start at 02:30 UTC is 00:00 UTC (local midnight < now - 2h).
      it.each([
        {
          label: 'single event from yesterday evening',
          vevents: `BEGIN:VEVENT
UID:overnight-uid
DTSTART:20260514T200000Z
DTEND:20260515T030000Z
SUMMARY:Overnight
END:VEVENT`,
        },
        {
          label: 'recurring occurrence from yesterday evening',
          vevents: `BEGIN:VEVENT
UID:overnight-rrule-uid
DTSTART:20260510T200000Z
DTEND:20260511T030000Z
RRULE:FREQ=DAILY;COUNT=5
SUMMARY:Overnight
END:VEVENT`,
        },
        {
          label: 'overridden occurrence from yesterday evening',
          vevents: `BEGIN:VEVENT
UID:overnight-ex-uid
DTSTART:20260512T200000Z
DTEND:20260513T030000Z
RRULE:FREQ=DAILY;COUNT=3
SUMMARY:Overnight
END:VEVENT
BEGIN:VEVENT
UID:overnight-ex-uid
RECURRENCE-ID:20260514T200000Z
DTSTART:20260514T210000Z
DTEND:20260515T033000Z
SUMMARY:Overnight
END:VEVENT`,
        },
      ])('keeps an in-progress $label', async ({ vevents }) => {
        vi.stubEnv('TZ', 'UTC');
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-05-15T02:30:00Z'));
        const { events } = await fetchWindow(
          `BEGIN:VCALENDAR\nVERSION:2.0\n${vevents}\nEND:VCALENDAR`,
        );

        expect(events.map((e) => e.title)).toEqual(['Overnight']);
      });

      it('drops an event that ended before the window', async () => {
        vi.stubEnv('TZ', 'UTC');
        vi.useFakeTimers();
        vi.setSystemTime(new Date('2026-05-15T02:30:00Z'));
        const { events } = await fetchWindow(`BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:ended-uid
DTSTART:20260514T200000Z
DTEND:20260515T000000Z
SUMMARY:Ended
END:VEVENT
END:VCALENDAR`);

        expect(events).toEqual([]);
      });
    });
  });

  // Issue #7492 follow-up: an expanded RRULE occurrence (`#occ=<ms>` id) maps
  // back to the shared master `.ics`. Write paths must NOT silently mutate the
  // whole series, and getById must report the occurrence's own time.
  describe('per-occurrence write safety (issue #7492)', () => {
    const cfg = {
      serverUrl: 'https://cloud.example.com',
      username: 'user',
      password: 'pass',
      writeCalendarId: '/dav/calendars/user/default/',
    };
    const calHref = '/dav/calendars/user/default/';
    const eventHref = '/dav/calendars/user/default/weekly.ics';
    const occId = (ms: number): string => `${calHref}::${eventHref}#occ=${ms}`;
    const masterId = `${calHref}::${eventHref}`;

    const timedMaster = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:weekly-uid',
      'DTSTART:20260105T100000Z',
      'DTEND:20260105T110000Z',
      'RRULE:FREQ=WEEKLY;COUNT=4',
      'SUMMARY:Weekly Standup',
      'LAST-MODIFIED:20260101T090000Z',
      'SEQUENCE:0',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const allDayMaster = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:weekly-allday-uid',
      'DTSTART;VALUE=DATE:20260105',
      'DTEND;VALUE=DATE:20260106',
      'RRULE:FREQ=WEEKLY;COUNT=4',
      'SUMMARY:Weekly Holiday',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    let mockHttp: any;
    beforeEach(() => {
      mockHttp = {
        get: vi.fn().mockResolvedValue(timedMaster),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
        request: vi.fn(),
      };
    });

    it('updateIssue refuses a single occurrence and writes nothing', async () => {
      const err: any = await definition.updateIssue!(
        occId(Date.parse('2026-01-12T10:00:00Z')),
        { summary: 'Changed' },
        cfg as any,
        mockHttp as any,
      )
        .then(() => null)
        .catch((e) => e);
      expect(err).toBeInstanceOf(Error);
      expect(String(err.message)).toMatch(/single occurrence/i);
      // Marker tells the host's two-way sync this is an expected limitation, not
      // a failure, so editing the task stays silent (issue #7492).
      expect(err.isExpectedSyncSkip).toBe(true);
      // Guard runs before any network I/O — the master is never touched.
      expect(mockHttp.get).not.toHaveBeenCalled();
      expect(mockHttp.put).not.toHaveBeenCalled();
    });

    it('deleteIssue refuses a single occurrence and deletes nothing', async () => {
      const err: any = await definition.deleteIssue!(
        occId(Date.parse('2026-01-12T10:00:00Z')),
        cfg as any,
        mockHttp as any,
      )
        .then(() => null)
        .catch((e) => e);
      expect(err).toBeInstanceOf(Error);
      expect(String(err.message)).toMatch(/single occurrence/i);
      expect(err.isExpectedSyncSkip).toBe(true);
      expect(mockHttp.delete).not.toHaveBeenCalled();
    });

    it('updateIssue still writes a non-occurrence (no #occ=) event', async () => {
      await definition.updateIssue!(
        masterId,
        { summary: 'Changed' },
        cfg as any,
        mockHttp as any,
      );
      expect(mockHttp.put).toHaveBeenCalledTimes(1);
    });

    it('getById re-anchors a timed occurrence to its own start/end', async () => {
      const occMs = Date.parse('2026-01-19T10:00:00Z');
      const issue: any = await definition.getById!(
        occId(occMs),
        cfg as any,
        mockHttp as any,
      );
      expect(issue.start).toBe('20260119T100000Z');
      expect(issue.end).toBe('20260119T110000Z');
      // Must NOT collapse onto the master's first (Jan 5) instance.
      expect(issue.start).not.toBe('20260105T100000Z');
      // And it round-trips through the two-way-sync extractor to the right instant.
      const vals = definition.extractSyncValues!(issue);
      expect(vals.start_dateTime).toBe('2026-01-19T10:00:00.000Z');
      expect(vals.duration_ms).toBe(60 * 60 * 1000);
    });

    it('getById re-anchors an all-day occurrence to its own date', async () => {
      mockHttp.get = vi.fn().mockResolvedValue(allDayMaster);
      // ical.js represents an all-day occurrence as local midnight, matching
      // the value the expander stamps into the id.
      const occMs = new Date(2026, 0, 19).getTime();
      const issue: any = await definition.getById!(
        occId(occMs),
        cfg as any,
        mockHttp as any,
      );
      expect(issue.start).toBe('20260119');
      expect(issue.startParams).toBe('VALUE=DATE');
      expect(issue.end).toBe('20260120');
      const vals = definition.extractSyncValues!(issue);
      expect(vals.start_date).toBe('2026-01-19');
    });

    it('getById returns the master start for a non-occurrence id', async () => {
      const issue: any = await definition.getById!(masterId, cfg as any, mockHttp as any);
      expect(issue.start).toBe('20260105T100000Z');
    });

    it('getById re-anchors a TZID-master occurrence to the right instant', async () => {
      const tzidMaster = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:weekly-tzid-uid',
        'DTSTART;TZID=America/New_York:20260105T090000',
        'DTEND;TZID=America/New_York:20260105T100000',
        'RRULE:FREQ=WEEKLY;COUNT=4',
        'SUMMARY:Weekly NY Standup',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n');
      mockHttp.get = vi.fn().mockResolvedValue(tzidMaster);
      // Jan 19 2026 09:00 in America/New_York (EST, UTC-5) = 14:00Z.
      const occMs = Date.parse('2026-01-19T14:00:00Z');
      const issue: any = await definition.getById!(
        occId(occMs),
        cfg as any,
        mockHttp as any,
      );
      // The occurrence instant is preserved as UTC, regardless of the runner's TZ.
      expect(issue.start).toBe('20260119T140000Z');
      expect(issue.end).toBe('20260119T150000Z');
      const vals = definition.extractSyncValues!(issue);
      expect(vals.start_dateTime).toBe('2026-01-19T14:00:00.000Z');
      // Duration comes from the TZID-resolved master (09:00->10:00 = 1h), not a
      // timezone-skewed value.
      expect(vals.duration_ms).toBe(60 * 60 * 1000);
    });

    it('getById re-anchors a floating-time master occurrence and preserves duration', async () => {
      const floatingMaster = [
        'BEGIN:VCALENDAR',
        'VERSION:2.0',
        'BEGIN:VEVENT',
        'UID:weekly-floating-uid',
        'DTSTART:20260105T090000',
        'DTEND:20260105T103000',
        'RRULE:FREQ=WEEKLY;COUNT=4',
        'SUMMARY:Weekly Floating Standup',
        'END:VEVENT',
        'END:VCALENDAR',
      ].join('\r\n');
      mockHttp.get = vi.fn().mockResolvedValue(floatingMaster);
      const occMs = Date.parse('2026-01-19T09:00:00Z');
      const issue: any = await definition.getById!(
        occId(occMs),
        cfg as any,
        mockHttp as any,
      );
      expect(issue.start).toBe('20260119T090000Z');
      expect(issue.end).toBe('20260119T103000Z');
      const vals = definition.extractSyncValues!(issue);
      expect(vals.duration_ms).toBe(90 * 60 * 1000);
    });
  });

  describe('timeBlock.upsertEvent', () => {
    const cfg = {
      serverUrl: 'https://dav.example.com/',
      timeBlockCalendarId: 'https://dav.example.com/cal/',
    };
    const eventData = {
      title: 'My Task',
      dueWithTime: new Date('2026-05-14T15:00:00Z').getTime(),
      durationMs: 30 * 60 * 1000,
      isDone: false,
    };
    let mockHttp: { get: any; post: any; put: any; patch: any; delete: any };

    beforeEach(() => {
      mockHttp = {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn().mockResolvedValue(''),
        patch: vi.fn(),
        delete: vi.fn(),
      };
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('does a single idempotent PUT (no double-write)', async () => {
      await definition.timeBlock!.upsertEvent(
        'task-1',
        eventData,
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.put).toHaveBeenCalledTimes(1);
      expect(mockHttp.post).not.toHaveBeenCalled();
    });

    it('retries on a 429 (rate limited) and then succeeds', async () => {
      vi.useFakeTimers();
      mockHttp.put.mockRejectedValueOnce({ status: 429 }).mockResolvedValueOnce('');

      const p = definition.timeBlock!.upsertEvent(
        'task-1',
        eventData,
        cfg as any,
        mockHttp as any,
      );
      await vi.runAllTimersAsync();
      await p;

      expect(mockHttp.put).toHaveBeenCalledTimes(2);
    });

    it('retries on a 503 (server unavailable) and then succeeds', async () => {
      vi.useFakeTimers();
      mockHttp.put.mockRejectedValueOnce({ status: 503 }).mockResolvedValueOnce('');

      const p = definition.timeBlock!.upsertEvent(
        'task-1',
        eventData,
        cfg as any,
        mockHttp as any,
      );
      await vi.runAllTimersAsync();
      await p;

      expect(mockHttp.put).toHaveBeenCalledTimes(2);
    });

    it('does not retry a non-transient error (e.g. 403)', async () => {
      mockHttp.put.mockRejectedValue({ status: 403 });

      await expect(
        definition.timeBlock!.upsertEvent(
          'task-1',
          eventData,
          cfg as any,
          mockHttp as any,
        ),
      ).rejects.toBeDefined();
      expect(mockHttp.put).toHaveBeenCalledTimes(1);
    });
  });

  describe('timeBlock.upsertAllDayEvent', () => {
    const cfg = {
      serverUrl: 'https://dav.example.com/',
      timeBlockCalendarId: 'https://dav.example.com/cal/',
    };
    let mockHttp: { get: any; post: any; put: any; patch: any; delete: any };

    beforeEach(() => {
      mockHttp = {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn().mockResolvedValue(''),
        patch: vi.fn(),
        delete: vi.fn(),
      };
    });

    it('is offered as an opt-in checkbox under auto time blocking', () => {
      const field = definition.configFields.find(
        (f) => f.key === 'isAutoTimeBlockAllDay',
      );
      expect(field?.type).toBe('checkbox');
      expect(field?.showIf).toBe('isAutoTimeBlock');
    });

    it('PUTs a date-only event spanning the planned day', async () => {
      await definition.timeBlock!.upsertAllDayEvent!(
        'task-1',
        { title: 'My Task', dueDay: '2026-05-14', isDone: false },
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.put).toHaveBeenCalledTimes(1);
      const ics = mockHttp.put.mock.calls[0][1] as string;
      expect(ics).toContain('UID:sp-task-1@super-productivity');
      expect(ics).toContain('SUMMARY:My Task');
      expect(ics).toContain('DTSTART;VALUE=DATE:20260514');
      expect(ics).toContain('DTEND;VALUE=DATE:20260515');
      expect(ics).toContain('TRANSP:TRANSPARENT');
      expect(ics).not.toMatch(/DTSTART:\d{8}T/);
    });

    it('ends on the next day across a year boundary', async () => {
      await definition.timeBlock!.upsertAllDayEvent!(
        'task-1',
        { title: 'My Task', dueDay: '2026-12-31', isDone: false },
        cfg as any,
        mockHttp as any,
      );

      const ics = mockHttp.put.mock.calls[0][1] as string;
      expect(ics).toContain('DTSTART;VALUE=DATE:20261231');
      expect(ics).toContain('DTEND;VALUE=DATE:20270101');
    });

    it('marks a done task like a timed block does', async () => {
      await definition.timeBlock!.upsertAllDayEvent!(
        'task-1',
        { title: 'My Task', dueDay: '2026-05-14', isDone: true },
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.put.mock.calls[0][1]).toContain('SUMMARY:[DONE] My Task');
    });

    it('writes to the same event URL as the timed block, so it replaces it', async () => {
      await definition.timeBlock!.upsertEvent(
        'task-1',
        {
          title: 'My Task',
          dueWithTime: new Date('2026-05-14T15:00:00Z').getTime(),
          durationMs: 30 * 60 * 1000,
          isDone: false,
        },
        cfg as any,
        mockHttp as any,
      );
      await definition.timeBlock!.upsertAllDayEvent!(
        'task-1',
        { title: 'My Task', dueDay: '2026-05-14', isDone: false },
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.put.mock.calls[1][0]).toBe(mockHttp.put.mock.calls[0][0]);
    });

    it('throws when no calendar is configured', async () => {
      await expect(
        definition.timeBlock!.upsertAllDayEvent!(
          'task-1',
          { title: 'My Task', dueDay: '2026-05-14', isDone: false },
          { serverUrl: 'https://dav.example.com/' } as any,
          mockHttp as any,
        ),
      ).rejects.toThrow('No write calendar configured');
      expect(mockHttp.put).not.toHaveBeenCalled();
    });
  });

  describe('timeBlock.deleteEvent', () => {
    const cfg = {
      serverUrl: 'https://dav.example.com/',
      timeBlockCalendarId: 'https://dav.example.com/cal/',
    };
    let mockHttp: { get: any; post: any; put: any; patch: any; delete: any };

    beforeEach(() => {
      mockHttp = {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn().mockResolvedValue(''),
      };
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('swallows a 404 (event already gone)', async () => {
      mockHttp.delete.mockRejectedValue({ status: 404 });

      await expect(
        definition.timeBlock!.deleteEvent('task-1', cfg as any, mockHttp as any),
      ).resolves.toBeUndefined();
    });

    it('retries on a 503 and then succeeds', async () => {
      vi.useFakeTimers();
      mockHttp.delete.mockRejectedValueOnce({ status: 503 }).mockResolvedValueOnce('');

      const p = definition.timeBlock!.deleteEvent('task-1', cfg as any, mockHttp as any);
      await vi.runAllTimersAsync();
      await p;

      expect(mockHttp.delete).toHaveBeenCalledTimes(2);
    });

    it('does not retry a non-transient error (e.g. 500)', async () => {
      mockHttp.delete.mockRejectedValue({ status: 500 });

      await expect(
        definition.timeBlock!.deleteEvent('task-1', cfg as any, mockHttp as any),
      ).rejects.toBeDefined();
      expect(mockHttp.delete).toHaveBeenCalledTimes(1);
    });
  });

  describe('timeBlock.logWorkSession', () => {
    const session = {
      taskId: 'task-1',
      title: 'Write report',
      start: new Date('2026-05-14T09:00:00Z').getTime(),
      end: new Date('2026-05-14T09:45:00Z').getTime(),
    };
    let mockHttp: { get: any; post: any; put: any; patch: any; delete: any };

    beforeEach(() => {
      mockHttp = {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn().mockResolvedValue(''),
        patch: vi.fn(),
        delete: vi.fn(),
      };
    });

    it('PUTs an event with the session start and end to the tracked time calendar', async () => {
      const cfg = {
        serverUrl: 'https://dav.example.com/',
        writeCalendarId: 'https://dav.example.com/default/',
        workSessionCalendarId: 'https://dav.example.com/worked/',
      };

      await definition.timeBlock!.logWorkSession!(session, cfg as any, mockHttp as any);

      expect(mockHttp.put).toHaveBeenCalledTimes(1);
      const [url, body] = mockHttp.put.mock.calls[0];
      expect(url.startsWith('https://dav.example.com/worked/')).toBe(true);
      expect(body).toContain('SUMMARY:Write report');
      expect(body).toContain('DTSTART:20260514T090000Z');
      expect(body).toContain('DTEND:20260514T094500Z');
    });

    it('falls back to the default calendar for new events', async () => {
      const cfg = {
        serverUrl: 'https://dav.example.com/',
        writeCalendarId: 'https://dav.example.com/default/',
      };

      await definition.timeBlock!.logWorkSession!(session, cfg as any, mockHttp as any);

      expect(
        mockHttp.put.mock.calls[0][0].startsWith('https://dav.example.com/default/'),
      ).toBe(true);
    });

    it('writes a separate event for each session of the same task', async () => {
      const cfg = {
        serverUrl: 'https://dav.example.com/',
        writeCalendarId: 'https://dav.example.com/default/',
      };
      const later = {
        ...session,
        start: session.end + 60_000,
        end: session.end + 3_600_000,
      };

      await definition.timeBlock!.logWorkSession!(session, cfg as any, mockHttp as any);
      await definition.timeBlock!.logWorkSession!(later, cfg as any, mockHttp as any);

      expect(mockHttp.put.mock.calls[0][0]).not.toBe(mockHttp.put.mock.calls[1][0]);
    });

    it('rejects when no calendar is configured', async () => {
      await expect(
        definition.timeBlock!.logWorkSession!(
          session,
          { serverUrl: 'https://dav.example.com/' } as any,
          mockHttp as any,
        ),
      ).rejects.toThrow();
      expect(mockHttp.put).not.toHaveBeenCalled();
    });
  });

  // Regression coverage for issue #8259 — CalDAV servers advertise a root or
  // principal URL, not the calendar-home, so a plain Depth:1 PROPFIND there
  // lists no <calendar> resources and the config dropdowns stayed empty.
  describe('calendar discovery / loadOptions (issue #8259)', () => {
    const getLoadOptions = (): NonNullable<
      (typeof definition.configFields)[number]['loadOptions']
    > => {
      const field = definition.configFields.find((f) => f.key === 'readCalendarIds');
      if (!field?.loadOptions) throw new Error('readCalendarIds.loadOptions missing');
      return field.loadOptions;
    };

    /** Multistatus listing the user's calendars (one VEVENT, one VTODO-only). */
    const CALENDAR_LIST_XML = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>/remote.php/dav/calendars/admin/</d:href>
    <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat>
  </d:response>
  <d:response>
    <d:href>/remote.php/dav/calendars/admin/personal/</d:href>
    <d:propstat><d:prop>
      <d:displayname>Personal</d:displayname>
      <d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>
      <cal:supported-calendar-component-set><cal:comp name="VEVENT"/></cal:supported-calendar-component-set>
    </d:prop></d:propstat>
  </d:response>
  <d:response>
    <d:href>/remote.php/dav/calendars/admin/tasks/</d:href>
    <d:propstat><d:prop>
      <d:displayname>Tasks</d:displayname>
      <d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>
      <cal:supported-calendar-component-set><cal:comp name="VTODO"/></cal:supported-calendar-component-set>
    </d:prop></d:propstat>
  </d:response>
</d:multistatus>`;

    /** Depth:1 on a root/principal collection — no <calendar> resources. */
    const NON_CALENDAR_COLLECTION_XML = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>/remote.php/dav/</d:href>
    <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat>
  </d:response>
  <d:response>
    <d:href>/remote.php/dav/calendars/</d:href>
    <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat>
  </d:response>
</d:multistatus>`;

    const PRINCIPAL_XML = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>/remote.php/dav/</d:href>
    <d:propstat><d:prop>
      <d:current-user-principal><d:href>/remote.php/dav/principals/users/admin/</d:href></d:current-user-principal>
    </d:prop></d:propstat>
  </d:response>
</d:multistatus>`;

    const HOME_SET_XML = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>/remote.php/dav/principals/users/admin/</d:href>
    <d:propstat><d:prop>
      <cal:calendar-home-set><d:href>/remote.php/dav/calendars/admin/</d:href></cal:calendar-home-set>
    </d:prop></d:propstat>
  </d:response>
</d:multistatus>`;

    /** Route PROPFIND responses by URL + Depth; 404 anything unmapped. */
    const makeHttp = (
      routes: Record<string, string>,
    ): { request: any } & Record<string, any> => ({
      get: vi.fn(),
      post: vi.fn(),
      put: vi.fn(),
      patch: vi.fn(),
      delete: vi.fn(),
      request: vi.fn(
        async (
          _method: string,
          url: string,
          _body: unknown,
          opts: any,
        ): Promise<string> => {
          const depth = opts?.headers?.Depth;
          const res = routes[`${url}|${depth}`];
          if (res === undefined) {
            throw Object.assign(new Error(`no route for ${url} depth=${depth}`), {
              status: 404,
            });
          }
          return res;
        },
      ),
    });

    it('returns [] without any request when credentials are incomplete', async () => {
      const http = makeHttp({});
      const result = await getLoadOptions()(
        { serverUrl: 'https://nc.example.com/remote.php/dav' } as any,
        http as any,
      );
      expect(result).toEqual([]);
      expect(http.request).not.toHaveBeenCalled();
    });

    it('uses the entered URL directly when it is already a calendar-home (back-compat)', async () => {
      const http = makeHttp({
        'https://nc.example.com/remote.php/dav/calendars/admin/|1': CALENDAR_LIST_XML,
      });
      const result = await getLoadOptions()(
        {
          serverUrl: 'https://nc.example.com/remote.php/dav/calendars/admin/',
          username: 'admin',
          password: 'pass',
        } as any,
        http as any,
      );
      expect(result).toEqual([
        { label: 'Personal', value: '/remote.php/dav/calendars/admin/personal/' },
      ]);
      // No discovery bootstrap needed — a single Depth:1 PROPFIND.
      expect(http.request).toHaveBeenCalledTimes(1);
    });

    it('accepts absent component sets but filters empty and VTODO-only sets', async () => {
      const componentVariants = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>/calendars/implicit/</d:href>
    <d:propstat><d:prop>
      <d:displayname>Implicit event support</d:displayname>
      <d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>
    </d:prop></d:propstat>
  </d:response>
  <d:response>
    <d:href>/calendars/missing/</d:href>
    <d:propstat><d:prop>
      <d:displayname>Missing component property</d:displayname>
      <d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>
    </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
    <d:propstat><d:prop>
      <cal:supported-calendar-component-set/>
    </d:prop><d:status>HTTP/1.1 404 Not Found</d:status></d:propstat>
  </d:response>
  <d:response>
    <d:href>/calendars/empty/</d:href>
    <d:propstat><d:prop>
      <d:displayname>Invalid empty component set</d:displayname>
      <d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>
      <cal:supported-calendar-component-set/>
    </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
  </d:response>
  <d:response>
    <d:href>/calendars/todo/</d:href>
    <d:propstat><d:prop>
      <d:displayname>Tasks only</d:displayname>
      <d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>
      <cal:supported-calendar-component-set><cal:comp name="VTODO"/></cal:supported-calendar-component-set>
    </d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat>
  </d:response>
</d:multistatus>`;
      const http = makeHttp({
        'https://cal.example.com/home/|1': componentVariants,
      });

      const result = await getLoadOptions()(
        {
          serverUrl: 'https://cal.example.com/home/',
          username: 'user',
          password: 'pass',
        } as any,
        http as any,
      );

      expect(result).toEqual([
        { label: 'Implicit event support', value: '/calendars/implicit/' },
        { label: 'Missing component property', value: '/calendars/missing/' },
      ]);
    });

    it('discovers calendars from a Nextcloud root URL via principal + calendar-home-set', async () => {
      const http = makeHttp({
        // Step 1: Depth:1 on the root lists only non-calendar collections.
        'https://nc.example.com/remote.php/dav/|1': NON_CALENDAR_COLLECTION_XML,
        // Step 2: Depth:0 on the root yields the current-user-principal.
        'https://nc.example.com/remote.php/dav/|0': PRINCIPAL_XML,
        // Step 3: Depth:0 on the principal yields the calendar-home-set.
        'https://nc.example.com/remote.php/dav/principals/users/admin/|0': HOME_SET_XML,
        // Step 4: Depth:1 on the calendar-home enumerates the calendars.
        'https://nc.example.com/remote.php/dav/calendars/admin/|1': CALENDAR_LIST_XML,
      });
      const result = await getLoadOptions()(
        {
          serverUrl: 'https://nc.example.com/remote.php/dav',
          username: 'admin',
          password: 'pass',
        } as any,
        http as any,
      );
      expect(result).toEqual([
        { label: 'Personal', value: '/remote.php/dav/calendars/admin/personal/' },
      ]);
    });

    it('discovers calendars when calendar-home-set is advertised at the entered URL', async () => {
      const HOME_AT_ROOT_XML = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>/dav/</d:href>
    <d:propstat><d:prop>
      <cal:calendar-home-set><d:href>/remote.php/dav/calendars/admin/</d:href></cal:calendar-home-set>
    </d:prop></d:propstat>
  </d:response>
</d:multistatus>`;
      const http = makeHttp({
        'https://nc.example.com/dav/|1': NON_CALENDAR_COLLECTION_XML,
        'https://nc.example.com/dav/|0': HOME_AT_ROOT_XML,
        'https://nc.example.com/remote.php/dav/calendars/admin/|1': CALENDAR_LIST_XML,
      });
      const result = await getLoadOptions()(
        {
          serverUrl: 'https://nc.example.com/dav',
          username: 'admin',
          password: 'pass',
        } as any,
        http as any,
      );
      expect(result).toEqual([
        { label: 'Personal', value: '/remote.php/dav/calendars/admin/personal/' },
      ]);
    });

    it('follows iCloud discovery to its HTTPS partition host and keeps that origin', async () => {
      const iCloudPrincipal = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
  <d:response><d:propstat><d:prop>
    <d:current-user-principal><d:href>/123456/principal/</d:href></d:current-user-principal>
  </d:prop></d:propstat></d:response>
</d:multistatus>`;
      const iCloudHome = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
  <d:response><d:propstat><d:prop>
    <cal:calendar-home-set><d:href>https://p148-caldav.icloud.com/123456/calendars/</d:href></cal:calendar-home-set>
  </d:prop></d:propstat></d:response>
</d:multistatus>`;
      const iCloudCalendars = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
  <d:response><d:href>/123456/calendars/home/</d:href><d:propstat><d:prop>
    <d:displayname>Home</d:displayname>
    <d:resourcetype><d:collection/><cal:calendar/></d:resourcetype>
    <cal:supported-calendar-component-set><cal:comp name="VEVENT"/></cal:supported-calendar-component-set>
  </d:prop></d:propstat></d:response>
</d:multistatus>`;
      const http = makeHttp({
        'https://caldav.icloud.com/|0': iCloudPrincipal,
        'https://caldav.icloud.com/123456/principal/|0': iCloudHome,
        'https://p148-caldav.icloud.com/123456/calendars/|1': iCloudCalendars,
      });

      const result = await getLoadOptions()(
        {
          serverUrl: 'https://caldav.icloud.com/',
          username: 'user@icloud.com',
          password: 'app-password',
        } as any,
        http as any,
      );

      expect(result).toEqual([
        {
          label: 'Home',
          value: 'https://p148-caldav.icloud.com/123456/calendars/home/',
        },
      ]);
      expect(http.request.mock.calls.map((call: unknown[]) => call[1])).toEqual([
        'https://caldav.icloud.com/',
        'https://caldav.icloud.com/',
        'https://caldav.icloud.com/123456/principal/',
        'https://p148-caldav.icloud.com/123456/calendars/',
      ]);
    });

    it('uses an already-known iCloud partition calendar home directly', async () => {
      const iCloudCalendars = CALENDAR_LIST_XML.split(
        '/remote.php/dav/calendars/admin/',
      ).join('/123456/calendars/');
      const http = makeHttp({
        'https://p148-caldav.icloud.com/123456/calendars/|1': iCloudCalendars,
      });

      const result = await getLoadOptions()(
        {
          serverUrl: 'https://p148-caldav.icloud.com/123456/calendars/',
          username: 'user@icloud.com',
          password: 'app-password',
        } as any,
        http as any,
      );

      expect(result).toEqual([
        { label: 'Personal', value: '/123456/calendars/personal/' },
      ]);
      expect(http.request).toHaveBeenCalledTimes(1);
    });

    it('returns [] when neither calendars nor a principal can be resolved', async () => {
      const EMPTY_PROPS_XML = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>/remote.php/dav/</d:href>
    <d:propstat><d:prop/></d:propstat>
  </d:response>
</d:multistatus>`;
      const http = makeHttp({
        'https://nc.example.com/remote.php/dav/|1': NON_CALENDAR_COLLECTION_XML,
        'https://nc.example.com/remote.php/dav/|0': EMPTY_PROPS_XML,
      });
      const result = await getLoadOptions()(
        {
          serverUrl: 'https://nc.example.com/remote.php/dav',
          username: 'admin',
          password: 'pass',
        } as any,
        http as any,
      );
      expect(result).toEqual([]);
    });

    it('falls back to discovery when the entered URL rejects a Depth:1 PROPFIND', async () => {
      const http = makeHttp({
        // No '|1' route for the root → Depth:1 throws (e.g. 403/405); bootstrap runs.
        'https://nc.example.com/remote.php/dav/|0': PRINCIPAL_XML,
        'https://nc.example.com/remote.php/dav/principals/users/admin/|0': HOME_SET_XML,
        'https://nc.example.com/remote.php/dav/calendars/admin/|1': CALENDAR_LIST_XML,
      });
      const result = await getLoadOptions()(
        {
          serverUrl: 'https://nc.example.com/remote.php/dav',
          username: 'admin',
          password: 'pass',
        } as any,
        http as any,
      );
      expect(result).toEqual([
        { label: 'Personal', value: '/remote.php/dav/calendars/admin/personal/' },
      ]);
    });

    it('refuses a cross-origin calendar-home-set href without sending a credentialed request to it (SSRF guard)', async () => {
      const CROSS_ORIGIN_HOME_XML = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
  <d:response>
    <d:href>/remote.php/dav/</d:href>
    <d:propstat><d:prop>
      <cal:calendar-home-set><d:href>https://evil.example.com/dav/calendars/admin/</d:href></cal:calendar-home-set>
    </d:prop></d:propstat>
  </d:response>
</d:multistatus>`;
      const http = makeHttp({
        'https://nc.example.com/remote.php/dav/|1': NON_CALENDAR_COLLECTION_XML,
        'https://nc.example.com/remote.php/dav/|0': CROSS_ORIGIN_HOME_XML,
      });
      // resolveHref rejects the off-origin href → discovery throws rather than
      // issuing a credentialed PROPFIND to the attacker-controlled host.
      await expect(
        getLoadOptions()(
          {
            serverUrl: 'https://nc.example.com/remote.php/dav',
            username: 'admin',
            password: 'pass',
          } as any,
          http as any,
        ),
      ).rejects.toThrow();
      // Every request must have stayed on the entered server origin — no
      // credentialed PROPFIND escaped to the attacker-named host.
      const calledOrigins = http.request.mock.calls.map(
        (c: unknown[]) => new URL(c[1] as string).origin,
      );
      expect(calledOrigins.every((o: string) => o === 'https://nc.example.com')).toBe(
        true,
      );
    });

    it.each([
      'http://p148-caldav.icloud.com/123456/calendars/',
      'https://p148-caldav.icloud.com:8443/123456/calendars/',
      'https://calendar.icloud.com/123456/calendars/',
      'https://p148-caldav.icloud.com.evil.example/123456/calendars/',
    ])('refuses an invalid iCloud partition home %s', async (homeUrl) => {
      const advertisedHome = `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:" xmlns:cal="urn:ietf:params:xml:ns:caldav">
  <d:response><d:propstat><d:prop>
    <cal:calendar-home-set><d:href>${homeUrl}</d:href></cal:calendar-home-set>
  </d:prop></d:propstat></d:response>
</d:multistatus>`;
      const http = makeHttp({
        'https://caldav.icloud.com/|1': NON_CALENDAR_COLLECTION_XML,
        'https://caldav.icloud.com/|0': advertisedHome,
      });

      await expect(
        getLoadOptions()(
          {
            serverUrl: 'https://caldav.icloud.com/',
            username: 'user@icloud.com',
            password: 'app-password',
          } as any,
          http as any,
        ),
      ).rejects.toThrow('[CalDAV] Refusing cross-origin href');
      expect(http.request).toHaveBeenCalledTimes(2);
    });
  });

  describe('incremental CalDAV sync', () => {
    const cfgFor = (serverUrl: string) =>
      ({
        serverUrl,
        username: 'admin',
        password: 'pass',
        readCalendarIds: ['/dav/cal/'],
        syncRangePast: 'all',
        syncRangeWeeks: '52',
      }) as any;

    const ics = (summary: string, start: string) => `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
UID:${summary}-uid
DTSTART:${start}
DTEND:${start.replace('T100000Z', 'T110000Z')}
SUMMARY:${summary}
END:VEVENT
END:VCALENDAR`;

    const syncXml = (token: string, responses = '') => `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:">
  <d:sync-token>${token}</d:sync-token>
  ${responses}
</d:multistatus>`;

    const colorXml = (color: string) => `<?xml version="1.0"?>
<d:multistatus xmlns:d="DAV:">
  <d:response>
    <d:propstat>
      <d:prop><calendar-color xmlns="http://apple.com/ns/ical/">${color}</calendar-color></d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
    <d:propstat>
      <d:prop><calendar-color xmlns="http://calendarserver.org/ns/"/></d:prop>
      <d:status>HTTP/1.1 404 Not Found</d:status>
    </d:propstat>
  </d:response>
</d:multistatus>`;

    const eventResponse = (href: string, etag: string, data?: string) => `
  <d:response>
    <d:href>${href}</d:href>
    <d:propstat>
      <d:prop>
        <d:getetag>"${etag}"</d:getetag>
        ${data ? `<cal:calendar-data xmlns:cal="urn:ietf:params:xml:ns:caldav">${data}</cal:calendar-data>` : ''}
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>`;

    it('does an initial sync-collection + multiget, then polls incrementally without refetching bodies', async () => {
      const serverUrl = 'https://example.com/test-inc-1';
      const bodies: string[] = [];
      const request = vi.fn(async (method: string, _url: string, body: string) => {
        bodies.push(body);
        if (method === 'PROPFIND') return colorXml('#FF383CFF');
        if (body.includes('<d:sync-collection')) {
          if (body.includes('<d:sync-token/>')) {
            return syncXml('tok-1', eventResponse('/dav/cal/old.ics', 'e1'));
          }
          return syncXml('tok-2');
        }
        if (body.includes('calendar-multiget')) {
          return syncXml(
            'unused',
            eventResponse(
              '/dav/cal/old.ics',
              'e1',
              ics('Old event', '20150101T100000Z'),
            ),
          );
        }
        throw new Error('unexpected request');
      });

      const events1 = await definition.getNewIssuesForBacklog!(cfgFor(serverUrl), {
        request,
      } as any);
      expect(events1).toHaveLength(1);
      expect(events1[0].title).toBe('Old event');
      expect(events1[0].color).toBe('#FF383CFF');
      expect(request).toHaveBeenCalledTimes(3);

      const events2 = await definition.getNewIssuesForBacklog!(cfgFor(serverUrl), {
        request,
      } as any);
      expect(events2).toHaveLength(1);
      expect(events2[0].title).toBe('Old event');
      expect(request).toHaveBeenCalledTimes(4);
      expect(bodies[3]).toContain('<d:sync-token>tok-1</d:sync-token>');
    });

    it('applies incremental changes and deletions', async () => {
      const serverUrl = 'https://example.com/test-inc-2';
      let poll = 0;
      const request = vi.fn(async (method: string, _url: string, body: string) => {
        if (method === 'PROPFIND') return colorXml('#1FB37CFF');
        if (body.includes('<d:sync-collection')) {
          if (body.includes('<d:sync-token/>')) {
            return syncXml('tok-1', eventResponse('/dav/cal/old.ics', 'e1'));
          }
          poll++;
          return syncXml(
            'tok-2',
            `${eventResponse('/dav/cal/new.ics', 'e2')}
             <d:response>
               <d:href>/dav/cal/old.ics</d:href>
               <d:status>HTTP/1.1 404 Not Found</d:status>
             </d:response>`,
          );
        }
        if (body.includes('calendar-multiget')) {
          const isNew = body.includes('/dav/cal/new.ics');
          return syncXml(
            'unused',
            isNew
              ? eventResponse(
                  '/dav/cal/new.ics',
                  'e2',
                  ics('New event', '20200101T100000Z'),
                )
              : eventResponse(
                  '/dav/cal/old.ics',
                  'e1',
                  ics('Old event', '20150101T100000Z'),
                ),
          );
        }
        throw new Error('unexpected request');
      });

      await definition.getNewIssuesForBacklog!(cfgFor(serverUrl), {
        request,
      } as any);
      const events = await definition.getNewIssuesForBacklog!(cfgFor(serverUrl), {
        request,
      } as any);
      expect(poll).toBe(1);
      expect(events.map((e) => e.title)).toEqual(['New event']);
    });
  });
});
