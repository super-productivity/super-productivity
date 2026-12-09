import { describe, it, expect, beforeAll, vi } from 'vitest';
import type {
  IssueProviderPluginDefinition,
  PluginHttp,
  PluginIssueTransitions,
  PluginTimeTracking,
} from '@super-productivity/plugin-api';

let definition: IssueProviderPluginDefinition;
let mod: typeof import('./plugin');

beforeAll(async () => {
  (globalThis as unknown as { PluginAPI: unknown }).PluginAPI = {
    registerIssueProvider: vi.fn((def: IssueProviderPluginDefinition) => {
      definition = def;
    }),
    translate: (key: string) => key,
  };
  mod = await import('./plugin');
});

const HOST = 'https://op.example.com';
const cfg: Record<string, unknown> = {
  host: `${HOST}/`,
  token: 'tkn',
  projectId: 'demo',
  scope: 'all',
};

type Params = Record<string, string> | undefined;

type MockHttp = PluginHttp & {
  get: ReturnType<typeof vi.fn>;
  post: ReturnType<typeof vi.fn>;
  patch: ReturnType<typeof vi.fn>;
};

const createHttp = (
  get: (url: string, params: Params) => unknown = () => ({}),
  post: (url: string, body: unknown) => unknown = () => ({}),
  patch: (url: string, body: unknown) => unknown = () => ({}),
): MockHttp =>
  ({
    get: vi.fn(async (url: string, opts?: { params?: Params }) => get(url, opts?.params)),
    post: vi.fn(async (url: string, body: unknown) => post(url, body)),
    patch: vi.fn(async (url: string, body: unknown) => patch(url, body)),
  }) as unknown as MockHttp;

const workPackage = (id: number, extra: Record<string, unknown> = {}) => ({
  id,
  subject: `Package ${id}`,
  lockVersion: 3,
  description: { raw: 'desc' },
  startDate: '2026-03-19',
  estimatedTime: 'PT1H30M',
  spentTime: 'PT0S',
  storyPoints: 5,
  updatedAt: '2026-01-08T03:29:14.653Z',
  _links: {
    status: { href: '/api/v3/statuses/1', title: 'New' },
    type: { href: '/api/v3/types/1', title: 'Task' },
    priority: { href: '/api/v3/priorities/8', title: 'Normal' },
    author: { href: '/api/v3/users/4', title: 'Ada' },
    assignee: { href: null },
  },
  ...extra,
});

const collection = (...elements: unknown[]) => ({ _embedded: { elements } });

describe('OpenProject plugin - config', () => {
  const field = (key: string) => definition.configFields.find((f) => f.key === key)!;

  it('exposes the config keys the migration writes', () => {
    expect(definition.configFields.map((f) => f.key)).toEqual([
      'host',
      'token',
      'tokenHelp',
      'projectId',
      'scope',
      'isShowTimeTrackingDialog',
      'isShowTimeTrackingDialogForEachSubTask',
      'timeTrackingDialogDefaultTime',
      'transitionOnStart',
      'transitionOnDone',
      'isSetProgressOnTaskDone',
      'progressOnDone',
    ]);
    expect(field('host').required).toBe(true);
    expect(field('token').type).toBe('password');
    expect(field('projectId').required).toBe(true);
  });

  it('accepts only 0 to 100 as progress', () => {
    const pattern = new RegExp(field('progressOnDone').pattern!);
    for (const ok of ['0', '5', '55', '100']) expect(pattern.test(ok)).toBe(true);
    for (const bad of ['', '-1', '101', '1.5', '05', 'abc']) {
      expect(pattern.test(bad)).toBe(false);
    }
  });

  it('authenticates with the API key as Basic apikey user', () => {
    expect(definition.getHeaders({ token: 'abc' })).toEqual({
      Authorization: `Basic ${btoa('apikey:abc')}`,
    });
    expect(definition.getHeaders({})).toEqual({});
  });

  it('never marks a task done from the work package status', () => {
    expect(definition.doneStates).toEqual([]);
  });

  it('loads the statuses as transition options after the fixed choices', async () => {
    const http = createHttp(() =>
      collection({ id: 1, name: 'New' }, { id: 7, name: 'In progress' }),
    );
    const options = await field('transitionOnDone').loadOptions!(cfg, http);

    expect(http.get).toHaveBeenCalledWith(`${HOST}/api/v3/statuses`);
    expect(options).toEqual([
      { value: 'DO_NOT', label: 'CFG.TRANSITION_DO_NOT' },
      { value: 'ALWAYS_ASK', label: 'CFG.TRANSITION_ALWAYS_ASK' },
      { value: '1', label: 'New' },
      { value: '7', label: 'In progress' },
    ]);
  });
});

describe('OpenProject plugin - search and backlog', () => {
  const filtersOf = (http: MockHttp): unknown =>
    JSON.parse(http.get.mock.calls[0][1].params.filters);

  it('searches subject or id across all statuses, newest first', async () => {
    const http = createHttp(() => collection(workPackage(12)));
    const results = await definition.searchIssues(' fix ', cfg, http);

    expect(http.get.mock.calls[0][0]).toBe(`${HOST}/api/v3/projects/demo/work_packages`);
    expect(http.get.mock.calls[0][1].params).toEqual(
      expect.objectContaining({ pageSize: '100', sortBy: '[["updatedAt","desc"]]' }),
    );
    expect(filtersOf(http)).toEqual([
      { subjectOrId: { operator: '**', values: ['fix'] } },
    ]);
    expect(results.map((r) => r.title)).toEqual(['#12 Package 12']);
  });

  it('lists open work packages for an empty search', async () => {
    const http = createHttp(() => collection());
    await definition.searchIssues('', cfg, http);

    expect(filtersOf(http)).toEqual([{ status: { operator: 'o', values: [] } }]);
  });

  it('filters by the configured scope', async () => {
    for (const [scope, filter] of [
      ['created-by-me', { author: { operator: '=', values: ['me'] } }],
      ['assigned-to-me', { assignee: { operator: '=', values: ['me'] } }],
    ] as const) {
      const http = createHttp(() => collection());
      await definition.searchIssues('', { ...cfg, scope }, http);

      expect(filtersOf(http)).toEqual([
        { status: { operator: 'o', values: [] } },
        filter,
      ]);
    }
  });

  it('combines a search term with the scope filter', async () => {
    const http = createHttp(() => collection());
    await definition.searchIssues('fix', { ...cfg, scope: 'assigned-to-me' }, http);

    expect(filtersOf(http)).toEqual([
      { subjectOrId: { operator: '**', values: ['fix'] } },
      { assignee: { operator: '=', values: ['me'] } },
    ]);
  });

  it('applies no scope filter without a scope', async () => {
    const http = createHttp(() => collection());
    await definition.searchIssues('', { ...cfg, scope: undefined }, http);

    expect(filtersOf(http)).toEqual([{ status: { operator: 'o', values: [] } }]);
  });

  it('imports the open work packages of the scope into the backlog', async () => {
    const http = createHttp(() => collection(workPackage(1), workPackage(2)));
    const results = await definition.getNewIssuesForBacklog!(
      { ...cfg, scope: 'assigned-to-me' },
      http,
    );

    expect(filtersOf(http)).toEqual([
      { status: { operator: 'o', values: [] } },
      { assignee: { operator: '=', values: ['me'] } },
    ]);
    expect(results.map((r) => r.id)).toEqual(['1', '2']);
  });

  it('refuses to search without a project', async () => {
    await expect(
      definition.searchIssues('', { ...cfg, projectId: '' }, createHttp()),
    ).rejects.toThrow('project ID');
  });

  it('reports the connection by searching', async () => {
    expect(
      await definition.testConnection!(
        cfg,
        createHttp(() => collection()),
      ),
    ).toBe(true);
    const failing = createHttp(() => {
      throw new Error('401');
    });
    expect(await definition.testConnection!(cfg, failing)).toBe(false);
  });
});

describe('OpenProject plugin - work package mapping', () => {
  it('maps the fields the built-in provider put on the task', () => {
    const issue = mod.mapWorkPackage(workPackage(12) as never, cfg);

    expect(issue).toEqual(
      expect.objectContaining({
        id: '12',
        title: '#12 Package 12',
        body: 'desc',
        url: `${HOST}/projects/demo/work_packages/12`,
        state: 'New',
        lastUpdated: new Date('2026-01-08T03:29:14.653Z').getTime(),
        points: 5,
        start: new Date(2026, 2, 19).getTime(),
        timeEstimate: 90 * 60000,
        type: 'Task',
        priority: 'Normal',
        author: 'Ada',
        assignee: undefined,
        timeSpent: '',
      }),
    );
  });

  it('leaves out missing points, start and estimate', () => {
    const issue = mod.mapWorkPackage(
      workPackage(1, {
        storyPoints: 0,
        startDate: null,
        estimatedTime: null,
        description: null,
      }) as never,
      cfg,
    );

    expect(issue.points).toBeUndefined();
    expect(issue['start']).toBeUndefined();
    expect(issue['timeEstimate']).toBeUndefined();
    expect(issue.body).toBe('');
  });

  it('prefers embedded names and formats the time spent', () => {
    const issue = mod.mapWorkPackage(
      workPackage(1, {
        spentTime: 'PT2H15M',
        _embedded: {
          status: { id: 7, name: 'In progress' },
          assignee: { name: 'Grace' },
        },
      }) as never,
      cfg,
    );

    expect(issue.state).toBe('In progress');
    expect(issue.assignee).toBe('Grace');
    expect(issue['timeSpent']).toBe('2h 15m');
  });

  it('lists attachments as links resolved against the host', () => {
    const issue = mod.mapWorkPackage(
      workPackage(1, {
        _embedded: {
          attachments: {
            _embedded: {
              elements: [
                {
                  id: 3,
                  fileName: 'shot [1].png',
                  _links: { downloadLocation: { href: '/api/v3/attachments/3/content' } },
                },
                {
                  id: 4,
                  fileName: 'remote (copy).pdf',
                  _links: {
                    downloadLocation: { href: 'https://files.example.com/a (1).pdf' },
                  },
                },
                { id: 5, fileName: 'nolink.txt', _links: {} },
              ],
            },
          },
        },
      }) as never,
      { ...cfg, host: `${HOST}/openproject/` },
    );

    expect(issue['attachments']).toBe(
      [
        `- [shot \\[1\\].png](${HOST}/api/v3/attachments/3/content)`,
        '- [remote (copy).pdf](https://files.example.com/a%20%281%29.pdf)',
        '- nolink.txt',
      ].join('\n'),
    );
  });

  it('loads a work package by id', async () => {
    const http = createHttp(() => workPackage(12));
    const issue = await definition.getById('12', cfg, http);

    expect(http.get).toHaveBeenCalledWith(`${HOST}/api/v3/work_packages/12`);
    expect(issue.title).toBe('#12 Package 12');
  });

  it('links to the work package in its project', () => {
    expect(definition.getIssueLink('12', cfg)).toBe(
      `${HOST}/projects/demo/work_packages/12`,
    );
    expect(definition.getIssueLink('12', { ...cfg, host: '' })).toBe('');
  });
});

describe('OpenProject plugin - time tracking', () => {
  const timeTracking = (): Required<PluginTimeTracking> =>
    definition.timeTracking as Required<PluginTimeTracking>;

  it('creates a time entry for the local day of the start', async () => {
    const http = createHttp();
    const started = new Date(2026, 0, 15, 23, 30).getTime();
    await timeTracking().logTime(
      '12',
      { started, timeSpentMs: 5400000, comment: 'work', activityId: 3 },
      cfg,
      http,
    );

    expect(http.post).toHaveBeenCalledWith(`${HOST}/api/v3/time_entries`, {
      _links: {
        activity: { href: '/api/v3/time_entries/activities/3' },
        workPackage: { href: '/api/v3/work_packages/12' },
      },
      comment: { raw: 'work' },
      spentOn: '2026-01-15',
      hours: 'PT1H30M',
    });
  });

  it('falls back to activity 1 and keeps the sub-path in links', async () => {
    const http = createHttp();
    await timeTracking().logTime(
      '12',
      { started: Date.now(), timeSpentMs: 60000, comment: '' },
      { ...cfg, host: `${HOST}/openproject` },
      http,
    );

    const body = http.post.mock.calls[0][1];
    expect(http.post.mock.calls[0][0]).toBe(`${HOST}/openproject/api/v3/time_entries`);
    expect(body._links.activity.href).toBe(
      '/openproject/api/v3/time_entries/activities/1',
    );
    expect(body._links.workPackage.href).toBe('/openproject/api/v3/work_packages/12');
  });

  it('reads the logged time from the work package', async () => {
    const http = createHttp(() => workPackage(12, { spentTime: 'PT3H' }));

    expect(await timeTracking().getTimeLogged('12', cfg, http)).toBe(3 * 3600000);
  });

  it('loads the activities allowed for the work package', async () => {
    const http = createHttp(undefined, () => ({
      _embedded: {
        schema: {
          activity: {
            _embedded: {
              allowedValues: [
                { id: 1, name: 'Management', default: true },
                { id: 3, name: 'Development' },
              ],
            },
          },
        },
      },
    }));
    const activities = await timeTracking().getActivities(cfg, http, { issueId: '12' });

    expect(http.post).toHaveBeenCalledWith(`${HOST}/api/v3/time_entries/form`, {
      _links: {
        workPackage: { href: '/api/v3/work_packages/12', title: '' },
        self: { href: null },
      },
      id: 'new',
    });
    expect(activities).toEqual([
      { id: 1, name: 'Management' },
      { id: 3, name: 'Development' },
    ]);
  });

  it('loads no activities without an issue', async () => {
    const http = createHttp();

    expect(await timeTracking().getActivities(cfg, http)).toEqual([]);
    expect(http.post).not.toHaveBeenCalled();
  });
});

describe('OpenProject plugin - transitions', () => {
  const transitions = (): PluginIssueTransitions => definition.transitions!;

  it('lists the statuses the workflow allows', async () => {
    const http = createHttp(
      () => workPackage(12),
      () => ({
        _embedded: {
          schema: {
            status: {
              _embedded: {
                allowedValues: [
                  { id: 1, name: 'New' },
                  { id: 7, name: 'In progress' },
                ],
              },
            },
          },
        },
      }),
    );

    expect(await transitions().getTransitions('12', cfg, http)).toEqual([
      { id: '1', name: 'New' },
      { id: '7', name: 'In progress' },
    ]);
    expect(http.post).toHaveBeenCalledWith(`${HOST}/api/v3/work_packages/12/form`, {
      lockVersion: 3,
      _links: {},
    });
  });

  it('moves the work package and resolves with the new status', async () => {
    const http = createHttp(
      () => workPackage(12),
      undefined,
      () => workPackage(12, { _embedded: { status: { id: 7, name: 'In progress' } } }),
    );
    const result = await transitions().transitionIssue('12', '7', cfg, http, {
      trigger: 'start',
    });

    expect(result).toBe('In progress');
    expect(http.patch).toHaveBeenCalledWith(`${HOST}/api/v3/work_packages/12`, {
      lockVersion: 3,
      _links: { status: { href: '/api/v3/statuses/7' } },
    });
  });

  it('reads the current status from the embedded status first', async () => {
    const http = createHttp(() =>
      workPackage(12, { _embedded: { status: { id: 9, name: 'Closed' } } }),
    );
    const result = await transitions().transitionIssue('12', '9', cfg, http, {
      trigger: 'done',
    });

    expect(result).toBeNull();
    expect(http.patch).not.toHaveBeenCalled();
  });

  it('moves the work package of a host with a sub-path', async () => {
    const http = createHttp(() => workPackage(12));
    await transitions().transitionIssue('12', '7', { ...cfg, host: `${HOST}/op` }, http, {
      trigger: 'start',
    });

    expect(http.patch).toHaveBeenCalledWith(`${HOST}/op/api/v3/work_packages/12`, {
      lockVersion: 3,
      _links: { status: { href: '/op/api/v3/statuses/7' } },
    });
  });

  it('changes nothing when the work package already has the status', async () => {
    const http = createHttp(() => workPackage(12));
    const result = await transitions().transitionIssue('12', '1', cfg, http, {
      trigger: 'done',
    });

    expect(result).toBeNull();
    expect(http.patch).not.toHaveBeenCalled();
  });

  it('sets the progress only on completion and only when enabled', async () => {
    const progressCfg = { ...cfg, isSetProgressOnTaskDone: true, progressOnDone: '90' };
    const bodyFor = async (
      trigger: 'start' | 'done',
      config: Record<string, unknown>,
    ): Promise<Record<string, unknown>> => {
      const http = createHttp(() => workPackage(12));
      await transitions().transitionIssue('12', '9', config, http, { trigger });
      return http.patch.mock.calls[0][1];
    };

    expect((await bodyFor('done', progressCfg))['percentageDone']).toBe(90);
    expect(await bodyFor('start', progressCfg)).not.toHaveProperty('percentageDone');
    expect(await bodyFor('done', cfg)).not.toHaveProperty('percentageDone');
  });

  it('keeps the progress when the progress to set is left blank', async () => {
    for (const progressOnDone of [undefined, '', '  ']) {
      const http = createHttp(() => workPackage(12));
      await transitions().transitionIssue(
        '12',
        '9',
        { ...cfg, isSetProgressOnTaskDone: true, progressOnDone },
        http,
        { trigger: 'done' },
      );

      expect(http.patch.mock.calls[0][1]).not.toHaveProperty('percentageDone');
    }
  });
});

describe('OpenProject plugin - attachments', () => {
  it('uploads the file under a timestamped name with the optional prefix', async () => {
    const http = createHttp();
    const file = new File(['x'], 'screen.shot.png');
    await definition.uploadAttachment!(
      '12',
      file,
      { ...cfg, fileNamePrefix: 'SP' },
      http,
    );

    const [url, body, options] = http.post.mock.calls[0];
    expect(url).toBe(`${HOST}/api/v3/work_packages/12/attachments`);
    expect(options).toEqual({ timeout: 120000 });
    const formData = body as FormData;
    expect(JSON.parse(formData.get('metadata') as string).fileName).toMatch(
      /^SP_\d{8}_\d{6}_12\.png$/,
    );
    expect((formData.get('file') as File).name).toBe('screen.shot.png');
  });

  it('adds no extension for a file name without one', async () => {
    const http = createHttp();
    await definition.uploadAttachment!('12', new File(['x'], 'README'), cfg, http);

    const formData = http.post.mock.calls[0][1] as FormData;
    expect(JSON.parse(formData.get('metadata') as string).fileName).toMatch(
      /^\d{8}_\d{6}_12$/,
    );
  });
});

describe('OpenProject plugin - helpers', () => {
  it('parses ISO 8601 durations', () => {
    expect(mod.parseIsoDuration('PT1H30M')).toBe(5400000);
    expect(mod.parseIsoDuration('P1DT2H')).toBe(26 * 3600000);
    expect(mod.parseIsoDuration('PT0.5S')).toBe(500);
    expect(mod.parseIsoDuration('1h')).toBe(0);
    expect(mod.parseIsoDuration(null)).toBe(0);
  });

  it('writes ms as ISO 8601 durations', () => {
    expect(mod.msToIsoDuration(5400000)).toBe('PT1H30M');
    expect(mod.msToIsoDuration(61000)).toBe('PT1M1S');
    expect(mod.msToIsoDuration(0)).toBe('PT0S');
  });

  it('clamps the progress to 0 to 100', () => {
    expect(mod.toProgress('55')).toBe(55);
    expect(mod.toProgress('0')).toBe(0);
    expect(mod.toProgress(150)).toBe(100);
    expect(mod.toProgress(-3)).toBe(0);
  });

  it('has no progress for a blank or unparsable value', () => {
    for (const value of [undefined, null, '', ' ', 'abc']) {
      expect(mod.toProgress(value)).toBeUndefined();
    }
  });

  it('takes the start date as local midnight in any time zone', () => {
    const originalTz = process.env.TZ;
    try {
      for (const tz of ['America/Los_Angeles', 'Pacific/Kiritimati', 'UTC']) {
        process.env.TZ = tz;
        const start = mod.dateToStart('2026-03-19')!;
        const d = new Date(start);
        expect([d.getFullYear(), d.getMonth(), d.getDate(), d.getHours()]).toEqual([
          2026, 2, 19, 0,
        ]);
      }
    } finally {
      process.env.TZ = originalTz;
    }
  });

  it('resolves API paths under the sub-path of the host', () => {
    expect(mod.apiPath({ host: `${HOST}/` }, '/statuses/7')).toBe('/api/v3/statuses/7');
    expect(mod.apiPath({ host: `${HOST}/op/` }, '/statuses/7')).toBe(
      '/op/api/v3/statuses/7',
    );
    expect(mod.apiPath({ host: 'op.example.com' }, '/statuses/7')).toBe(
      '/api/v3/statuses/7',
    );
  });
});
