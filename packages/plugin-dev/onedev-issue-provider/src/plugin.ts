import type {
  PluginHttp,
  PluginIssue,
  PluginSearchResult,
} from '@super-productivity/plugin-api';
import {
  asConfig,
  canConnect,
  COMMENTS_CONFIG,
  isDoneMapping,
  pickSyncValues,
  registerIssueProvider,
  t,
  toMs,
} from '../../issue-provider-kit';

// Read-only OneDev provider. The REST API lives under `/~api/`; list endpoints
// require `offset` and `count` (count <= 100). OneDev sends no CORS headers, so
// requests only work where the host bypasses CORS (desktop / native apps).

const API_PREFIX = '~api';
const PAGE_SIZE = 100; // OneDev rejects count > 100
const MAX_PAGES = 4; // 400 issues max per call, so huge servers can't stall a sync

// Only the default "Closed" state counts as done. Custom workflow states are
// deliberately not interpreted.
const CLOSED_STATE = 'Closed';

interface OneDevConfig {
  host?: string;
  token?: string;
  projectPath?: string;
}

// Shape as understood from OneDev's REST API; every field except `id` is
// treated as possibly missing because the schema differs between versions.
interface OneDevIssue {
  id: number;
  projectId?: number;
  number?: number;
  state?: string;
  title?: string;
  description?: string | null;
  submitDate?: string | number;
  submitterId?: number;
  lastActivity?: { date?: string | number } | null;
}

interface OneDevComment {
  id: number;
  issueId?: number;
  userId?: number;
  date?: string | number;
  content?: string | null;
}

interface OneDevProject {
  id: number;
  path?: string;
}

const hostOf = (cfg: OneDevConfig): string => {
  const host = (cfg.host || '').trim().replace(/\/+$/, '');
  if (!host) {
    throw new Error('OneDev host is not configured.');
  }
  return host;
};

const apiUrl = (cfg: OneDevConfig, path: string): string =>
  `${hostOf(cfg)}/${API_PREFIX}/${path}`;

// Token is sent as a Bearer header, which keeps it out of URLs and logs.
const oneDevHeaders = (cfg: OneDevConfig): Record<string, string> => ({
  accept: 'application/json',
  ...(cfg.token ? { Authorization: `Bearer ${cfg.token}` } : {}),
});

/** Quotes a value for OneDev's query language (double quotes, backslash escapes). */
export const quoteQueryValue = (value: string): string =>
  `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

const cleanPath = (cfg: OneDevConfig): string =>
  (cfg.projectPath || '').trim().replace(/^\/+|\/+$/g, '');

// Scoped to the configured project on the server, so a large server cannot fill
// the page limit with issues from other projects.
const buildSearchQuery = (cfg: OneDevConfig, term: string): string => {
  const trimmed = term.trim();
  const notClosed = `"Project" is ${quoteQueryValue(cleanPath(cfg))} and "State" is not ${quoteQueryValue(CLOSED_STATE)}`;
  if (!trimmed) {
    return notClosed;
  }
  const numeric = /^#?(\d+)$/.exec(trimmed);
  const titleCriterion = `"Title" contains ${quoteQueryValue(trimmed.replace(/^#/, ''))}`;
  const termCriterion = numeric
    ? `("Number" is ${quoteQueryValue(numeric[1])} or ${titleCriterion})`
    : titleCriterion;
  return `${notClosed} and ${termCriterion}`;
};

// OneDev reports errors as plain text. If a 2xx response is not the JSON array
// we expect, surface that text instead of failing with a confusing TypeError.
const expectArray = <T>(response: unknown, what: string): T[] => {
  if (Array.isArray(response)) {
    return response as T[];
  }
  const detail =
    typeof response === 'string' && response.trim() ? `: ${response.trim()}` : '';
  throw new Error(`Unexpected OneDev response for ${what}${detail}`);
};

const fetchIssuePages = async (
  cfg: OneDevConfig,
  http: PluginHttp,
  query: string,
): Promise<OneDevIssue[]> => {
  const projectId = await resolveProjectId(cfg, http);
  const byId = new Map<number, OneDevIssue>();
  for (let page = 0; page < MAX_PAGES; page++) {
    let batch: OneDevIssue[];
    try {
      batch = expectArray<OneDevIssue>(
        await http.get(apiUrl(cfg, 'issues'), {
          params: {
            query,
            offset: String(page * PAGE_SIZE),
            count: String(PAGE_SIZE),
          },
        }),
        'issues',
      );
    } catch (error) {
      if (page === 0) {
        throw error;
      }
      break; // later pages are best-effort
    }
    batch
      .filter((issue) => issue.projectId === undefined || issue.projectId === projectId)
      .forEach((issue) => byId.set(issue.id, issue));
    if (batch.length < PAGE_SIZE) {
      break;
    }
  }
  return [...byId.values()];
};

const resolveProjectId = async (cfg: OneDevConfig, http: PluginHttp): Promise<number> => {
  const path = cleanPath(cfg);
  if (!path) {
    throw new Error('OneDev project path is not configured.');
  }
  const projects = expectArray<OneDevProject>(
    await http.get(apiUrl(cfg, 'projects'), {
      params: {
        query: `"Path" is ${quoteQueryValue(path)}`,
        offset: '0',
        count: '1',
      },
    }),
    'projects',
  );
  const project = projects.find((p) => p.path === undefined || p.path === path);
  if (!project) {
    throw new Error(`OneDev project "${path}" was not found or is not accessible.`);
  }
  return project.id;
};

const issueUrl = (cfg: OneDevConfig, issue: OneDevIssue): string => {
  const path = cleanPath(cfg);
  return issue.number !== undefined
    ? `${hostOf(cfg)}/${path}/~issues/${issue.number}`
    : `${hostOf(cfg)}/~issues/${issue.id}`;
};

const mapSearchResult = (cfg: OneDevConfig, issue: OneDevIssue): PluginSearchResult => ({
  // The global issue id is what the REST API addresses; the per-project number
  // is only for display and links.
  id: String(issue.id),
  title:
    issue.number !== undefined ? `#${issue.number} ${issue.title}` : issue.title || '',
  url: issueUrl(cfg, issue),
  status: issue.state,
});

// Non-admin tokens cannot resolve users, so only the id is known.
const authorName = (userId: number | undefined): string =>
  userId === undefined ? 'unknown' : `User #${userId}`;

registerIssueProvider({
  configFields: [
    {
      key: 'host',
      type: 'input',
      label: t('CFG.HOST'),
      required: true,
    },
    {
      key: 'token',
      type: 'password',
      label: t('CFG.TOKEN'),
      required: true,
    },
    {
      key: 'tokenHelp',
      type: 'link',
      label: t('CFG.HOW_TO_GET_TOKEN'),
      url: 'https://docs.onedev.io/',
    },
    {
      key: 'projectPath',
      type: 'input',
      label: t('CFG.PROJECT_PATH'),
      required: true,
    },
  ],

  getHeaders: (config) => oneDevHeaders(asConfig<OneDevConfig>(config)),

  async searchIssues(
    searchTerm: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginSearchResult[]> {
    const cfg = asConfig<OneDevConfig>(config);
    const issues = await fetchIssuePages(cfg, http, buildSearchQuery(cfg, searchTerm));
    return issues.map((issue) => mapSearchResult(cfg, issue));
  },

  async getById(
    issueId: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginIssue> {
    const cfg = asConfig<OneDevConfig>(config);
    const id = encodeURIComponent(issueId);
    const issue = await http.get<OneDevIssue>(apiUrl(cfg, `issues/${id}`));
    if (!issue || typeof issue !== 'object') {
      throw new Error(`Unexpected OneDev response for issue ${issueId}`);
    }
    const comments = expectArray<OneDevComment>(
      // This endpoint takes no paging params (OneDev answers 406 if given any).
      await http.get(apiUrl(cfg, `issues/${id}/comments`)),
      'comments',
    );

    return {
      id: String(issue.id),
      title: issue.title || '',
      body: issue.description || '',
      url: issueUrl(cfg, issue),
      state: issue.state,
      lastUpdated: toMs(issue.lastActivity?.date ?? issue.submitDate),
      comments: comments.map((c) => ({
        author: authorName(c.userId),
        body: c.content || '',
        created: toMs(c.date),
      })),

      // Extended fields for richer display
      number: issue.number,
      summary:
        issue.number !== undefined ? `#${issue.number} ${issue.title}` : issue.title,
      createdAt: toMs(issue.submitDate),
    };
  },

  getIssueLink(issueId: string, config: Record<string, unknown>): string {
    const cfg = asConfig<OneDevConfig>(config);
    return `${hostOf(cfg)}/~issues/${encodeURIComponent(issueId)}`;
  },

  async testConnection(
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<boolean> {
    const cfg = asConfig<OneDevConfig>(config);
    return canConnect(() => resolveProjectId(cfg, http));
  },

  async getNewIssuesForBacklog(
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginSearchResult[]> {
    const cfg = asConfig<OneDevConfig>(config);
    const issues = await fetchIssuePages(cfg, http, buildSearchQuery(cfg, ''));
    return issues.map((issue) => mapSearchResult(cfg, issue));
  },

  issueDisplay: [
    { field: 'summary', label: t('DISPLAY.SUMMARY'), type: 'link', linkField: 'url' },
    { field: 'state', label: t('DISPLAY.STATE'), type: 'text' },
    { field: 'body', label: t('DISPLAY.DESCRIPTION'), type: 'markdown' },
  ],

  commentsConfig: COMMENTS_CONFIG,

  // Only "Closed" counts as done.
  doneStates: [CLOSED_STATE],

  // Read-only provider: pull-only mapping drives remote-update detection only.
  fieldMappings: [
    isDoneMapping({
      done: CLOSED_STATE,
      open: 'Open',
      isDone: (value) => value === CLOSED_STATE,
    }),
  ],

  extractSyncValues: pickSyncValues('state', 'title', 'body'),
});
