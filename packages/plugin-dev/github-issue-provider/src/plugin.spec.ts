import { describe, it, expect, beforeAll, vi } from 'vitest';
import type {
  IssueProviderPluginDefinition,
  PluginHttp,
} from '@super-productivity/plugin-api';

let definition: IssueProviderPluginDefinition;

beforeAll(async () => {
  (globalThis as unknown as { PluginAPI: unknown }).PluginAPI = {
    registerIssueProvider: vi.fn((def: IssueProviderPluginDefinition) => {
      definition = def;
    }),
    translate: (key: string) => key,
  };
  await import('./plugin');
});

interface GithubIssueFixture {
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
  user: null;
  assignee: { login: string; avatar_url: string; html_url: string } | null;
  labels: [];
  milestone: null;
}

interface GithubDiscussionCommentFixture {
  author: { login: string; avatarUrl: string } | null;
  body: string;
  createdAt: string;
  replies?: { nodes: GithubDiscussionCommentFixture[] };
}

interface GithubDiscussionFixture {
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
  comments: { totalCount: number; nodes: GithubDiscussionCommentFixture[] };
}

interface GithubGraphqlRequest {
  query: string;
  variables: Record<string, unknown>;
}

const makeIssue = (n: number): GithubIssueFixture => ({
  id: n,
  number: n,
  title: `Issue ${n}`,
  body: null,
  html_url: `https://github.com/org/repo/issues/${n}`,
  url: `https://api.github.com/repos/org/repo/issues/${n}`,
  state: 'open',
  locked: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
  closed_at: null,
  comments: 0,
  user: null,
  assignee: null,
  labels: [],
  milestone: null,
});

const makeDiscussion = (n: number): GithubDiscussionFixture => ({
  id: `discussion-node-${n}`,
  number: n,
  title: `Discussion ${n}`,
  body: `Body ${n}`,
  url: `https://github.com/org/repo/discussions/${n}`,
  closed: false,
  createdAt: '2026-01-01T00:00:00Z',
  updatedAt: '2026-01-02T00:00:00Z',
  closedAt: null,
  author: { login: 'owner', avatarUrl: 'https://github.com/owner.png' },
  comments: { totalCount: 0, nodes: [] },
});

const makeRange = (start: number, count: number): GithubIssueFixture[] =>
  Array.from({ length: count }, (_, i) => makeIssue(start + i));

const makeSearchHttp = (
  pages: GithubIssueFixture[][],
  totalCount?: number,
): { http: PluginHttp; urls: string[] } => {
  const urls: string[] = [];
  const total = totalCount ?? pages.reduce((sum, p) => sum + p.length, 0);
  const http = {
    get: vi.fn(async (url: string) => {
      urls.push(url);
      const match = /[?&]page=(\d+)/.exec(url);
      const pageIdx = match ? Number(match[1]) - 1 : 0;
      return {
        total_count: total,
        items: pages[pageIdx] ?? [],
      };
    }),
  } as unknown as PluginHttp;
  return { http, urls };
};

const cfg = { repo: 'org/repo', token: 'tkn' };

describe('GitHub Plugin - getNewIssuesForBacklog pagination', () => {
  it('fetches a single page when fewer than 100 items are returned', async () => {
    const { http, urls } = makeSearchHttp([makeRange(1, 25)]);

    const result = await definition.getNewIssuesForBacklog!(cfg, http);

    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('per_page=100');
    expect(urls[0]).toContain('page=1');
    expect(result).toHaveLength(25);
    expect(result[0].id).toBe('1');
    expect(result[24].id).toBe('25');
  });

  it('stops after a full page when total_count is reached', async () => {
    const { http, urls } = makeSearchHttp([makeRange(1, 100)], 100);

    const result = await definition.getNewIssuesForBacklog!(cfg, http);

    expect(urls).toHaveLength(1);
    expect(result).toHaveLength(100);
  });

  it('paginates across multiple full pages until total_count is reached', async () => {
    const { http, urls } = makeSearchHttp([makeRange(1, 100), makeRange(101, 100)], 200);

    const result = await definition.getNewIssuesForBacklog!(cfg, http);

    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain('page=1');
    expect(urls[1]).toContain('page=2');
    expect(result).toHaveLength(200);
    expect(result[0].title).toBe('#1 Issue 1');
    expect(result[199].title).toBe('#200 Issue 200');
  });

  it('paginates across multiple pages and stops on a short final page', async () => {
    const { http, urls } = makeSearchHttp(
      [makeRange(1, 100), makeRange(101, 100), makeRange(201, 35)],
      235,
    );

    const result = await definition.getNewIssuesForBacklog!(cfg, http);

    expect(urls).toHaveLength(3);
    expect(urls[2]).toContain('page=3');
    expect(result).toHaveLength(235);
    expect(result[234].id).toBe('235');
  });

  it('caps pagination at GitHub search API 1,000-result limit (10 pages)', async () => {
    const pages = Array.from({ length: 12 }, (_, i) => makeRange(i * 100 + 1, 100));
    const { http, urls } = makeSearchHttp(pages, 1500);

    const result = await definition.getNewIssuesForBacklog!(cfg, http);

    expect(urls).toHaveLength(10);
    expect(urls[9]).toContain('page=10');
    expect(result).toHaveLength(1000);
    expect(result[999].id).toBe('1000');
  });
});

describe('GitHub Plugin - searchIssues', () => {
  it('fetches only the first 100 search results', async () => {
    const { http, urls } = makeSearchHttp([makeRange(1, 100), makeRange(101, 40)], 140);

    const result = await definition.searchIssues('bug', cfg, http);

    expect(urls).toHaveLength(1);
    expect(urls[0]).toContain('per_page=100');
    expect(urls[0]).toContain('page=1');
    expect(result).toHaveLength(100);
    expect(result[99].title).toBe('#100 Issue 100');
  });

  it('includes discussions when enabled and keeps their IDs distinct', async () => {
    const discussion = makeDiscussion(7);
    const get = vi.fn(async () => ({ total_count: 1, items: [makeIssue(1)] }));
    const post = vi.fn(async (_url: string, _body: unknown) => ({
      data: {
        search: {
          discussionCount: 1,
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [discussion],
        },
      },
    }));
    const http = { get, post } as unknown as PluginHttp;

    const result = await definition.searchIssues(
      'planning',
      { ...cfg, includeDiscussions: true },
      http,
    );

    expect(result.map(({ id }) => id)).toEqual(['1', 'discussion:7']);
    expect(result[1].title).toBe('#7 Discussion 7');
    expect(post).toHaveBeenCalledWith(
      'https://api.github.com/graphql',
      expect.objectContaining({
        query: expect.stringContaining('type: DISCUSSION'),
        variables: expect.objectContaining({ query: 'repo:org/repo planning' }),
      }),
    );
  });

  it('searches only discussions when the search term explicitly asks for them', async () => {
    const discussion = makeDiscussion(7);
    const get = vi.fn();
    const post = vi.fn(async () => ({
      data: {
        search: {
          discussionCount: 1,
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [discussion],
        },
      },
    }));
    const http = { get, post } as unknown as PluginHttp;

    const result = await definition.searchIssues('planning is:discussion', cfg, http);

    expect(get).not.toHaveBeenCalled();
    expect(result.map(({ id }) => id)).toEqual(['discussion:7']);
  });

  it('uses the enterprise GraphQL endpoint and links discussions on the configured host', async () => {
    const config = {
      ...cfg,
      apiBaseUrl: 'https://github.example.com/api/v3',
      includeDiscussions: true,
    };
    const get = vi.fn(async () => ({ total_count: 0, items: [] }));
    const post = vi.fn(async () => ({
      data: {
        search: {
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [makeDiscussion(7)],
        },
      },
    }));
    const http = { get, post } as unknown as PluginHttp;

    await definition.searchIssues('planning', config, http);

    expect(post).toHaveBeenCalledWith(
      'https://github.example.com/api/graphql',
      expect.any(Object),
    );
    expect(definition.getIssueLink('discussion:7', config)).toBe(
      'https://github.example.com/org/repo/discussions/7',
    );
  });

  it('requires a token before searching discussions', async () => {
    const http = { get: vi.fn(), post: vi.fn() } as unknown as PluginHttp;

    await expect(
      definition.searchIssues(
        'planning',
        { repo: 'org/repo', includeDiscussions: true },
        http,
      ),
    ).rejects.toThrow('ERRORS.TOKEN_REQUIRED');
  });
});

describe('GitHub Plugin - Discussions', () => {
  it('includes open discussions in the backlog without applying the issue-only assignee filter', async () => {
    const get = vi.fn(async () => ({ total_count: 0, items: [] }));
    const post = vi.fn(async (_url: string, _body: unknown) => ({
      data: {
        search: {
          discussionCount: 1,
          pageInfo: { hasNextPage: false, endCursor: null },
          nodes: [makeDiscussion(7)],
        },
      },
    }));
    const http = { get, post } as unknown as PluginHttp;

    const result = await definition.getNewIssuesForBacklog!(
      { ...cfg, includeDiscussions: true },
      http,
    );

    const request = post.mock.calls[0][1] as GithubGraphqlRequest;
    expect(result.map(({ id }) => id)).toEqual(['discussion:7']);
    expect(request.variables['query']).toBe('repo:org/repo sort:updated is:open');
  });

  it('paginates discussion backlog results with GraphQL cursors', async () => {
    const get = vi.fn(async () => ({ total_count: 0, items: [] }));
    const post = vi.fn(async (_url: string, body: unknown) => {
      const request = body as GithubGraphqlRequest;
      const isFirstPage = request.variables['after'] === null;
      return {
        data: {
          search: {
            pageInfo: isFirstPage
              ? { hasNextPage: true, endCursor: 'cursor-1' }
              : { hasNextPage: false, endCursor: null },
            nodes: [makeDiscussion(isFirstPage ? 7 : 8)],
          },
        },
      };
    });
    const http = { get, post } as unknown as PluginHttp;

    const result = await definition.getNewIssuesForBacklog!(
      { ...cfg, includeDiscussions: true },
      http,
    );

    expect(result.map(({ id }) => id)).toEqual(['discussion:7', 'discussion:8']);
    expect(
      post.mock.calls.map(
        ([, body]) => (body as GithubGraphqlRequest).variables['after'],
      ),
    ).toEqual([null, 'cursor-1']);
  });

  it('loads discussion details and flattens threaded comments', async () => {
    const discussion = {
      ...makeDiscussion(7),
      comments: {
        totalCount: 2,
        nodes: [
          {
            author: { login: 'reader', avatarUrl: 'https://github.com/reader.png' },
            body: 'Top-level comment',
            createdAt: '2026-01-03T00:00:00Z',
            replies: {
              nodes: [
                {
                  author: { login: 'owner', avatarUrl: 'https://github.com/owner.png' },
                  body: 'Reply',
                  createdAt: '2026-01-04T00:00:00Z',
                },
              ],
            },
          },
        ],
      },
    };
    const post = vi.fn(async () => ({
      data: { repository: { discussion } },
    }));
    const http = { post } as unknown as PluginHttp;

    const result = await definition.getById('discussion:7', cfg, http);

    expect(result).toMatchObject({
      id: 'discussion:7',
      number: 7,
      title: 'Discussion 7',
      body: 'Body 7',
      url: 'https://github.com/org/repo/discussions/7',
      state: 'open',
      creator: 'owner',
    });
    expect(result.comments?.map(({ body }) => body)).toEqual([
      'Top-level comment',
      'Reply',
    ]);
  });

  it('routes links and title/body/state edits through GraphQL', async () => {
    const post = vi.fn(async (_url: string, body: unknown) => {
      const request = body as GithubGraphqlRequest;
      if (request.query.includes('discussion(number:')) {
        return {
          data: {
            repository: { discussion: { id: 'discussion-node-7', closed: false } },
          },
        };
      }
      if (request.query.includes('updateDiscussion')) {
        return {
          data: { updateDiscussion: { discussion: { id: 'discussion-node-7' } } },
        };
      }
      return { data: { closeDiscussion: { discussion: { id: 'discussion-node-7' } } } };
    });
    const http = { post } as unknown as PluginHttp;

    await definition.updateIssue!(
      'discussion:7',
      { title: 'New title', body: 'New body', state: 'closed' },
      cfg,
      http,
    );

    expect(definition.getIssueLink('discussion:7', cfg)).toBe(
      'https://github.com/org/repo/discussions/7',
    );
    expect(definition.getIssueLink('42', cfg)).toBe(
      'https://github.com/org/repo/issues/42',
    );
    expect(post).toHaveBeenCalledTimes(3);
    expect((post.mock.calls[1][1] as GithubGraphqlRequest).variables).toEqual({
      input: { discussionId: 'discussion-node-7', title: 'New title', body: 'New body' },
    });
    expect((post.mock.calls[2][1] as GithubGraphqlRequest).query).toContain(
      'closeDiscussion',
    );
  });

  it('does not reopen an already-open discussion', async () => {
    const post = vi.fn(async () => ({
      data: { repository: { discussion: { id: 'discussion-node-7', closed: false } } },
    }));
    const http = { post } as unknown as PluginHttp;

    await definition.updateIssue!('discussion:7', { state: 'open' }, cfg, http);

    expect(post).toHaveBeenCalledTimes(1);
  });
});
