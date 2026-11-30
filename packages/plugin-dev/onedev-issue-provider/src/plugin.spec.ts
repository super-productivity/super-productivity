import { describe, it, expect, beforeAll, vi } from 'vitest';
import type {
  IssueProviderPluginDefinition,
  PluginHttp,
  PluginHttpOptions,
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

// ---------------------------------------------------------------------------
// FIXTURES: hand-written to match the response shape of a real OneDev server
// (`/~api/issues`, `/~api/issues/{id}/comments`, `/~api/projects`), checked against a
// local OneDev instance. Hosts, ids, names and text are made up.
// ---------------------------------------------------------------------------
const CONFIG = {
  host: 'https://onedev.example.test',
  token: 'fixture-token',
  projectPath: 'acme/web-app',
};
const PROJECT_FIXTURE = { id: 7, path: 'acme/web-app', name: 'web-app' };

const makeIssue = (globalId: number, overrides: Record<string, unknown> = {}) => ({
  id: globalId,
  projectId: 7,
  number: globalId - 1000,
  state: 'Open',
  title: `Fixture issue ${globalId - 1000}`,
  description: `Description of ${globalId - 1000}`,
  submitDate: '2026-03-01T10:00:00.000+00:00',
  submitterId: 3,
  lastActivity: { date: '2026-03-05T12:30:00.000+00:00' },
  ...overrides,
});

const COMMENT_FIXTURES = [
  {
    id: 501,
    issueId: 1042,
    userId: 3,
    date: '2026-03-02T08:00:00.000+00:00',
    content: 'First comment',
  },
  {
    id: 502,
    issueId: 1042,
    userId: 12,
    date: '2026-03-03T09:15:00.000+00:00',
    content: 'Second comment',
  },
];

type Call = { url: string; params: Record<string, string> };

/** Routes by URL; `issuePages` are served by the `offset` param. */
const makeHttp = (
  opts: {
    projects?: unknown;
    issuePages?: unknown[][];
    issue?: unknown;
    comments?: unknown;
    failIssuesFromOffset?: number;
  } = {},
): { http: PluginHttp; calls: Call[] } => {
  const calls: Call[] = [];
  const http = {
    get: vi.fn(async (url: string, o?: PluginHttpOptions) => {
      const params = o?.params ?? {};
      calls.push({ url, params });
      if (url.endsWith('/~api/projects')) {
        return opts.projects ?? [PROJECT_FIXTURE];
      }
      if (url.endsWith('/~api/issues')) {
        const offset = Number(params['offset']);
        if (
          opts.failIssuesFromOffset !== undefined &&
          offset >= opts.failIssuesFromOffset
        ) {
          throw new Error('Request failed');
        }
        return (opts.issuePages ?? [[]])[offset / 100] ?? [];
      }
      if (url.endsWith('/comments')) {
        return opts.comments ?? [];
      }
      return opts.issue;
    }),
  } as unknown as PluginHttp;
  return { http, calls };
};

const issueCalls = (calls: Call[]): Call[] =>
  calls.filter((c) => c.url.endsWith('/~api/issues'));

describe('OneDev Plugin - config and headers', () => {
  it('registers with host, token and projectPath fields', () => {
    expect(definition.configFields.map((f) => f.key)).toEqual([
      'host',
      'token',
      'tokenHelp',
      'projectPath',
    ]);
  });

  it('sends the token as a Bearer header', async () => {
    expect(await definition.getHeaders(CONFIG)).toEqual({
      accept: 'application/json',
      Authorization: 'Bearer fixture-token',
    });
  });

  it('is read-only: no write capabilities are defined', () => {
    expect(definition.createIssue).toBeUndefined();
    expect(definition.updateIssue).toBeUndefined();
    expect(definition.deleteIssue).toBeUndefined();
  });

  it('only treats Closed as done', () => {
    expect(definition.doneStates).toEqual(['Closed']);
    const mapping = definition.fieldMappings!.find((m) => m.taskField === 'isDone')!;
    expect(mapping.defaultDirection).toBe('pullOnly');
    const ctx = { issueId: '1' };
    expect(mapping.toTaskValue('Closed', ctx)).toBe(true);
    expect(mapping.toTaskValue('Open', ctx)).toBe(false);
    expect(mapping.toTaskValue('Resolved', ctx)).toBe(false);
  });
});

describe('OneDev Plugin - getIssueLink', () => {
  it('builds a link from host and global id', () => {
    expect(definition.getIssueLink('1042', CONFIG)).toBe(
      'https://onedev.example.test/~issues/1042',
    );
  });

  it('throws when the host is missing', () => {
    expect(() => definition.getIssueLink('1', { ...CONFIG, host: '' })).toThrow(
      'host is not configured',
    );
  });
});

describe('OneDev Plugin - searchIssues', () => {
  it('queries /~api/issues with offset, count<=100 and a title criterion', async () => {
    const { http, calls } = makeHttp({ issuePages: [[makeIssue(1042)]] });
    await definition.searchIssues('login bug', CONFIG, http);
    const [call] = issueCalls(calls);
    expect(call.url).toBe('https://onedev.example.test/~api/issues');
    expect(call.params['offset']).toBe('0');
    expect(Number(call.params['count'])).toBeLessThanOrEqual(100);
    expect(call.params['query']).toBe(
      '"Project" is "acme/web-app" and "State" is not "Closed" and "Title" contains "login bug"',
    );
  });

  it('escapes quotes and backslashes in the search term', async () => {
    const { http, calls } = makeHttp();
    await definition.searchIssues('say "hi" \\ now', CONFIG, http);
    expect(issueCalls(calls)[0].params['query']).toContain(
      '"Title" contains "say \\"hi\\" \\\\ now"',
    );
  });

  it('also matches by number when the term looks like #123', async () => {
    const { http, calls } = makeHttp();
    await definition.searchIssues('#42', CONFIG, http);
    expect(issueCalls(calls)[0].params['query']).toBe(
      '"Project" is "acme/web-app" and "State" is not "Closed" and ("Number" is "42" or "Title" contains "42")',
    );
  });

  it('maps results using the global id and a project issue url', async () => {
    const { http } = makeHttp({
      issuePages: [[makeIssue(1042, { number: 42, title: 'Fix login' })]],
    });
    const [result] = await definition.searchIssues('login', CONFIG, http);
    expect(result).toEqual({
      id: '1042',
      title: '#42 Fix login',
      url: 'https://onedev.example.test/acme/web-app/~issues/42',
      status: 'Open',
    });
  });

  it('drops issues that belong to other projects', async () => {
    const { http } = makeHttp({
      issuePages: [[makeIssue(1001), makeIssue(1002, { projectId: 99 })]],
    });
    const results = await definition.searchIssues('x', CONFIG, http);
    expect(results.map((r) => r.id)).toEqual(['1001']);
  });

  it('resolves the project via /~api/projects with offset and count', async () => {
    const { http, calls } = makeHttp();
    await definition.searchIssues('x', CONFIG, http);
    const projectCall = calls.find((c) => c.url.endsWith('/~api/projects'))!;
    expect(projectCall.params).toEqual({
      query: '"Path" is "acme/web-app"',
      offset: '0',
      count: '1',
    });
  });

  it('throws a clear error when the project is not found', async () => {
    const { http } = makeHttp({ projects: [] });
    await expect(definition.searchIssues('x', CONFIG, http)).rejects.toThrow(
      'project "acme/web-app" was not found',
    );
  });

  it('throws when the project path is not configured', async () => {
    const { http } = makeHttp();
    await expect(
      definition.searchIssues('x', { ...CONFIG, projectPath: ' ' }, http),
    ).rejects.toThrow('project path is not configured');
  });

  it('surfaces plain-text error bodies instead of a TypeError', async () => {
    const { http } = makeHttp({ issuePages: [] });
    (http.get as ReturnType<typeof vi.fn>).mockImplementation(async (url: string) =>
      url.endsWith('/~api/projects') ? [PROJECT_FIXTURE] : 'Unauthorized: bad token',
    );
    await expect(definition.searchIssues('x', CONFIG, http)).rejects.toThrow(
      'Unexpected OneDev response for issues: Unauthorized: bad token',
    );
  });
});

describe('OneDev Plugin - getById', () => {
  const issue = makeIssue(1042, { number: 42, title: 'Fix login', state: 'Closed' });

  it('requests comments without paging params (OneDev rejects them)', async () => {
    const { http, calls } = makeHttp({ issue, comments: COMMENT_FIXTURES });
    await definition.getById('1042', CONFIG, http);
    const commentCall = calls.find((c) => c.url.endsWith('/comments'));
    expect(commentCall?.params).toEqual({});
  });

  it('loads the issue by global id and its comments', async () => {
    const { http, calls } = makeHttp({ issue, comments: COMMENT_FIXTURES });
    const result = await definition.getById('1042', CONFIG, http);
    expect(calls.map((c) => c.url)).toEqual([
      'https://onedev.example.test/~api/issues/1042',
      'https://onedev.example.test/~api/issues/1042/comments',
    ]);
    expect(result.id).toBe('1042');
    expect(result.title).toBe('Fix login');
    expect(result.body).toBe('Description of 42');
    expect(result.state).toBe('Closed');
    expect(result.url).toBe('https://onedev.example.test/acme/web-app/~issues/42');
    expect(result.summary).toBe('#42 Fix login');
    expect(result.number).toBe(42);
  });

  it('shows comment authors as "User #id"', async () => {
    const { http } = makeHttp({ issue, comments: COMMENT_FIXTURES });
    const result = await definition.getById('1042', CONFIG, http);
    expect(result.comments!.map((c) => c.author)).toEqual(['User #3', 'User #12']);
    expect(result.comments!.map((c) => c.body)).toEqual([
      'First comment',
      'Second comment',
    ]);
  });

  it('converts comment and issue dates to epoch ms', async () => {
    const { http } = makeHttp({ issue, comments: COMMENT_FIXTURES });
    const result = await definition.getById('1042', CONFIG, http);
    expect(result.comments![0].created).toBe(Date.parse('2026-03-02T08:00:00.000+00:00'));
    expect(result.lastUpdated).toBe(Date.parse('2026-03-05T12:30:00.000+00:00'));
    expect(result.createdAt).toBe(Date.parse('2026-03-01T10:00:00.000+00:00'));
  });

  it('tolerates null description, missing user and null comment content', async () => {
    const { http } = makeHttp({
      issue: makeIssue(1042, { description: null }),
      comments: [
        { id: 1, issueId: 1042, date: '2026-03-02T08:00:00.000+00:00', content: null },
      ],
    });
    const result = await definition.getById('1042', CONFIG, http);
    expect(result.body).toBe('');
    expect(result.comments![0]).toMatchObject({ author: 'unknown', body: '' });
  });

  it('URL-encodes the issue id', async () => {
    const { http, calls } = makeHttp({ issue, comments: [] });
    await definition.getById('10/42', CONFIG, http);
    expect(calls[0].url).toBe('https://onedev.example.test/~api/issues/10%2F42');
  });

  it('throws on a plain-text comments error', async () => {
    const { http } = makeHttp({ issue, comments: 'Forbidden' });
    await expect(definition.getById('1042', CONFIG, http)).rejects.toThrow(
      'Unexpected OneDev response for comments: Forbidden',
    );
  });
});

describe('OneDev Plugin - testConnection', () => {
  it('returns true when the project can be read', async () => {
    const { http } = makeHttp();
    expect(await definition.testConnection!(CONFIG, http)).toBe(true);
  });

  it('returns false when the project does not exist', async () => {
    const { http } = makeHttp({ projects: [] });
    expect(await definition.testConnection!(CONFIG, http)).toBe(false);
  });

  it('returns false when the request fails', async () => {
    const http = {
      get: vi.fn(async () => {
        throw new Error('401 Unauthorized');
      }),
    } as unknown as PluginHttp;
    expect(await definition.testConnection!(CONFIG, http)).toBe(false);
  });
});

describe('OneDev Plugin - getNewIssuesForBacklog', () => {
  const page = (from: number, n: number) =>
    Array.from({ length: n }, (_, i) => makeIssue(from + i));

  it('requests only issues that are not Closed', async () => {
    const { http, calls } = makeHttp({ issuePages: [[makeIssue(1001)]] });
    await definition.getNewIssuesForBacklog!(CONFIG, http);
    expect(issueCalls(calls)[0].params['query']).toBe(
      '"Project" is "acme/web-app" and "State" is not "Closed"',
    );
  });

  it('pages with offset until a short page and merges the results', async () => {
    const { http, calls } = makeHttp({ issuePages: [page(2000, 100), page(2100, 30)] });
    const results = await definition.getNewIssuesForBacklog!(CONFIG, http);
    expect(results).toHaveLength(130);
    expect(issueCalls(calls).map((c) => c.params['offset'])).toEqual(['0', '100']);
  });

  it('stops at the page ceiling', async () => {
    const full = [page(2000, 100), page(2100, 100), page(2200, 100), page(2300, 100)];
    const { http, calls } = makeHttp({ issuePages: [...full, page(2400, 100)] });
    const results = await definition.getNewIssuesForBacklog!(CONFIG, http);
    expect(issueCalls(calls)).toHaveLength(4);
    expect(results).toHaveLength(400);
  });

  it('keeps earlier pages when a later page fails', async () => {
    const { http } = makeHttp({
      issuePages: [page(2000, 100)],
      failIssuesFromOffset: 100,
    });
    const results = await definition.getNewIssuesForBacklog!(CONFIG, http);
    expect(results).toHaveLength(100);
  });

  it('throws when the first page fails', async () => {
    const { http } = makeHttp({ failIssuesFromOffset: 0 });
    await expect(definition.getNewIssuesForBacklog!(CONFIG, http)).rejects.toThrow(
      'Request failed',
    );
  });
});
