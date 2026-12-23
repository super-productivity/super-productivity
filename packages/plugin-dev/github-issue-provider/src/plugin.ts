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
  includeDiscussions?: boolean;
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

interface GithubGraphqlResponse<T> {
  data?: T;
  errors?: { message: string }[];
}

interface GithubDiscussionCommentResponse {
  author: { login: string; avatarUrl: string } | null;
  body: string;
  createdAt: string;
  replies?: { nodes: GithubDiscussionCommentResponse[] };
}

interface GithubDiscussionResponse {
  id: string;
  number: number;
  title: string;
  body: string;
  url: string;
  closed: boolean;
  createdAt: string;
  updatedAt: string;
  closedAt: string | null;
  author: { login: string; avatarUrl: string } | null;
  comments?: { nodes: GithubDiscussionCommentResponse[] };
}

interface GithubDiscussionSearchResponse {
  search: {
    nodes: (GithubDiscussionResponse | null)[];
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
  };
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

const mapSearchResult = (issue: GithubIssueResponse): PluginSearchResult => ({
  id: String(issue.number),
  title: `#${issue.number} ${issue.title}`,
  url: issue.html_url,
  status: issue.state,
  assignee: issue.assignee?.login,
});

const isAuthOrNotFoundError = (err: unknown): boolean => {
  if (typeof err === 'object' && err !== null && 'status' in err) {
    const status = (err as { status: unknown }).status;
    return status === 401 || status === 403 || status === 404;
  }
  return false;
};

const DISCUSSION_ID_PREFIX = 'discussion:';

const getDiscussionNumber = (id: string): number | undefined => {
  const match = /^discussion:(\d+)$/.exec(id);
  return match ? Number(match[1]) : undefined;
};

const isDiscussionId = (id: string): boolean => id.startsWith(DISCUSSION_ID_PREFIX);

const getGraphqlApiUrl = (config: GithubConfig): string => {
  const apiBaseUrl = getApiBaseUrl(config);
  return /\/api\/v3$/i.test(apiBaseUrl)
    ? apiBaseUrl.replace(/\/api\/v3$/i, '/api/graphql')
    : `${apiBaseUrl}/graphql`;
};

const getWebBaseUrl = (config: GithubConfig): string =>
  getApiBaseUrl(config) === DEFAULT_API_BASE
    ? 'https://github.com'
    : getApiBaseUrl(config).replace(/\/api\/v3$/i, '');

const DISCUSSION_SEARCH_QUERY = `
  query SearchDiscussions($query: String!, $first: Int!, $after: String) {
    search(query: $query, type: DISCUSSION, first: $first, after: $after) {
      pageInfo { hasNextPage endCursor }
      nodes {
        ... on Discussion {
          number title url closed body createdAt updatedAt closedAt
          author { login avatarUrl }
        }
      }
    }
  }
`;

const DISCUSSION_DETAIL_QUERY = `
  query GetDiscussion($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      discussion(number: $number) {
        id number title url closed body createdAt updatedAt closedAt
        author { login avatarUrl }
        comments(first: 100) {
          nodes {
            body createdAt author { login avatarUrl }
            replies(first: 100) {
              nodes { body createdAt author { login avatarUrl } }
            }
          }
        }
      }
    }
  }
`;

const DISCUSSION_NODE_ID_QUERY = `
  query GetDiscussionNodeId($owner: String!, $repo: String!, $number: Int!) {
    repository(owner: $owner, name: $repo) {
      discussion(number: $number) { id closed }
    }
  }
`;

const UPDATE_DISCUSSION_MUTATION = `
  mutation UpdateDiscussion($input: UpdateDiscussionInput!) {
    updateDiscussion(input: $input) { discussion { id } }
  }
`;

const CLOSE_DISCUSSION_MUTATION = `
  mutation CloseDiscussion($input: CloseDiscussionInput!) {
    closeDiscussion(input: $input) { discussion { id } }
  }
`;

const REOPEN_DISCUSSION_MUTATION = `
  mutation ReopenDiscussion($input: ReopenDiscussionInput!) {
    reopenDiscussion(input: $input) { discussion { id } }
  }
`;

const githubGraphql = async <T>(
  config: GithubConfig,
  query: string,
  variables: Record<string, unknown>,
  http: PluginHttp,
): Promise<T> => {
  if (!config.token) {
    throw new Error(t('ERRORS.TOKEN_REQUIRED'));
  }

  let response: GithubGraphqlResponse<T>;
  try {
    response = await http.post<GithubGraphqlResponse<T>>(getGraphqlApiUrl(config), {
      query,
      variables,
    });
  } catch (err) {
    if (isAuthOrNotFoundError(err)) {
      throw new Error(t('ERRORS.INSUFFICIENT_PERMISSIONS'));
    }
    throw err;
  }

  if (response.errors?.length) {
    const messages = response.errors.map((error) => error.message);
    if (
      messages.some((message) =>
        /permission|resource not accessible|must be authenticated/i.test(message),
      )
    ) {
      throw new Error(t('ERRORS.INSUFFICIENT_PERMISSIONS'));
    }
    throw new Error(messages.join('; '));
  }
  if (!response.data) {
    throw new Error(t('ERRORS.GITHUB_GRAPHQL_NO_DATA'));
  }
  return response.data;
};

const mapDiscussionSearchResult = (
  discussion: GithubDiscussionResponse,
): PluginSearchResult => ({
  id: `${DISCUSSION_ID_PREFIX}${discussion.number}`,
  title: `#${discussion.number} ${discussion.title}`,
  url: discussion.url,
  status: discussion.closed ? 'closed' : 'open',
});

const mapDiscussionComments = (
  discussion: GithubDiscussionResponse,
): NonNullable<PluginIssue['comments']> => {
  const comments: NonNullable<PluginIssue['comments']> = [];
  const addComment = (comment: GithubDiscussionCommentResponse): void => {
    comments.push({
      author: comment.author?.login || 'unknown',
      body: comment.body,
      created: new Date(comment.createdAt).getTime(),
      avatarUrl: comment.author?.avatarUrl,
    });
    comment.replies?.nodes.forEach(addComment);
  };
  discussion.comments?.nodes.forEach(addComment);
  return comments;
};

const mapDiscussion = (discussion: GithubDiscussionResponse): PluginIssue => ({
  id: `${DISCUSSION_ID_PREFIX}${discussion.number}`,
  title: discussion.title,
  body: discussion.body,
  url: discussion.url,
  state: discussion.closed ? 'closed' : 'open',
  lastUpdated: new Date(discussion.updatedAt).getTime(),
  comments: mapDiscussionComments(discussion),
  number: discussion.number,
  summary: `#${discussion.number} ${discussion.title}`,
  creator: discussion.author?.login,
  creatorAvatarUrl: discussion.author?.avatarUrl,
  isPullRequest: false,
  createdAt: new Date(discussion.createdAt).getTime(),
  closedAt: discussion.closedAt ? new Date(discussion.closedAt).getTime() : undefined,
});

const searchDiscussions = async (
  config: GithubConfig,
  query: string,
  http: PluginHttp,
  fetchAllPages = false,
): Promise<PluginSearchResult[]> => {
  const discussions: GithubDiscussionResponse[] = [];
  const pageLimit = fetchAllPages ? MAX_PAGES : 1;
  let after: string | null = null;

  for (let page = 0; page < pageLimit; page++) {
    const response: GithubDiscussionSearchResponse =
      await githubGraphql<GithubDiscussionSearchResponse>(
        config,
        DISCUSSION_SEARCH_QUERY,
        { query, first: PER_PAGE, after },
        http,
      );
    discussions.push(
      ...response.search.nodes.filter(
        (discussion): discussion is GithubDiscussionResponse => discussion !== null,
      ),
    );
    if (!fetchAllPages || !response.search.pageInfo.hasNextPage) {
      break;
    }
    after = response.search.pageInfo.endCursor;
    if (!after) {
      break;
    }
  }

  return discussions.map(mapDiscussionSearchResult);
};

const toDiscussionQuery = (query: string): string =>
  query
    .replace(/\bassignee:\S+/gi, '')
    .replace(
      /\bstate:(open|closed)\b/gi,
      (_match, state: string) => `is:${state.toLowerCase()}`,
    )
    .trim();

const updateDiscussion = async (
  config: GithubConfig,
  owner: string,
  repo: string,
  number: number,
  changes: Record<string, unknown>,
  http: PluginHttp,
): Promise<void> => {
  const response = await githubGraphql<{
    repository: { discussion: { id: string; closed: boolean } | null } | null;
  }>(config, DISCUSSION_NODE_ID_QUERY, { owner, repo, number }, http);
  const discussion = response.repository?.discussion;
  if (!discussion) {
    throw new Error(t('ERRORS.DISCUSSION_NOT_FOUND'));
  }
  const discussionId = discussion.id;

  const input: Record<string, unknown> = { discussionId };
  if (typeof changes['title'] === 'string') {
    input['title'] = changes['title'];
  }
  if (typeof changes['body'] === 'string') {
    input['body'] = changes['body'];
  }
  if (Object.keys(input).length > 1) {
    await githubGraphql(config, UPDATE_DISCUSSION_MUTATION, { input }, http);
  }

  const state =
    typeof changes['state'] === 'string' ? changes['state'].toLowerCase() : '';
  if (state === 'closed' && !discussion.closed) {
    await githubGraphql(
      config,
      CLOSE_DISCUSSION_MUTATION,
      { input: { discussionId } },
      http,
    );
  } else if (state === 'open' && discussion.closed) {
    await githubGraphql(
      config,
      REOPEN_DISCUSSION_MUTATION,
      { input: { discussionId } },
      http,
    );
  }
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
  return (response.items || []).map(mapSearchResult);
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

  return all.map(mapSearchResult);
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
    {
      key: 'includeDiscussions',
      type: 'checkbox' as const,
      label: t('CFG.INCLUDE_DISCUSSIONS'),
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
    const hasDiscussionFilter = /\bis:discussion\b/i.test(searchTerm);
    if (cfg.includeDiscussions || hasDiscussionFilter) {
      if (!cfg.token) {
        throw new Error(t('ERRORS.TOKEN_REQUIRED'));
      }
    }
    if (hasDiscussionFilter) {
      return searchDiscussions(
        cfg,
        `repo:${owner}/${repo} ${toDiscussionQuery(searchTerm)}`.trim(),
        http,
      );
    }
    // Ensure we only search issues (not PRs) unless the user opted in via
    // config or explicitly typed an is: filter in their search term.
    const hasTypeFilter =
      searchTerm.includes('is:issue') || searchTerm.includes('is:pull-request');
    const typeFilter = hasTypeFilter || cfg.includePullRequests ? '' : ' is:issue';
    const issues = await searchFirstPage(
      cfg,
      `repo:${owner}/${repo}${typeFilter} ${searchTerm}`,
      http,
    );
    if (!cfg.includeDiscussions) {
      return issues;
    }
    const discussions = await searchDiscussions(
      cfg,
      `repo:${owner}/${repo} ${toDiscussionQuery(searchTerm)}`.trim(),
      http,
    );
    return [...issues, ...discussions];
  },

  async getById(
    issueId: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginIssue> {
    const cfg = asConfig<GithubConfig>(config);
    const { owner, repo } = parseRepo(cfg);
    if (isDiscussionId(issueId)) {
      const number = getDiscussionNumber(issueId);
      if (number === undefined) {
        throw new Error(t('ERRORS.DISCUSSION_NOT_FOUND'));
      }
      const response = await githubGraphql<{
        repository: { discussion: GithubDiscussionResponse | null } | null;
      }>(cfg, DISCUSSION_DETAIL_QUERY, { owner, repo, number }, http);
      const discussion = response.repository?.discussion;
      if (!discussion) {
        throw new Error(t('ERRORS.DISCUSSION_NOT_FOUND'));
      }

      const result = mapDiscussion(discussion);
      if (cfg.filterUsername) {
        const otherComments = (result.comments || []).filter(
          (comment) => comment.author.toLowerCase() !== cfg.filterUsername!.toLowerCase(),
        );
        if (otherComments.length > 0) {
          const latestOtherComment = Math.max(
            ...otherComments.map((comment) => comment.created),
          );
          result.lastUpdated = Math.max(result.lastUpdated!, latestOtherComment);
        }
      }
      return result;
    }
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
    const cfg = asConfig<GithubConfig>(config);
    const { owner, repo } = parseRepo(cfg);
    const discussionNumber = getDiscussionNumber(issueId);
    if (isDiscussionId(issueId) && discussionNumber === undefined) {
      return '';
    }
    const typePath = discussionNumber === undefined ? 'issues' : 'discussions';
    const number = discussionNumber ?? issueId;
    return `${getWebBaseUrl(cfg)}/${owner}/${repo}/${typePath}/${number}`;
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
    if (cfg.includeDiscussions && !cfg.token) {
      throw new Error(t('ERRORS.TOKEN_REQUIRED'));
    }
    // `assignee:@me` requires an authenticated request; without a token the
    // GitHub Search API returns 422. Fall back to a token-less default so
    // public-repo auto-import works without credentials.
    const query =
      cfg.backlogQuery ||
      (cfg.token ? 'sort:updated state:open assignee:@me' : 'sort:updated state:open');
    const typeFilter = cfg.includePullRequests ? '' : ' is:issue';
    const issues = await searchAllPages(
      cfg,
      `repo:${owner}/${repo}${typeFilter} ${query}`,
      http,
    );
    if (!cfg.includeDiscussions) {
      return issues;
    }
    const discussions = await searchDiscussions(
      cfg,
      `repo:${owner}/${repo} ${toDiscussionQuery(query)}`.trim(),
      http,
      true,
    );
    return [...issues, ...discussions];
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
    if (isDiscussionId(id)) {
      const number = getDiscussionNumber(id);
      if (number === undefined) {
        throw new Error(t('ERRORS.DISCUSSION_NOT_FOUND'));
      }
      await updateDiscussion(cfg, owner, repo, number, changes, http);
      return;
    }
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
