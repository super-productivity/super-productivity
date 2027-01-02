import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import type { IssueProviderPluginDefinition } from '@super-productivity/plugin-api';

let _resetCalendarColorsCache: () => void;

let definition: IssueProviderPluginDefinition;

beforeAll(async () => {
  (globalThis as any).PluginAPI = {
    registerIssueProvider: vi.fn((def: IssueProviderPluginDefinition) => {
      definition = def;
    }),
    getOAuthToken: vi.fn().mockResolvedValue('mock-token'),
    clearOAuthToken: vi.fn().mockResolvedValue(undefined),
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  };
  ({ _resetCalendarColorsCache } = await import('./plugin'));
});

describe('Google Calendar Plugin', () => {
  beforeEach(() => {
    (globalThis as any).PluginAPI.getOAuthToken.mockReset();
    (globalThis as any).PluginAPI.getOAuthToken.mockResolvedValue('mock-token');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('OAuth config', () => {
    it('does not expose a browser web OAuth client', () => {
      const oauthField = definition.configFields.find((field) => field.key === 'oauth');
      const oauthConfig = oauthField?.oauthConfig;

      expect(oauthConfig?.webClientId).toBeUndefined();
    });

    it('requests only verified Google Calendar scopes', () => {
      const oauthField = definition.configFields.find((field) => field.key === 'oauth');
      const oauthConfig = oauthField?.oauthConfig;

      expect(oauthConfig?.scopes).toEqual([
        'https://www.googleapis.com/auth/calendar.events',
        'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
      ]);
      expect(oauthConfig?.scopes).not.toContain(
        'https://www.googleapis.com/auth/calendar.readonly',
      );
    });

    it('reads OAuth token with transient provider-specific token key', async () => {
      const getOAuthToken = (globalThis as any).PluginAPI.getOAuthToken;
      getOAuthToken.mockResolvedValueOnce('account-token');

      await expect(
        definition.getHeaders({ __spOAuthTokenKey: 'provider-a' }),
      ).resolves.toEqual({
        Authorization: 'Bearer account-token',
      });

      expect(getOAuthToken).toHaveBeenCalledWith('provider-a');
    });

    it('does not fall back to the legacy token when a scoped token is missing', async () => {
      const getOAuthToken = (globalThis as any).PluginAPI.getOAuthToken;
      getOAuthToken.mockResolvedValueOnce(null);

      await expect(
        definition.getHeaders({ __spOAuthTokenKey: 'provider-with-cleared-token' }),
      ).rejects.toThrow('Not authenticated. Please connect your Google account first.');

      expect(getOAuthToken).toHaveBeenCalledOnce();
      expect(getOAuthToken).toHaveBeenCalledWith('provider-with-cleared-token');
    });

    it('falls back to legacy default OAuth token when config has no token key', async () => {
      const getOAuthToken = (globalThis as any).PluginAPI.getOAuthToken;
      getOAuthToken.mockResolvedValueOnce('legacy-token');

      await expect(definition.getHeaders({})).resolves.toEqual({
        Authorization: 'Bearer legacy-token',
      });

      expect(getOAuthToken).toHaveBeenCalledWith();
    });
  });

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
      it('should convert ms timestamp to local ISO string (toIssueValue)', () => {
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
        start: { dateTime: '2026-03-20T12:00:00+02:00' },
        end: { dateTime: '2026-03-20T13:00:00+02:00' },
      };

      const result = definition.extractSyncValues!(issue as any);

      expect(result.start_dateTime).toBe('2026-03-20T10:00:00.000Z');
      expect(result.duration_ms).toBe(3600000);
      expect(result.summary).toBe('Meeting');
      expect(result.description).toBe('notes');
    });

    it('should extract all-day event fields', () => {
      const issue = {
        id: 'e1',
        title: 'Holiday',
        body: '',
        start: { date: '2026-03-20' },
        end: { date: '2026-03-21' },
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
  });

  describe('updateIssue', () => {
    let mockHttp: { get: any; post: any; put: any; patch: any; delete: any };
    const cfg = { calendarId: 'test-cal' };

    beforeEach(() => {
      mockHttp = {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
      };
    });

    it('should patch summary when title changes', async () => {
      await definition.updateIssue!(
        'event-1',
        { summary: 'New Title' },
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.patch).toHaveBeenCalledTimes(1);
      const [, body] = mockHttp.patch.mock.calls[0];
      expect(body.summary).toBe('New Title');
    });

    it('should patch description when notes change', async () => {
      await definition.updateIssue!(
        'event-1',
        { description: 'New notes' },
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.patch).toHaveBeenCalledTimes(1);
      const [, body] = mockHttp.patch.mock.calls[0];
      expect(body.description).toBe('New notes');
    });

    it('should set start/end dateTime and null out date for timed events', async () => {
      const startIso = '2026-03-20T10:00:00+00:00';
      await definition.updateIssue!(
        'event-1',
        { start_dateTime: startIso, duration_ms: 3600000 },
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.patch).toHaveBeenCalledTimes(1);
      const [, body] = mockHttp.patch.mock.calls[0];
      expect(body.start.dateTime).toBeDefined();
      expect(body.start.date).toBeNull();
      expect(body.end.dateTime).toBeDefined();
      expect(body.end.date).toBeNull();
      const endTs = new Date(body.end.dateTime).getTime();
      const startTs = new Date(body.start.dateTime).getTime();
      expect(endTs - startTs).toBe(3600000);
    });

    it('should set start/end date and null out dateTime for all-day events', async () => {
      await definition.updateIssue!(
        'event-1',
        { start_date: '2026-03-20' },
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.patch).toHaveBeenCalledTimes(1);
      const [, body] = mockHttp.patch.mock.calls[0];
      expect(body.start.date).toBe('2026-03-20');
      expect(body.start.dateTime).toBeNull();
      expect(body.end.date).toBe('2026-03-21');
      expect(body.end.dateTime).toBeNull();
    });

    it('should fetch current event and update end when only duration changes', async () => {
      mockHttp.get.mockResolvedValue({
        start: { dateTime: '2026-03-20T10:00:00Z' },
      });

      await definition.updateIssue!(
        'event-1',
        { duration_ms: 7200000 },
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.get).toHaveBeenCalledTimes(1);
      expect(mockHttp.patch).toHaveBeenCalledTimes(1);
      const [, body] = mockHttp.patch.mock.calls[0];
      const endTs = new Date(body.end.dateTime).getTime();
      expect(endTs).toBe(new Date('2026-03-20T10:00:00Z').getTime() + 7200000);
    });

    it('should not call patch when no recognized fields changed', async () => {
      await definition.updateIssue!(
        'event-1',
        { unknown_field: 'value' },
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.patch).not.toHaveBeenCalled();
    });
  });

  describe('createIssue', () => {
    it('should create an all-day event with today/tomorrow dates', async () => {
      const mockHttp = {
        get: vi.fn(),
        post: vi.fn().mockResolvedValue({
          id: 'new-event-1',
          summary: 'New Task',
          status: 'confirmed',
        }),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
      };

      const result = await definition.createIssue!(
        'New Task',
        { calendarId: 'test-cal' } as any,
        mockHttp as any,
      );

      expect(mockHttp.post).toHaveBeenCalledTimes(1);
      const [, body] = mockHttp.post.mock.calls[0];
      expect(body.summary).toBe('New Task');
      expect(body.start.date).toBeDefined();
      expect(body.end.date).toBeDefined();
      expect(body.start.dateTime).toBeUndefined();
      expect(result.issueId).toBe('test-cal::new-event-1');
    });
  });

  describe('getNewIssuesForBacklog', () => {
    beforeEach(() => _resetCalendarColorsCache());

    const makeEvent = (over: Record<string, unknown>): Record<string, unknown> => ({
      id: 'real-1',
      summary: 'Real meeting',
      status: 'confirmed',
      start: { dateTime: '2026-05-14T15:00:00Z' },
      end: { dateTime: '2026-05-14T16:00:00Z' },
      ...over,
    });

    // #8171: with auto-time-block on, scheduling a task writes a mirror event to
    // Google Calendar. When the read calendar overlaps the time-block calendar,
    // that mirror is fetched back and must NOT surface as a separate agenda event
    // (it would duplicate the local task that created it).
    it('excludes SP auto-time-block mirror events tagged with spTaskId', async () => {
      const mockHttp = {
        get: vi.fn().mockResolvedValue({
          items: [
            makeEvent({}),
            makeEvent({
              id: 'spdeadbeef',
              summary: 'My Scheduled Task',
              extendedProperties: { private: { spTaskId: 'task-1' } },
            }),
          ],
        }),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
      };

      const results = await definition.getNewIssuesForBacklog!(
        { readCalendarIds: ['primary'] } as any,
        mockHttp as any,
      );

      expect(results.map((r) => r.title)).toEqual(['Real meeting']);
      expect(results.some((r) => r.id.includes('spdeadbeef'))).toBe(false);
    });

    it('keeps regular events that have unrelated extendedProperties', async () => {
      const mockHttp = {
        get: vi.fn().mockResolvedValue({
          items: [
            makeEvent({
              extendedProperties: { private: { someOtherApp: 'x' } },
            }),
          ],
        }),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
      };

      const results = await definition.getNewIssuesForBacklog!(
        { readCalendarIds: ['primary'] } as any,
        mockHttp as any,
      );

      expect(results).toHaveLength(1);
    });

    it('colors events with their Google calendar color', async () => {
      const mockHttp = {
        get: vi.fn().mockImplementation((url: string) =>
          Promise.resolve(
            url.endsWith('/users/me/calendarList')
              ? {
                  items: [
                    { id: 'me@example.com', primary: true, backgroundColor: '#fbe983' },
                    { id: 'work@example.com', backgroundColor: '#9fc6e7' },
                  ],
                }
              : { items: [makeEvent({})] },
          ),
        ),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
      };

      const results = await definition.getNewIssuesForBacklog!(
        { readCalendarIds: ['primary', 'work@example.com'] } as any,
        mockHttp as any,
      );

      expect(results.map((r) => r.color)).toEqual(['#e4c441', '#4285f4']);
    });

    it('still returns events when the calendar colors cannot be loaded', async () => {
      const mockHttp = {
        get: vi
          .fn()
          .mockImplementation((url: string) =>
            url.endsWith('/users/me/calendarList')
              ? Promise.reject(new Error('forbidden'))
              : Promise.resolve({ items: [makeEvent({})] }),
          ),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
      };

      const results = await definition.getNewIssuesForBacklog!(
        { readCalendarIds: ['primary'] } as any,
        mockHttp as any,
      );

      expect(results).toHaveLength(1);
      expect(results[0].color).toBeUndefined();
    });

    it('keeps calendar colors apart per connected account', async () => {
      const makeHttp = (backgroundColor: string): any => ({
        get: vi
          .fn()
          .mockImplementation((url: string) =>
            Promise.resolve(
              url.endsWith('/users/me/calendarList')
                ? { items: [{ id: 'me@example.com', primary: true, backgroundColor }] }
                : { items: [makeEvent({})] },
            ),
          ),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
      });
      const poll = (tokenKey: string, http: unknown) =>
        definition.getNewIssuesForBacklog!(
          { readCalendarIds: ['primary'], __spOAuthTokenKey: tokenKey } as any,
          http as any,
        );

      expect((await poll('provider-a', makeHttp('#fbe983')))[0].color).toBe('#e4c441');
      expect((await poll('provider-b', makeHttp('#9fc6e7')))[0].color).toBe('#4285f4');
    });

    it('reuses calendar colors across polls and keeps them when a lookup fails', async () => {
      let isListFailing = false;
      const mockHttp = {
        get: vi.fn().mockImplementation((url: string) => {
          if (!url.endsWith('/users/me/calendarList')) {
            return Promise.resolve({ items: [makeEvent({})] });
          }
          return isListFailing
            ? Promise.reject(new Error('offline'))
            : Promise.resolve({
                items: [
                  { id: 'me@example.com', primary: true, backgroundColor: '#fbe983' },
                ],
              });
        }),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn(),
      };
      const poll = () =>
        definition.getNewIssuesForBacklog!(
          { readCalendarIds: ['primary'] } as any,
          mockHttp as any,
        );
      const listCalls = (): number =>
        mockHttp.get.mock.calls.filter(([url]) => url.endsWith('/calendarList')).length;

      expect((await poll())[0].color).toBe('#e4c441');
      expect((await poll())[0].color).toBe('#e4c441');
      expect(listCalls()).toBe(1);

      vi.useFakeTimers({ toFake: ['Date'] });
      vi.setSystemTime(Date.now() + 2 * 60 * 60 * 1000);
      isListFailing = true;
      expect((await poll())[0].color).toBe('#e4c441');
      expect(listCalls()).toBe(2);
    });

    it('reports the own color of an event next to its calendar color', async () => {
      const mockHttp = {
        get: vi.fn().mockImplementation((url: string) =>
          Promise.resolve(
            url.endsWith('/users/me/calendarList')
              ? {
                  items: [
                    {
                      id: 'me@example.com',
                      primary: true,
                      backgroundColor: '#9fe1e7',
                    },
                  ],
                }
              : {
                  items: [
                    makeEvent({ id: 'red', colorId: '11' }),
                    makeEvent({ id: 'plain' }),
                    makeEvent({ id: 'future', colorId: '99' }),
                  ],
                },
          ),
        ),
      };

      const results = await definition.getNewIssuesForBacklog!(
        { readCalendarIds: ['primary'] } as any,
        mockHttp as any,
      );

      expect(results.map((r) => r.eventColor)).toEqual(['#d50000', undefined, undefined]);
      expect(results.map((r) => r.color)).toEqual(['#039be5', '#039be5', '#039be5']);
    });

    it('passes unknown calendar colors through unchanged', async () => {
      const mockHttp = {
        get: vi
          .fn()
          .mockImplementation((url: string) =>
            Promise.resolve(
              url.endsWith('/users/me/calendarList')
                ? { items: [{ id: 'x', primary: true, backgroundColor: '#123456' }] }
                : { items: [makeEvent({})] },
            ),
          ),
      };

      const results = await definition.getNewIssuesForBacklog!(
        { readCalendarIds: ['primary'] } as any,
        mockHttp as any,
      );

      expect(results[0].color).toBe('#123456');
    });

    // #10190: Google applies `timeMin` (exclusive) to an event's END time. With
    // `timeMin = now`, an event dropped out of the schedule/agenda on the first
    // poll after it ended. The window must start at the user's LOCAL start of
    // day (or 2h ago, if earlier), not at UTC midnight. Each case pins TZ for
    // this process, so the result is the same on CI (UTC) and locally.
    describe('query window start (timeMin)', () => {
      afterEach(() => {
        vi.unstubAllEnvs();
      });

      it.each([
        {
          label: 'UTC: 15:00-16:00 meeting, polled at 16:05',
          tz: 'UTC',
          offsetMin: 0,
          now: '2026-05-14T16:05:00Z',
          eventEnd: '2026-05-14T16:00:00Z',
          expectedTimeMin: '2026-05-14T00:00:00.000Z',
        },
        {
          // UTC midnight equals the event's end, so a UTC anchor drops it.
          label: 'America/Los_Angeles: 16:00-17:00 meeting, polled at 17:01',
          tz: 'America/Los_Angeles',
          offsetMin: 420,
          now: '2026-05-15T00:01:00Z',
          eventEnd: '2026-05-15T00:00:00Z',
          expectedTimeMin: '2026-05-14T07:00:00.000Z',
        },
        {
          // UTC midnight falls between the event's end and the poll.
          label: 'Australia/Brisbane: 08:00-09:00 meeting, polled at 10:01',
          tz: 'Australia/Brisbane',
          offsetMin: -600,
          now: '2026-05-15T00:01:00Z',
          eventEnd: '2026-05-14T23:00:00Z',
          expectedTimeMin: '2026-05-14T14:00:00.000Z',
        },
        {
          // Local midnight is after the event's end; the 2h lookback keeps it.
          label: 'America/Los_Angeles: 22:30-23:30 meeting, polled at 00:30 next day',
          tz: 'America/Los_Angeles',
          offsetMin: 420,
          now: '2026-05-15T07:30:00Z',
          eventEnd: '2026-05-15T06:30:00Z',
          expectedTimeMin: '2026-05-15T05:30:00.000Z',
        },
      ])(
        'keeps an event that ended earlier: $label',
        async ({ tz, offsetMin, now, eventEnd, expectedTimeMin }) => {
          vi.stubEnv('TZ', tz);
          vi.useFakeTimers();
          vi.setSystemTime(new Date(now));
          // Guard: fail loudly if the runtime ignored the TZ override.
          expect(new Date(now).getTimezoneOffset()).toBe(offsetMin);
          const mockHttp = {
            get: vi.fn().mockResolvedValue({
              items: [makeEvent({ end: { dateTime: eventEnd } })],
            }),
            post: vi.fn(),
            put: vi.fn(),
            patch: vi.fn(),
            delete: vi.fn(),
          };

          await definition.getNewIssuesForBacklog!(
            { readCalendarIds: ['primary'], syncRangeWeeks: '2' } as any,
            mockHttp as any,
          );

          const params = mockHttp.get.mock.calls[0][1].params;
          expect(params.timeMin).toBe(expectedTimeMin);
          expect(new Date(params.timeMin).getTime()).toBeLessThan(
            new Date(eventEnd).getTime(),
          );
        },
      );
    });
  });

  describe('timeBlock.upsertEvent', () => {
    const cfg = { timeBlockCalendarId: 'cal-1' };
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
        post: vi.fn().mockResolvedValue({}),
        put: vi.fn(),
        patch: vi.fn().mockResolvedValue({}),
        delete: vi.fn(),
      };
    });

    it('patches the existing event without an insert first (single write)', async () => {
      await definition.timeBlock!.upsertEvent(
        'task-1',
        eventData,
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.patch).toHaveBeenCalledTimes(1);
      expect(mockHttp.post).not.toHaveBeenCalled();
      const [url, body] = mockHttp.patch.mock.calls[0];
      expect(url).toContain('/calendars/cal-1/events/');
      expect(body.summary).toBe('My Task');
      expect(body.start.dateTime).toBeDefined();
      expect(body.end.dateTime).toBeDefined();
    });

    it('falls back to insert with the full body when the event does not exist (patch 404)', async () => {
      mockHttp.patch.mockRejectedValueOnce({ status: 404 });

      await definition.timeBlock!.upsertEvent(
        'task-1',
        eventData,
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.patch).toHaveBeenCalledTimes(1);
      expect(mockHttp.post).toHaveBeenCalledTimes(1);
      const [postUrl, postBody] = mockHttp.post.mock.calls[0];
      expect(postUrl).toContain('/calendars/cal-1/events');
      expect(postBody.id).toBeDefined();
      expect(postBody.extendedProperties.private.spTaskId).toBe('task-1');
    });

    it('recovers when a concurrent create wins the race (insert returns 409)', async () => {
      mockHttp.patch.mockRejectedValueOnce({ status: 404 }).mockResolvedValueOnce({});
      mockHttp.post.mockRejectedValueOnce({ status: 409 });

      await definition.timeBlock!.upsertEvent(
        'task-1',
        eventData,
        cfg as any,
        mockHttp as any,
      );

      // patch (404 not-found) -> post (409 lost race) -> patch (now exists) ok
      expect(mockHttp.post).toHaveBeenCalledTimes(1);
      expect(mockHttp.patch).toHaveBeenCalledTimes(2);
    });

    it('restores the event when the task gets a time again after its block was deleted', async () => {
      mockHttp.patch.mockResolvedValueOnce({ status: 'cancelled' });

      await definition.timeBlock!.upsertEvent(
        'task-1',
        eventData,
        cfg as any,
        mockHttp as any,
      );

      const [write, restore] = mockHttp.patch.mock.calls;
      expect(mockHttp.patch).toHaveBeenCalledTimes(2);
      expect(restore).toEqual([write[0], { status: 'confirmed' }]);
    });

    it('keeps a tentative status set in Google Calendar', async () => {
      mockHttp.patch.mockResolvedValueOnce({ status: 'tentative' });

      await definition.timeBlock!.upsertEvent(
        'task-1',
        eventData,
        cfg as any,
        mockHttp as any,
      );

      expect(mockHttp.patch).toHaveBeenCalledTimes(1);
    });

    it('retries on a 403 rateLimitExceeded and then succeeds', async () => {
      vi.useFakeTimers();
      const rateLimitErr = {
        status: 403,
        error: {
          error: {
            code: 403,
            message: 'Rate Limit Exceeded',
            errors: [
              {
                domain: 'usageLimits',
                reason: 'rateLimitExceeded',
                message: 'Rate Limit Exceeded',
              },
            ],
          },
        },
      };
      mockHttp.patch.mockRejectedValueOnce(rateLimitErr).mockResolvedValueOnce({});

      const p = definition.timeBlock!.upsertEvent(
        'task-1',
        eventData,
        cfg as any,
        mockHttp as any,
      );
      await vi.runAllTimersAsync();
      await p;

      expect(mockHttp.patch).toHaveBeenCalledTimes(2);
    });

    it('does not retry a non-rate-limit 403 (forbiddenForNonOrganizer)', async () => {
      const forbidden = {
        status: 403,
        error: { error: { code: 403, errors: [{ reason: 'forbiddenForNonOrganizer' }] } },
      };
      mockHttp.patch.mockRejectedValue(forbidden);

      await expect(
        definition.timeBlock!.upsertEvent(
          'task-1',
          eventData,
          cfg as any,
          mockHttp as any,
        ),
      ).rejects.toBeDefined();
      expect(mockHttp.patch).toHaveBeenCalledTimes(1);
      expect(mockHttp.post).not.toHaveBeenCalled();
    });
  });

  describe('timeBlock.upsertAllDayEvent', () => {
    const cfg = { timeBlockCalendarId: 'cal-1', isAutoTimeBlockAllDay: true };
    const dayData = { title: 'My Task', dueDay: '2026-05-14', isDone: false };
    const timedData = {
      title: 'My Task',
      dueWithTime: new Date('2026-05-14T15:00:00Z').getTime(),
      durationMs: 30 * 60 * 1000,
      isDone: false,
    };
    let mockHttp: { get: any; post: any; put: any; patch: any; delete: any };

    beforeEach(() => {
      mockHttp = {
        get: vi.fn(),
        post: vi.fn().mockResolvedValue({}),
        put: vi.fn(),
        patch: vi.fn().mockResolvedValue({}),
        delete: vi.fn(),
      };
    });

    const upsertAllDay = (data = dayData): Promise<void> =>
      definition.timeBlock!.upsertAllDayEvent!(
        'task-1',
        data,
        cfg as any,
        mockHttp as any,
      );

    it('is offered as an opt-in checkbox under auto time blocking', () => {
      const field = definition.configFields.find(
        (f) => f.key === 'isAutoTimeBlockAllDay',
      );
      expect(field?.type).toBe('checkbox');
      expect(field?.showIf).toBe('isAutoTimeBlock');
    });

    it('creates a free all-day event tagged with the task', async () => {
      mockHttp.patch.mockRejectedValueOnce({ status: 404 });

      await upsertAllDay();

      const [url, body] = mockHttp.post.mock.calls[0];
      expect(url).toContain('/calendars/cal-1/events');
      expect(body).toMatchObject({
        summary: 'My Task',
        start: { date: '2026-05-14' },
        end: { date: '2026-05-15' },
        transparency: 'transparent',
        extendedProperties: { private: { spTaskId: 'task-1' } },
      });
    });

    it('replaces a timed event and restores a deleted one', async () => {
      await upsertAllDay();

      expect(mockHttp.patch.mock.calls[0][1]).toEqual({
        summary: 'My Task',
        start: { date: '2026-05-14', dateTime: null },
        end: { date: '2026-05-15', dateTime: null },
        transparency: 'transparent',
        status: 'confirmed',
      });
      expect(mockHttp.post).not.toHaveBeenCalled();
    });

    it('ends on the next day across a year boundary', async () => {
      await upsertAllDay({ ...dayData, dueDay: '2026-12-31' });

      expect(mockHttp.patch.mock.calls[0][1].end.date).toBe('2027-01-01');
    });

    it('marks a done task like a timed block does', async () => {
      await upsertAllDay({ ...dayData, isDone: true });

      expect(mockHttp.patch.mock.calls[0][1].summary).toBe('[DONE] My Task');
    });

    it('becomes a busy timed event again when the task gets a time', async () => {
      await upsertAllDay();
      await definition.timeBlock!.upsertEvent(
        'task-1',
        timedData,
        cfg as any,
        mockHttp as any,
      );

      const [dayCall, timedCall] = mockHttp.patch.mock.calls;
      expect(timedCall[0]).toBe(dayCall[0]);
      expect(timedCall[1]).toEqual({
        summary: 'My Task',
        start: { dateTime: '2026-05-14T15:00:00.000Z', date: null },
        end: { dateTime: '2026-05-14T15:30:00.000Z', date: null },
        transparency: 'opaque',
        status: 'confirmed',
      });
    });

    it('leaves free/busy and status of timed events alone while the option is off', async () => {
      await definition.timeBlock!.upsertEvent(
        'task-1',
        timedData,
        { timeBlockCalendarId: 'cal-1' } as any,
        mockHttp as any,
      );

      const body = mockHttp.patch.mock.calls[0][1];
      expect(body).not.toHaveProperty('transparency');
      expect(body).not.toHaveProperty('status');
    });
  });

  describe('timeBlock.deleteEvent', () => {
    const cfg = { timeBlockCalendarId: 'cal-1' };
    let mockHttp: { get: any; post: any; put: any; patch: any; delete: any };

    beforeEach(() => {
      mockHttp = {
        get: vi.fn(),
        post: vi.fn(),
        put: vi.fn(),
        patch: vi.fn(),
        delete: vi.fn().mockResolvedValue({}),
      };
    });

    it('swallows a 404 (event already gone)', async () => {
      mockHttp.delete.mockRejectedValue({ status: 404 });

      await expect(
        definition.timeBlock!.deleteEvent('task-1', cfg as any, mockHttp as any),
      ).resolves.toBeUndefined();
    });

    it('swallows a 410 (event already deleted)', async () => {
      mockHttp.delete.mockRejectedValue({ status: 410 });

      await expect(
        definition.timeBlock!.deleteEvent('task-1', cfg as any, mockHttp as any),
      ).resolves.toBeUndefined();
    });

    it('retries on a rate-limit error and then succeeds', async () => {
      vi.useFakeTimers();
      mockHttp.delete.mockRejectedValueOnce({ status: 429 }).mockResolvedValueOnce({});

      const p = definition.timeBlock!.deleteEvent('task-1', cfg as any, mockHttp as any);
      await vi.runAllTimersAsync();
      await p;

      expect(mockHttp.delete).toHaveBeenCalledTimes(2);
    });
  });

  describe('timeBlock.logWorkSession', () => {
    const cfg = { writeCalendarId: 'default-cal', workSessionCalendarId: 'worked-cal' };
    const session = {
      taskId: 'V1StGXR8_Z5jdHi6B-myT',
      title: 'Write report',
      start: new Date('2026-05-14T09:00:00Z').getTime(),
      end: new Date('2026-05-14T09:45:00Z').getTime(),
    };
    let mockHttp: { get: any; post: any; put: any; patch: any; delete: any };

    const log = (s = session, config: Record<string, unknown> = cfg): Promise<void> =>
      definition.timeBlock!.logWorkSession!(s, config, mockHttp as any);

    beforeEach(() => {
      mockHttp = {
        get: vi.fn(),
        post: vi.fn().mockResolvedValue({}),
        put: vi.fn(),
        patch: vi.fn().mockResolvedValue({}),
        delete: vi.fn(),
      };
    });

    // Unset means off: the host calls logWorkSession only while this key is on
    // (covered by work-session-log.effects.spec.ts).
    it('offers the opt-in checkbox the host checks, with its own calendar choice', () => {
      const field = (key: string): any =>
        definition.configFields.find((f) => f.key === key);

      expect(field('isLogWorkSessions').type).toBe('checkbox');
      expect(field('workSessionCalendarId').type).toBe('select');
      expect(field('workSessionCalendarId').showIf).toBe('isLogWorkSessions');
      expect(field('workSessionCalendarId').required).toBe(true);
    });

    it('inserts an event with the session start and end into the tracked time calendar', async () => {
      await log();

      expect(mockHttp.post).toHaveBeenCalledTimes(1);
      expect(mockHttp.patch).not.toHaveBeenCalled();
      const [url, body] = mockHttp.post.mock.calls[0];
      expect(url).toBe(
        'https://www.googleapis.com/calendar/v3/calendars/worked-cal/events',
      );
      expect(body.summary).toBe('Write report');
      expect(body.start).toEqual({ dateTime: '2026-05-14T09:00:00.000Z' });
      expect(body.end).toEqual({ dateTime: '2026-05-14T09:45:00.000Z' });
    });

    it('adds nothing to the default calendar when no tracked time calendar is chosen', async () => {
      await expect(log(session, { writeCalendarId: 'default-cal' })).rejects.toThrow(
        'No calendar configured for tracked time',
      );

      expect(mockHttp.post).not.toHaveBeenCalled();
    });

    it('gives each session its own event ID in the format Google accepts', async () => {
      await log();
      await log({
        ...session,
        start: session.end + 60_000,
        end: session.end + 3_600_000,
      });

      const [first, second] = mockHttp.post.mock.calls.map((c: any) => c[1].id);
      expect(first).not.toBe(second);
      // Google allows only base32hex characters and 5-1024 of them.
      expect(first).toMatch(/^[a-v0-9]{5,1024}$/);
      expect(second).toMatch(/^[a-v0-9]{5,1024}$/);
    });

    it('does not reuse the ID of the auto time block of the same task', async () => {
      mockHttp.patch.mockRejectedValueOnce({ status: 404 });
      await definition.timeBlock!.upsertEvent(
        session.taskId,
        { title: 'x', dueWithTime: session.start, durationMs: 60_000, isDone: false },
        cfg,
        mockHttp as any,
      );
      await log();

      const [timeBlock, workSession] = mockHttp.post.mock.calls.map((c: any) => c[1].id);
      expect(workSession).not.toBe(timeBlock);
    });

    it('updates the existing event on a retry instead of adding a second one', async () => {
      // The first write reached Google but its response was lost.
      mockHttp.post
        .mockRejectedValueOnce({ status: 0 })
        .mockRejectedValueOnce({ status: 409 });

      await expect(log()).rejects.toEqual({ status: 0 });
      // The host may retry with a later end, see recordWorkSessionStep.
      await log({ ...session, end: new Date('2026-05-14T10:15:00Z').getTime() });

      const [firstId, retryId] = mockHttp.post.mock.calls.map((c: any) => c[1].id);
      expect(retryId).toBe(firstId);
      expect(mockHttp.patch).toHaveBeenCalledTimes(1);
      const [url, body] = mockHttp.patch.mock.calls[0];
      expect(url).toBe(
        `https://www.googleapis.com/calendar/v3/calendars/worked-cal/events/${firstId}`,
      );
      expect(body.end).toEqual({ dateTime: '2026-05-14T10:15:00.000Z' });
    });

    it.each([
      { label: 'offline', err: { status: 0 } },
      { label: 'no write access', err: { status: 403 } },
      { label: 'calendar deleted', err: { status: 404 } },
    ])('rejects when the write fails, so the host retries: $label', async ({ err }) => {
      mockHttp.post.mockRejectedValue(err);

      await expect(log()).rejects.toBe(err);
      expect(mockHttp.patch).not.toHaveBeenCalled();
    });

    it('rejects when updating the existing event fails', async () => {
      mockHttp.post.mockRejectedValue({ status: 409 });
      mockHttp.patch.mockRejectedValue({ status: 0 });

      await expect(log()).rejects.toEqual({ status: 0 });
    });

    it('retries on a rate-limit error and then succeeds', async () => {
      vi.useFakeTimers();
      mockHttp.post.mockRejectedValueOnce({ status: 429 }).mockResolvedValueOnce({});

      const p = log();
      await vi.runAllTimersAsync();
      await p;

      expect(mockHttp.post).toHaveBeenCalledTimes(2);
    });

    it('does not read a logged session back into the schedule or search', async () => {
      await log();
      const written = mockHttp.post.mock.calls[0][1];
      const own = {
        id: 'own-event',
        summary: 'Dentist',
        start: { dateTime: '2026-05-14T11:00:00Z' },
        end: { dateTime: '2026-05-14T12:00:00Z' },
      };
      mockHttp.get.mockResolvedValue({ items: [written, own] });
      const readCfg = { readCalendarIds: ['worked-cal'] };

      const schedule = await definition.getNewIssuesForBacklog!(readCfg, mockHttp as any);
      const search = await definition.searchIssues('r', readCfg, mockHttp as any);

      expect(schedule.map((e) => e.title)).toEqual(['Dentist']);
      expect(search.map((e) => e.title)).toEqual(['Dentist']);
    });

    it('still shows later events on a day with many logged sessions', async () => {
      await log();
      const written = mockHttp.post.mock.calls[0][1];
      const later = {
        id: 'later-event',
        summary: 'Dentist',
        start: { dateTime: '2026-05-14T11:00:00Z' },
        end: { dateTime: '2026-05-14T12:00:00Z' },
      };
      // Google cuts the list off before the plugin can filter its own events out.
      mockHttp.get.mockImplementation(async (_url: string, opts: any) => ({
        items: [...Array(120).fill(written), later].slice(0, +opts.params.maxResults),
      }));

      const readCfg = { readCalendarIds: ['worked-cal'] };
      const schedule = await definition.getNewIssuesForBacklog!(readCfg, mockHttp as any);
      // The agenda panel loads its list with an empty search.
      const agenda = await definition.searchIssues('', readCfg, mockHttp as any);

      expect(schedule.map((e) => e.title)).toEqual(['Dentist']);
      expect(agenda.map((e) => e.title)).toEqual(['Dentist']);
    });
  });
});
