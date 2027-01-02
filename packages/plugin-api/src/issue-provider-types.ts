// Public types for plugin authors who build issue provider plugins

import { OAuthFlowConfig } from './types';

export interface PluginSearchResult {
  id: string;
  title: string;
  url?: string;
  status?: string;
  assignee?: string;
  /** Labels/tags used by tagIds field mappings during initial import */
  labels?: string[];
  /** Event start timestamp (ms) - required for agenda view */
  start?: number;
  /** Precise due-with-time timestamp (ms) for timed events. When set, the task is
   *  created with dueWithTime instead of dueDay on initial import. */
  dueWithTime?: number;
  /** Event duration in milliseconds - used for calendar display */
  duration?: number;
  /** True if this is an all-day event */
  isAllDay?: boolean;
  /** Event description / body text */
  description?: string;
  /** Color of the event's calendar, used to tell calendars apart in agenda views:
   *  hex, rgb(a), hsl(a) or a color name (e.g. '#fbe983'); other values are
   *  ignored. A color the user set on the provider takes precedence. */
  color?: string;
  /** Id of the parent issue. On add, the task becomes a subtask of the task linked
   *  to that issue, when one exists (see also `getSubTasks`). */
  parentId?: string;
  /** Set when Super Productivity created this issue for a task (`createIssue`'s
   *  `ctx.taskId`). Auto-import skips it while that task exists, and always when
   *  sync is enabled, since sync delivers the task already linked. */
  createdForTaskId?: string;
  /** Provider-specific fields used by issue display and field mappings */
  [key: string]: unknown;
}

export interface PluginIssue {
  id: string;
  title: string;
  body?: string;
  url?: string;
  /**
   * Without an `isDone` field mapping, a state listed in `doneStates` marks
   * the task done on add; any other value marks it not done. A refresh only
   * re-applies this when the provider declares a non-empty `doneStates`.
   * Leave it unset when done-ness is unknown; a refresh then keeps the
   * task's done state.
   */
  state?: string;
  /** Freshness marker; a refresh pulls only when it is greater than the stored
   *  one, or different with `isLastUpdatedOpaque`. */
  lastUpdated?: number;
  assignee?: string;
  labels?: string[];
  comments?: PluginIssueComment[];
  /** Story points or weight; becomes the task's `issuePoints` on add and refresh */
  points?: number;
  /** Estimated time in ms. When greater than 0 it becomes the task's `timeEstimate` on
   *  add, and again on every refresh that finds the issue changed (`lastUpdated`),
   *  replacing a local edit, like the former built-in providers. A `timeEstimate`
   *  field mapping takes precedence; declare one with `pullOnly` to pull the estimate
   *  only when the remote value changed. Older hosts ignore this field. */
  timeEstimate?: number;
  [key: string]: unknown;
}

export interface PluginIssueComment {
  author: string;
  body: string;
  created: number;
  [key: string]: unknown;
}

export interface PluginIssueField {
  field: string;
  label: string;
  type?: 'text' | 'markdown' | 'link' | 'date' | 'list';
  /** For type 'link': field name on PluginIssue containing the URL */
  linkField?: string;
  /** Hide this field when its value is falsy */
  hideEmpty?: boolean;
}

export interface PluginCommentsConfig {
  authorField?: string;
  bodyField?: string;
  createdField?: string;
  avatarField?: string;
  sortField?: string;
}

export type PluginSyncDirection = 'off' | 'pullOnly' | 'pushOnly' | 'both';

export interface PluginFieldMapping {
  /**
   * `tagIds` maps Super Productivity tags by title/label, not by internal tag id:
   * - `toIssueValue` receives a sorted string[] of local tag titles.
   * - `toTaskValue` must return a string[] of tag titles/labels to match or create locally.
   */
  taskField:
    | 'isDone'
    | 'title'
    | 'notes'
    | 'dueDay'
    | 'dueWithTime'
    | 'timeEstimate'
    | 'tagIds'
    | 'deadlineDay'
    | 'deadlineWithTime';
  issueField: string;
  defaultDirection: PluginSyncDirection;
  /** The field can only be pulled: the sync settings offer `off` and `pullOnly`.
   *  Required for `deadlineDay` and `deadlineWithTime`, which are never pushed
   *  unless `isDirectEditPush` is set too.
   *  On add, `toTaskValue` also runs for a missing issue value and a `null` result
   *  clears the task field (e.g. no default schedule for an undated issue).
   *  On refresh, a changed issue value is applied even when it maps to the
   *  same task value as before, so `toTaskValue` and `mutuallyExclusive` run
   *  (a date moved to another all-day value still clears a local time).
   *  Pull-only mappings reading the same `issueField` share the first one's
   *  direction and show one setting. */
  isPullOnly?: boolean;
  /** Together with `isPullOnly`, for dates: the sync settings also offer the push
   *  directions, and only a value the user sets or clears in the app is sent. A
   *  value that merely differs from the issue never is. A cleared value reaches
   *  `updateIssue` as `null`. Older hosts ignore this and only pull. */
  isDirectEditPush?: boolean;
  /** Task fields to clear when this field is set (e.g. dueWithTime and dueDay are mutually exclusive) */
  mutuallyExclusive?: string[];
  toIssueValue(
    taskValue: unknown,
    ctx: { issueId: string; issueNumber?: number },
  ): unknown;
  toTaskValue(
    issueValue: unknown,
    ctx: { issueId: string; issueNumber?: number },
  ): unknown;
}

export interface PluginFormField {
  key: string;
  type:
    | 'input'
    | 'password'
    | 'textarea'
    | 'checkbox'
    | 'select'
    | 'multiSelect'
    | 'link'
    | 'oauthButton';
  label: string;
  required?: boolean;
  /** Help text shown below the field */
  description?: string;
  options?: { label: string; value: string }[];
  /** For type 'link': the URL to open */
  url?: string;
  /** Regex pattern for input validation */
  pattern?: string;
  /** Place this field in the collapsible "Advanced Config" section */
  advanced?: boolean;
  /** Only show this field when the specified config key is truthy */
  showIf?: string;
  /** For type 'oauthButton': OAuth flow configuration */
  oauthConfig?: OAuthFlowConfig;
  /** For type 'select': dynamically load options at runtime (e.g. after OAuth) */
  loadOptions?(
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<{ label: string; value: string }[]>;
}

export interface PluginHttpOptions {
  params?: Record<string, string>;
  headers?: Record<string, string>;
  timeout?: number;
  /** Response type — 'json' (default) or 'text' for XML/iCal responses */
  responseType?: 'json' | 'text';
}

export interface PluginHttp {
  get<T = unknown>(url: string, options?: PluginHttpOptions): Promise<T>;
  post<T = unknown>(url: string, body: unknown, options?: PluginHttpOptions): Promise<T>;
  put<T = unknown>(url: string, body: unknown, options?: PluginHttpOptions): Promise<T>;
  patch<T = unknown>(url: string, body: unknown, options?: PluginHttpOptions): Promise<T>;
  delete<T = unknown>(url: string, options?: PluginHttpOptions): Promise<T>;
  /** Send a request with an arbitrary HTTP method (e.g. PROPFIND, REPORT) */
  request<T = unknown>(
    method: string,
    url: string,
    body?: unknown,
    options?: PluginHttpOptions,
  ): Promise<T>;
}

export interface IssueProviderPluginDefinition {
  configFields: PluginFormField[];
  getHeaders(
    config: Record<string, unknown>,
  ): Record<string, string> | Promise<Record<string, string>>;
  searchIssues(
    searchTerm: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginSearchResult[]>;
  getById(
    issueId: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginIssue>;
  /**
   * Optional batch variant of `getById`, used when refreshing many tasks at
   * once. Implement it when the API can return several issues in one request.
   * Ids missing from the result are skipped (not treated as deleted).
   */
  getByIds?(
    issueIds: string[],
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginIssue[]>;
  /** `''` when the link can't be derived from id and config: the host then reads
   *  the issue's `url` via `getById`, if `issueDisplay` has a `link` field. */
  getIssueLink(issueId: string, config: Record<string, unknown>): string;
  testConnection?(config: Record<string, unknown>, http: PluginHttp): Promise<boolean>;
  /** `ctx.existingIssueIds` (absent in older hosts) lists the issue ids already linked
   *  to a task of this provider; the host also filters them out of the result. */
  getNewIssuesForBacklog?(
    config: Record<string, unknown>,
    http: PluginHttp,
    ctx?: { existingIssueIds: string[] },
  ): Promise<PluginSearchResult[]>;
  /** Optional: child issues added as subtasks when their parent issue is added.
   *  Deeper descendants can be included, after their parent and with `parentId`:
   *  the app shows up to three levels and puts anything below on the third.
   *  The host skips issues that already have a task. Hosts up to v20.4.0 add
   *  everything returned, on one level. */
  getSubTasks?(
    issueId: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginSearchResult[]>;
  /** Optional poll interval for one provider config (ms), e.g. a user setting.
   *  The host clamps it to 1 minute to 1 day; for a value that is not a
   *  positive number, or on a throw, it uses the manifest's `pollIntervalMs`. */
  getPollIntervalMs?(config: Record<string, unknown>): number;
  /** Optional: resolve the remote project for auto-create when a new top-level
   *  task is added to a local project other than the provider's configured
   *  default project. Return a remote project id to create the issue there, or
   *  undefined to skip. */
  resolveAutoCreateProjectId?(
    localProjectId: string,
    config: Record<string, unknown>,
  ): string | undefined;
  /** `PluginIssue.lastUpdated` is a version marker (e.g. a hashed ETag) rather than a
   *  timestamp: any difference from the stored value means the issue changed. */
  isLastUpdatedOpaque?: boolean;
  issueDisplay: PluginIssueField[];
  commentsConfig?: PluginCommentsConfig;
  fieldMappings?: PluginFieldMapping[];
  /** To leave changes out on purpose, throw an error with `isExpectedSyncSkip: true`:
   *  the user gets no message. If other changes were written, list the issue fields
   *  left out in its `skippedFields`; without it, nothing counts as written. */
  updateIssue?(
    id: string,
    changes: Record<string, unknown>,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<void>;
  /** `ctx.taskId` (absent in older hosts) is the task the issue is created for.
   *  `ctx.remoteProjectId` is set when `resolveAutoCreateProjectId` chose the
   *  remote project for a mirrored local project. */
  createIssue?(
    title: string,
    config: Record<string, unknown>,
    http: PluginHttp,
    ctx?: { taskId: string; remoteProjectId?: string },
  ): Promise<{ issueId: string; issueNumber?: number; issueData: PluginIssue }>;
  extractSyncValues?(issue: PluginIssue): Record<string, unknown>;
  deleteIssue?(
    id: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<void>;
  /** Issue states that indicate the issue was deleted remotely (e.g. ['cancelled'] for Google Calendar) */
  deletedStates?: string[];
  /** Issue states that mark the task as done, matched case-insensitively (e.g. ['closed', 'done']).
   *  Defaults to 'closed', 'done', 'completed' and 'resolved' on add; an empty list means no state counts as done.
   *  Only a non-empty list makes a refresh update the task's done state; leave it unset (or map `isDone`) otherwise. */
  doneStates?: string[];
  /** Optional time-block integration. Plugins that implement this allow SP tasks
   *  to automatically create/update/delete calendar events when scheduled to a specific time. */
  timeBlock?: {
    /** Create or update a time-block event for the given task. */
    upsertEvent(
      taskId: string,
      eventData: {
        title: string;
        dueWithTime: number;
        durationMs: number;
        isDone: boolean;
      },
      config: Record<string, unknown>,
      http: PluginHttp,
    ): Promise<void>;
    /** Optional: create or update an all-day event for a task planned for a day
     *  (`dueDay`, `YYYY-MM-DD`) without a time. Use the same per-task event as
     *  `upsertEvent`, so moving a task between a time and a day replaces it and
     *  `deleteEvent` removes either. The host calls it only while the well-known
     *  config key `isAutoTimeBlockAllDay` (checkbox) is on as well as
     *  `isAutoTimeBlock` — the plugin should expose it as a config field. */
    upsertAllDayEvent?(
      taskId: string,
      eventData: {
        title: string;
        dueDay: string;
        isDone: boolean;
      },
      config: Record<string, unknown>,
      http: PluginHttp,
    ): Promise<void>;
    /** Delete the time-block event for the given task. */
    deleteEvent(
      taskId: string,
      config: Record<string, unknown>,
      http: PluginHttp,
    ): Promise<void>;
    /** Optional: write a finished work session (time actually tracked on a task)
     *  as a calendar event. The host calls it once per session, only on the device
     *  that tracked it, and only while the well-known config key `isLogWorkSessions`
     *  (checkbox) is on — the plugin should expose it as a config field. */
    logWorkSession?(
      session: PluginWorkSession,
      config: Record<string, unknown>,
      http: PluginHttp,
    ): Promise<void>;
  };
  /** Optional time tracking (worklog) integration. When implemented, the host offers
   *  its track-time dialog after a linked task is marked done. The dialog is controlled
   *  by these well-known config keys, which the plugin should expose as config fields:
   *  - `isShowTimeTrackingDialog` (checkbox) — show the dialog when a task is done
   *  - `isShowTimeTrackingDialogForEachSubTask` (checkbox) — show it per subtask instead
   *  - `timeTrackingDialogDefaultTime` (select: `AllTime` | `AllTimeMinusLogged` |
   *    `TimeToday` | `TimeYesterday`) — preselected time; the dialog can update it
   *  - `isSubmitWorklogOnFinishDay` (checkbox) — when the user finishes a day, offer
   *    one dialog that submits the unlogged time of every linked task worked on that
   *    day, via `logTime` and `getTimeLogged`. `started` is the start of the finished
   *    day, but `timeSpentMs` also includes time from earlier days not yet submitted.
   *    `comment` is empty and `activityId` is never set, so the plugin picks defaults.
   *    Offer it as an alternative to `isShowTimeTrackingDialog`: time logged in that
   *    dialog is not tracked as submitted, so enabling both can log it twice. */
  timeTracking?: PluginTimeTracking;
  /** Optional status transitions. When implemented, the host moves the linked issue
   *  when its task is started (made the current task; a subtask starts its parent's
   *  issue) or marked done (not for won't-do tasks). It reads these well-known config
   *  keys, which the plugin should expose as config fields (e.g. selects with
   *  `loadOptions`); each holds `DO_NOT`, `ALWAYS_ASK` or a transition id, and unset
   *  means `DO_NOT`:
   *  - `transitionOnStart` — when the task is started. This includes automatic
   *    resumes (after a pause or a focus-mode break, a restored session), so
   *    `transitionIssue` should cheaply return null when the issue already has the
   *    target status.
   *  - `transitionOnDone` — when the user marks the task done; each task of a bulk
   *    completion separately. Not when a refresh pulls a done state (`doneStates`, an
   *    `isDone` field mapping), so a remote status is never overwritten.
   *  `ALWAYS_ASK` opens a host dialog that lists `getTransitions` and shows the
   *  issue's `state` and `assignee`. After a transition the host refreshes the task.
   *  Older hosts ignore `transitions`: the config fields show but do nothing. */
  transitions?: PluginIssueTransitions;
  /** Optional: upload a file to the issue. When implemented, the host shows an upload
   *  button in the issue panel and reloads the issue afterwards. Throw to report an
   *  error. Older hosts ignore it. */
  uploadAttachment?(
    issueId: string,
    file: File,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<void>;
}

export interface PluginIssueTransition {
  id: string;
  name: string;
}

export interface PluginIssueTransitions {
  /** Statuses the issue can be moved to, for the host's `ALWAYS_ASK` dialog */
  getTransitions(
    issueId: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<PluginIssueTransition[]>;
  /** Moves the issue to the given transition. Resolves with the name of the new
   *  status for the success message, or null when the issue already had it (nothing
   *  changed, no message). Throw to report an error. */
  transitionIssue(
    issueId: string,
    transitionId: string,
    config: Record<string, unknown>,
    http: PluginHttp,
    ctx: { trigger: 'start' | 'done' },
  ): Promise<string | null>;
}

export interface PluginWorkSession {
  taskId: string;
  /** Task title when the session ended */
  title: string;
  /** Start of the session (ms timestamp) */
  start: number;
  /** End of the session (ms timestamp) */
  end: number;
}

export interface PluginTimeEntry {
  /** Start of the logged work (ms timestamp) */
  started: number;
  timeSpentMs: number;
  comment: string;
  /** Selected activity id, when the plugin provides activities */
  activityId?: number;
}

export interface PluginTimeTracking {
  /** Create a time entry for the issue. Throw to keep the dialog open. */
  logTime(
    issueId: string,
    entry: PluginTimeEntry,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<void>;
  /** Time already logged on the issue by the current user (ms) */
  getTimeLogged?(
    issueId: string,
    config: Record<string, unknown>,
    http: PluginHttp,
  ): Promise<number>;
  /** Activities (e.g. "Development") the user can pick for a time entry. `ctx` names
   *  the issue the dialog logs time for (absent in hosts older than this field). */
  getActivities?(
    config: Record<string, unknown>,
    http: PluginHttp,
    ctx?: { issueId: string },
  ): Promise<{ id: number; name: string }[]>;
}

export interface IssueProviderManifestConfig {
  pollIntervalMs: number;
  /** Fallback provider icon, used where the plugin's own `icon.svg` is unavailable.
   * Must be the name of a built-in SVG icon (e.g. 'github', 'calendar');
   * Material icon ligatures (e.g. 'confirmation_number') are not SVG icons and
   * render no provider icon. */
  icon: string;
  /** Short human-readable name for the issue provider (e.g. 'GitHub', 'ClickUp').
   * Used in UI chips and labels. Falls back to the plugin name if not set. */
  humanReadableName?: string;
  issueStrings?: { singular: string; plural: string };
  /** Show calendar-style agenda view instead of search-based list */
  useAgendaView?: boolean;
  /** Pre-select auto-import of new issues to backlog when creating this provider */
  defaultAutoAddToBacklog?: boolean;
  /** Custom issue provider key for migrated built-in providers (e.g. 'GITHUB').
   * When set, the plugin registers under this key instead of 'plugin:<pluginId>'. */
  issueProviderKey?: string;
  /** Allow requests to private/local network addresses (e.g. for self-hosted CalDAV).
   * Default is false — SSRF protections block private IPs and localhost. */
  allowPrivateNetwork?: boolean;
}
