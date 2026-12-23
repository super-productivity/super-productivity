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
  parent_issue_url?: string;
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
});

describe('GitHub Plugin - sub-issues', () => {
  it('maps the parent of a same-repository sub-issue', async () => {
    const subIssue = {
      ...makeIssue(2),
      parent_issue_url: 'https://api.github.com/repos/org/repo/issues/1',
    };
    const { http } = makeSearchHttp([[subIssue]]);

    const result = await definition.searchIssues('', cfg, http);

    expect(result[0]).toMatchObject({ id: '2', parentId: '1' });
  });

  it('does not map a parent from another repository', async () => {
    const subIssue = {
      ...makeIssue(2),
      parent_issue_url: 'https://api.github.com/repos/org/another-repo/issues/1',
    };
    const { http } = makeSearchHttp([[subIssue]]);

    const result = await definition.searchIssues('', cfg, http);

    expect(result[0]).not.toHaveProperty('parentId');
  });

  it('returns the parent’s direct sub-issues with their parent id', async () => {
    const get = vi.fn().mockResolvedValue([makeIssue(2)]);
    const http = { get } as unknown as PluginHttp;

    const result = await definition.getSubTasks!('1', cfg, http);

    expect(get).toHaveBeenCalledWith(
      'https://api.github.com/repos/org/repo/issues/1/sub_issues?per_page=100&page=1',
    );
    expect(result).toMatchObject([{ id: '2', parentId: '1' }]);
  });

  it('paginates sub-issues in full pages', async () => {
    const get = vi.fn((url: string) =>
      Promise.resolve(url.endsWith('page=1') ? makeRange(1, 100) : makeRange(101, 1)),
    );
    const http = { get } as unknown as PluginHttp;

    const result = await definition.getSubTasks!('500', cfg, http);

    expect(get).toHaveBeenCalledTimes(2);
    expect(get.mock.calls.map(([url]) => url)).toEqual([
      'https://api.github.com/repos/org/repo/issues/500/sub_issues?per_page=100&page=1',
      'https://api.github.com/repos/org/repo/issues/500/sub_issues?per_page=100&page=2',
    ]);
    expect(result).toHaveLength(101);
    expect(result[100]).toMatchObject({ id: '101', parentId: '500' });
  });

  it('ignores sub-issues from another repository', async () => {
    const subIssue = {
      ...makeIssue(2),
      url: 'https://api.github.com/repos/org/another-repo/issues/2',
      html_url: 'https://github.com/org/another-repo/issues/2',
    };
    const http = { get: vi.fn().mockResolvedValue([subIssue]) } as unknown as PluginHttp;

    const result = await definition.getSubTasks!('1', cfg, http);

    expect(result).toEqual([]);
  });
});
