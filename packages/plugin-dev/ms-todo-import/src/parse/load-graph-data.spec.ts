import { loadGraphData } from './load-graph-data';

const fakeApi = (pages: Record<string, unknown>) => {
  const urls: string[] = [];
  const headers: unknown[] = [];
  const api = {
    request: jest.fn(async (url: string, opts?: { headers?: unknown }) => {
      urls.push(url);
      headers.push(opts?.headers);
      if (!(url in pages)) {
        throw new Error(`unexpected ${url}`);
      }
      return pages[url];
    }),
  } as unknown as Parameters<typeof loadGraphData>[0];
  return { api, urls, headers };
};

const LISTS = 'https://graph.microsoft.com/v1.0/me/todo/lists';
const LISTS_DELTA = `${LISTS}/delta`;
// the form Microsoft documents: literal $ options, %20 for spaces
const TASKS_QUERY = "$filter=status%20ne%20'completed'&$expand=checklistItems";

describe('loadGraphData', () => {
  it('reads every list page and every task page with the bearer token', async () => {
    const { api, urls, headers } = fakeApi({
      [LISTS_DELTA]: {
        value: [{ id: 'A' }],
        '@odata.nextLink': `${LISTS_DELTA}?$skiptoken=x`,
      },
      [`${LISTS_DELTA}?$skiptoken=x`]: {
        value: [{ id: 'B/2' }],
        '@odata.deltaLink': `${LISTS_DELTA}?$deltatoken=y`,
      },
      [`${LISTS}/A/tasks?${TASKS_QUERY}`]: {
        value: [{ id: 't1' }],
        '@odata.nextLink': `${LISTS}/A/tasks?$skip=1`,
      },
      [`${LISTS}/A/tasks?$skip=1`]: { value: [{ id: 't2' }] },
      [`${LISTS}/B%2F2/tasks?${TASKS_QUERY}`]: { value: [] },
    });

    const data = await loadGraphData(api, 'tok');

    expect(data).toEqual({
      lists: [{ id: 'A' }, { id: 'B/2' }],
      tasksByListId: { A: [{ id: 't1' }, { id: 't2' }], 'B/2': [] },
    });
    expect(urls).toHaveLength(5);
    expect(
      headers.every((h) => JSON.stringify(h) === '{"Authorization":"Bearer tok"}'),
    ).toBe(true);
  });

  it('reads all lists from the delta round, without removed or repeated ones', async () => {
    const lists = Array.from({ length: 310 }, (_, i) => ({ id: `L${i}` }));
    const pages: Record<string, unknown> = {};
    for (let i = 0; i < lists.length; i += 100) {
      const url = i ? `${LISTS_DELTA}?$skiptoken=${i}` : LISTS_DELTA;
      pages[url] = {
        value: [
          ...lists.slice(i, i + 100),
          ...(i ? [] : [{ id: 'gone', '@removed': { reason: 'deleted' } }, lists[0]]),
        ],
        ...(i + 100 < lists.length
          ? { '@odata.nextLink': `${LISTS_DELTA}?$skiptoken=${i + 100}` }
          : { '@odata.deltaLink': `${LISTS_DELTA}?$deltatoken=y` }),
      };
    }
    for (const list of lists) {
      pages[`${LISTS}/${list.id}/tasks?${TASKS_QUERY}`] = { value: [] };
    }
    const { api } = fakeApi(pages);

    const data = await loadGraphData(api, 'tok');

    expect(data.lists).toEqual(lists);
    expect(data.isMaybeMissingLists).toBeUndefined();
  });

  it('drops a list that is removed later in the same delta round', async () => {
    const { api } = fakeApi({
      [LISTS_DELTA]: {
        value: [{ id: 'A' }, { id: 'B' }, { id: 'A', '@removed': { reason: 'deleted' } }],
      },
      [`${LISTS}/B/tasks?${TASKS_QUERY}`]: { value: [] },
    });

    const data = await loadGraphData(api, 'tok');

    expect(data.lists).toEqual([{ id: 'B' }]);
  });

  it('reads the attachment names of tasks that have attachments', async () => {
    const { api, urls } = fakeApi({
      [LISTS_DELTA]: { value: [{ id: 'A' }] },
      [`${LISTS}/A/tasks?${TASKS_QUERY}`]: {
        value: [
          { id: 't1', hasAttachments: true },
          { id: 't2', hasAttachments: true },
          { id: 't3' },
        ],
      },
      [`${LISTS}/A/tasks/t1/attachments`]: {
        value: [{ name: 'plan.pdf' }, { name: 'photo.jpg' }],
      },
      // t2's attachments cannot be read: the task is still imported
    });

    const data = await loadGraphData(api, 'tok', { sleep: async () => {} });

    expect(data.tasksByListId.A).toEqual([
      {
        id: 't1',
        hasAttachments: true,
        attachments: [{ name: 'plan.pdf' }, { name: 'photo.jpg' }],
      },
      { id: 't2', hasAttachments: true, attachments: undefined },
      { id: 't3' },
    ]);
    expect(urls).toContain(`${LISTS}/A/tasks/t2/attachments`);
  });

  it('reads completed tasks too when asked', async () => {
    const { api, urls } = fakeApi({
      [LISTS_DELTA]: { value: [{ id: 'A' }] },
      [`${LISTS}/A/tasks?$expand=checklistItems`]: {
        value: [{ id: 't1', status: 'completed' }],
      },
    });

    const data = await loadGraphData(api, 'tok', { isIncludeCompleted: true });

    expect(data.tasksByListId.A).toEqual([{ id: 't1', status: 'completed' }]);
    expect(urls).toEqual([LISTS_DELTA, `${LISTS}/A/tasks?$expand=checklistItems`]);
  });

  it('refuses to send the token to a next page outside Graph', async () => {
    const { api, urls } = fakeApi({
      [LISTS_DELTA]: {
        value: [],
        '@odata.nextLink': 'https://graph.microsoft.com.evil.example/x',
      },
    });
    await expect(loadGraphData(api, 'tok')).rejects.toThrow(
      'outside graph.microsoft.com',
    );
    expect(urls).toEqual([LISTS_DELTA]);
  });

  describe('transient failures', () => {
    // the host error as it arrives through the iframe bridge: message only
    const bridgeError = (status: number): Error =>
      new Error(`[PluginHttp] Request failed with status ${status}`);

    /** Fails the lists request with `failures`, then serves an empty account. */
    const flakyApi = (failures: unknown[]) => {
      const remaining = [...failures];
      const request = jest.fn(async (url: string) => {
        if (remaining.length) {
          throw remaining.shift();
        }
        if (url !== LISTS_DELTA) {
          throw new Error(`unexpected ${url}`);
        }
        return { value: [] };
      });
      return {
        api: { request } as unknown as Parameters<typeof loadGraphData>[0],
        request,
      };
    };

    it('retries 429 and 503 with a growing backoff, then succeeds', async () => {
      const { api, request } = flakyApi([bridgeError(429), bridgeError(503)]);
      const sleep = jest.fn(async () => {});

      await expect(loadGraphData(api, 'tok', { sleep })).resolves.toEqual({
        lists: [],
        tasksByListId: {},
      });
      expect(request).toHaveBeenCalledTimes(3);
      expect(sleep.mock.calls).toEqual([[2000], [4000]]);
    });

    it('reads the status from an in-process error object too', async () => {
      const inProcess = Object.assign(new Error('Gateway Timeout'), { status: 504 });
      const { api, request } = flakyApi([inProcess]);

      await loadGraphData(api, 'tok', { sleep: async () => {} });
      expect(request).toHaveBeenCalledTimes(2);
    });

    it('gives up after 3 retries and surfaces the last error', async () => {
      const { api, request } = flakyApi([
        bridgeError(429),
        bridgeError(429),
        bridgeError(429),
        bridgeError(429),
      ]);
      const sleep = jest.fn(async () => {});

      await expect(loadGraphData(api, 'tok', { sleep })).rejects.toThrow('status 429');
      expect(request).toHaveBeenCalledTimes(4);
      expect(sleep.mock.calls).toEqual([[2000], [4000], [8000]]);
    });

    it('falls back to the plain lists endpoint if delta is refused', async () => {
      const lists = [{ id: 'A' }];
      const request = jest.fn(async (url: string) => {
        if (url === LISTS_DELTA) {
          throw bridgeError(403);
        }
        if (url === LISTS) {
          return { value: lists };
        }
        return { value: [] };
      });
      const api = { request } as unknown as Parameters<typeof loadGraphData>[0];

      const data = await loadGraphData(api, 'tok', { sleep: async () => {} });

      expect(data.lists).toEqual(lists);
      // the plain endpoint can stop early (#12506): the preview warns
      expect(data.isMaybeMissingLists).toBe(true);
      expect(request.mock.calls.map(([url]) => url)).toEqual([
        LISTS_DELTA,
        LISTS,
        `${LISTS}/A/tasks?${TASKS_QUERY}`,
      ]);
    });

    it('stops asking for attachment names once a listing runs out of retries', async () => {
      const tasksUrl = `${LISTS}/A/tasks`;
      const request = jest.fn(async (url: string) => {
        if (url === LISTS_DELTA) {
          return { value: [{ id: 'A' }] };
        }
        if (url === `${tasksUrl}?${TASKS_QUERY}`) {
          return {
            value: ['t1', 't2', 't3'].map((id) => ({ id, hasAttachments: true })),
          };
        }
        if (url === `${tasksUrl}/t1/attachments`) {
          throw bridgeError(404);
        }
        if (url === `${tasksUrl}/t2/attachments`) {
          throw bridgeError(429);
        }
        return { value: [{ name: 'late.pdf' }] };
      });
      const api = { request } as unknown as Parameters<typeof loadGraphData>[0];
      const sleep = jest.fn(async () => {});

      const data = await loadGraphData(api, 'tok', { sleep });

      const urls = request.mock.calls.map(([url]) => url);
      // a refused listing (404) is not throttling: the next task is still asked
      expect(urls.filter((url) => url === `${tasksUrl}/t2/attachments`)).toHaveLength(4);
      expect(urls).not.toContain(`${tasksUrl}/t3/attachments`);
      expect(sleep).toHaveBeenCalledTimes(3);
      // all three tasks are still imported, reported without file names
      expect(data.tasksByListId.A.map((task) => [task.id, task.attachments])).toEqual([
        ['t1', undefined],
        ['t2', undefined],
        ['t3', undefined],
      ]);
    });

    it.each([401, 404, 500])('does not retry status %i', async (status) => {
      const { api, request } = flakyApi([bridgeError(status)]);
      const sleep = jest.fn(async () => {});

      await expect(loadGraphData(api, 'tok', { sleep })).rejects.toThrow(
        `status ${status}`,
      );
      expect(request).toHaveBeenCalledTimes(1);
      expect(sleep).not.toHaveBeenCalled();
    });

    it('does not retry an error without a status', async () => {
      const { api, request } = flakyApi([new Error('[PluginHttp] request failed: x')]);

      await expect(loadGraphData(api, 'tok', { sleep: async () => {} })).rejects.toThrow(
        'request failed',
      );
      expect(request).toHaveBeenCalledTimes(1);
    });
  });
});
