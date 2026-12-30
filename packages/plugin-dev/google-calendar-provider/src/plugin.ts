import type {
  IssueProviderPluginDefinition,
  OAuthFlowConfig,
  OAuthTokenResult,
  PluginFieldMapping,
  PluginHttp,
  PluginIssue,
  PluginSearchResult,
  PluginWorkSession,
} from '@super-productivity/plugin-api';

declare const PluginAPI: {
  registerIssueProvider(definition: IssueProviderPluginDefinition): void;
  startOAuthFlow(config: OAuthFlowConfig): Promise<OAuthTokenResult>;
  // Internal host ↔ bundled-plugin contract; not supported for third-party plugins.
  getOAuthToken(tokenKey?: string): Promise<string | null>;
  clearOAuthToken(): Promise<void>;
};

const GOOGLE_CALENDAR_API = 'https://www.googleapis.com/calendar/v3';
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CALENDAR_EVENTS_SCOPE = 'https://www.googleapis.com/auth/calendar.events';
const CALENDAR_LIST_READONLY_SCOPE =
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly';
const CLIENT_ID =
  '637968426975-p6bu3f76b9cbk927k6281lb30bris19o.apps.googleusercontent.com';
// NOT A SECRET — this is a "Desktop" OAuth client type (RFC 8252).
// Google classifies these as public clients where the secret cannot be kept
// confidential (it ships in the binary users download). PKCE + server-side
// redirect URI restrictions are the actual security mechanisms.
// Do not rotate or revoke — this value is intentionally committed.
const CLIENT_SECRET = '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';
// Android OAuth client ID — authenticates via package name + SHA-1 signing key.
// No client secret needed; PKCE is the sole proof mechanism.
// Requires "Custom URI scheme" to be enabled in Google Cloud Console.
const MOBILE_CLIENT_ID =
  '637968426975-ks6oveqe619324pimp8f7e1uqovfg65b.apps.googleusercontent.com';
// iOS OAuth client ID — authenticates via bundle ID.
// Requires "Custom URI scheme" to be enabled in Google Cloud Console.
const IOS_CLIENT_ID =
  '637968426975-ka1muro7mee1go0m7hhog49fm7svr4os.apps.googleusercontent.com';

// Transient host config paired with getOAuthToken(tokenKey), never synced or public.
const SP_OAUTH_TOKEN_KEY_CFG_KEY = '__spOAuthTokenKey';

// --- Config ---

interface GoogleCalendarConfig {
  [SP_OAUTH_TOKEN_KEY_CFG_KEY]?: string;
  readCalendarIds?: string[];
  writeCalendarId?: string;
  syncRangeWeeks?: string;
  showDeclinedEvents?: boolean;
  isAutoTimeBlock?: boolean;
  isAutoTimeBlockAllDay?: boolean;
  timeBlockCalendarId?: string;
  isLogWorkSessions?: boolean;
  workSessionCalendarId?: string;
  // Legacy field — migrated at runtime
  calendarId?: string;
}

/** Migrate old single-calendar config to new multi-calendar shape. */
const migrateConfig = (raw: Record<string, unknown>): GoogleCalendarConfig => {
  const cfg = raw as unknown as GoogleCalendarConfig;
  if (cfg.calendarId && !cfg.readCalendarIds?.length) {
    return {
      ...cfg,
      readCalendarIds: [cfg.calendarId],
      writeCalendarId: cfg.writeCalendarId || cfg.calendarId,
    };
  }
  return cfg;
};

const getWriteCalendarId = (cfg: GoogleCalendarConfig): string =>
  cfg.writeCalendarId || 'primary';

const getTimeBlockCalendarId = (cfg: GoogleCalendarConfig): string =>
  cfg.timeBlockCalendarId || getWriteCalendarId(cfg);

const getReadCalendarIds = (cfg: GoogleCalendarConfig): string[] =>
  cfg.readCalendarIds?.length ? cfg.readCalendarIds : ['primary'];

// --- Compound IDs ---
// With multiple read calendars, CRUD methods need to know which calendar
// an event belongs to. Format: "calendarId::eventId"

const COMPOUND_SEP = '::';

const toCompoundId = (calendarId: string, eventId: string): string =>
  `${calendarId}${COMPOUND_SEP}${eventId}`;

const parseCompoundId = (
  id: string,
  fallbackCalendarId: string,
): { calendarId: string; eventId: string } => {
  const sep = id.indexOf(COMPOUND_SEP);
  if (sep === -1) return { calendarId: fallbackCalendarId, eventId: id };
  return { calendarId: id.slice(0, sep), eventId: id.slice(sep + COMPOUND_SEP.length) };
};

// --- Helpers ---

interface GoogleCalendarEvent {
  id: string;
  summary?: string;
  description?: string;
  status?: string;
  updated?: string;
  start?: { dateTime?: string; date?: string; timeZone?: string };
  end?: { dateTime?: string; date?: string; timeZone?: string };
  htmlLink?: string;
  attendees?: { self?: boolean; responseStatus?: string }[];
  extendedProperties?: {
    private?: Record<string, string>;
    shared?: Record<string, string>;
  };
  [key: string]: unknown;
}

interface GoogleCalendarListResponse {
  items?: GoogleCalendarEvent[];
}

const formatEventTime = (time?: { dateTime?: string; date?: string }): string => {
  if (!time) return '';
  if (time.dateTime) {
    return new Date(time.dateTime).toLocaleString();
  }
  if (time.date) {
    // Parse as local midnight (not UTC) to avoid date shift in western timezones
    return new Date(time.date + 'T00:00:00').toLocaleDateString();
  }
  return '';
};

const formatYMD = (d: Date): string =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** Format a timestamp as UTC ISO 8601 string for use in Google Calendar API. */
const toUTCISO = (timestamp: number): string => new Date(timestamp).toISOString();

const eventUrl = (calendarId: string, eventId?: string): string => {
  const base = `${GOOGLE_CALENDAR_API}/calendars/${encodeURIComponent(calendarId)}/events`;
  return eventId ? `${base}/${encodeURIComponent(eventId)}` : base;
};

const mapEventToSearchResult = (
  event: GoogleCalendarEvent,
  calendarId: string,
): PluginSearchResult => {
  const startDateTimeMs = event.start?.dateTime
    ? new Date(event.start.dateTime).getTime()
    : undefined;
  // Parse all-day date as local midnight (not UTC) to avoid date shift for western timezones
  const startDateMs = event.start?.date
    ? new Date(event.start.date + 'T00:00:00').getTime()
    : undefined;
  const endDateTimeMs = event.end?.dateTime
    ? new Date(event.end.dateTime).getTime()
    : undefined;
  const isAllDay = !event.start?.dateTime && !!event.start?.date;
  const duration =
    startDateTimeMs && endDateTimeMs
      ? endDateTimeMs - startDateTimeMs
      : isAllDay
        ? 24 * 60 * 60 * 1000
        : 0;
  return {
    id: toCompoundId(calendarId, event.id),
    title: event.summary || '(No title)',
    status: event.status,
    start: startDateTimeMs ?? startDateMs,
    dueWithTime: startDateTimeMs,
    duration,
    isAllDay,
    description: event.description,
  };
};

/**
 * Derive a deterministic Google Calendar event ID from a task ID.
 * Google Calendar event IDs: base32hex chars (a-v, 0-9), 5-1024 length.
 * SP task IDs are nanoid strings — hex-encode all bytes to stay within charset.
 */
const taskIdToGcalEventId = (taskId: string): string =>
  'sp' +
  Array.from(new TextEncoder().encode(taskId))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');

/** One ID per session, so a task tracked several times gets several events. */
const workSessionToGcalEventId = (taskId: string, start: number): string =>
  taskIdToGcalEventId(`session-${taskId}-${start}`);

const isHttpStatus = (err: unknown, status: number): boolean =>
  typeof err === 'object' &&
  err !== null &&
  'status' in err &&
  (err as { status: number }).status === status;

const RATE_LIMIT_REASONS = new Set(['rateLimitExceeded', 'userRateLimitExceeded']);
const RATE_LIMIT_MAX_ATTEMPTS = 4;

/**
 * Read `error.errors[0].reason` from a Google Calendar API error response.
 * Returns undefined for non-JSON / unrecognized bodies (safe degradation —
 * the 429 rate-limit path stays reason-independent).
 */
const getGcalErrorReason = (err: unknown): string | undefined => {
  if (typeof err !== 'object' || err === null) return undefined;
  const body = (err as { error?: unknown }).error;
  if (typeof body !== 'object' || body === null) return undefined;
  // Angular puts the parsed JSON on `.error`; Google wraps it in `{ error: {...} }`.
  const envelope = (body as { error?: unknown }).error ?? body;
  const errors =
    typeof envelope === 'object' && envelope !== null
      ? (envelope as { errors?: unknown }).errors
      : undefined;
  if (!Array.isArray(errors) || errors.length === 0) return undefined;
  const first = errors[0] as { reason?: unknown };
  return typeof first?.reason === 'string' ? first.reason : undefined;
};

/**
 * Google Calendar returns 403 `rateLimitExceeded` (domain `usageLimits`) or 429
 * for write-rate violations. These must be retried with exponential backoff;
 * other 403s (e.g. `forbiddenForNonOrganizer`) must not.
 */
const isRateLimitError = (err: unknown): boolean => {
  if (isHttpStatus(err, 429)) return true;
  if (!isHttpStatus(err, 403)) return false;
  const reason = getGcalErrorReason(err);
  return reason !== undefined && RATE_LIMIT_REASONS.has(reason);
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** Run `fn`, retrying with exponential backoff + jitter on rate-limit errors. */
const withRateLimitRetry = async <T>(fn: () => Promise<T>): Promise<T> => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      if (!isRateLimitError(err) || attempt >= RATE_LIMIT_MAX_ATTEMPTS) throw err;
      await sleep(500 * 2 ** (attempt - 1) + Math.floor(Math.random() * 250));
    }
  }
};

const getTimeBlockSummary = (eventData: { title: string; isDone: boolean }): string =>
  eventData.isDone ? `[DONE] ${eventData.title}` : eventData.title;

/**
 * Create or update the one event that mirrors a task, timed or all-day. Both kinds
 * share the task's event id, so changing between them replaces the event.
 */
const writeTimeBlockEvent = async (
  http: PluginHttp,
  cfg: GoogleCalendarConfig,
  taskId: string,
  event: {
    summary: string;
    start: Record<string, string>;
    end: Record<string, string>;
    insertBody?: Record<string, unknown>;
    patchBody: Record<string, unknown>;
  },
): Promise<void> => {
  const calendarId = getTimeBlockCalendarId(cfg);
  const gcalEventId = taskIdToGcalEventId(taskId);
  const { summary, start, end, insertBody, patchBody } = event;
  const url = eventUrl(calendarId, gcalEventId);
  const patch = async (): Promise<void> => {
    const written = await http.patch<GoogleCalendarEvent>(url, { summary, ...patchBody });
    // Google keeps a deleted event under its id, so a task that gets a time again
    // would update an invisible event. Any other status is the user's choice.
    if (written?.status === 'cancelled') {
      await http.patch(url, { status: 'confirmed' });
    }
  };

  // Patch first: the event already exists on every sync after the first,
  // so this is a single idempotent write. Inserting first would always get
  // a 409 "duplicate" and then patch anyway — two writes per sync. Each
  // call is retried independently so a throttled write isn't amplified.
  try {
    await withRateLimitRetry(patch);
  } catch (err: unknown) {
    if (!isHttpStatus(err, 404)) throw err;
    // Event doesn't exist yet — create it. A concurrent upsert for the
    // same task can win the race (409 duplicate); the event then exists,
    // so fall back to patching it.
    try {
      await withRateLimitRetry(() =>
        http.post(eventUrl(calendarId), {
          id: gcalEventId,
          summary,
          start,
          end,
          ...insertBody,
          extendedProperties: { private: { spTaskId: taskId } },
        }),
      );
    } catch (insertErr: unknown) {
      if (!isHttpStatus(insertErr, 409)) throw insertErr;
      await withRateLimitRetry(patch);
    }
  }
};

const isDeclined = (event: GoogleCalendarEvent): boolean =>
  event.attendees?.some((a) => a.self && a.responseStatus === 'declined') ?? false;

/**
 * True for events SuperProductivity itself wrote: auto-time-block mirrors of a
 * local task and logged work sessions (both tagged with
 * `extendedProperties.private.spTaskId` in `timeBlock`). When a read calendar
 * overlaps the time-block calendar, these mirror events get fetched back and would
 * render in the schedule/agenda right next to the very task that created them — a
 * duplicate (#8171). The local task is the source of truth, so they are excluded
 * from all read paths (schedule/agenda and search-to-add).
 */
const isSpManagedEvent = (event: GoogleCalendarEvent): boolean =>
  typeof event.extendedProperties?.private?.spTaskId === 'string';

/** Minimum lookback for the read window, like the iCal provider's START_OFFSET. */
const LOOKBACK_MS = 2 * 60 * 60 * 1000;

/** Fetch events from a single calendar. */
const fetchEventsForCalendar = async (
  http: PluginHttp,
  calendarId: string,
  cfg: GoogleCalendarConfig,
  opts?: { query?: string },
): Promise<PluginSearchResult[]> => {
  const syncRangeWeeks = parseInt(cfg.syncRangeWeeks || '', 10) || 2;
  const now = new Date();
  // Google applies `timeMin` (exclusive) to an event's END time, so
  // `timeMin = now` drops an event on the first poll after it ends (#10190).
  // Start the window at the user's LOCAL start of day, so events that ended
  // earlier today stay in the schedule/agenda, or LOOKBACK_MS ago if that is
  // earlier, so a late-evening event is still shown just after midnight.
  const localStartOfDayMs = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate(),
  ).getTime();
  const timeMin = new Date(
    Math.min(localStartOfDayMs, now.getTime() - LOOKBACK_MS),
  ).toISOString();
  const timeMax = new Date(
    now.getTime() + syncRangeWeeks * 7 * 24 * 60 * 60 * 1000,
  ).toISOString();

  const response = await http.get<GoogleCalendarListResponse>(eventUrl(calendarId), {
    params: {
      ...(opts?.query ? { q: opts.query } : {}),
      timeMin,
      timeMax,
      singleEvents: 'true',
      orderBy: 'startTime',
      // Our own events count toward the limit; they are only filtered out below.
      maxResults: '250',
    },
  });

  return (response.items || [])
    .filter((e) => e.status !== 'cancelled')
    .filter((e) => !isSpManagedEvent(e))
    .filter((e) => cfg.showDeclinedEvents || !isDeclined(e))
    .map((e) => mapEventToSearchResult(e, calendarId));
};

/** Calendar colors rarely change; reuse them across agenda polls. */
const CALENDAR_COLORS_TTL_MS = 60 * 60 * 1000;
// Per provider instance (each has its own OAuth token key), so two connected
// Google accounts never share colors.
const calendarColorsCache = new Map<
  string,
  { colors: Map<string, string>; fetchedAt: number }
>();

/**
 * Each calendar's color as set in Google Calendar, keyed by calendar id ('primary'
 * included). Only the first calendarList page is read, and per-event colors
 * (`colorId`) are not used. Colors are cosmetic: a failed lookup keeps the last
 * known colors, or none, and the host falls back to its own color.
 */
const fetchCalendarColors = async (
  http: PluginHttp,
  cfg: GoogleCalendarConfig,
): Promise<Map<string, string>> => {
  const cacheKey = cfg[SP_OAUTH_TOKEN_KEY_CFG_KEY] ?? '';
  const cached = calendarColorsCache.get(cacheKey);
  if (cached && Date.now() - cached.fetchedAt < CALENDAR_COLORS_TTL_MS) {
    return cached.colors;
  }
  try {
    const res = await http.get<{
      items?: { id: string; primary?: boolean; backgroundColor?: string }[];
    }>(`${GOOGLE_CALENDAR_API}/users/me/calendarList`, {
      params: { fields: 'items(id,primary,backgroundColor)' },
    });
    const colors = new Map<string, string>();
    for (const cal of res.items || []) {
      if (!cal.backgroundColor) continue;
      colors.set(cal.id, cal.backgroundColor);
      if (cal.primary) colors.set('primary', cal.backgroundColor);
    }
    calendarColorsCache.set(cacheKey, { colors, fetchedAt: Date.now() });
    return colors;
  } catch {
    return cached?.colors ?? new Map();
  }
};

/** Test-only: forget cached calendar colors. */
export const _resetCalendarColorsCache = (): void => {
  calendarColorsCache.clear();
};

/** Fetch events from all read calendars, merged and sorted by start time. */
const fetchEvents = async (
  http: PluginHttp,
  cfg: GoogleCalendarConfig,
  opts?: { query?: string; withColors?: boolean },
): Promise<PluginSearchResult[]> => {
  const calendarIds = getReadCalendarIds(cfg);
  const [results, colors] = await Promise.all([
    Promise.all(
      calendarIds.map((calId) => fetchEventsForCalendar(http, calId, cfg, opts)),
    ),
    opts?.withColors ? fetchCalendarColors(http, cfg) : undefined,
  ]);
  return results
    .flatMap((events, i) => {
      const color = colors?.get(calendarIds[i]);
      return color ? events.map((e) => ({ ...e, color })) : events;
    })
    .sort((a, b) => (a.start ?? 0) - (b.start ?? 0));
};

// --- Load calendar list helpers ---

const loadCalendarList = async (
  _config: Record<string, unknown>,
  http: PluginHttp,
  params?: Record<string, string>,
): Promise<{ label: string; value: string }[]> => {
  const res = await http.get<{
    items?: { id: string; summary: string; primary?: boolean }[];
  }>(`${GOOGLE_CALENDAR_API}/users/me/calendarList`, params ? { params } : undefined);
  return (res.items || []).map((cal) => ({
    label: cal.summary + (cal.primary ? ' (Primary)' : ''),
    value: cal.id,
  }));
};

const loadAllCalendars = (
  config: Record<string, unknown>,
  http: PluginHttp,
): Promise<{ label: string; value: string }[]> => loadCalendarList(config, http);

const loadWritableCalendars = (
  config: Record<string, unknown>,
  http: PluginHttp,
): Promise<{ label: string; value: string }[]> =>
  loadCalendarList(config, http, { minAccessRole: 'writer' });

// --- Plugin registration ---

PluginAPI.registerIssueProvider({
  configFields: [
    {
      key: 'oauth',
      type: 'oauthButton' as const,
      label: 'Connect Google Account',
      oauthConfig: {
        authUrl: GOOGLE_AUTH_URL,
        tokenUrl: GOOGLE_TOKEN_URL,
        clientId: CLIENT_ID,
        clientSecret: CLIENT_SECRET,
        mobileClientId: MOBILE_CLIENT_ID,
        iosClientId: IOS_CLIENT_ID,
        // Intentionally no webClientId: durable Google Calendar web OAuth
        // requires a confidential client secret, which browser JS cannot keep.
        scopes: [CALENDAR_EVENTS_SCOPE, CALENDAR_LIST_READONLY_SCOPE],
        extraAuthParams: { access_type: 'offline', prompt: 'consent' },
      },
    },
    {
      key: 'readCalendarIds',
      type: 'multiSelect' as const,
      label: 'Calendars to display',
      description: 'Select which calendars to show in planner and schedule views.',
      required: true,
      options: [{ label: 'Primary', value: 'primary' }],
      loadOptions: loadAllCalendars,
    },
    {
      key: 'writeCalendarId',
      type: 'select' as const,
      label: 'Default calendar for new events',
      description: 'Used when creating or rescheduling events directly from the planner.',
      required: true,
      options: [{ label: 'Primary', value: 'primary' }],
      loadOptions: loadWritableCalendars,
    },
    {
      key: 'syncRangeWeeks',
      type: 'input' as const,
      label: 'Sync range (weeks)',
      description: 'How many weeks ahead to sync events. Defaults to 2.',
      required: false,
    },
    {
      key: 'showDeclinedEvents',
      type: 'checkbox' as const,
      label: 'Show declined events',
      description: 'Display events you have declined in your calendar views.',
      advanced: true,
    },
    {
      key: 'isAutoTimeBlock',
      type: 'checkbox' as const,
      label: 'Add scheduled tasks to Google Calendar',
      description:
        'When a task gets a specific time (a meeting, for example), create a matching event. Rescheduling the task moves the event, completing it marks the event [DONE], and unscheduling or deleting the task deletes the event.',
    },
    {
      key: 'timeBlockCalendarId',
      type: 'select' as const,
      label: 'Calendar for scheduled tasks',
      description: 'Which calendar to create the events in.',
      required: false,
      showIf: 'isAutoTimeBlock',
      options: [{ label: 'Primary', value: 'primary' }],
      loadOptions: loadWritableCalendars,
    },
    {
      key: 'isAutoTimeBlockAllDay',
      type: 'checkbox' as const,
      label: 'Also add tasks planned for a day',
      description:
        'Tasks planned for a day without a time get an all-day event in the same calendar. These events do not mark you as busy.',
      showIf: 'isAutoTimeBlock',
    },
    {
      key: 'isLogWorkSessions',
      type: 'checkbox' as const,
      label: 'Add tracked time to calendar',
      description:
        'When you stop tracking time on a task or switch tasks, add an event with the actual start and end time. Sessions under a minute are skipped. Only the device that tracked the time adds the event.',
    },
    {
      key: 'workSessionCalendarId',
      type: 'select' as const,
      label: 'Tracked time calendar',
      description:
        'Which calendar to add tracked time to. Tip: create a separate calendar in Google Calendar for this, so you can hide it there.',
      required: true,
      showIf: 'isLogWorkSessions',
      options: [{ label: 'Primary', value: 'primary' }],
      loadOptions: loadWritableCalendars,
    },
  ],

  async getHeaders(config: Record<string, unknown>): Promise<Record<string, string>> {
    const cfg = migrateConfig(config);
    const token = cfg[SP_OAUTH_TOKEN_KEY_CFG_KEY]
      ? await PluginAPI.getOAuthToken(cfg[SP_OAUTH_TOKEN_KEY_CFG_KEY])
      : await PluginAPI.getOAuthToken();
    if (!token) {
      throw new Error('Not authenticated. Please connect your Google account first.');
    }
    return { Authorization: `Bearer ${token}` };
  },

  async searchIssues(
    searchTerm: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginSearchResult[]> {
    return fetchEvents(http, migrateConfig(config), { query: searchTerm });
  },

  async getById(
    issueId: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginIssue> {
    const cfg = migrateConfig(config);
    const { calendarId, eventId } = parseCompoundId(issueId, getWriteCalendarId(cfg));
    const event = await http.get<GoogleCalendarEvent>(eventUrl(calendarId, eventId));

    return {
      id: issueId,
      title: event.summary || '(No title)',
      body: event.description || '',
      state: event.status || 'confirmed',
      lastUpdated: event.updated ? new Date(event.updated).getTime() : undefined,
      summary: event.summary || '(No title)',
      start: event.start,
      end: event.end,
      startFormatted: formatEventTime(event.start),
      endFormatted: formatEventTime(event.end),
      status: event.status,
      description: event.description,
    };
  },

  getIssueLink(issueId: string, config: Record<string, unknown>): string {
    const cfg = migrateConfig(config);
    const { calendarId, eventId } = parseCompoundId(issueId, getWriteCalendarId(cfg));
    const raw = `${eventId} ${calendarId}`;
    const eid = btoa(String.fromCharCode(...new TextEncoder().encode(raw)))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
    return `https://calendar.google.com/calendar/event?eid=${eid}`;
  },

  async testConnection(
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<boolean> {
    const cfg = migrateConfig(config);
    const calendarId = getWriteCalendarId(cfg);
    try {
      await http.get(eventUrl(calendarId), { params: { maxResults: '1' } });
      return true;
    } catch {
      return false;
    }
  },

  async getNewIssuesForBacklog(
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginSearchResult[]> {
    return fetchEvents(http, migrateConfig(config), { withColors: true });
  },

  issueDisplay: [
    { field: 'summary', label: 'Title', type: 'text' },
    { field: 'startFormatted', label: 'Start', type: 'text' },
    { field: 'endFormatted', label: 'End', type: 'text' },
    { field: 'status', label: 'Status', type: 'text' },
    { field: 'description', label: 'Description', type: 'markdown' },
  ],

  fieldMappings: [
    {
      taskField: 'title',
      issueField: 'summary',
      defaultDirection: 'both',
      toIssueValue: (
        taskValue: unknown,
        _ctx: { issueId: string; issueNumber?: number },
      ): string => {
        // Done marker logic handled separately via isDone push
        return (taskValue as string) ?? '';
      },
      toTaskValue: (
        issueValue: unknown,
        _ctx: { issueId: string; issueNumber?: number },
      ): string => {
        const val = issueValue as string;
        // Strip done marker if present (from config or default [DONE])
        if (val && val.startsWith('[DONE] ')) {
          return val.slice(7);
        }
        return val || '(No title)';
      },
    },
    {
      taskField: 'notes',
      issueField: 'description',
      defaultDirection: 'both',
      toIssueValue: (taskValue: unknown): string => (taskValue as string) || '',
      toTaskValue: (issueValue: unknown): string => (issueValue as string) || '',
    },
    {
      taskField: 'dueWithTime',
      issueField: 'start_dateTime',
      defaultDirection: 'both',
      mutuallyExclusive: ['dueDay'],
      toIssueValue: (taskValue: unknown): string | null => {
        if (!taskValue) return null;
        return toUTCISO(taskValue as number);
      },
      toTaskValue: (issueValue: unknown): number | undefined => {
        if (!issueValue) return undefined;
        return new Date(issueValue as string).getTime();
      },
    },
    {
      taskField: 'timeEstimate',
      issueField: 'duration_ms',
      defaultDirection: 'both',
      toIssueValue: (taskValue: unknown): number => (taskValue as number) || 0,
      toTaskValue: (issueValue: unknown): number => (issueValue as number) || 0,
    },
    {
      taskField: 'dueDay',
      issueField: 'start_date',
      defaultDirection: 'both',
      mutuallyExclusive: ['dueWithTime'],
      toIssueValue: (taskValue: unknown): string | null => (taskValue as string) || null,
      toTaskValue: (issueValue: unknown): string | undefined =>
        (issueValue as string) || undefined,
    },
  ] satisfies PluginFieldMapping[],

  async updateIssue(
    id: string,
    changes: Record<string, unknown>,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<void> {
    const cfg = migrateConfig(config);
    const { calendarId, eventId } = parseCompoundId(id, getWriteCalendarId(cfg));
    const patch: Record<string, unknown> = {};

    if (changes.summary !== undefined) {
      patch.summary = changes.summary;
    }
    if (changes.description !== undefined) {
      patch.description = changes.description;
    }

    // Handle timed event updates
    // Null out `date` so Google Calendar PATCH doesn't merge both fields
    if (changes.start_dateTime !== undefined) {
      if (changes.start_dateTime === null) {
        // Task was unscheduled - convert timed event to all-day event for today
        const today = new Date();
        const todayStr = formatYMD(today);
        const tmrw = new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1);
        const tmrwStr = formatYMD(tmrw);
        patch.start = { date: todayStr, dateTime: null };
        patch.end = { date: tmrwStr, dateTime: null };
      } else {
        patch.start = { dateTime: changes.start_dateTime, date: null };
        let durationMs = (changes.duration_ms as number) || 30 * 60 * 1000;
        // A start-only move has no estimate in the patch. Preserve the remote
        // duration, including edits made since the task was last refreshed.
        if (changes.duration_ms === undefined && !changes.start_date) {
          const current = await http.get<GoogleCalendarEvent>(
            eventUrl(calendarId, eventId),
          );
          if (current.start?.dateTime && current.end?.dateTime) {
            durationMs =
              Date.parse(current.end.dateTime) - Date.parse(current.start.dateTime);
          } else if (!current.start?.date) {
            throw new Error('Cannot determine calendar event duration');
          }
        }
        const endMs = new Date(changes.start_dateTime as string).getTime() + durationMs;
        patch.end = { dateTime: toUTCISO(endMs), date: null };
      }
    } else if (changes.duration_ms !== undefined) {
      // Duration changed but start didn't - fetch current start
      const current = await http.get<GoogleCalendarEvent>(eventUrl(calendarId, eventId));
      if (current.start?.dateTime) {
        const endMs =
          new Date(current.start.dateTime).getTime() + (changes.duration_ms as number);
        patch.end = { dateTime: toUTCISO(endMs), date: null };
      }
    }

    // Handle all-day event updates
    // Null out `dateTime` so Google Calendar PATCH doesn't merge both fields
    if (changes.start_date !== undefined) {
      if (changes.start_date === null) {
        // dueDay cleared - convert to timed event (keep current time or use now)
        // Since we don't know what time to use, just skip the patch
        // The user likely set dueWithTime instead (mutually exclusive)
      } else {
        patch.start = { date: changes.start_date, dateTime: null };
        const startDate = new Date(changes.start_date + 'T00:00:00');
        const endDate = new Date(
          startDate.getFullYear(),
          startDate.getMonth(),
          startDate.getDate() + 1,
        );
        patch.end = { date: formatYMD(endDate), dateTime: null };
      }
    }

    if (Object.keys(patch).length > 0) {
      await http.patch(eventUrl(calendarId, eventId), patch);
    }
  },

  extractSyncValues(issue: PluginIssue): Record<string, unknown> {
    const raw = issue as Record<string, unknown>;
    const startObj = raw.start as Record<string, unknown> | undefined;
    const endObj = raw.end as Record<string, unknown> | undefined;
    const startDateTime = startObj?.dateTime as string | undefined;
    const endDateTime = endObj?.dateTime as string | undefined;
    const startDate = startObj?.date as string | undefined;

    // Normalize to UTC ISO to avoid timezone format mismatches
    // (Google may return "+01:00" but we send ".000Z")
    const normalizedStart = startDateTime
      ? new Date(startDateTime).toISOString()
      : undefined;
    const normalizedEnd = endDateTime ? new Date(endDateTime).toISOString() : undefined;

    return {
      summary: issue.title || '',
      description: issue.body || '',
      start_dateTime: normalizedStart,
      start_date: startDate || undefined,
      duration_ms:
        normalizedStart && normalizedEnd
          ? new Date(normalizedEnd).getTime() - new Date(normalizedStart).getTime()
          : 0,
    };
  },

  async createIssue(title: string, config: Record<string, unknown>, http: PluginHttp) {
    const cfg = migrateConfig(config);
    const calendarId = getWriteCalendarId(cfg);

    // Create as all-day event for today; _pushInitialValues will
    // convert to a timed event if the task has dueWithTime set.
    // Use local date (not UTC) to avoid date shift near midnight.
    const now = new Date();
    const today = formatYMD(now);
    const tmrw = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    const tomorrow = formatYMD(tmrw);

    const event = await http.post<GoogleCalendarEvent>(eventUrl(calendarId), {
      summary: title,
      start: { date: today },
      end: { date: tomorrow },
    });

    return {
      issueId: toCompoundId(calendarId, event.id),
      issueData: {
        id: toCompoundId(calendarId, event.id),
        title: event.summary || title,
        body: event.description || '',
        state: event.status || 'confirmed',
        summary: event.summary,
        start: event.start,
        end: event.end,
        startFormatted: formatEventTime(event.start),
        endFormatted: formatEventTime(event.end),
        status: event.status,
        description: event.description,
      },
    };
  },

  deletedStates: ['cancelled'],

  timeBlock: {
    async upsertEvent(
      taskId: string,
      eventData: {
        title: string;
        dueWithTime: number;
        durationMs: number;
        isDone: boolean;
      },
      config: Record<string, unknown>,
      http: PluginHttp,
    ): Promise<void> {
      const cfg = migrateConfig(config);
      const start = { dateTime: toUTCISO(eventData.dueWithTime) };
      const end = { dateTime: toUTCISO(eventData.dueWithTime + eventData.durationMs) };
      // With all-day blocks on, this event may have been one before (or been
      // deleted and planned again), so undo what upsertAllDayEvent set. Without
      // them, leave a status or free/busy choice made in Google Calendar alone.
      const resetAllDay = cfg.isAutoTimeBlockAllDay
        ? { transparency: 'opaque', status: 'confirmed' }
        : {};
      await writeTimeBlockEvent(http, cfg, taskId, {
        summary: getTimeBlockSummary(eventData),
        start,
        end,
        patchBody: {
          ...resetAllDay,
          // PATCH merges, and Google rejects a start with both date and dateTime.
          start: { ...start, date: null },
          end: { ...end, date: null },
        },
      });
    },

    async upsertAllDayEvent(
      taskId: string,
      eventData: {
        title: string;
        dueDay: string;
        isDone: boolean;
      },
      config: Record<string, unknown>,
      http: PluginHttp,
    ): Promise<void> {
      const startDate = new Date(eventData.dueDay + 'T00:00:00');
      const start = { date: eventData.dueDay };
      // Google's end date is exclusive.
      const end = {
        date: formatYMD(
          new Date(
            startDate.getFullYear(),
            startDate.getMonth(),
            startDate.getDate() + 1,
          ),
        ),
      };
      // Free, so one planned task doesn't mark the whole day as busy.
      const transparency = 'transparent';
      await writeTimeBlockEvent(http, migrateConfig(config), taskId, {
        summary: getTimeBlockSummary(eventData),
        start,
        end,
        insertBody: { transparency },
        patchBody: {
          transparency,
          // Google keeps a deleted event under its id, so planning the task again
          // has to restore it.
          status: 'confirmed',
          start: { ...start, dateTime: null },
          end: { ...end, dateTime: null },
        },
      });
    },

    async deleteEvent(
      taskId: string,
      config: Record<string, unknown>,
      http: PluginHttp,
    ): Promise<void> {
      const cfg = migrateConfig(config);
      const calendarId = getTimeBlockCalendarId(cfg);
      const gcalEventId = taskIdToGcalEventId(taskId);
      await withRateLimitRetry(async () => {
        try {
          await http.delete(eventUrl(calendarId, gcalEventId));
        } catch (err: unknown) {
          // 410: the event was already deleted.
          if (!isHttpStatus(err, 404) && !isHttpStatus(err, 410)) throw err;
        }
      });
    },

    async logWorkSession(
      session: PluginWorkSession,
      config: Record<string, unknown>,
      http: PluginHttp,
    ): Promise<void> {
      const calendarId = (config as GoogleCalendarConfig).workSessionCalendarId;
      // No fallback to the default calendar: every session becomes an event, which
      // would clutter the user's main calendar without them having chosen it.
      if (!calendarId) {
        throw new Error(
          'No calendar configured for tracked time. Please select a calendar in the Google Calendar settings.',
        );
      }
      const id = workSessionToGcalEventId(session.taskId, session.start);
      const event = {
        summary: session.title,
        start: { dateTime: toUTCISO(session.start) },
        end: { dateTime: toUTCISO(session.end) },
      };
      try {
        await withRateLimitRetry(() =>
          http.post(eventUrl(calendarId), {
            ...event,
            id,
            extendedProperties: { private: { spTaskId: session.taskId } },
          }),
        );
      } catch (err: unknown) {
        if (!isHttpStatus(err, 409)) throw err;
        // An earlier attempt already added this session. Patch instead of ignoring
        // it: the host may have replaced a partial copy with the full session.
        await withRateLimitRetry(() => http.patch(eventUrl(calendarId, id), event));
      }
    },
  },

  async deleteIssue(
    id: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<void> {
    const cfg = migrateConfig(config);
    const { calendarId, eventId } = parseCompoundId(id, getWriteCalendarId(cfg));
    await http.delete(eventUrl(calendarId, eventId));
  },
});
