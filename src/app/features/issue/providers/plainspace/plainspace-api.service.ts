import { Injectable, InjectionToken, inject } from '@angular/core';
import { HttpClient, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Capacitor, CapacitorHttp, HttpOptions, HttpResponse } from '@capacitor/core';
import { Observable, Subject, defer, of, throwError } from 'rxjs';
import { catchError, map, retry, tap } from 'rxjs/operators';
import { SearchResultItem } from '../../issue.model';
import { PlainspaceCfg } from './plainspace.model';
import { PlainspaceIssue } from './plainspace-issue.model';
import { mapPlainspaceIssueToSearchResult } from './plainspace-issue-map.util';
import { Log } from '../../../../core/log';
import { IS_ANDROID_NATIVE } from '../../../../util/is-native-platform';
import { plainspaceOrigin } from './plainspace-host.util';

export type PlainspaceNativeHttp = (opts: HttpOptions) => Promise<HttpResponse>;

/**
 * Native HTTP for the token check on Android, null elsewhere (web, Electron and
 * iOS keep HttpClient). Capacitor's patched XHR already runs requests natively,
 * but on failure it drops the native exception and reports a bare status 0;
 * calling CapacitorHttp directly keeps the exception so it can be logged (#9988).
 */
export const PLAINSPACE_NATIVE_HTTP = new InjectionToken<PlainspaceNativeHttp | null>(
  'PLAINSPACE_NATIVE_HTTP',
  {
    providedIn: 'root',
    // `IS_ANDROID_NATIVE` alone also matches the legacy online WebView, where no
    // native bridge exists and CapacitorHttp would fall back to fetch.
    factory: () =>
      IS_ANDROID_NATIVE && Capacitor.isNativePlatform()
        ? (opts) => CapacitorHttp.request(opts)
        : null,
  },
);

/**
 * HTTP access to the real Plainspace integration API (plainspace.org /
 * `Johannesjo/spaces`). Every endpoint lives under `{host}/api/integration` and
 * is authorized with the provider's personal API token (`Authorization: Bearer
 * pat_…`). The server already scopes `/tasks` to the caller, so "mine" is decided
 * server-side — no client-side identity filtering is needed.
 *
 * The wire format (`SPTask`) is mapped to the provider-internal `PlainspaceIssue`
 * here, keeping the real contract isolated to this file — the DTO interfaces
 * below are the endpoint contract.
 *
 * `getMyTasks$`, `getTeamTasks$` and `getById$` let errors propagate so no
 * caller can mistake a failed request for "no tasks"; the poll decides what to
 * show. The token check and claim pool reads fail soft (see each).
 */
@Injectable({ providedIn: 'root' })
export class PlainspaceApiService {
  private _http = inject(HttpClient);
  private _nativeHttp = inject(PLAINSPACE_NATIVE_HTTP);
  private readonly _createdTasks$ = new Subject<PlainspaceCreatedTask>();
  readonly createdTasks$ = this._createdTasks$.asObservable();

  /**
   * Verifies a token against the host, keeping "the server rejected this token"
   * (401/403) apart from "we never got an answer" (offline, DNS, TLS, 5xx). The
   * connect dialog needs that distinction: reporting a bad token for a request
   * that never arrived sends users into an endless re-copy loop (#9988).
   */
  verifyToken$(cfg: PlainspaceCfg): Observable<PlainspaceTokenCheck> {
    if (this._nativeHttp) {
      return this._verifyTokenNative$(cfg, this._nativeHttp);
    }
    // The body is typed `| null` on purpose: HttpClient declares it as the
    // generic but emits null for an empty body (a 204, or a 200 with no content
    // — a proxy or captive portal answering for the host). An empty body is no
    // verdict on the token and must never pass for a verified account (#9988).
    return this._http
      .get<SPMeResponse | null>(`${this._base(cfg)}/me`, { headers: this._headers(cfg) })
      .pipe(
        map((me): PlainspaceTokenCheck => {
          if (me) {
            return { status: 'ok', me };
          }
          Log.err('Plainspace: token check got an empty body');
          return { status: 'unreachable' };
        }),
        catchError((err: unknown) => of(toTokenCheck(err))),
      );
  }

  /** Verifies the token and returns the account's email + spaces, or null. */
  getMe$(cfg: PlainspaceCfg): Observable<SPMeResponse | null> {
    return this.verifyToken$(cfg).pipe(
      map((res) => (res.status === 'ok' ? res.me : null)),
    );
  }

  /**
   * The spaces (Plainspace projects) the token can access — used to let the user
   * link an existing space instead of creating a new one. Returns `null` when the
   * request fails (offline / invalid token) so callers can tell a genuine "no
   * spaces yet" (empty list) apart from an error.
   */
  getSpaces$(cfg: PlainspaceCfg): Observable<PlainspaceSpace[] | null> {
    return this.getMe$(cfg).pipe(
      map((me) =>
        me ? me.projects.map((p) => ({ id: p.id, name: p.name, slug: p.slug })) : null,
      ),
    );
  }

  /**
   * The human-facing web URL of the bound space (`{host}/{slug}`), so the project
   * menu can open it. `cfg.spaceId` holds the project UUID (or, if the user pasted
   * it, the slug), but the web app addresses spaces by slug — task URLs are
   * `{origin}/{slug}/item/{id}` — so resolve the canonical slug via `/me`. Returns
   * null when offline, the token is invalid, or the space is no longer accessible.
   */
  getSpaceUrl$(cfg: PlainspaceCfg): Observable<string | null> {
    if (!cfg.host || !cfg.spaceId) {
      return of(null);
    }
    const origin = plainspaceOrigin(cfg.host);
    return this.getMe$(cfg).pipe(
      map((me) => {
        // Guard the body shape defensively: a 200 with a malformed payload
        // (non-array `projects`) is NOT caught by getMe$'s HTTP catchError and
        // would otherwise throw here — becoming an unhandled rejection with no
        // OPEN_FAILED snack. Mirrors the Array.isArray guard in getMyTasks$.
        const projects = me && Array.isArray(me.projects) ? me.projects : [];
        const space = projects.find(
          (p) => p.id === cfg.spaceId || p.slug === cfg.spaceId,
        );
        // Require a non-empty slug: `space` with a blank slug would build the
        // host root ({host}/) — send OPEN_FAILED instead of the wrong page.
        return space?.slug ? `${origin}/${space.slug}` : null;
      }),
    );
  }

  /**
   * Tasks assigned to me in this provider's space — imported as SP tasks. Errors
   * propagate: an empty list must only ever mean "nothing is assigned to me".
   */
  getMyTasks$(cfg: PlainspaceCfg): Observable<PlainspaceIssue[]> {
    return this._http
      .get<SPTasksResponse>(`${this._base(cfg)}/tasks`, { headers: this._headers(cfg) })
      .pipe(
        map((res) => {
          // A 200 without a task list (HttpClient gives null for an empty body:
          // a proxy or captive portal answering for the host) is no answer at
          // all, like a token check's empty body (#9988). Read as "no tasks", it
          // would mark every linked task as no longer in my list.
          if (!Array.isArray(res?.tasks)) {
            throw new HttpErrorResponse({
              status: 0,
              statusText: 'No task list in the response',
              url: `${this._base(cfg)}/tasks`,
            });
          }
          // /tasks spans all my spaces; keep only this provider's space.
          return res.tasks
            .filter((t) => matchesSpace(t, cfg.spaceId))
            .map(mapSPTaskToIssue);
        }),
      );
  }

  /** Open tasks and the caller's assigned IDs in the bound space. */
  getTeamTasks$(cfg: PlainspaceCfg): Observable<SPTeamTasksResponse> {
    const url = this._teamTasksUrl(cfg);
    return this._http.get<unknown>(url, { headers: this._headers(cfg) }).pipe(
      map((res) => {
        if (!isTeamTasksResponse(res)) {
          throw new HttpErrorResponse({
            status: 0,
            statusText: 'Invalid team tasks response',
            url,
          });
        }
        return res;
      }),
    );
  }

  /** Team-list writes never claim a task or announce a personal task creation. */
  createTeamTask$(cfg: PlainspaceCfg, title: string): Observable<unknown> {
    return this._http.post(
      this._teamTasksUrl(cfg),
      { title },
      { headers: this._headers(cfg) },
    );
  }

  patchTeamTask$(
    cfg: PlainspaceCfg,
    taskId: string,
    changes: { title: string } | { scheduledAt: string | null } | { assigneeId: string },
  ): Observable<unknown> {
    return this._http.patch(
      `${this._teamTasksUrl(cfg)}/${encodeURIComponent(taskId)}`,
      changes,
      { headers: this._headers(cfg) },
    );
  }

  /** Unclaimed (unassigned, not-done) tasks in this space — the claim pool. */
  getUnclaimedTasks$(cfg: PlainspaceCfg): Observable<PlainspaceIssue[]> {
    // Filter to the bound space client-side so `spaceId` works whether it holds
    // the project UUID or the slug (the server `?projectId=` param only accepts
    // the UUID).
    return this._http
      .get<SPTasksResponse>(`${this._base(cfg)}/claimable-tasks`, {
        headers: this._headers(cfg),
      })
      .pipe(
        map((res) =>
          (Array.isArray(res?.tasks) ? res.tasks : [])
            .filter((t) => matchesSpace(t, cfg.spaceId))
            .map(mapSPTaskToIssue),
        ),
        catchError(() => of([])),
      );
  }

  /**
   * One task, or null when the server answers 404 (deleted, unassigned or no
   * longer a member — the server does not say which). Every other error
   * propagates, so an offline fetch is never read as a missing task.
   */
  getById$(id: string, cfg: PlainspaceCfg): Observable<PlainspaceIssue | null> {
    return this._http
      .get<SPTaskResponse>(`${this._base(cfg)}/tasks/${encodeURIComponent(id)}`, {
        headers: this._headers(cfg),
      })
      .pipe(
        map((res) => mapSPTaskToIssue(res.task)),
        catchError((err: unknown) =>
          err instanceof HttpErrorResponse && err.status === 404
            ? of(null)
            : throwError(() => err),
        ),
      );
  }

  /**
   * Self-assigns ("claims") a task. A 409 means another member already claimed
   * it. HTTP errors propagate so callers can distinguish a conflict from an outage.
   */
  claimTask$(id: string, cfg: PlainspaceCfg): Observable<PlainspaceIssue> {
    return this._http
      .post<SPTaskResponse>(
        `${this._base(cfg)}/tasks/${encodeURIComponent(id)}/claim`,
        {},
        { headers: this._headers(cfg) },
      )
      .pipe(map((res) => mapSPTaskToIssue(res.task)));
  }

  /**
   * The members of the bound space a task can be handed to (everyone but me).
   * Errors propagate: a 404 is a server too old to hand tasks off.
   */
  getSpaceMembers$(cfg: PlainspaceCfg): Observable<PlainspaceMember[]> {
    return this._http
      .get<SPSpaceMembersResponse>(
        `${this._base(cfg)}/spaces/${encodeURIComponent(cfg.spaceId ?? '')}/members`,
        { headers: this._headers(cfg) },
      )
      .pipe(map((res) => (Array.isArray(res?.members) ? res.members : [])));
  }

  /**
   * Pushes completion and/or title back to Plainspace, or hands the task off.
   * Resolves to the echoed task, or null when the answer is not a task. HTTP
   * errors propagate: the sync adapter tells a server too old for a field
   * (422) apart from offline and server errors.
   */
  patchTask$(
    id: string,
    fields: PlainspaceTaskPatch,
    cfg: PlainspaceCfg,
  ): Observable<PlainspacePatchConfirmation | null> {
    return this._http
      .patch<unknown>(`${this._base(cfg)}/tasks/${encodeURIComponent(id)}`, fields, {
        headers: this._headers(cfg),
      })
      .pipe(map(parsePlainspacePatchConfirmation));
  }

  /**
   * Creates a new task in the bound space (`cfg.spaceId`) and returns it mapped
   * to a `PlainspaceIssue`. The symmetric twin of `claimTask$`: it lets a task
   * added to a Plainspace-backed project appear for the team. Used by the
   * two-way-sync adapter's `createIssue`. Errors propagate (unlike the reads and
   * like `createSpace$`) so the auto-create effect can surface a failure snack
   * instead of silently dropping the task.
   */
  createTask$(title: string, cfg: PlainspaceCfg): Observable<PlainspaceIssue> {
    return this._http
      .post<SPTaskResponse>(
        `${this._base(cfg)}/tasks`,
        { spaceId: cfg.spaceId, title },
        { headers: this._headers(cfg) },
      )
      .pipe(
        map((res) => mapSPTaskToIssue(res.task)),
        tap((issue) => this._createdTasks$.next({ cfg, taskId: issue.id })),
      );
  }

  /**
   * Deletes a task assigned to me for everyone in its space (server soft
   * delete). Errors propagate (like `createTask$`): the delete effect treats a
   * 404 as already gone and reports any other failure.
   */
  deleteTask$(id: string, cfg: PlainspaceCfg): Observable<void> {
    return this._http.delete<void>(`${this._base(cfg)}/tasks/${encodeURIComponent(id)}`, {
      headers: this._headers(cfg),
    });
  }

  /** Creates a remote space and returns its id (used by the share flow). */
  createSpace$(title: string, cfg: PlainspaceCfg): Observable<{ id: string }> {
    return this._http
      .post<SPCreateSpaceResponse>(
        `${this._base(cfg)}/spaces`,
        { name: title },
        { headers: this._headers(cfg) },
      )
      .pipe(map((res) => ({ id: res.project.id })));
  }

  searchIssues$(query: string, cfg: PlainspaceCfg): Observable<SearchResultItem[]> {
    const term = query.trim().toLowerCase();
    return this.getMyTasks$(cfg).pipe(
      map((issues) =>
        issues
          .filter((issue) => !term || issue.title.toLowerCase().includes(term))
          .map((issue) => mapPlainspaceIssueToSearchResult(issue)),
      ),
    );
  }

  private _verifyTokenNative$(
    cfg: PlainspaceCfg,
    nativeHttp: PlainspaceNativeHttp,
  ): Observable<PlainspaceTokenCheck> {
    const opts: HttpOptions = {
      url: `${this._base(cfg)}/me`,
      method: 'GET',
      headers: { Authorization: `Bearer ${cfg.token ?? ''}` },
    };
    // `defer` so the retry re-sends; one retry after a short delay mirrors
    // NetworkRetryInterceptorService, which a direct native call bypasses.
    return defer(() => nativeHttp(opts)).pipe(
      retry({ count: 1, delay: NATIVE_RETRY_DELAY_MS }),
      map(toNativeTokenCheck),
      catchError((err: unknown) => of(toNativeErrorTokenCheck(err, cfg))),
    );
  }

  private _teamTasksUrl(cfg: PlainspaceCfg): string {
    return `${this._base(cfg)}/spaces/${encodeURIComponent(cfg.spaceId ?? '')}/team-tasks`;
  }

  private _base(cfg: PlainspaceCfg): string {
    return `${plainspaceOrigin(cfg.host ?? '')}/api/integration`;
  }

  private _headers(cfg: PlainspaceCfg): HttpHeaders {
    return new HttpHeaders({ Authorization: `Bearer ${cfg.token ?? ''}` });
  }
}

/**
 * Outcome of a `/me` token check. A rejected token and an unanswered request
 * are different user problems and must not collapse into one message (#9988).
 */
export type PlainspaceTokenCheck =
  | { status: 'ok'; me: SPMeResponse }
  | { status: 'invalid-token' }
  | { status: 'unreachable' };

// 401/403 is the server giving a verdict on the token; everything else (status
// 0 = no response at all, 5xx, a non-HTTP throw) means we never got one. Only
// the status is logged — never the token or the host (sync rule #9).
const toTokenCheck = (err: unknown): PlainspaceTokenCheck => {
  const status = err instanceof HttpErrorResponse ? err.status : 0;
  Log.err('Plainspace: token check failed', { status });
  return status === 401 || status === 403
    ? { status: 'invalid-token' }
    : { status: 'unreachable' };
};

const NATIVE_RETRY_DELAY_MS = 500;

// CapacitorHttp resolves for every HTTP status, so the verdict comes from the
// status code; same rules as `toTokenCheck`.
const toNativeTokenCheck = (res: HttpResponse): PlainspaceTokenCheck => {
  if (res.status >= 200 && res.status < 300) {
    if (isRecord(res.data)) {
      return { status: 'ok', me: res.data as unknown as SPMeResponse };
    }
    Log.err('Plainspace: token check got an empty body');
    return { status: 'unreachable' };
  }
  Log.err('Plainspace: token check failed', { status: res.status });
  return res.status === 401 || res.status === 403
    ? { status: 'invalid-token' }
    : { status: 'unreachable' };
};

// A native rejection means no HTTP response at all (DNS, TLS, timeout). The
// Java exception class name arrives as `code` and its message as `message` — the
// cause #9988 needs and the patched XHR hides. Exception messages can name the
// host (e.g. UnknownHostException), resolved and local IP addresses
// (ConnectException) or a whole header value (a token with a stray invisible
// character fails header validation), so all of those are redacted.
const toNativeErrorTokenCheck = (
  err: unknown,
  cfg: Pick<PlainspaceCfg, 'host' | 'token'>,
): PlainspaceTokenCheck => {
  const errorName = isRecord(err) && typeof err['code'] === 'string' ? err['code'] : null;
  const errorMessage = redactNativeErrorMessage(
    err instanceof Error ? err.message : String(err),
    cfg,
  );
  Log.err('Plainspace: token check failed natively', { errorName, errorMessage });
  return { status: 'unreachable' };
};

const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const redactNativeErrorMessage = (
  message: string,
  { host, token }: Pick<PlainspaceCfg, 'host' | 'token'>,
): string => {
  let redacted = message;
  if (token) {
    redacted = redacted.split(token).join('<token>');
  }
  // A header-validation failure prints the whole value after "value:".
  redacted = redacted.replace(/\bBearer\s+\S+/gi, 'Bearer <token>');
  const hostname = host ? host.replace(/^[a-z]+:\/\//i, '').split(/[/:]/)[0] : '';
  if (hostname) {
    redacted = redacted.replace(new RegExp(escapeRegExp(hostname), 'gi'), '<host>');
  }
  return redacted
    .replace(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g, '<ip>')
    .replace(/\b[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}\b/gi, '<ip>');
};

/** A Plainspace space (project) the connected account can bind a provider to. */
export interface PlainspaceSpace {
  id: string;
  name: string;
  slug: string;
}

/** The Plainspace integration task DTO (`GET /api/integration/tasks`). */
interface SPTask {
  id: string;
  title: string;
  done: boolean;
  projectId: string;
  projectName: string;
  projectSlug: string;
  listId: string;
  url: string;
  createdAt: string;
  updatedAt: string;
  // ISO instant the task is scheduled for, or null when unscheduled. For
  // recurring items this is the next occurrence (server-advanced).
  scheduledAt: string | null;
  // Whether the task repeats in Plainspace (the cadence stays server-side).
  isRecurring: boolean;
}

interface SPTaskResponse {
  task: SPTask;
}

/** Fields the integration PATCH takes; at least one is sent. */
export interface PlainspaceTaskPatch {
  done?: boolean;
  title?: string;
  /** ISO instant, or null for "no time". */
  scheduledAt?: string | null;
  /** Hands the task to this member of its space; null releases it to the space. */
  assigneeId?: string | null;
}

/** A member of a space, as `GET /spaces/:id/members` lists them. */
export interface PlainspaceMember {
  id: string;
  displayName: string;
  /** Supplied for assignees by newer team overview endpoints. */
  color?: string;
}

interface SPSpaceMembersResponse {
  members: PlainspaceMember[];
}

export interface PlainspaceTeamTask {
  id: string;
  title: string;
  scheduledAt?: string | null;
  isRecurring: boolean;
  url: string;
  assignee: PlainspaceMember | null;
}

export interface SPTeamTasksResponse {
  canScheduleTeamTasks?: boolean;
  canEditTeamTasks?: boolean;
  canAssignUnclaimedTasks?: boolean;
  tasks: PlainspaceTeamTask[];
  assignedTaskIds: string[];
}

export interface PlainspaceCreatedTask {
  cfg: PlainspaceCfg;
  taskId: string;
}

/**
 * What a PATCH answer echoes; `title`, `scheduledAt` and `updatedAt` are absent
 * when the answer omits them.
 */
export type PlainspacePatchConfirmation = Pick<PlainspaceIssue, 'id' | 'isDone'> & {
  title?: string;
  scheduledAt?: string | null;
  updatedAt?: string;
};

interface SPTasksResponse {
  tasks: SPTask[];
}

interface SPCreateSpaceResponse {
  project: { id: string };
}

export interface SPMeResponse {
  email: string;
  projects: {
    id: string;
    name: string;
    slug: string;
    memberDisplayName: string;
    role: string;
  }[];
}

// `cfg.spaceId` may hold either the Plainspace project UUID or its slug (what
// users see in the space URL, e.g. plainspace.org/<slug>/…), so match both.
const matchesSpace = (t: SPTask, spaceId: string | null | undefined): boolean =>
  !spaceId || t.projectId === spaceId || t.projectSlug === spaceId;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isTeamTask = (value: unknown): value is PlainspaceTeamTask => {
  if (!isRecord(value)) {
    return false;
  }
  const assignee = value['assignee'];
  const scheduledAt = value['scheduledAt'];
  return (
    typeof value['id'] === 'string' &&
    !!value['id'] &&
    typeof value['title'] === 'string' &&
    typeof value['isRecurring'] === 'boolean' &&
    (scheduledAt == null ||
      (typeof scheduledAt === 'string' && Number.isFinite(Date.parse(scheduledAt)))) &&
    typeof value['url'] === 'string' &&
    (assignee === null ||
      (isRecord(assignee) &&
        typeof assignee['id'] === 'string' &&
        typeof assignee['displayName'] === 'string'))
  );
};

const isTeamTasksResponse = (value: unknown): value is SPTeamTasksResponse =>
  isRecord(value) &&
  Array.isArray(value['tasks']) &&
  value['tasks'].every(isTeamTask) &&
  Array.isArray(value['assignedTaskIds']) &&
  value['assignedTaskIds'].every((id: unknown) => typeof id === 'string' && !!id);

const parsePlainspacePatchConfirmation = (
  value: unknown,
): PlainspacePatchConfirmation | null => {
  if (!isRecord(value) || !isRecord(value['task'])) {
    return null;
  }
  const task = value['task'];
  if (
    typeof task['id'] !== 'string' ||
    !task['id'] ||
    typeof task['done'] !== 'boolean'
  ) {
    return null;
  }
  return {
    id: task['id'],
    isDone: task['done'],
    ...(typeof task['title'] === 'string' ? { title: task['title'] } : {}),
    ...(typeof task['scheduledAt'] === 'string' || task['scheduledAt'] === null
      ? { scheduledAt: task['scheduledAt'] }
      : {}),
    ...(typeof task['updatedAt'] === 'string' ? { updatedAt: task['updatedAt'] } : {}),
  };
};

const mapSPTaskToIssue = (t: SPTask): PlainspaceIssue => ({
  id: t.id,
  title: t.title,
  isDone: t.done,
  updatedAt: t.updatedAt,
  url: t.url,
  projectId: t.projectId,
  // Normalize to a canonical UTC ISO instant so equivalent server encodings do
  // not appear as schedule changes in polling and baseline comparisons.
  scheduledAt: t.scheduledAt ? new Date(t.scheduledAt).toISOString() : null,
  isRecurring: !!t.isRecurring,
});
