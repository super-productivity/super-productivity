import type {
  IssueProviderPluginDefinition,
  PluginFieldMapping,
  PluginHttp,
  PluginIssue,
  PluginSearchResult,
} from '@super-productivity/plugin-api';
import ICAL from 'ical.js';
import {
  asConfig,
  basicAuth,
  pickSyncValues,
  registerIssueProvider,
  t,
  textMapping,
} from '../../issue-provider-kit';

declare const PluginAPI: {
  showSnack(cfg: { msg: string; type?: 'SUCCESS' | 'ERROR' | 'WARNING' | 'INFO' }): void;
  formatDate(date: number, format: 'short' | 'datetime'): string;
};

// --- Config ---

export interface CaldavConfig {
  resourceName?: string;
  caldavUrl?: string;
  username?: string;
  password?: string;
  categoryFilter?: string;
  isAddSubTasks?: boolean;
  pollIntervalMinutes?: number | string;
  isDeleteOnServer?: boolean;
}

export const DEFAULT_POLL_INTERVAL_MS = 10 * 60 * 1000;
export const POLL_INTERVAL_MINUTES_MIN = 1;
// One day; well below setInterval's ~24.8-day overflow limit.
export const POLL_INTERVAL_MINUTES_MAX = 24 * 60;

// Synced configs bypass the form's validation, so clamp here too.
export const getPollIntervalMs = (cfg: CaldavConfig): number => {
  const minutes = Number(cfg.pollIntervalMinutes);
  if (!minutes || !Number.isFinite(minutes)) {
    return DEFAULT_POLL_INTERVAL_MS;
  }
  const clamped = Math.min(
    Math.max(minutes, POLL_INTERVAL_MINUTES_MIN),
    POLL_INTERVAL_MINUTES_MAX,
  );
  return clamped * 60 * 1000;
};

// --- UIDs of VTODOs created for a task ---

// Distinct from the CalDAV Events plugin's time blocks (`sp-<taskId>@…`):
// both can write to one Nextcloud calendar, where the same UID or resource
// name would let a time block overwrite or delete the task's VTODO.
const UID_PREFIX = 'sp-todo-';
const UID_SUFFIX = '@super-productivity';

export const taskIdToCaldavUid = (taskId: string): string =>
  `${UID_PREFIX}${taskId}${UID_SUFFIX}`;

export const caldavUidToTaskId = (uid: string): string | null =>
  uid.length > UID_PREFIX.length + UID_SUFFIX.length &&
  uid.startsWith(UID_PREFIX) &&
  uid.endsWith(UID_SUFFIX)
    ? uid.slice(UID_PREFIX.length, -UID_SUFFIX.length)
    : null;

// --- ETag marker ---

/**
 * The refresh marker (`lastUpdated`, compared for any difference). Same hash as
 * the former built-in provider, so linked tasks keep their stored marker.
 */
export const hashEtag = (etag: string): number => {
  let hash = 0;
  for (let i = 0; i < etag.length; i++) {
    hash = (hash << 5) - hash + etag.charCodeAt(i);
    // Convert to 32bit integer
    hash |= 0;
  }
  return hash;
};

// --- XML ---

const DAV_NS = 'DAV:';
const CALDAV_NS = 'urn:ietf:params:xml:ns:caldav';

/**
 * DOMParser does not resolve external entities, so this is safe against XXE.
 * The error omits the response body: it is untrusted server content and the
 * log is exportable.
 */
const parseXmlDoc = (xml: string): Document => {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.querySelector('parsererror')) {
    throw new Error('[CalDAV] Failed to parse XML response');
  }
  return doc;
};

const getChildByLocalName = (parent: Element, localName: string): Element | null => {
  const all = parent.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    if (all[i].localName === localName) {
      return all[i];
    }
  }
  return null;
};

const getXmlText = (parent: Element, localName: string): string =>
  getChildByLocalName(parent, localName)?.textContent ?? '';

const escapeXml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const XML_HEADERS = { 'Content-Type': 'application/xml; charset=utf-8' };

const ensureTrailingSlash = (url: string): string =>
  url.endsWith('/') ? url : url + '/';

const normalizePath = (url: string): string => url.replace(/\/+$/, '');

// A collection URL ends in a slash. Some servers refuse the URL without one
// (Synology answers 405 for `/caldav.php`); the former client added it too.
const getBaseUrl = (cfg: CaldavConfig): string => {
  const url = (cfg.caldavUrl || '').trim();
  return ensureTrailingSlash(/^https?:\/\//i.test(url) ? url : `https://${url}`);
};

/**
 * Apple delegates calendar homes from caldav.icloud.com to a numbered partition
 * host, the only cross-origin handoff that can be verified.
 */
const isTrustedICloudPartition = (server: URL, resolved: URL): boolean =>
  server.origin.toLowerCase() === 'https://caldav.icloud.com' &&
  resolved.protocol === 'https:' &&
  resolved.port === '' &&
  /^p\d+-caldav\.icloud\.com$/i.test(resolved.hostname);

/**
 * Resolves a server-supplied href onto the server's own origin: credentials go
 * with every request, so an href must not send them elsewhere. Another origin
 * keeps only its path, as the former built-in provider did, which also serves
 * reverse proxies that write absolute `http://` or other-port hrefs. The path
 * is set on a URL of the server, never parsed against it: a path starting with
 * `//` would otherwise name a host.
 */
export const resolveHref = (baseUrl: string, href: string): string => {
  const server = new URL(baseUrl);
  const resolved = new URL(href, server);
  if (resolved.origin === server.origin || isTrustedICloudPartition(server, resolved)) {
    return resolved.toString();
  }
  const onServer = new URL(server.origin);
  onServer.pathname = resolved.pathname;
  onServer.search = resolved.search;
  if (onServer.origin !== server.origin) {
    throw new Error('[CalDAV] Refusing cross-origin href');
  }
  return onServer.toString();
};

const propfind = (
  http: PluginHttp,
  url: string,
  props: string,
  depth: '0' | '1',
): Promise<string> =>
  http.request<string>(
    'PROPFIND',
    url,
    `<?xml version="1.0" encoding="UTF-8"?>
<d:propfind xmlns:d="DAV:" xmlns:c="${CALDAV_NS}"><d:prop>${props}</d:prop></d:propfind>`,
    { headers: { ...XML_HEADERS, Depth: depth }, responseType: 'text' },
  );

const getHrefsInProp = (doc: Document, ns: string, localName: string): string[] =>
  Array.from(doc.getElementsByTagNameNS(ns, localName)).flatMap((el) =>
    Array.from(el.getElementsByTagNameNS(DAV_NS, 'href'))
      .map((href) => href.textContent?.trim() ?? '')
      .filter(Boolean),
  );

// --- Calendar lookup ---

export interface CalendarRef {
  url: string;
  readOnly: boolean;
  /** The lookup's cache entry, dropped once the calendar turns out gone. */
  cacheKey?: string;
}

interface CalendarListEntry extends CalendarRef {
  displayName: string;
  /** Component types the calendar accepts (e.g. VTODO); undefined when not reported. */
  components?: string[];
}

/** Calendars of a calendar home (`Depth: 1`), without the home itself. */
const listCalendars = async (
  http: PluginHttp,
  homeUrl: string,
): Promise<CalendarListEntry[]> => {
  const doc = parseXmlDoc(
    await propfind(
      http,
      homeUrl,
      '<d:displayname/><d:resourcetype/><d:current-user-privilege-set/>' +
        '<c:supported-calendar-component-set/>',
      '1',
    ),
  );
  const responses = doc.getElementsByTagNameNS(DAV_NS, 'response');
  const calendars: CalendarListEntry[] = [];
  for (let i = 0; i < responses.length; i++) {
    const resp = responses[i];
    const href = getXmlText(resp, 'href').trim();
    const resourceType = getChildByLocalName(resp, 'resourcetype');
    if (!href || !resourceType || !getChildByLocalName(resourceType, 'calendar')) {
      continue;
    }
    const url = resolveHref(homeUrl, href);
    if (
      normalizePath(new URL(url).pathname) === normalizePath(new URL(homeUrl).pathname)
    ) {
      continue;
    }
    // Without a privilege set the server didn't say, so writes are attempted.
    // A server without ACL support (RFC 3744) echoes the property empty inside
    // a 404 propstat: unknown, not read-only.
    const privileges = getChildByLocalName(resp, 'current-user-privilege-set');
    const privilegesStatus = getXmlText(
      (privileges?.parentNode?.parentNode as Element | null) ?? resp,
      'status',
    );
    const readOnly =
      /\s2\d\d(\s|$)/.test(privilegesStatus) &&
      !!privileges &&
      !Array.from(privileges.getElementsByTagName('*')).some((el) =>
        ['write', 'write-content', 'all'].includes(el.localName),
      );
    const componentSet = getChildByLocalName(resp, 'supported-calendar-component-set');
    const components = componentSet
      ? Array.from(componentSet.getElementsByTagName('*'))
          .filter((el) => el.localName === 'comp')
          .map((el) => (el.getAttribute('name') ?? '').toUpperCase())
      : [];
    calendars.push({
      url: ensureTrailingSlash(url),
      readOnly,
      displayName: getXmlText(resp, 'displayname'),
      ...(components.length ? { components } : {}),
    });
  }
  return calendars;
};

/**
 * The calendar homes (a server may name several): RFC 4791 bootstrap from the
 * entered URL (its own calendar-home-set, else the current-user-principal's);
 * the entered URL itself when the server names neither.
 */
const resolveCalendarHomes = async (
  http: PluginHttp,
  baseUrl: string,
): Promise<string[]> => {
  const props = '<d:current-user-principal/><c:calendar-home-set/>';
  const toHomes = (url: string, hrefs: string[]): string[] => [
    ...new Set(hrefs.map((href) => ensureTrailingSlash(resolveHref(url, href)))),
  ];
  const doc = parseXmlDoc(await propfind(http, baseUrl, props, '0'));
  const directHomes = getHrefsInProp(doc, CALDAV_NS, 'calendar-home-set');
  if (directHomes.length) {
    return toHomes(baseUrl, directHomes);
  }
  const [principal] = getHrefsInProp(doc, DAV_NS, 'current-user-principal');
  if (principal) {
    const principalUrl = resolveHref(baseUrl, principal);
    const principalDoc = parseXmlDoc(await propfind(http, principalUrl, props, '0'));
    const homes = getHrefsInProp(principalDoc, CALDAV_NS, 'calendar-home-set');
    if (homes.length) {
      return toHomes(principalUrl, homes);
    }
  }
  return [ensureTrailingSlash(baseUrl)];
};

/** The last path segment, as sent and decoded (older settings hold either). */
const lastPathSegments = (url: string): string[] => {
  const path = normalizePath(new URL(url).pathname);
  const segment = path.substring(path.lastIndexOf('/') + 1);
  try {
    return [segment, decodeURIComponent(segment)];
  } catch {
    return [segment];
  }
};

/** The calendar named by `resourceName`: by display name, else by its URI. */
export const findCalendar = (
  calendars: CalendarListEntry[],
  resourceName: string,
): CalendarListEntry | undefined =>
  calendars.find((c) => c.displayName === resourceName) ??
  calendars.find((c) => lastPathSegments(c.url).includes(resourceName));

/**
 * Options for the calendar field: every calendar of the account that can hold
 * todos. `findCalendar` resolves a display name to the first calendar with
 * it, so a name that several calendars share is offered by its URI instead.
 */
export const loadCalendarOptions = async (
  config: Record<string, unknown>,
  http: PluginHttp,
): Promise<{ label: string; value: string }[]> => {
  const cfg = asConfig<CaldavConfig>(config);
  if (!cfg.caldavUrl || !cfg.username || !cfg.password) {
    throw new Error(t('ERR.NOT_CONFIGURED'));
  }
  const homes = await resolveCalendarHomes(http, getBaseUrl(cfg));
  const byUrl = new Map<string, CalendarListEntry>();
  let lastError: unknown;
  let isAnyHomeListed = false;
  for (const home of homes) {
    try {
      for (const calendar of await listCalendars(http, home)) {
        byUrl.set(calendar.url, calendar);
      }
      isAnyHomeListed = true;
    } catch (e) {
      lastError = e;
    }
  }
  if (!isAnyHomeListed && lastError) {
    throw lastError;
  }
  // Count names over every calendar, as `findCalendar` sees event-only ones too.
  const nameCounts = new Map<string, number>();
  for (const { displayName } of byUrl.values()) {
    nameCounts.set(displayName, (nameCounts.get(displayName) ?? 0) + 1);
  }
  const calendars = [...byUrl.values()].filter(
    (c) => !c.components || c.components.includes('VTODO'),
  );
  return calendars.map((c) => {
    const segments = lastPathSegments(c.url);
    const uri = segments[segments.length - 1];
    if (!c.displayName) {
      return { label: uri, value: uri };
    }
    return nameCounts.get(c.displayName)! > 1
      ? { label: `${c.displayName} (${uri})`, value: uri }
      : { label: c.displayName, value: c.displayName };
  });
};

// Successful lookups only; keyed by everything that changes the answer.
const calendarCache = new Map<string, Promise<CalendarRef>>();

const isValidConfig = (cfg: CaldavConfig): boolean =>
  !!cfg.caldavUrl && !!cfg.resourceName && !!cfg.username && !!cfg.password;

const getCalendarCacheKey = (cfg: CaldavConfig): string =>
  JSON.stringify([cfg.caldavUrl, cfg.username, cfg.password, cfg.resourceName]);

/** The first home holding the calendar; a home that fails doesn't stop the others. */
const findCalendarInHomes = async (
  http: PluginHttp,
  homes: string[],
  resourceName: string,
): Promise<CalendarListEntry | undefined> => {
  let lastError: unknown;
  for (const home of homes) {
    try {
      const calendar = findCalendar(await listCalendars(http, home), resourceName);
      if (calendar) {
        return calendar;
      }
    } catch (e) {
      lastError = e;
    }
  }
  if (lastError) {
    throw lastError;
  }
  return undefined;
};

const getCalendar = (http: PluginHttp, cfg: CaldavConfig): Promise<CalendarRef> => {
  if (!isValidConfig(cfg)) {
    return Promise.reject(new Error(t('ERR.NOT_CONFIGURED')));
  }
  const key = getCalendarCacheKey(cfg);
  const cached = calendarCache.get(key);
  if (cached) {
    return cached;
  }
  const lookup = (async (): Promise<CalendarRef> => {
    const homes = await resolveCalendarHomes(http, getBaseUrl(cfg));
    const calendar = await findCalendarInHomes(http, homes, cfg.resourceName!);
    if (!calendar) {
      const msg = t('ERR.CALENDAR_NOT_FOUND', { calendarName: cfg.resourceName! });
      showError(msg);
      throw new Error(msg);
    }
    return { url: calendar.url, readOnly: calendar.readOnly, cacheKey: key };
  })();
  calendarCache.set(key, lookup);
  lookup.catch(() => calendarCache.delete(key));
  return lookup;
};

const showError = (msg: string): void => {
  try {
    PluginAPI.showSnack({ msg, type: 'ERROR' });
  } catch {
    // no snack outside the app (tests)
  }
};

const getWritableCalendar = async (
  http: PluginHttp,
  cfg: CaldavConfig,
): Promise<CalendarRef> => {
  const calendar = await getCalendar(http, cfg);
  if (calendar.readOnly) {
    const msg = t('ERR.CALENDAR_READ_ONLY', { calendarName: cfg.resourceName ?? '' });
    showError(msg);
    throw new Error(msg);
  }
  return calendar;
};

// --- VTODO queries ---

interface TodoResource {
  url: string;
  etag: string;
  data: string;
}

// The host's maximum: a refresh REPORTs every VTODO of the calendar.
const REPORT_TIMEOUT_MS = 120_000;

const calendarQuery = async (
  http: PluginHttp,
  calendar: CalendarRef,
  todoFilter: string,
): Promise<TodoResource[]> => {
  let xml: string;
  try {
    xml = await http.request<string>(
      'REPORT',
      calendar.url,
      `<?xml version="1.0" encoding="UTF-8"?>
<c:calendar-query xmlns:d="DAV:" xmlns:c="${CALDAV_NS}">
  <d:prop><d:getetag/><c:calendar-data/></d:prop>
  <c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VTODO">${todoFilter}</c:comp-filter></c:comp-filter></c:filter>
</c:calendar-query>`,
      {
        headers: { ...XML_HEADERS, Depth: '1' },
        responseType: 'text',
        timeout: REPORT_TIMEOUT_MS,
      },
    );
  } catch (e) {
    const status = (e as { status?: unknown } | null)?.status;
    if (status === 404 || status === 410) {
      // The calendar moved or is gone (a missing VTODO is an empty answer):
      // look it up again next time, and keep the status from reaching the
      // host's "issue not found".
      if (calendar.cacheKey) {
        calendarCache.delete(calendar.cacheKey);
      }
      throw new Error('[CalDAV] Calendar not found on the server');
    }
    throw e;
  }
  const responses = parseXmlDoc(xml).getElementsByTagNameNS(DAV_NS, 'response');
  const resources: TodoResource[] = [];
  for (let i = 0; i < responses.length; i++) {
    const href = getXmlText(responses[i], 'href').trim();
    const data = getXmlText(responses[i], 'calendar-data');
    if (!href || !data) {
      continue;
    }
    let url: string;
    try {
      url = resolveHref(calendar.url, href);
    } catch {
      // unusable href: leave this item out, keep the others
      continue;
    }
    resources.push({ url, etag: getXmlText(responses[i], 'getetag'), data });
  }
  return resources;
};

const getAllTodos = (
  http: PluginHttp,
  calendar: CalendarRef,
  isOpenOnly: boolean,
): Promise<TodoResource[]> =>
  calendarQuery(
    http,
    calendar,
    isOpenOnly
      ? '<c:prop-filter name="COMPLETED"><c:is-not-defined/></c:prop-filter>'
      : '',
  );

type ICalComponent = InstanceType<typeof ICAL.Component>;

const parseComponent = (data: string): ICalComponent =>
  new ICAL.Component(ICAL.parse(data) as unknown[]);

const getVtodo = (comp: ICalComponent): ICalComponent | null =>
  comp.getFirstSubcomponent('vtodo');

/**
 * The resources holding a VTODO with exactly this UID. The server's text-match
 * is a substring match (RFC 4791 §9.7.5) and some servers ignore it (Vikunja,
 * #11182), so its answer is only a pre-filter.
 */
const findTodoByUid = async (
  http: PluginHttp,
  calendar: CalendarRef,
  uid: string,
): Promise<TodoResource[]> => {
  const candidates = await calendarQuery(
    http,
    calendar,
    `<c:prop-filter name="UID"><c:text-match collation="i;octet">${escapeXml(uid)}</c:text-match></c:prop-filter>`,
  );
  return candidates.filter((r) => {
    try {
      return getVtodo(parseComponent(r.data))?.getFirstPropertyValue('uid') === uid;
    } catch {
      return false;
    }
  });
};

// --- Mapping ---

export enum CaldavStatus {
  NEEDS_ACTION = 'NEEDS-ACTION',
  COMPLETED = 'COMPLETED',
  IN_PROCESS = 'IN-PROCESS',
  CANCELLED = 'CANCELLED',
}

export interface CaldavTodo extends PluginSearchResult {
  id: string;
  title: string;
  summary: string;
  completed: boolean;
  note?: string;
  /** DTSTART: 'YYYY-MM-DD' when all-day, else epoch ms */
  dtstart?: string | number;
  /** DUE: 'YYYY-MM-DD' when all-day, else epoch ms */
  due?: string | number;
  status?: string;
  priority?: number;
  percent_complete?: number;
  location?: string;
  labels: string[];
  etag_hash: number;
  lastUpdated: number;
  isRecurring?: boolean;
  startLabel?: string;
  dueLabel?: string;
  statusLabel?: string;
  priorityLabel?: string;
  percentLabel?: string;
}

// RFC 5545 lists COMPLETED, STATUS and PERCENT-COMPLETE as independent
// optional properties; a server may send any one of them alone to mark a todo
// done. Reading and pushing must agree on this, or reopening a STATUS-only
// completed todo never reaches the server.
const isTodoCompleted = (todo: ICalComponent): boolean =>
  !!todo.getFirstPropertyValue('completed') ||
  todo.getFirstPropertyValue('status') === CaldavStatus.COMPLETED ||
  Number(todo.getFirstPropertyValue('percent-complete')) === 100;

// A recurring VTODO's master stands for every occurrence: completing it or
// deleting its resource ends the whole series on the server (#12104).
const isRecurringResource = (comp: ICalComponent): boolean =>
  comp
    .getAllSubcomponents('vtodo')
    .some(
      (todo) =>
        todo.hasProperty('rrule') ||
        todo.hasProperty('rdate') ||
        todo.hasProperty('recurrence-id'),
    );

/** RELATED-TO with RELTYPE absent or PARENT (RFC 5545 §3.8.4.5); never CHILD/SIBLING. */
const getParentUid = (todo: ICalComponent): string | undefined => {
  for (const prop of todo.getAllProperties('related-to')) {
    const reltype = (prop.getParameter('reltype') as string | null) ?? 'PARENT';
    if (String(reltype).toUpperCase() === 'PARENT') {
      return (prop.getFirstValue() as string) || undefined;
    }
  }
  return undefined;
};

const pad = (n: number): string => String(n).padStart(2, '0');

interface IcalTimeLike {
  isDate: boolean;
  year: number;
  month: number;
  day: number;
  toJSDate(): Date;
}

const toDateValue = (value: unknown): string | number | undefined => {
  const time = value as IcalTimeLike | null;
  if (!time || typeof time.toJSDate !== 'function') {
    return undefined;
  }
  return time.isDate
    ? `${time.year}-${pad(time.month)}-${pad(time.day)}`
    : time.toJSDate().getTime();
};

const formatDateValue = (value: string | number | undefined): string | undefined => {
  if (value === undefined) {
    return undefined;
  }
  const isAllDay = typeof value === 'string';
  const ms = isAllDay ? new Date(`${value}T00:00:00`).getTime() : value;
  try {
    return PluginAPI.formatDate(ms, isAllDay ? 'short' : 'datetime');
  } catch {
    return isAllDay ? value : new Date(ms).toLocaleString();
  }
};

const STATUS_LABELS: Record<string, string> = {
  [CaldavStatus.NEEDS_ACTION]: 'Needs Action',
  [CaldavStatus.COMPLETED]: 'Completed',
  [CaldavStatus.IN_PROCESS]: 'In Process',
  [CaldavStatus.CANCELLED]: 'Cancelled',
};

const getPriorityLabel = (priority: number | undefined): string | undefined => {
  if (priority === undefined || priority < 1 || priority > 9) {
    return undefined;
  }
  const level = priority <= 4 ? 'High' : priority === 5 ? 'Medium' : 'Low';
  return `${level} (${priority})`;
};

export const mapTodo = (resource: TodoResource): CaldavTodo => {
  const comp = parseComponent(resource.data);
  const todo = getVtodo(comp);
  if (!todo) {
    throw new Error('[CalDAV] No VTODO in resource');
  }
  const uid = String(todo.getFirstPropertyValue('uid') ?? '');
  const summary = (todo.getFirstPropertyValue('summary') as string) || '';
  const categories = todo.getAllProperties('categories')[0]?.getValues() ?? [];
  const start = toDateValue(todo.getFirstPropertyValue('dtstart'));
  const due = toDateValue(todo.getFirstPropertyValue('due'));
  const status = (todo.getFirstPropertyValue('status') as string) || undefined;
  const priority = Number(todo.getFirstPropertyValue('priority')) || undefined;
  const percentComplete =
    Number(todo.getFirstPropertyValue('percent-complete')) || undefined;
  const parentId = getParentUid(todo);
  const etagHash = hashEtag(resource.etag);
  const createdForTaskId = caldavUidToTaskId(uid);
  return {
    id: uid,
    title: summary,
    summary,
    completed: isTodoCompleted(todo),
    note: (todo.getFirstPropertyValue('description') as string) || undefined,
    ...(start !== undefined
      ? { dtstart: start, startLabel: formatDateValue(start) }
      : {}),
    ...(due !== undefined ? { due, dueLabel: formatDateValue(due) } : {}),
    status,
    statusLabel: status ? (STATUS_LABELS[status] ?? status) : undefined,
    priority,
    priorityLabel: getPriorityLabel(priority),
    percent_complete: percentComplete,
    percentLabel:
      percentComplete !== undefined && percentComplete > 0 && percentComplete < 100
        ? `${percentComplete}%`
        : undefined,
    location: (todo.getFirstPropertyValue('location') as string) || undefined,
    labels: categories.map(String),
    etag_hash: etagHash,
    lastUpdated: etagHash,
    ...(parentId && parentId !== uid ? { parentId } : {}),
    ...(createdForTaskId ? { createdForTaskId } : {}),
    ...(isRecurringResource(comp) ? { isRecurring: true } : {}),
  };
};

const mapTodos = (resources: TodoResource[]): CaldavTodo[] =>
  resources.flatMap((r) => {
    try {
      return [mapTodo(r)];
    } catch {
      return [];
    }
  });

const hasCategory = (cfg: CaldavConfig, todo: CaldavTodo): boolean =>
  !cfg.categoryFilter || todo.labels.includes(cfg.categoryFilter);

const getOpenTodos = async (
  http: PluginHttp,
  cfg: CaldavConfig,
): Promise<CaldavTodo[]> => {
  const calendar = await getCalendar(http, cfg);
  // The server filter only knows COMPLETED; STATUS or PERCENT-COMPLETE alone
  // also complete a todo, and some servers ignore filters.
  return mapTodos(await getAllTodos(http, calendar, true)).filter(
    (todo) => !todo.completed && hasCategory(cfg, todo),
  );
};

// One REPORT per poll: the backlog import and each imported parent's
// getSubTasks share it. The promise is cached, so concurrent callers share the
// request in flight.
const OPEN_TODOS_CACHE_TTL_MS = 60_000;
const openTodosCache = new Map<string, { promise: Promise<CaldavTodo[]>; ts: number }>();

const getOpenTodosCached = (
  http: PluginHttp,
  cfg: CaldavConfig,
): Promise<CaldavTodo[]> => {
  const key = JSON.stringify([
    cfg.caldavUrl,
    cfg.username,
    cfg.password,
    cfg.resourceName,
    cfg.categoryFilter,
  ]);
  const cached = openTodosCache.get(key);
  if (cached && Date.now() - cached.ts < OPEN_TODOS_CACHE_TTL_MS) {
    return cached.promise;
  }
  const promise = getOpenTodos(http, cfg);
  openTodosCache.set(key, { promise, ts: Date.now() });
  promise.catch(() => openTodosCache.delete(key));
  return promise;
};

/** Break each RELATED-TO cycle among pending todos at its lowest UID. */
const getCycleRoots = (parents: Map<string, string | undefined>): Set<string> => {
  const visited = new Set<string>();
  const roots = new Set<string>();
  for (const [id, parent] of parents) {
    if (!parent || visited.has(id)) continue;
    const path: string[] = [];
    let current: string | undefined = id;
    while (current && !visited.has(current) && parents.has(current)) {
      visited.add(current);
      path.push(current);
      current = parents.get(current);
    }
    if (!current) continue;
    const start = path.indexOf(current);
    if (start !== -1) roots.add(path.slice(start).sort()[0]);
  }
  return roots;
};

/**
 * All levels below a todo, nearest first: the host can show a todo under its
 * parent only once that one is added (#7307).
 */
const getDescendants = (todos: CaldavTodo[], rootId: string): CaldavTodo[] => {
  const descendants: CaldavTodo[] = [];
  // Todos can name each other as parent: visit each one once.
  const seenIds = new Set([rootId]);
  let parentIds = new Set([rootId]);
  while (parentIds.size) {
    const level = todos.filter(
      ({ id, parentId }) => !!parentId && parentIds.has(parentId) && !seenIds.has(id),
    );
    parentIds = new Set(level.map(({ id }) => id));
    parentIds.forEach((id) => seenIds.add(id));
    descendants.push(...level);
  }
  return descendants;
};

/** Clears the in-memory caches (tests). */
export const resetCaches = (): void => {
  calendarCache.clear();
  openTodosCache.clear();
};

/**
 * An expected limitation: two-way sync stays silent, the local edit stands.
 * `skippedFields` names the changes left out when the others were written.
 */
const expectedSkip = (reason: string, skippedFields?: string[]): Error =>
  Object.assign(new Error(`[CalDAV] ${reason}`), {
    isExpectedSyncSkip: true,
    reason,
    ...(skippedFields ? { skippedFields } : {}),
  });

/**
 * Deleted on the server: the host warns that the task's VTODO is gone on a
 * refresh (404) and stays silent when pushing an edit to it (#11583).
 */
const todoNotFound = (): Error =>
  Object.assign(new Error('[CalDAV] VTODO not found'), {
    status: 404,
    isExpectedSyncSkip: true,
    reason: 'caldav-vtodo-gone',
  });

const getTodoById = async (
  http: PluginHttp,
  cfg: CaldavConfig,
  uid: string,
): Promise<CaldavTodo> => {
  let resource: TodoResource | undefined;
  try {
    const calendar = await getCalendar(http, cfg);
    [resource] = await findTodoByUid(http, calendar, uid);
  } catch (e) {
    // A 404 from the lookup or the query means a wrong setting or a moved
    // calendar, not a deleted VTODO: keep its status from reaching the host's
    // "issue not found", which offers to delete the task.
    throw new Error(e instanceof Error ? e.message : '[CalDAV] Request failed');
  }
  if (!resource) {
    throw todoNotFound();
  }
  return mapTodo(resource);
};

const putTodo = (
  http: PluginHttp,
  url: string,
  data: string,
  headers: Record<string, string>,
): Promise<unknown> =>
  http.put(url, data, {
    headers: { 'Content-Type': 'text/calendar; charset=utf-8', ...headers },
    responseType: 'text',
  });

// --- Writes ---

const DATE_FIELDS = ['dtstart', 'due'] as const;
type DateField = (typeof DATE_FIELDS)[number];

interface TodoUpdates {
  completed?: boolean;
  summary?: string;
  note?: string;
  /** 'YYYY-MM-DD' for all-day, ms for a time, null to remove the date. */
  dtstart?: string | number | null;
  due?: string | number | null;
}

/**
 * RFC 5545 §3.8.2.3: DUE has the value type of DTSTART and is not before it.
 * Strict servers (sabre/dav, so Nextcloud and Baikal) refuse the whole todo
 * otherwise, which would block its other fields too.
 */
const isValidDatePair = ({ dtstart, due }: TodoUpdates): boolean =>
  dtstart == null || due == null || (typeof dtstart === typeof due && due >= dtstart);

/** Writes the changed dates the VTODO can take; returns which it did and didn't. */
const updateDates = (
  comp: ICalComponent,
  todo: ICalComponent,
  updates: TodoUpdates,
): { written: DateField[]; skipped: DateField[] } => {
  const current: TodoUpdates = {
    dtstart: toDateValue(todo.getFirstPropertyValue('dtstart')),
    due: toDateValue(todo.getFirstPropertyValue('due')),
  };
  // Compared as read, so the same instant in another time zone stays as it is.
  const changed = DATE_FIELDS.filter(
    (field) =>
      updates[field] !== undefined && updates[field] !== (current[field] ?? null),
  );
  // The dates of a recurring VTODO move its whole series, and a DURATION takes
  // the place of DUE and needs DTSTART.
  const candidates: DateField[][] =
    isRecurringResource(comp) || todo.hasProperty('duration')
      ? []
      : [changed, ...changed.map((field) => [field]).reverse()];
  const written =
    candidates.find((fields) =>
      isValidDatePair(
        fields.reduce((pair, field) => ({ ...pair, [field]: updates[field] }), current),
      ),
    ) ?? [];

  for (const field of written) {
    // Not updatePropertyWithValue: it keeps the old value's TZID and VALUE.
    todo.removeAllProperties(field);
    const value = updates[field];
    if (value != null) {
      todo.addPropertyWithValue(
        field,
        typeof value === 'string'
          ? ICAL.Time.fromDateString(value)
          : ICAL.Time.fromJSDate(new Date(value), true),
      );
    }
  }
  return { written, skipped: changed.filter((field) => !written.includes(field)) };
};

export const updateTodo = async (
  http: PluginHttp,
  cfg: CaldavConfig,
  uid: string,
  updates: TodoUpdates,
): Promise<void> => {
  const calendar = await getWritableCalendar(http, cfg);
  const [resource] = await findTodoByUid(http, calendar, uid);
  if (!resource) {
    throw todoNotFound();
  }
  const jCal = ICAL.parse(resource.data) as unknown[];
  const comp = new ICAL.Component(jCal);
  const todo = getVtodo(comp);
  if (!todo) {
    throw new Error('[CalDAV] No VTODO in resource');
  }
  // UTC: RFC 5545 requires it for COMPLETED, DTSTAMP and LAST-MODIFIED.
  const now = ICAL.Time.fromJSDate(new Date(), true);
  let isChanged = false;
  // Completing a recurring VTODO's master would end the whole series on the
  // server (#12104): never push completion for it. The other fields are still
  // written: a retry of pending edits always carries the local done state, so
  // skipping them too would keep them from the server for good.
  const isSkippedCompletion =
    updates.completed !== undefined &&
    updates.completed !== isTodoCompleted(todo) &&
    isRecurringResource(comp);

  if (
    !isSkippedCompletion &&
    updates.completed !== undefined &&
    updates.completed !== isTodoCompleted(todo)
  ) {
    if (updates.completed) {
      todo.updatePropertyWithValue('completed', now);
      todo.updatePropertyWithValue('percent-complete', 100);
      todo.updatePropertyWithValue('status', CaldavStatus.COMPLETED);
    } else {
      todo.removeProperty('completed');
      todo.removeProperty('percent-complete');
      todo.updatePropertyWithValue('status', CaldavStatus.NEEDS_ACTION);
    }
    isChanged = true;
  }
  if (
    updates.summary !== undefined &&
    updates.summary !== todo.getFirstPropertyValue('summary')
  ) {
    todo.updatePropertyWithValue('summary', updates.summary);
    isChanged = true;
  }
  if (
    updates.note !== undefined &&
    updates.note !== ((todo.getFirstPropertyValue('description') as string) || '')
  ) {
    todo.updatePropertyWithValue('description', updates.note);
    isChanged = true;
  }
  const dates = updateDates(comp, todo, updates);

  if (isChanged || dates.written.length) {
    todo.updatePropertyWithValue('last-modified', now);
    todo.updatePropertyWithValue('dtstamp', now);
    // RFC 5545 §3.8.7.4: some clients ignore a change whose SEQUENCE stays the
    // same; completing counts as a major change, so it ends up at least 1.
    const sequence = todo.getFirstPropertyValue('sequence');
    todo.updatePropertyWithValue(
      'sequence',
      sequence ? parseInt(String(sequence), 10) + 1 : 1,
    );
    await putTodo(
      http,
      resource.url,
      ICAL.stringify(jCal as Parameters<typeof ICAL.stringify>[0]),
      resource.etag ? { 'If-Match': resource.etag } : {},
    );
  }
  const skippedFields = [...(isSkippedCompletion ? ['completed'] : []), ...dates.skipped];
  if (skippedFields.length) {
    // Keeps their baseline: they stay local and are not pulled back.
    throw expectedSkip('caldav-fields-held-back', skippedFields);
  }
};

export const createTodo = async (
  http: PluginHttp,
  cfg: CaldavConfig,
  uid: string,
  summary: string,
): Promise<CaldavTodo> => {
  const calendar = await getWritableCalendar(http, cfg);
  // UTC: RFC 5545 requires it for DTSTAMP, CREATED and LAST-MODIFIED.
  const now = ICAL.Time.fromJSDate(new Date(), true);
  const vcalendar = new ICAL.Component(['vcalendar', [], []]);
  vcalendar.updatePropertyWithValue('version', '2.0');
  vcalendar.updatePropertyWithValue('prodid', '-//Super Productivity//EN');
  const todo = new ICAL.Component('vtodo');
  todo.updatePropertyWithValue('uid', uid);
  todo.updatePropertyWithValue('dtstamp', now);
  todo.updatePropertyWithValue('created', now);
  todo.updatePropertyWithValue('last-modified', now);
  todo.updatePropertyWithValue('summary', summary);
  todo.updatePropertyWithValue('status', CaldavStatus.NEEDS_ACTION);
  todo.updatePropertyWithValue('sequence', 0);
  // Import keeps only VTODOs with the category filter's category; without it
  // the new VTODO would look lost.
  if (cfg.categoryFilter) {
    todo.updatePropertyWithValue('categories', cfg.categoryFilter);
  }
  vcalendar.addSubcomponent(todo);

  let createErr: unknown;
  try {
    // The resource name derives from the UID and If-None-Match: * never
    // overwrites, so a repeated create finds the first VTODO (412).
    await putTodo(
      http,
      calendar.url + encodeURIComponent(uid) + '.ics',
      vcalendar.toString(),
      { 'If-None-Match': '*' },
    );
  } catch (err) {
    // An error doesn't prove the VTODO is missing; whether the UID exists decides.
    createErr = err;
  }
  const [created] = await findTodoByUid(http, calendar, uid);
  if (!created) {
    throw createErr ?? new Error('[CalDAV] Created VTODO not found');
  }
  return mapTodo(created);
};

export const deleteTodo = async (
  http: PluginHttp,
  cfg: CaldavConfig,
  uid: string,
): Promise<void> => {
  const calendar = await getWritableCalendar(http, cfg);
  const [resource] = await findTodoByUid(http, calendar, uid);
  // Already gone (deleted there or by another device): the goal is reached.
  if (!resource) {
    return;
  }
  if (isRecurringResource(parseComponent(resource.data))) {
    throw expectedSkip('caldav-recurring-vtodo');
  }
  try {
    // If-Match: a write landing after this lookup fails the delete instead of
    // being deleted unseen.
    await http.delete(resource.url, {
      headers: resource.etag ? { 'If-Match': resource.etag } : {},
      responseType: 'text',
    });
  } catch (err) {
    // Deleted elsewhere between lookup and DELETE: stay silent.
    const remaining = await findTodoByUid(http, calendar, uid).catch(() => null);
    if (remaining && remaining.length === 0) {
      return;
    }
    throw err;
  }
};

// --- Field mappings ---

const dayOrNull = (value: unknown): string | null =>
  typeof value === 'string' ? value : null;
const timeOrNull = (value: unknown): number | null =>
  typeof value === 'number' ? value : null;
const dayOrUndefined = (value: unknown): string | undefined =>
  typeof value === 'string' ? value : undefined;
/** Whole seconds, as iCalendar stores them: what is read back is what was sent. */
const timeOrUndefined = (value: unknown): number | undefined =>
  typeof value === 'number' ? Math.floor(value / 1000) * 1000 : undefined;

const isDayField = (taskField: string): boolean =>
  taskField === 'dueDay' || taskField === 'deadlineDay';

/**
 * Dates follow the server only when it changes them. Written back only when
 * switched on, and then only the user's own date edits (#10099): the app also
 * moves dates by itself. No date is `undefined`, as `extractSyncValues` has it.
 */
const dateMapping = (
  taskField: 'dueDay' | 'dueWithTime' | 'deadlineDay' | 'deadlineWithTime',
  issueField: 'dtstart' | 'due',
): PluginFieldMapping => ({
  taskField,
  issueField,
  defaultDirection: 'pullOnly',
  isPullOnly: true,
  isDirectEditPush: true,
  toIssueValue: isDayField(taskField) ? dayOrUndefined : timeOrUndefined,
  toTaskValue: isDayField(taskField) ? dayOrNull : timeOrNull,
});

const isDateUpdate = (value: unknown): value is string | number | null =>
  value === null ||
  Number.isFinite(value) ||
  (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value));

export const FIELD_MAPPINGS: PluginFieldMapping[] = [
  {
    taskField: 'isDone',
    issueField: 'completed',
    defaultDirection: 'pullOnly',
    toIssueValue: (taskValue: unknown): boolean => !!taskValue,
    toTaskValue: (issueValue: unknown): boolean => !!issueValue,
  },
  textMapping('title', 'summary'),
  textMapping('notes', 'note', 'off'),
  // DTSTART plans the task, DUE is its deadline.
  dateMapping('dueWithTime', 'dtstart'),
  dateMapping('dueDay', 'dtstart'),
  dateMapping('deadlineWithTime', 'due'),
  dateMapping('deadlineDay', 'due'),
];

// --- Definition ---

const definition: IssueProviderPluginDefinition = {
  configFields: [
    {
      key: 'caldavUrl',
      type: 'input',
      label: t('CFG.CALDAV_URL'),
      required: true,
      // The scheme in any case: mobile keyboards capitalise the first letter.
      pattern:
        '^([hH][tT][tT][pP]([sS])?:\\/\\/)?([\\w\\-]+(?:\\.[\\w\\-]+)*)(:\\d+)?(\\/\\S*)?$',
    },
    { key: 'username', type: 'input', label: t('CFG.CALDAV_USER'), required: true },
    {
      key: 'password',
      type: 'password',
      label: t('CFG.CALDAV_PASSWORD'),
      required: true,
    },
    {
      key: 'resourceName',
      type: 'select',
      label: t('CFG.CALDAV_RESOURCE'),
      required: true,
      options: [],
      loadOptions: loadCalendarOptions,
      allowCustomValue: true,
    },
    {
      key: 'setupHelp',
      type: 'link',
      label: t('CFG.HOW_TO_SET_UP'),
      url: 'https://super-productivity.com/docs/how-to/set-up-caldav/',
    },
    {
      key: 'categoryFilter',
      type: 'input',
      label: t('CFG.CATEGORY_FILTER'),
      advanced: true,
    },
    {
      key: 'isAddSubTasks',
      type: 'checkbox',
      label: t('CFG.IS_ADD_SUB_TASKS'),
      advanced: true,
    },
    {
      key: 'pollIntervalMinutes',
      type: 'input',
      label: t('CFG.POLL_INTERVAL_MINUTES'),
      pattern: '^\\d*$',
      advanced: true,
    },
    {
      key: 'isDeleteOnServer',
      type: 'checkbox',
      label: t('CFG.DELETE_ON_SERVER'),
      description: t('CFG.DELETE_ON_SERVER_DESC'),
      advanced: true,
    },
  ],

  getHeaders(config: Record<string, unknown>): Record<string, string> {
    const cfg = asConfig<CaldavConfig>(config);
    if (!cfg.username || !cfg.password) {
      return {};
    }
    return {
      Authorization: basicAuth(cfg.username, cfg.password),
      'X-Requested-With': 'SuperProductivity',
    };
  },

  async testConnection(
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<boolean> {
    // Errors reach the dialog, which shows why the connection failed.
    await getOpenTodos(http, asConfig<CaldavConfig>(config));
    return true;
  },

  async searchIssues(
    searchTerm: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginSearchResult[]> {
    const todos = await getOpenTodos(http, asConfig<CaldavConfig>(config));
    return todos.filter((todo) => todo.summary.includes(searchTerm));
  },

  getById(
    issueId: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginIssue> {
    return getTodoById(http, asConfig<CaldavConfig>(config), issueId);
  },

  async getByIds(
    issueIds: string[],
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginIssue[]> {
    const ids = new Set(issueIds);
    const calendar = await getCalendar(http, asConfig<CaldavConfig>(config));
    // No category or completion filter: a linked task keeps refreshing after
    // its VTODO was completed or recategorized.
    return mapTodos(await getAllTodos(http, calendar, false)).filter((todo) =>
      ids.has(todo.id),
    );
  },

  // A VTODO has no web page.
  getIssueLink: (): string => '',

  async getNewIssuesForBacklog(
    config: Record<string, unknown>,
    http: PluginHttp,
    ctx?: { existingIssueIds: string[] },
  ): Promise<PluginSearchResult[]> {
    const cfg = asConfig<CaldavConfig>(config);
    const todos = await getOpenTodosCached(http, cfg);
    const existingIds = new Set(ctx?.existingIssueIds);
    const pending = new Map<string, string | undefined>();
    for (const { id, parentId } of todos) {
      if (!existingIds.has(id)) pending.set(id, parentId);
    }
    const roots = getCycleRoots(pending);
    // Both the host and this provider defer children until a parent can be
    // imported. Give each cycle a starting point without changing the cache.
    const candidates = roots.size
      ? todos.map((todo) =>
          roots.has(todo.id) ? { ...todo, parentId: undefined } : todo,
        )
      : todos;
    if (!cfg.isAddSubTasks) return candidates;
    // A child whose open parent isn't imported yet comes with that parent
    // (getSubTasks); one whose parent exists is attached to it now. A parent
    // that is completed, outside the category filter or missing never comes,
    // so its child is imported on its own.
    return candidates.filter((todo) => !todo.parentId || !pending.has(todo.parentId));
  },

  async getSubTasks(
    issueId: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginSearchResult[]> {
    const cfg = asConfig<CaldavConfig>(config);
    if (!cfg.isAddSubTasks) {
      return [];
    }
    const todos = await getOpenTodosCached(http, cfg);
    return getDescendants(todos, issueId);
  },

  getPollIntervalMs: (config: Record<string, unknown>): number =>
    getPollIntervalMs(asConfig<CaldavConfig>(config)),

  isLastUpdatedOpaque: true,

  issueDisplay: [
    { field: 'summary', label: t('DISPLAY.SUMMARY'), type: 'text' },
    { field: 'startLabel', label: t('DISPLAY.START'), type: 'date', hideEmpty: true },
    { field: 'dueLabel', label: t('DISPLAY.DUE'), type: 'date', hideEmpty: true },
    { field: 'note', label: t('DISPLAY.DESCRIPTION'), type: 'markdown', hideEmpty: true },
    { field: 'statusLabel', label: t('DISPLAY.STATUS'), type: 'text', hideEmpty: true },
    {
      field: 'priorityLabel',
      label: t('DISPLAY.PRIORITY'),
      type: 'text',
      hideEmpty: true,
    },
    {
      field: 'percentLabel',
      label: t('DISPLAY.PERCENT_COMPLETE'),
      type: 'text',
      hideEmpty: true,
    },
    { field: 'location', label: t('DISPLAY.LOCATION'), type: 'text', hideEmpty: true },
    { field: 'labels', label: t('DISPLAY.LABELS'), type: 'list', hideEmpty: true },
  ],

  fieldMappings: FIELD_MAPPINGS,

  extractSyncValues: pickSyncValues('completed', 'summary', 'note', 'dtstart', 'due'),

  async updateIssue(
    id: string,
    changes: Record<string, unknown>,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<void> {
    await updateTodo(http, asConfig<CaldavConfig>(config), id, {
      ...(typeof changes['completed'] === 'boolean'
        ? { completed: changes['completed'] }
        : {}),
      ...(typeof changes['summary'] === 'string' ? { summary: changes['summary'] } : {}),
      ...(typeof changes['note'] === 'string' ? { note: changes['note'] } : {}),
      ...(isDateUpdate(changes['dtstart']) ? { dtstart: changes['dtstart'] } : {}),
      ...(isDateUpdate(changes['due']) ? { due: changes['due'] } : {}),
    });
  },

  async createIssue(
    title: string,
    config: Record<string, unknown>,
    http: PluginHttp,
    ctx?: { taskId: string },
  ): Promise<{ issueId: string; issueData: PluginIssue }> {
    // The UID derives from the task id, so a repeated create resolves to the
    // same VTODO and auto-import knows which task it belongs to.
    if (!ctx?.taskId) {
      throw new Error('[CalDAV] Creating a VTODO needs the task id');
    }
    const todo = await createTodo(
      http,
      asConfig<CaldavConfig>(config),
      taskIdToCaldavUid(ctx.taskId),
      title,
    );
    return { issueId: todo.id, issueData: todo };
  },

  /**
   * Called for a deleted linked task after the undo window. Writing deletions to
   * someone's calendar must not switch on by upgrading (#10096): opt-in only.
   */
  async deleteIssue(
    id: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<void> {
    const cfg = asConfig<CaldavConfig>(config);
    if (!cfg.isDeleteOnServer) {
      return;
    }
    await deleteTodo(http, cfg, id);
  },
};

registerIssueProvider(definition);
