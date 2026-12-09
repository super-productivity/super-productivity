import type {
  PluginHttp,
  PluginIssue,
  PluginIssueTransition,
  PluginSearchResult,
  PluginTimeEntry,
} from '@super-productivity/plugin-api';
import {
  asConfig,
  basicAuth,
  canConnect,
  registerIssueProvider,
  t,
  toMs,
} from '../../issue-provider-kit';

/* eslint-disable @typescript-eslint/naming-convention */

const PAGE_SIZE = '100';
// uploads can be large; the host caps every request at this
const UPLOAD_TIMEOUT_MS = 120000;
const TOKEN_HELP_URL =
  'https://www.openproject.org/docs/getting-started/my-account/#access-tokens';
const DO_NOT = 'DO_NOT';
const ALWAYS_ASK = 'ALWAYS_ASK';
// fallback when the track-time dialog sends no activity, as the built-in provider did
const DEFAULT_ACTIVITY_ID = 1;

type OpenProjectScope = 'all' | 'created-by-me' | 'assigned-to-me';

interface OpenProjectConfig {
  host?: string;
  token?: string;
  projectId?: string;
  scope?: OpenProjectScope;
  isShowTimeTrackingDialog?: boolean;
  isShowTimeTrackingDialogForEachSubTask?: boolean;
  timeTrackingDialogDefaultTime?: string;
  transitionOnStart?: string;
  transitionOnDone?: string;
  isSetProgressOnTaskDone?: boolean;
  progressOnDone?: number | string;
  /** Prepended to uploaded attachment file names; migrated from the built-in
   *  provider's `metadata.attachments.fileNamePrefix`, not editable in the form */
  fileNamePrefix?: string;
}

interface OpLink {
  href?: string | null;
  title?: string;
}

interface OpNamed {
  id?: number;
  name?: string;
}

interface OpAttachment {
  id: number;
  fileName: string;
  _links?: { downloadLocation?: OpLink };
}

interface OpWorkPackage {
  id: number;
  subject: string;
  lockVersion: number;
  description?: { raw?: string | null } | null;
  startDate?: string | null;
  estimatedTime?: string | null;
  spentTime?: string | null;
  storyPoints?: number | null;
  updatedAt: string;
  _links?: Partial<
    Record<'status' | 'type' | 'priority' | 'author' | 'assignee', OpLink | undefined>
  >;
  _embedded?: {
    status?: OpNamed;
    type?: OpNamed;
    priority?: OpNamed;
    author?: OpNamed;
    assignee?: OpNamed;
    attachments?: { _embedded?: { elements?: OpAttachment[] } };
  };
}

interface OpCollection<T> {
  _embedded?: { elements?: T[] };
}

interface OpFormSchema<K extends string> {
  _embedded?: {
    schema?: Partial<Record<K, { _embedded?: { allowedValues?: OpNamed[] } }>>;
  };
}

type FilterItem = Record<string, { operator: string; values: string[] }>;

// Tolerates surrounding whitespace and trailing slashes; keeps a sub-path
// (e.g. https://example.com/openproject).
const getBaseUrl = (cfg: OpenProjectConfig): string => {
  const host = (cfg.host || '').trim().replace(/\/+$/, '');
  if (!host) {
    throw new Error('OpenProject host is not configured.');
  }
  return host;
};

// Path of an API resource as OpenProject writes it in `_links` hrefs: relative to the
// server, including the sub-path the instance is served from.
export const apiPath = (cfg: OpenProjectConfig, path: string): string => {
  let basePath = '';
  try {
    basePath = new URL(getBaseUrl(cfg)).pathname.replace(/\/+$/, '');
  } catch {
    // a host without scheme: requests fail anyway, keep the root-relative path
  }
  return `${basePath}/api/v3${path}`;
};

const assertProjectId = (cfg: OpenProjectConfig): string => {
  if (!cfg.projectId) {
    throw new Error('OpenProject project ID is not configured.');
  }
  return cfg.projectId;
};

const workPackageApiUrl = (cfg: OpenProjectConfig, id: string | number): string =>
  `${getBaseUrl(cfg)}/api/v3/work_packages/${id}`;

const workPackageUrl = (cfg: OpenProjectConfig, id: string | number): string =>
  `${getBaseUrl(cfg)}/projects/${cfg.projectId}/work_packages/${id}`;

// No scope (or 'all') means no filter, like the built-in provider.
const getScopeFilter = (cfg: OpenProjectConfig): FilterItem[] => {
  if (cfg.scope === 'created-by-me') {
    return [{ author: { operator: '=', values: ['me'] } }];
  }
  if (cfg.scope === 'assigned-to-me') {
    return [{ assignee: { operator: '=', values: ['me'] } }];
  }
  return [];
};

const OPEN_STATUS_FILTER: FilterItem = { status: { operator: 'o', values: [] } };

/** ISO 8601 duration (e.g. 'PT1H30M', 'P1DT2H') in ms; 0 for anything else. */
export const parseIsoDuration = (value: unknown): number => {
  if (typeof value !== 'string') {
    return 0;
  }
  const match =
    /^P(?:(\d+)Y)?(?:(\d+)M)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(
      value,
    );
  if (!match) {
    return 0;
  }
  const [years, months, days, hours, minutes] = match
    .slice(1, 6)
    .map((n) => parseInt(n || '0', 10));
  const seconds = parseFloat(match[6] || '0');
  const DAY_MS = 24 * 3600000;
  return (
    years * 365 * DAY_MS +
    months * 30 * DAY_MS +
    days * DAY_MS +
    hours * 3600000 +
    minutes * 60000 +
    seconds * 1000
  );
};

/** ms as an ISO 8601 duration of hours, minutes and seconds, e.g. 'PT1H30M'. */
export const msToIsoDuration = (ms: number): string => {
  const totalSeconds = Math.floor(ms / 1000);
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  let duration = 'PT';
  if (hours > 0) duration += `${hours}H`;
  if (minutes > 0) duration += `${minutes}M`;
  if (seconds > 0 || (hours === 0 && minutes === 0)) duration += `${seconds}S`;
  return duration;
};

// e.g. '1h 30m'; '' for no time, so the display field hides
const formatDuration = (ms: number): string => {
  const totalMinutes = Math.round(ms / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return [hours ? `${hours}h` : '', minutes ? `${minutes}m` : '']
    .filter(Boolean)
    .join(' ');
};

// Local midnight of an OpenProject date (YYYY-MM-DD); the host turns `start` into the
// task's due day on creation only, like the built-in provider did with startDate.
export const dateToStart = (date: string | null | undefined): number | undefined => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(date || '');
  return match ? new Date(+match[1], +match[2] - 1, +match[3]).getTime() : undefined;
};

const pad = (n: number): string => String(n).padStart(2, '0');

const toLocalDateStr = (ms: number): string => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const formatDateTimeForFilename = (date: Date): string => {
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}_${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
};

// Collections embed less than a single work package; `_links` titles fill the gap.
const linkedName = (
  wp: OpWorkPackage,
  key: 'status' | 'type' | 'priority' | 'author' | 'assignee',
): string | undefined =>
  wp._embedded?.[key]?.name || wp._links?.[key]?.title || undefined;

const lastPathSegment = (href: string | null | undefined): string | undefined =>
  href ? href.replace(/\/+$/, '').split('/').pop() : undefined;

const statusIdOf = (wp: OpWorkPackage): string | undefined => {
  const id = wp._embedded?.status?.id;
  return id != null ? String(id) : lastPathSegment(wp._links?.status?.href);
};

const escapeMarkdownText = (text: string): string =>
  text.replace(/([\\[\]*_`])/g, '\\$1');

// Download links are usually server-relative ('/api/v3/attachments/1/content');
// resolving them against the host keeps them working outside OpenProject.
const attachmentsMarkdown = (cfg: OpenProjectConfig, wp: OpWorkPackage): string => {
  const attachments = wp._embedded?.attachments?._embedded?.elements ?? [];
  return attachments
    .map((attachment) => {
      const href = attachment._links?.downloadLocation?.href;
      const name = escapeMarkdownText(attachment.fileName || String(attachment.id));
      if (!href) {
        return `- ${name}`;
      }
      let url: string;
      try {
        url = new URL(href, `${getBaseUrl(cfg)}/`).toString();
      } catch {
        return `- ${name}`;
      }
      // a raw parenthesis or space would end the markdown link target early
      const target = url.replace(
        /[()\s]/g,
        (c) => `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`,
      );
      return `- [${name}](${target})`;
    })
    .join('\n');
};

export const mapWorkPackage = (
  wp: OpWorkPackage,
  cfg: OpenProjectConfig,
): PluginIssue => {
  const timeEstimate = parseIsoDuration(wp.estimatedTime);
  return {
    id: String(wp.id),
    title: `#${wp.id} ${wp.subject}`,
    body: wp.description?.raw || '',
    url: workPackageUrl(cfg, wp.id),
    // shown and used by the transition dialog; never marks the task done (doneStates: [])
    state: linkedName(wp, 'status'),
    lastUpdated: toMs(wp.updatedAt),
    assignee: linkedName(wp, 'assignee'),
    points: wp.storyPoints || undefined,
    start: dateToStart(wp.startDate),
    timeEstimate: timeEstimate > 0 ? timeEstimate : undefined,
    type: linkedName(wp, 'type'),
    priority: linkedName(wp, 'priority'),
    author: linkedName(wp, 'author'),
    timeSpent: formatDuration(parseIsoDuration(wp.spentTime)),
    attachments: attachmentsMarkdown(cfg, wp),
  };
};

const getWorkPackages = async (
  filters: FilterItem[],
  cfg: OpenProjectConfig,
  http: PluginHttp,
): Promise<PluginSearchResult[]> => {
  const res = await http.get<OpCollection<OpWorkPackage>>(
    `${getBaseUrl(cfg)}/api/v3/projects/${assertProjectId(cfg)}/work_packages`,
    {
      params: {
        pageSize: PAGE_SIZE,
        // see https://www.openproject.org/docs/api/filters/
        filters: JSON.stringify([...filters, ...getScopeFilter(cfg)]),
        sortBy: '[["updatedAt","desc"]]',
      },
    },
  );
  return (res?._embedded?.elements ?? []).map(
    (wp) => mapWorkPackage(wp, cfg) as PluginSearchResult,
  );
};

// OpenProject rejects an empty subjectOrId filter: an empty search lists open work
// packages, a term searches all statuses.
const searchWorkPackages = (
  term: string,
  cfg: OpenProjectConfig,
  http: PluginHttp,
): Promise<PluginSearchResult[]> => {
  const trimmed = term.trim();
  return getWorkPackages(
    trimmed
      ? [{ subjectOrId: { operator: '**', values: [trimmed] } }]
      : [OPEN_STATUS_FILTER],
    cfg,
    http,
  );
};

const getWorkPackage = (
  issueId: string,
  cfg: OpenProjectConfig,
  http: PluginHttp,
): Promise<OpWorkPackage> => http.get<OpWorkPackage>(workPackageApiUrl(cfg, issueId));

const allowedValues = <K extends string>(res: OpFormSchema<K>, key: K): OpNamed[] =>
  res?._embedded?.schema?.[key]?._embedded?.allowedValues ?? [];

// 0–100; undefined for a blank or unparsable value, so the progress stays as it is
// (sending 0 would reset a work package at 80% to 0%)
export const toProgress = (value: unknown): number | undefined => {
  if (value == null || (typeof value === 'string' && value.trim() === '')) {
    return undefined;
  }
  const n = Math.round(Number(value));
  return Number.isFinite(n) ? Math.min(100, Math.max(0, n)) : undefined;
};

const transitionOptions = (): { value: string; label: string }[] => [
  { value: DO_NOT, label: t('CFG.TRANSITION_DO_NOT') },
  { value: ALWAYS_ASK, label: t('CFG.TRANSITION_ALWAYS_ASK') },
];

const loadStatusOptions = async (
  config: Record<string, unknown>,
  http: PluginHttp,
): Promise<{ value: string; label: string }[]> => {
  const cfg = asConfig<OpenProjectConfig>(config);
  const res = await http.get<OpCollection<OpNamed>>(`${getBaseUrl(cfg)}/api/v3/statuses`);
  const statuses = (res?._embedded?.elements ?? [])
    .filter((status) => status.id != null && status.name)
    .map((status) => ({ value: String(status.id), label: status.name as string }));
  return [...transitionOptions(), ...statuses];
};

registerIssueProvider({
  configFields: [
    {
      key: 'host',
      type: 'input',
      label: t('CFG.HOST'),
      required: true,
      pattern: '^.+\\/.+?$',
    },
    { key: 'token', type: 'password', label: t('CFG.TOKEN'), required: true },
    {
      key: 'tokenHelp',
      type: 'link',
      label: t('CFG.HOW_TO_GET_TOKEN'),
      url: TOKEN_HELP_URL,
    },
    {
      key: 'projectId',
      type: 'input',
      label: t('CFG.PROJECT_ID'),
      description: t('CFG.PROJECT_ID_DESC'),
      required: true,
    },
    {
      key: 'scope',
      type: 'select',
      label: t('CFG.SCOPE'),
      required: true,
      options: [
        { value: 'all', label: t('CFG.SCOPE_ALL') },
        { value: 'created-by-me', label: t('CFG.SCOPE_CREATED') },
        { value: 'assigned-to-me', label: t('CFG.SCOPE_ASSIGNED') },
      ],
    },
    // Well-known keys read by the host's track-time dialog (see `timeTracking`)
    {
      key: 'isShowTimeTrackingDialog',
      type: 'checkbox',
      label: t('CFG.IS_SHOW_TIME_TRACKING_DIALOG'),
      description: t('CFG.IS_SHOW_TIME_TRACKING_DIALOG_DESC'),
      advanced: true,
    },
    {
      key: 'isShowTimeTrackingDialogForEachSubTask',
      type: 'checkbox',
      label: t('CFG.IS_SHOW_TIME_TRACKING_DIALOG_FOR_EACH_SUB_TASK'),
      advanced: true,
      showIf: 'isShowTimeTrackingDialog',
    },
    {
      key: 'timeTrackingDialogDefaultTime',
      type: 'select',
      label: t('CFG.DEFAULT_TIME'),
      advanced: true,
      showIf: 'isShowTimeTrackingDialog',
      options: [
        { value: 'AllTime', label: t('CFG.DEFAULT_TIME_ALL_TIME') },
        {
          value: 'AllTimeMinusLogged',
          label: t('CFG.DEFAULT_TIME_ALL_TIME_MINUS_LOGGED'),
        },
        { value: 'TimeToday', label: t('CFG.DEFAULT_TIME_TODAY') },
        { value: 'TimeYesterday', label: t('CFG.DEFAULT_TIME_YESTERDAY') },
      ],
    },
    // Well-known keys read by the host's status transitions (see `transitions`)
    {
      key: 'transitionOnStart',
      type: 'select',
      label: t('CFG.TRANSITION_ON_START'),
      advanced: true,
      options: transitionOptions(),
      loadOptions: loadStatusOptions,
    },
    {
      key: 'transitionOnDone',
      type: 'select',
      label: t('CFG.TRANSITION_ON_DONE'),
      advanced: true,
      options: transitionOptions(),
      loadOptions: loadStatusOptions,
    },
    {
      key: 'isSetProgressOnTaskDone',
      type: 'checkbox',
      label: t('CFG.IS_SET_PROGRESS_ON_TASK_DONE'),
      description: t('CFG.IS_SET_PROGRESS_ON_TASK_DONE_DESC'),
      advanced: true,
      showIf: 'transitionOnDone',
    },
    {
      key: 'progressOnDone',
      type: 'input',
      label: t('CFG.PROGRESS_ON_DONE'),
      advanced: true,
      showIf: 'isSetProgressOnTaskDone',
      pattern: '^(100|[1-9]?[0-9])$',
    },
  ],

  getHeaders(config: Record<string, unknown>): Record<string, string> {
    const { token } = asConfig<OpenProjectConfig>(config);
    // No Content-Type: JSON bodies get it from the host, and an attachment upload
    // needs the multipart boundary the browser sets for FormData.
    return token ? { Authorization: basicAuth('apikey', token) } : {};
  },

  searchIssues(
    searchTerm: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginSearchResult[]> {
    return searchWorkPackages(searchTerm, asConfig<OpenProjectConfig>(config), http);
  },

  async getById(
    issueId: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginIssue> {
    const cfg = asConfig<OpenProjectConfig>(config);
    return mapWorkPackage(await getWorkPackage(issueId, cfg, http), cfg);
  },

  getIssueLink(issueId: string, config: Record<string, unknown>): string {
    const cfg = asConfig<OpenProjectConfig>(config);
    return cfg.host ? workPackageUrl(cfg, issueId) : '';
  },

  testConnection(config: Record<string, unknown>, http: PluginHttp): Promise<boolean> {
    const cfg = asConfig<OpenProjectConfig>(config);
    return canConnect(() => searchWorkPackages('', cfg, http), Array.isArray);
  },

  // the 100 most recently updated open work packages, like the built-in provider
  getNewIssuesForBacklog(
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginSearchResult[]> {
    return getWorkPackages(
      [OPEN_STATUS_FILTER],
      asConfig<OpenProjectConfig>(config),
      http,
    );
  },

  // Completion stays the user's call: no status marks the task done on add or refresh.
  doneStates: [],

  issueDisplay: [
    { field: 'title', label: t('DISPLAY.SUMMARY'), type: 'link', linkField: 'url' },
    { field: 'type', label: t('DISPLAY.TYPE'), type: 'text', hideEmpty: true },
    { field: 'state', label: t('DISPLAY.STATUS'), type: 'text' },
    { field: 'priority', label: t('DISPLAY.PRIORITY'), type: 'text', hideEmpty: true },
    { field: 'author', label: t('DISPLAY.AUTHOR'), type: 'text', hideEmpty: true },
    { field: 'assignee', label: t('DISPLAY.ASSIGNEE'), type: 'text', hideEmpty: true },
    { field: 'timeSpent', label: t('DISPLAY.TIME_SPENT'), type: 'text', hideEmpty: true },
    { field: 'body', label: t('DISPLAY.DESCRIPTION'), type: 'markdown', hideEmpty: true },
    {
      field: 'attachments',
      label: t('DISPLAY.ATTACHMENTS'),
      type: 'markdown',
      hideEmpty: true,
    },
  ],

  timeTracking: {
    async logTime(
      issueId: string,
      entry: PluginTimeEntry,
      config: Record<string, unknown>,
      http: PluginHttp,
    ): Promise<void> {
      const cfg = asConfig<OpenProjectConfig>(config);
      await http.post(`${getBaseUrl(cfg)}/api/v3/time_entries`, {
        _links: {
          activity: {
            href: apiPath(
              cfg,
              `/time_entries/activities/${entry.activityId ?? DEFAULT_ACTIVITY_ID}`,
            ),
          },
          workPackage: { href: apiPath(cfg, `/work_packages/${issueId}`) },
        },
        comment: { raw: entry.comment },
        spentOn: toLocalDateStr(entry.started),
        hours: msToIsoDuration(entry.timeSpentMs),
      });
    },

    // total spent time of the work package, as the built-in dialog showed
    async getTimeLogged(
      issueId: string,
      config: Record<string, unknown>,
      http: PluginHttp,
    ): Promise<number> {
      const wp = await getWorkPackage(issueId, asConfig<OpenProjectConfig>(config), http);
      return parseIsoDuration(wp.spentTime);
    },

    // the activities allowed for time entries on this work package's project
    async getActivities(
      config: Record<string, unknown>,
      http: PluginHttp,
      ctx?: { issueId: string },
    ): Promise<{ id: number; name: string }[]> {
      if (!ctx) {
        return [];
      }
      const cfg = asConfig<OpenProjectConfig>(config);
      const res = await http.post<OpFormSchema<'activity'>>(
        `${getBaseUrl(cfg)}/api/v3/time_entries/form`,
        {
          _links: {
            workPackage: {
              href: apiPath(cfg, `/work_packages/${ctx.issueId}`),
              title: '',
            },
            self: { href: null },
          },
          id: 'new',
        },
      );
      return allowedValues(res, 'activity')
        .filter((a): a is { id: number; name: string } => a.id != null && !!a.name)
        .map(({ id, name }) => ({ id, name }));
    },
  },

  transitions: {
    // the statuses the workflow allows for this work package
    async getTransitions(
      issueId: string,
      config: Record<string, unknown>,
      http: PluginHttp,
    ): Promise<PluginIssueTransition[]> {
      const cfg = asConfig<OpenProjectConfig>(config);
      const wp = await getWorkPackage(issueId, cfg, http);
      const res = await http.post<OpFormSchema<'status'>>(
        `${workPackageApiUrl(cfg, issueId)}/form`,
        { lockVersion: wp.lockVersion, _links: {} },
      );
      return allowedValues(res, 'status')
        .filter((s) => s.id != null && !!s.name)
        .map((s) => ({ id: String(s.id), name: s.name as string }));
    },

    async transitionIssue(
      issueId: string,
      transitionId: string,
      config: Record<string, unknown>,
      http: PluginHttp,
      ctx: { trigger: 'start' | 'done' },
    ): Promise<string | null> {
      const cfg = asConfig<OpenProjectConfig>(config);
      const wp = await getWorkPackage(issueId, cfg, http);
      if (statusIdOf(wp) === transitionId) {
        return null;
      }
      // only on completion: a start must not reset the work package's progress
      const progress =
        ctx.trigger === 'done' && cfg.isSetProgressOnTaskDone
          ? toProgress(cfg.progressOnDone)
          : undefined;
      const updated = await http.patch<OpWorkPackage>(workPackageApiUrl(cfg, issueId), {
        lockVersion: wp.lockVersion,
        ...(progress !== undefined ? { percentageDone: progress } : {}),
        _links: { status: { href: apiPath(cfg, `/statuses/${transitionId}`) } },
      });
      return (updated && linkedName(updated, 'status')) || transitionId;
    },
  },

  async uploadAttachment(
    issueId: string,
    file: File,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<void> {
    const cfg = asConfig<OpenProjectConfig>(config);
    const dotIndex = file.name.lastIndexOf('.');
    const extension = dotIndex > 0 ? file.name.slice(dotIndex) : '';
    const fileName = [
      cfg.fileNamePrefix,
      `${formatDateTimeForFilename(new Date())}_${issueId}${extension}`,
    ]
      .filter(Boolean)
      .join('_');
    const formData = new FormData();
    formData.append('metadata', JSON.stringify({ fileName }));
    formData.append('file', file, file.name);
    await http.post(`${workPackageApiUrl(cfg, issueId)}/attachments`, formData, {
      timeout: UPLOAD_TIMEOUT_MS,
    });
  },
});
