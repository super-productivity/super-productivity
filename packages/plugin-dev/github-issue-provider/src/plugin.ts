import type {
  PluginFieldMapping,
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
  textMapping,
  tokenAuth,
} from '../../issue-provider-kit';

const DEFAULT_API_BASE = 'https://api.github.com';
const PER_PAGE = 100;
// GitHub's Search API caps results at 1,000 (10 pages of 100).
const MAX_PAGES = 10;

interface GithubConfig {
  repo: string;
  token?: string;
  apiBaseUrl?: string;
  filterUsername?: string;
  backlogQuery?: string;
  includePullRequests?: boolean;
}

interface GithubUser {
  login: string;
  avatar_url: string;
  html_url: string;
}

interface GithubLabel {
  name: string;
  description?: string;
  color?: string;
}

interface GithubMilestone {
  title: string;
  number: number;
  state: string;
}

interface GithubIssueResponse {
  id: number;
  number: number;
  title: string;
  body: string | null;
  html_url: string;
  url: string;
  state: string;
  locked: boolean;
  created_at: string;
  updated_at: string;
  closed_at: string | null;
  comments: number;
  user: GithubUser | null;
  assignee: GithubUser | null;
  labels: (string | GithubLabel)[];
  milestone: GithubMilestone | null;
  parent_issue_url?: string;
  pull_request?: { html_url: string };
}

interface GithubSearchResponse {
  total_count?: number;
  items: GithubIssueResponse[];
}

interface GithubCommentResponse {
  user: GithubUser | null;
  body: string;
  created_at: string;
  updated_at: string;
  html_url: string;
  author_association: string;
}

const parseRepo = (config: GithubConfig): { owner: string; repo: string } => {
  const raw = (config.repo || '').trim();
  const parts = raw.split('/');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    throw new Error(`Invalid repo format "${raw}". Expected "owner/repo".`);
  }
  return { owner: parts[0], repo: parts[1] };
};

const getApiBaseUrl = (config: GithubConfig): string =>
  (config.apiBaseUrl || '').trim().replace(/\/+$/, '') || DEFAULT_API_BASE;

const getIssueNumberForRepo = (
  issueUrl: string | undefined,
  cfg: GithubConfig,
): string | undefined => {
  if (!issueUrl) {
    return undefined;
  }
  try {
    const pathParts = new URL(issueUrl).pathname.split('/').filter(Boolean);
    const issuesIndex = pathParts.lastIndexOf('issues');
    const reposIndex = pathParts.lastIndexOf('repos', issuesIndex);
    const issueNumber = pathParts[issuesIndex + 1];
    if (
      reposIndex < 0 ||
      reposIndex + 3 !== issuesIndex ||
      !/^\d+$/.test(issueNumber || '')
    ) {
      return undefined;
    }
    const { owner, repo } = parseRepo(cfg);
    return pathParts[reposIndex + 1].toLowerCase() === owner.toLowerCase() &&
      pathParts[reposIndex + 2].toLowerCase() === repo.toLowerCase()
      ? issueNumber
      : undefined;
  } catch {
    return undefined;
  }
};

const getParentIssueId = (
  parentIssueUrl: string | undefined,
  cfg: GithubConfig,
): string | undefined => getIssueNumberForRepo(parentIssueUrl, cfg);

const mapSearchResult = (
  issue: GithubIssueResponse,
  cfg: GithubConfig,
): PluginSearchResult => {
  const parentId = getParentIssueId(issue.parent_issue_url, cfg);
  return {
    id: String(issue.number),
    title: `#${issue.number} ${issue.title}`,
    url: issue.html_url,
    status: issue.state,
    assignee: issue.assignee?.login,
    ...(parentId ? { parentId } : {}),
  };
};

const isAuthOrNotFoundError = (err: unknown): boolean => {
  if (typeof err === 'object' && err !== null && 'status' in err) {
    const status = (err as { status: unknown }).status;
    return status === 401 || status === 403 || status === 404;
  }
  return false;
};

// GitHub's search API requires parentheses percent-encoded, but
// encodeURIComponent leaves them intact (they're unreserved per RFC 3986).
// Unencoded parens cause HTTP 422 on queries like "(author:@me OR assignee:@me)".
// See https://github.com/super-productivity/super-productivity/issues/4913
const encodeGithubQuery = (query: string): string =>
  encodeURIComponent(query).replace(/\(/g, '%28').replace(/\)/g, '%29');

const getSearchPage = (
  cfg: GithubConfig,
  query: string,
  page: number,
  http: PluginHttp,
): Promise<GithubSearchResponse> => {
  const q = encodeGithubQuery(query);
  const url = `${getApiBaseUrl(cfg)}/search/issues?q=${q}&per_page=${PER_PAGE}&page=${page}&advanced_search=true`;
  return http.get<GithubSearchResponse>(url);
};

const searchFirstPage = async (
  cfg: GithubConfig,
  query: string,
  http: PluginHttp,
): Promise<PluginSearchResult[]> => {
  const response = await getSearchPage(cfg, query, 1, http);
  return (response.items || []).map((issue) => mapSearchResult(issue, cfg));
};

const searchAllPages = async (
  cfg: GithubConfig,
  query: string,
  http: PluginHttp,
): Promise<PluginSearchResult[]> => {
  const all: GithubIssueResponse[] = [];

  for (let page = 1; page <= MAX_PAGES; page++) {
    const response = await getSearchPage(cfg, query, page, http);
    const items = response.items || [];
    all.push(...items);
    if (
      items.length < PER_PAGE ||
      (typeof response.total_count === 'number' && all.length >= response.total_count)
    ) {
      break;
    }
  }

  return all.map((issue) => mapSearchResult(issue, cfg));
};

registerIssueProvider({
  configFields: [
    {
      key: 'repo',
      type: 'input',
      label: t('CFG.REPO'),
      required: true,
    },
    {
      key: 'token',
      type: 'password',
      label: t('CFG.TOKEN'),
      required: false,
    },
    {
      key: 'tokenHelp',
      type: 'link',
      label: t('CFG.HOW_TO_GET_TOKEN'),
      url: 'https://github.com/super-productivity/super-productivity/blob/master/docs/github-access-token-instructions.md',
    },
    {
      key: 'apiBaseUrl',
      type: 'input',
      label: t('CFG.API_BASE_URL'),
      required: false,
      advanced: true,
    },
    {
      key: 'filterUsername',
      type: 'input',
      label: t('CFG.FILTER_USERNAME'),
      required: false,
      advanced: true,
    },
    {
      key: 'backlogQuery',
      type: 'input',
      label: t('CFG.BACKLOG_QUERY'),
      required: false,
      advanced: true,
    },
    {
      key: 'includePullRequests',
      type: 'checkbox' as const,
      label: t('CFG.INCLUDE_PULL_REQUESTS'),
      advanced: true,
    },
  ],

  getHeaders: (config) => ({
    Accept: 'application/vnd.github.v3+json',
    ...tokenAuth(asConfig<GithubConfig>(config).token),
  }),

  async searchIssues(
    searchTerm: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginSearchResult[]> {
    const cfg = asConfig<GithubConfig>(config);
    const { owner, repo } = parseRepo(cfg);
    // Ensure we only search issues (not PRs) unless the user opted in via
    // config or explicitly typed an is: filter in their search term.
    const hasTypeFilter =
      searchTerm.includes('is:issue') || searchTerm.includes('is:pull-request');
    const typeFilter = hasTypeFilter || cfg.includePullRequests ? '' : ' is:issue';
    return searchFirstPage(cfg, `repo:${owner}/${repo}${typeFilter} ${searchTerm}`, http);
  },

  async getById(
    issueId: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginIssue> {
    const cfg = asConfig<GithubConfig>(config);
    const { owner, repo } = parseRepo(cfg);
    const issueUrl = `${getApiBaseUrl(cfg)}/repos/${owner}/${repo}/issues/${issueId}`;
    const issue = await http.get<GithubIssueResponse>(issueUrl);

    const labels = (issue.labels || []).map((l) => (typeof l === 'string' ? l : l.name));

    const result: PluginIssue = {
      // Core fields used by the adapter
      id: String(issue.number),
      title: issue.title,
      body: issue.body || '',
      url: issue.html_url,
      state: issue.state,
      lastUpdated: new Date(issue.updated_at).getTime(),
      assignee: issue.assignee?.login,
      labels,
      comments: [],

      // Extended fields for richer display
      number: issue.number,
      summary: `#${issue.number} ${issue.title}`,
      creator: issue.user?.login,
      creatorAvatarUrl: issue.user?.avatar_url,
      assigneeUrl: issue.assignee?.html_url,
      milestone: issue.milestone?.title,
      locked: issue.locked,
      isPullRequest: !!issue.pull_request,
      pullRequestUrl: issue.pull_request?.html_url,
      createdAt: new Date(issue.created_at).getTime(),
      closedAt: issue.closed_at ? new Date(issue.closed_at).getTime() : undefined,
    };

    // Fetch comments if any exist
    if (issue.comments > 0) {
      const commentsData = await http.get<GithubCommentResponse[]>(
        `${issueUrl}/comments?per_page=100`,
      );

      result.comments = commentsData.map((c) => ({
        author: c.user?.login || 'unknown',
        body: c.body || '',
        created: new Date(c.created_at).getTime(),
        avatarUrl: c.user?.avatar_url,
      }));

      // Smart lastUpdated: filter out own comments for update detection
      // (matches built-in GitHub provider's filterUsernameForIssueUpdates)
      if (cfg.filterUsername) {
        const otherComments = commentsData.filter(
          (c) => c.user?.login?.toLowerCase() !== cfg.filterUsername!.toLowerCase(),
        );
        if (otherComments.length > 0) {
          const latestOtherComment = Math.max(
            ...otherComments.map((c) => new Date(c.created_at).getTime()),
          );
          result.lastUpdated = Math.max(result.lastUpdated!, latestOtherComment);
        }
      }
    }

    return result;
  },

  getIssueLink(issueId: string, config: Record<string, unknown>): string {
    const { owner, repo } = parseRepo(asConfig<GithubConfig>(config));
    return `https://github.com/${owner}/${repo}/issues/${issueId}`;
  },

  async testConnection(
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<boolean> {
    const cfg = asConfig<GithubConfig>(config);
    const { owner, repo } = parseRepo(cfg);
    return canConnect(() => http.get(`${getApiBaseUrl(cfg)}/repos/${owner}/${repo}`));
  },

  async getNewIssuesForBacklog(
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginSearchResult[]> {
    const cfg = asConfig<GithubConfig>(config);
    const { owner, repo } = parseRepo(cfg);
    // `assignee:@me` requires an authenticated request; without a token the
    // GitHub Search API returns 422. Fall back to a token-less default so
    // public-repo auto-import works without credentials.
    const query =
      cfg.backlogQuery ||
      (cfg.token ? 'sort:updated state:open assignee:@me' : 'sort:updated state:open');
    const typeFilter = cfg.includePullRequests ? '' : ' is:issue';
    return searchAllPages(cfg, `repo:${owner}/${repo}${typeFilter} ${query}`, http);
  },

  async getSubTasks(
    issueId: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginSearchResult[]> {
    const cfg = asConfig<GithubConfig>(config);
    const { owner, repo } = parseRepo(cfg);
    const subIssues: GithubIssueResponse[] = [];
    for (let page = 1; ; page++) {
      const pageIssues = await http.get<GithubIssueResponse[]>(
        `${getApiBaseUrl(cfg)}/repos/${owner}/${repo}/issues/${issueId}/sub_issues?per_page=${PER_PAGE}&page=${page}`,
      );
      const issues = pageIssues || [];
      subIssues.push(...issues);
      if (issues.length < PER_PAGE) {
        break;
      }
    }
    return subIssues
      .filter((issue) => getIssueNumberForRepo(issue.url, cfg) === String(issue.number))
      .map((issue) => ({
        ...mapSearchResult(issue, cfg),
        parentId: String(issueId),
      }));
  },

  issueDisplay: [
    { field: 'summary', label: t('DISPLAY.SUMMARY'), type: 'link', linkField: 'url' },
    { field: 'state', label: t('DISPLAY.STATE'), type: 'text' },
    { field: 'assignee', label: t('DISPLAY.ASSIGNEE'), type: 'text', hideEmpty: true },
    { field: 'labels', label: t('DISPLAY.LABELS'), type: 'list', hideEmpty: true },
    { field: 'milestone', label: t('DISPLAY.MILESTONE'), type: 'text', hideEmpty: true },
    { field: 'creator', label: t('DISPLAY.CREATOR'), type: 'text', hideEmpty: true },
    { field: 'body', label: t('DISPLAY.DESCRIPTION'), type: 'markdown' },
  ],

  commentsConfig: COMMENTS_CONFIG,

  fieldMappings: [
    isDoneMapping(),
    {
      taskField: 'title',
      issueField: 'title',
      defaultDirection: 'pullOnly',
      toIssueValue: (
        taskValue: unknown,
        ctx: { issueId: string; issueNumber?: number },
      ): string => {
        const num = ctx.issueNumber ?? ctx.issueId;
        const str = taskValue as string;
        const prefix = `#${num} `;
        return str.startsWith(prefix) ? str.slice(prefix.length) : str;
      },
      toTaskValue: (
        issueValue: unknown,
        ctx: { issueId: string; issueNumber?: number },
      ): string => {
        const num = ctx.issueNumber ?? ctx.issueId;
        const str = issueValue as string;
        const prefix = `#${num} `;
        return str.startsWith(prefix) ? str : `${prefix}${str}`;
      },
    },
    textMapping('notes', 'body', 'off'),
  ] satisfies PluginFieldMapping[],

  async updateIssue(
    id: string,
    changes: Record<string, unknown>,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<void> {
    const cfg = asConfig<GithubConfig>(config);
    if (!cfg.token) {
      throw new Error(t('ERRORS.TOKEN_REQUIRED'));
    }
    const { owner, repo } = parseRepo(cfg);
    try {
      await http.patch(
        `${getApiBaseUrl(cfg)}/repos/${owner}/${repo}/issues/${id}`,
        changes,
      );
    } catch (e) {
      throw isAuthOrNotFoundError(e)
        ? new Error(t('ERRORS.INSUFFICIENT_PERMISSIONS'))
        : e;
    }
  },

  async createIssue(
    title: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<{ issueId: string; issueNumber: number; issueData: PluginIssue }> {
    const cfg = asConfig<GithubConfig>(config);
    if (!cfg.token) {
      throw new Error(t('ERRORS.TOKEN_REQUIRED'));
    }
    const { owner, repo } = parseRepo(cfg);
    let response: GithubIssueResponse;
    try {
      response = await http.post<GithubIssueResponse>(
        `${getApiBaseUrl(cfg)}/repos/${owner}/${repo}/issues`,
        { title },
      );
    } catch (e) {
      throw isAuthOrNotFoundError(e)
        ? new Error(t('ERRORS.INSUFFICIENT_PERMISSIONS'))
        : e;
    }
    return {
      issueId: String(response.number),
      issueNumber: response.number,
      issueData: {
        id: String(response.number),
        title: response.title,
        body: response.body || '',
        url: response.html_url,
        state: response.state,
        lastUpdated: new Date(response.updated_at).getTime(),
      },
    };
  },

  extractSyncValues: pickSyncValues('state', 'title', 'body'),
});
