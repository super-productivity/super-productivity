import { PluginAPI } from '@super-productivity/plugin-api';
import { RawAttachment, RawGraphData, RawList, RawTask } from './from-graph';

export const GRAPH_ORIGIN = 'https://graph.microsoft.com';
const LISTS_URL = `${GRAPH_ORIGIN}/v1.0/me/todo/lists`;
// The plain lists endpoint stops paging early on accounts with many lists
// (about 100 of 300+ returned); its delta round returns all of them.
const LISTS_DELTA_URL = `${LISTS_URL}/delta`;
/** Microsoft documents delta with Tasks.ReadWrite; the import asks for Tasks.Read. */
const FORBIDDEN = 403;
// written out rather than URLSearchParams: Graph documents literal `$` options
// and `%20` spaces, and `+` is not reliably read as a space in `$filter`
const TASKS_QUERY = "$filter=status%20ne%20'completed'&$expand=checklistItems";
const ALL_TASKS_QUERY = '$expand=checklistItems';

type GraphRequestApi = Pick<PluginAPI, 'request'>;

interface GraphPage<T> {
  value?: T[];
  '@odata.nextLink'?: string;
}

export interface LoadGraphOptions {
  /** also read completed tasks */
  isIncludeCompleted?: boolean;
  /** injectable for tests */
  sleep?: (ms: number) => Promise<void>;
}

/** Throttled (429) or temporarily unavailable (503, 504): worth another try. */
const RETRYABLE_STATUSES = new Set([429, 503, 504]);
const isRetryable = (status: number | null): boolean =>
  status !== null && RETRYABLE_STATUSES.has(status);
export const MAX_RETRIES = 3;
/** Doubled per retry: 2 s, 4 s, 8 s. */
export const RETRY_BASE_DELAY_MS = 2000;

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * The HTTP status of a failed `PluginAPI.request`. In-process the host error
 * carries `.status`; across the iframe bridge only its message survives
 * (`[PluginHttp] Request failed with status 429`). Neither path exposes
 * response headers, so `Retry-After` cannot be honored — a fixed backoff is.
 */
export const readHttpStatus = (e: unknown): number | null => {
  const status = (e as { status?: unknown } | null)?.status;
  if (typeof status === 'number') {
    return status;
  }
  const match = /\bstatus (\d{3})\b/.exec(e instanceof Error ? e.message : String(e));
  return match ? Number(match[1]) : null;
};

const requestWithRetry = async <T>(
  api: GraphRequestApi,
  token: string,
  url: string,
  sleep: (ms: number) => Promise<void>,
): Promise<T> => {
  for (let attempt = 0; ; attempt++) {
    try {
      return await api.request<T>(url, {
        method: 'GET',
        headers: { Authorization: `Bearer ${token}` },
      });
    } catch (e) {
      if (attempt >= MAX_RETRIES || !isRetryable(readHttpStatus(e))) {
        throw e;
      }
      await sleep(RETRY_BASE_DELAY_MS * 2 ** attempt);
    }
  }
};

/** Follows `@odata.nextLink` paging; the bearer token never leaves Graph's origin. */
const getAllPages = async <T>(
  api: GraphRequestApi,
  token: string,
  firstUrl: string,
  sleep: (ms: number) => Promise<void>,
): Promise<T[]> => {
  const items: T[] = [];
  let url: string | undefined = firstUrl;
  while (url) {
    if (!url.startsWith(`${GRAPH_ORIGIN}/`)) {
      throw new Error(
        'Microsoft Graph returned a next page outside graph.microsoft.com.',
      );
    }
    const page: GraphPage<T> = await requestWithRetry<GraphPage<T>>(
      api,
      token,
      url,
      sleep,
    );
    items.push(...(page.value ?? []));
    url = page['@odata.nextLink'];
  }
  return items;
};

/** Delta rounds can carry tombstones (`@removed`) and repeat a list. */
type RawDeltaList = RawList & { '@removed'?: unknown };

const uniqueLiveLists = (entries: RawDeltaList[]): RawList[] => {
  const byId = new Map<string, RawList>();
  for (const { '@removed': removed, ...list } of entries) {
    if (!list.id) {
      continue;
    }
    if (removed) {
      byId.delete(list.id);
    } else {
      byId.set(list.id, list);
    }
  }
  return [...byId.values()];
};

/** All lists from the delta round, or from the plain endpoint if delta is refused. */
const loadLists = async (
  api: GraphRequestApi,
  token: string,
  sleep: (ms: number) => Promise<void>,
): Promise<Pick<RawGraphData, 'lists' | 'isMaybeMissingLists'>> => {
  try {
    return {
      lists: uniqueLiveLists(
        await getAllPages<RawDeltaList>(api, token, LISTS_DELTA_URL, sleep),
      ),
    };
  } catch (e) {
    if (readHttpStatus(e) !== FORBIDDEN) {
      throw e;
    }
    // the plain endpoint can stop paging early (#12506): flagged, so the
    // preview can say that lists may be missing
    return {
      lists: await getAllPages<RawList>(api, token, LISTS_URL, sleep),
      isMaybeMissingLists: true,
    };
  }
};

/**
 * Reads all lists and their open tasks (with steps) in sequence — one list at
 * a time keeps well under Graph's per-mailbox throttling limits.
 *
 * @see https://learn.microsoft.com/graph/api/todotasklist-delta
 * @see https://learn.microsoft.com/graph/api/todotasklist-list-tasks
 */
export const loadGraphData = async (
  api: GraphRequestApi,
  token: string,
  { isIncludeCompleted = false, sleep = defaultSleep }: LoadGraphOptions = {},
): Promise<RawGraphData> => {
  const { lists, isMaybeMissingLists } = await loadLists(api, token, sleep);
  const tasksByListId: Record<string, RawTask[]> = {};
  // The names are optional: once one listing runs out of retries, Graph is
  // throttling, and the rest are reported without names instead of each
  // waiting through the backoff again.
  let isAttachmentNamesSkipped = false;
  for (const list of lists) {
    if (!list.id) {
      continue;
    }
    const tasksUrl = `${LISTS_URL}/${encodeURIComponent(list.id)}/tasks`;
    const tasks = await getAllPages<RawTask>(
      api,
      token,
      `${tasksUrl}?${isIncludeCompleted ? ALL_TASKS_QUERY : TASKS_QUERY}`,
      sleep,
    );
    // names only (the listing carries no file content), so the preview can
    // say which files stay behind; unreadable ones are reported without names
    for (const task of tasks) {
      if (task.hasAttachments && task.id) {
        task.attachments = isAttachmentNamesSkipped
          ? undefined
          : await getAllPages<RawAttachment>(
              api,
              token,
              `${tasksUrl}/${encodeURIComponent(task.id)}/attachments`,
              sleep,
            ).catch((e: unknown) => {
              if (isRetryable(readHttpStatus(e))) {
                isAttachmentNamesSkipped = true;
              }
              return undefined;
            });
      }
    }
    tasksByListId[list.id] = tasks;
  }
  return {
    lists,
    tasksByListId,
    ...(isMaybeMissingLists ? { isMaybeMissingLists } : {}),
  };
};
