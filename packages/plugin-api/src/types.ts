// Types for Super Productivity Plugin API
// This package provides TypeScript types for developing plugins

import {
  IssueProviderManifestConfig,
  IssueProviderPluginDefinition,
  PluginHttpOptions,
} from './issue-provider-types';

export interface PluginMenuEntryCfg {
  pluginId: string;
  label: string;
  icon?: string;
  onClick: () => void;
}

export type PluginTaskContextMenuTarget = 'TASK' | 'SUBTASK';

export interface PluginTaskContextMenuContext {
  readonly taskId: string;
}

/**
 * A plugin action shown in the task context menu's dedicated plugin submenu.
 * Register from plugin.js; callback registrations are not supported in iframe
 * index.html files.
 */
export interface PluginTaskContextMenuEntryCfg {
  /** Unique within this plugin. */
  id: string;
  /** A non-empty action label of at most 80 characters. */
  label: string;
  /** Optional Material icon ligature name. Custom SVG assets are not supported. */
  icon?: string;
  /** Defaults to both regular tasks and subtasks when omitted; an empty array is invalid. */
  showFor?: readonly PluginTaskContextMenuTarget[];
  onClick: (context: PluginTaskContextMenuContext) => void | Promise<void>;
}

export enum PluginHooks {
  TASK_CREATED = 'taskCreated',
  TASK_COMPLETE = 'taskComplete',
  TASK_UPDATE = 'taskUpdate',
  TASK_DELETE = 'taskDelete',
  CURRENT_TASK_CHANGE = 'currentTaskChange',
  FINISH_DAY = 'finishDay',
  LANGUAGE_CHANGE = 'languageChange',
  PERSISTED_DATA_CHANGED = 'persistedDataChanged',
  ACTION = 'action',
  ANY_TASK_UPDATE = 'anyTaskUpdate',
  PROJECT_LIST_UPDATE = 'projectListUpdate',
  WORK_CONTEXT_CHANGE = 'workContextChange',
  /**
   * Tasks, projects, tags or sections changed from any source (remote sync included), or
   * the selected or tracked task changed. Coalesced; no payload. Refresh views
   * only: it fires on every device for a synced change, so do not write data
   * in response.
   */
  DATA_CHANGED = 'dataChanged',
  /**
   * The user's logical day changed while the app runs (see DayChangePayload).
   * Not fired at startup; read getDayContext() on load. Fires on every device,
   * so refresh views only and do not write data in response.
   */
  DAY_CHANGE = 'dayChange',
}

export type Hooks = PluginHooks;

/** Displays the plugin's index.html in the task details panel. */
export interface PluginTaskDetailBlockCfg {
  /** Unique within this plugin. Use 1–64 lowercase letters, digits, hyphens or underscores. Start with a letter or digit. */
  id: string;
  /** Plain-text panel title of at most 80 characters. */
  label: string;
}

export interface PluginTaskDetailContext {
  readonly taskId: string;
  readonly blockId: string;
}

export interface PluginBaseCfg {
  /** Present only inside a task detail block. */
  taskDetail?: PluginTaskDetailContext;
  theme: 'light' | 'dark';
  appVersion: string;
  platform: 'web' | 'desktop' | 'android' | 'ios';
  isDev: boolean;
  lang?: {
    code: string;
    [key: string]: unknown;
  };
}

export interface DialogButtonCfg {
  label: string;
  icon?: string;
  onClick?: () => void | Promise<void>;
  color?: 'primary' | 'warn';
  raised?: boolean;
}

export type DialogResult = string | undefined;

export interface DialogCfg {
  title?: string;
  /**
   * Rich HTML sanitized by the host before rendering, rebuilt from an allowlist.
   * Semantic HTML, native form controls and inline layout styles are preserved;
   * scripts, event-handler attributes, unsafe URLs, inline `<svg>` and `style`
   * values containing `url(` are removed. Escape untrusted values yourself.
   */
  htmlContent?: string;
  content?: string;
  okBtnLabel?: string;
  cancelBtnLabel?: string;
  buttons?: DialogButtonCfg[];
}

export interface SnackCfg {
  msg: string;
  type?: 'SUCCESS' | 'ERROR' | 'WARNING' | 'INFO';
  ico?: string;
  /**
   * Optional action button; the snack stays visible longer when set.
   * plugin.js only — functions cannot cross the iframe postMessage boundary.
   */
  action?: SnackActionCfg;
}

export interface SnackActionCfg {
  label: string;
  onClick: () => void;
}

export type SnackCfgLimited = SnackCfg;

export interface NotifyCfg {
  title: string;
  body: string;
}

export interface PluginNodeScriptConfig {
  allowedPaths?: string[]; // Specific paths the script can access
  timeout?: number; // Default timeout in milliseconds for scripts
  memoryLimit?: string; // Default memory limit (e.g., '128MB', '256MB')
}

export interface PluginNodeScriptRequest {
  script: string;
  timeout?: number;
  args?: unknown[];
}

export interface PluginNodeScriptError {
  code:
    | 'TIMEOUT'
    | 'MEMORY_LIMIT'
    | 'SCRIPT_ERROR'
    | 'PERMISSION_DENIED'
    | 'INVALID_SCRIPT'
    | 'NO_CONSENT';
  message: string;
  details?: {
    line?: number;
    column?: number;
    scriptSnippet?: string;
  };
}

export interface PluginNodeScriptResult {
  success: boolean;
  result?: unknown;
  error?: string | PluginNodeScriptError;
  executionTime?: number;
  resourceUsage?: {
    peakMemoryMB?: number;
    cpuTime?: number;
  };
}

/**
 * Kinds of user data a plugin can declare in `dataSharing`. The host renders each as a
 * translated label; values unknown to an older app render as "other data".
 */
export type PluginSharedData =
  | 'credentials' // tokens or passwords the user entered for this recipient
  | 'userText' // free text the user types for the recipient: search terms, a request
  | 'taskTitles'
  | 'taskNotes'
  | 'taskSchedule' // due dates and times, estimates, free time
  | 'taskStatus' // done state
  | 'timeTracked' // worklogs and their comments, time spent
  | 'projectAndTagNames'
  | 'ids'; // task, project or tag ids

/** One recipient of a plugin's data. See `PluginManifest.dataSharing`. */
export interface PluginDataDestination {
  /** Shown as-is, e.g. "GitHub". */
  recipient: string;
  /** Exact hostnames, like `allowedHosts`. */
  hosts?: string[];
  /** The user enters the server, e.g. a self-hosted instance or a webhook URL. */
  userServer?: boolean;
  /** Sent whenever the plugin is in use. */
  data: PluginSharedData[];
  /** Sent only after the user turns on a plugin setting, e.g. pushing notes. */
  optionalData?: PluginSharedData[];
  /** Must be an `https:` URL. */
  privacyPolicyUrl?: string;
}

export interface PluginManifest {
  name: string;
  id: string;
  manifestVersion: number;
  version: string;
  minSupVersion: string;
  description?: string;
  /** Shown as "by {author}" on the plugins page. */
  author?: string;
  hooks: Hooks[];
  permissions: string[];
  /**
   * Exact hostnames this plugin is allowed to reach via `PluginAPI.request`
   * (e.g. `"api.example.com"`). Host-only, exact match — no wildcards, and the
   * port is ignored. Enforced by the host: a `request` to any host not listed
   * here is rejected. If omitted or empty, `PluginAPI.request` is disabled for
   * this plugin (fail-closed). Surfaced to the user at install so the plugin's
   * outbound network reach is reviewable. Does not affect issue-provider HTTP.
   *
   * Requires the `"http"` capability: `PluginAPI.request` only works if the
   * plugin ALSO declares `"http"` in `permissions`. Network egress is an
   * explicit, opt-in capability (like `nodeExecution`) — declaring hosts alone
   * does not grant it.
   *
   * Redirects: on web/desktop, `PluginAPI.request` refuses to follow HTTP
   * redirects (executes via `fetch` with `redirect: 'error'`), so a declared
   * host cannot 3xx the request onward to a non-allowlisted or private/metadata
   * host. On native (Capacitor), the platform HTTP layer still follows redirects
   * — that hop is not re-checked; treat native redirect-following as a known
   * limitation. DNS rebinding (hostname matched, not the resolved IP) also
   * remains out of scope.
   */
  allowedHosts?: string[];
  /**
   * What user data this plugin sends off the device, and to whom. `[]` declares that it
   * sends nothing. Shown to the user at install, in the integration setup dialog and in
   * the plugin's details. Declared by the author: the host checks only `PluginAPI.request`
   * against `allowedHosts`, so every `allowedHosts` entry must appear in some
   * destination's `hosts`.
   */
  dataSharing?: PluginDataDestination[];
  iFrame?: boolean;
  isSkipMenuEntry?: boolean;
  type?: 'standard' | 'issueProvider';
  assets?: string[];
  issueProvider?: IssueProviderManifestConfig;
  icon?: string; // Path to SVG icon file relative to plugin root
  nodeScriptConfig?: PluginNodeScriptConfig;
  sidePanel?: boolean; // If true, plugin loads in right panel instead of route
  uiKit?: boolean; // If false, skip injecting the UI kit CSS reset. Defaults to true.
  jsonSchemaCfg?: string; // Path to JSON schema file for plugin configuration relative to plugin root
  i18n?: {
    languages: string[]; // Array of supported language codes (e.g., ['en', 'de', 'fr'])
  };
}

// Hook payload types
export interface TaskCreatedPayload {
  taskId: string;
  task: Task;
}

export interface TaskCompletePayload {
  taskId: string;
  task: Task;
}

export interface TaskUpdatePayload {
  taskId: string;
  task: Task;
  changes: Partial<Task>;
}

export interface TaskDeletePayload {
  taskId: string;
}

export interface CurrentTaskChangePayload {
  current: Task | null;
  previous: Task | null;
}

export interface FinishDayPayload {
  date: string;
}

export interface LanguageChangePayload {
  code: string;
  newLanguage: string;

  [key: string]: unknown;
}

export interface ActionPayload {
  /** The dispatched app action; read `action.type` to tell actions apart. */
  action: { type: string; [key: string]: unknown };
  payload?: unknown;
}

export interface AnyTaskUpdatePayload {
  action: string;
  taskId?: string;
  task?: Task;
  changes?: Partial<Task>;
}

export interface ProjectListUpdatePayload {
  action: string;
  projectId?: string;
  project?: Project;
  changes?: Partial<Project>;
}

/**
 * Snapshot of the active work context (project or tag).
 * Used by getActiveWorkContext() and as the WORK_CONTEXT_CHANGE payload.
 *
 * **`taskIds` is a snapshot at the moment of emission**, not a live view.
 * It goes stale as soon as a task is added, removed, or moved. Plugins
 * that need the current ordering should call `getActiveWorkContext()` /
 * `getTasks()` on demand or subscribe to `ANY_TASK_UPDATE` for changes.
 */
export interface ActiveWorkContext {
  id: string;
  /**
   * `'TODAY'` is reported for the special Today tag (whose `id` is also
   * `'TODAY'`); every other tag is `'TAG'`. This matches the vocabulary of
   * {@link PluginWorkContextHeaderBtnCfg.showFor}.
   */
  type: 'PROJECT' | 'TAG' | 'TODAY';
  title: string;
  /**
   * An independent copy taken at emit time — safe to read, and mutating it
   * has no effect on the app. See the {@link ActiveWorkContext} note above.
   */
  taskIds: string[];
}

/**
 * Payload of the WORK_CONTEXT_CHANGE hook, fired when the user switches
 * between projects/tags. A context is always active while the app is
 * running, so the payload is never null.
 *
 * The included `taskIds` is a snapshot — re-read via `getActiveWorkContext()`
 * if you care about the current order/membership.
 */
export type WorkContextChangePayload = ActiveWorkContext;

/**
 * Payload for DAY_CHANGE: the new logical day, which honours the user's
 * "start of next day" setting. Fires when the day changes while the app runs: at
 * the rollover, or when that setting moves it.
 */
export interface DayChangePayload {
  todayStr: string;
}

/**
 * The user's logical day, for plugins that bucket tasks by date.
 * `todayStr` is the logical day as YYYY-MM-DD: before the configured start of
 * the next day, it is still the previous calendar day. To find a timestamp's
 * logical day, subtract `startOfNextDayDiffMs` before taking its local date.
 */
export interface PluginDayContext {
  todayStr: string;
  startOfNextDayDiffMs: number;
}

/** Sections exist in projects and the personal Today context, never ordinary tags. */
export type PluginSectionContext = { type: 'PROJECT'; id: string } | { type: 'TODAY' };

export interface PluginSection {
  id: string;
  title: string;
  isExpanded: boolean;
  /** Stored membership/order; intersect with the snapshot's taskIds for display. */
  taskIds: string[];
}

export interface PluginSectionSnapshot {
  context: PluginSectionContext;
  /** In display order, including empty sections. */
  sections: PluginSection[];
  /** Eligible top-level tasks in the main list; excludes the project backlog. */
  taskIds: string[];
  noSectionTaskIds: string[];
  /** Present for Today; uses SP's logical day, not calendar midnight. */
  day?: PluginDayContext;
}

export interface PluginCreateSection {
  context: PluginSectionContext;
  title: string;
  /** Optional stable ID for retry-safe creation (1–128 letters, digits, _ or -). */
  id?: string;
}

export interface PluginSectionUpdate {
  title?: string;
  isExpanded?: boolean;
}

export interface PluginSectionTaskMove {
  context: PluginSectionContext;
  taskId: string;
  /** null means the no-section bucket. */
  sectionId: string | null;
  /** null means the start; otherwise an eligible task in the target bucket. */
  afterTaskId: string | null;
}

// Map hook types to their payload types
export interface HookPayloadMap {
  [PluginHooks.TASK_CREATED]: TaskCreatedPayload;
  [PluginHooks.TASK_COMPLETE]: TaskCompletePayload;
  [PluginHooks.TASK_UPDATE]: TaskUpdatePayload;
  [PluginHooks.TASK_DELETE]: TaskDeletePayload;
  [PluginHooks.CURRENT_TASK_CHANGE]: CurrentTaskChangePayload;
  [PluginHooks.FINISH_DAY]: FinishDayPayload;
  [PluginHooks.LANGUAGE_CHANGE]: LanguageChangePayload;
  [PluginHooks.PERSISTED_DATA_CHANGED]: void;
  [PluginHooks.ACTION]: ActionPayload;
  [PluginHooks.ANY_TASK_UPDATE]: AnyTaskUpdatePayload;
  [PluginHooks.PROJECT_LIST_UPDATE]: ProjectListUpdatePayload;
  [PluginHooks.WORK_CONTEXT_CHANGE]: WorkContextChangePayload;
  [PluginHooks.DATA_CHANGED]: void;
  [PluginHooks.DAY_CHANGE]: DayChangePayload;
}

// Generic hook handler with typed payload
export type PluginHookHandler<T extends Hooks = Hooks> = (
  payload: T extends keyof HookPayloadMap ? HookPayloadMap[T] : unknown,
) => void | Promise<void>;

// Core data types - Single source of truth for both plugins and app
export interface Task {
  id: string;
  title: string;
  notes?: string;
  timeEstimate: number;
  timeSpent: number;
  isDone: boolean;
  projectId: string | null;
  tagIds: string[];
  parentId?: string | null;
  created: number;
  updated?: number;
  subTaskIds: string[];

  // Additional fields for internal use (plugins can read but shouldn't modify)
  timeSpentOnDay?: { [key: string]: number };
  doneOn?: number | null;
  attachments?: any[];
  remindAt?: number | null;
  dueDay?: string | null;
  dueWithTime?: number | null;
  repeatCfgId?: string | null;

  // Issue tracking fields (optional)
  issueId?: string | null;
  issueProviderId?: string | null;
  issueType?: any | null; // IssueProviderKey in app
  issueWasUpdated?: boolean;
  issueLastUpdated?: number | null;
  issueAttachmentNr?: number;
  issuePoints?: number | null;

  // UI state (internal)
  _hideSubTasksMode?: number;
}

export interface Project {
  id: string;
  title: string;
  theme: {
    primary?: string;
    isAutoContrast?: boolean;
    [key: string]: unknown;
  };
  isArchived?: boolean;
  created?: number;
  updated?: number;
  taskIds: string[];
  backlogTaskIds: string[];
  noteIds: string[];
  isEnableBacklog?: boolean;
  isHiddenFromMenu?: boolean;

  // Advanced config (internal) - must be any to match WorkContextCommon
  advancedCfg: unknown;
  icon?: string | null;
}

/**
 * A node of the sidebar's project tree, as returned by `getProjectTree()`.
 * Folders nest; a project sits in exactly one folder or at the root.
 */
export type ProjectTreeNode = ProjectTreeFolderNode | ProjectTreeProjectNode;

export interface ProjectTreeFolderNode {
  type: 'folder';
  id: string;
  name: string;
  isExpanded: boolean;
  children: ProjectTreeNode[];
}

export interface ProjectTreeProjectNode {
  type: 'project';
  /** The project's id, as in `getAllProjects()`. */
  id: string;
}

export interface ProjectFolderMove {
  projectId: string;
  /** Target folder id from `getProjectTree()`; `null` moves the project to the root. */
  folderId: string | null;
}

export interface Tag {
  id: string;
  title: string;
  color?: string | null;
  created: number;
  updated?: number;
  taskIds: string[];
  icon?: string | null;

  // Advanced config (internal) - must be any to match WorkContextCommon
  theme: unknown;
  advancedCfg: unknown;
}

// Legacy aliases for backward compatibility
/** @deprecated Use Task instead */
export type TaskData = Task;
/** @deprecated Use Task instead */
export type TaskCopy = Task;

/** @deprecated Use Project instead */
export type ProjectData = Project;
/** @deprecated Use Project instead */
export type ProjectCopy = Project;

/** @deprecated Use Tag instead */
export type TagData = Tag;
/** @deprecated Use Tag instead */
export type TagCopy = Tag;

export interface PluginHeaderBtnCfg {
  pluginId: string;
  label: string;
  icon?: string;
  onClick: () => void;
  color?: 'primary' | 'accent' | 'warn';
}

export interface PluginSidePanelBtnCfg {
  pluginId: string;
  label: string;
  icon?: string;
  onClick: () => void;
}

/**
 * Header button that is only rendered when the active work context matches
 * one of the entries in `showFor`. `'TODAY'` refers to the special TODAY tag.
 */
export interface PluginWorkContextHeaderBtnCfg {
  pluginId: string;
  label: string;
  icon?: string;
  onClick: (ctx: ActiveWorkContext) => void;
  showFor: ('PROJECT' | 'TAG' | 'TODAY')[];
}

/**
 * OAuth configuration for starting an OAuth flow.
 *
 * Bring-your-own credentials: an issue-provider plugin may let users override the
 * clientId / clientSecret / redirectUri at runtime by writing them under
 * `pluginConfig.oauthOverrides = { clientId?, clientSecret?, redirectUri? }`. These
 * overrides apply only to the desktop (Electron loopback) flow and are ignored on web/native.
 */
export interface OAuthFlowConfig {
  authUrl: string;
  tokenUrl: string;
  clientId: string;
  /**
   * NOT kept confidential — this value is embedded in plugin source code,
   * persisted in user data, and may be synced to cloud backends.
   * Only use for OAuth providers that document their "client secret" as
   * non-confidential (e.g., Google installed-app credentials per RFC 8252).
   */
  clientSecret?: string;
  /**
   * Client ID for Android (authenticates via package name + SHA-1 signing key).
   * Overrides `clientId` on Android and omits `clientSecret`.
   * Requires "Custom URI scheme" enabled in Google Cloud Console.
   */
  mobileClientId?: string;
  /**
   * Client ID for iOS (authenticates via bundle ID).
   * Overrides `clientId` on iOS and omits `clientSecret`.
   * Requires "Custom URI scheme" enabled in Google Cloud Console.
   */
  iosClientId?: string;
  /**
   * Client ID for the web build, for providers that support public browser
   * clients via Authorization Code + PKCE without a client secret.
   * Overrides `clientId` in the browser (non-Electron, non-native) and omits
   * `clientSecret`.
   */
  webClientId?: string;
  scopes: string[];
  /** Additional query parameters to append to the authorization URL (e.g. access_type, prompt). */
  extraAuthParams?: Record<string, string>;
  /**
   * Optional redirect URI override for the desktop (Electron) loopback flow — e.g.
   * a user-supplied OAuth app that requires an exact pre-registered
   * `http://127.0.0.1:<port>/...` callback instead of the host default.
   *
   * Desktop-only: web and native each have a single valid callback (the host's
   * `/assets/oauth-callback.html` page and the app's fixed custom scheme), so this
   * field is ignored (stripped) on those platforms and the platform default is used.
   */
  redirectUri?: string;
}

export interface OAuthTokenResult {
  accessToken: string;
  refreshToken: string;
  expiresAt: number; // unix ms
}

export interface PluginNote {
  id: string;
  projectId: string | null;
  isPinnedToToday: boolean;
  content: string;
  imgUrl?: string;
  backgroundColor?: string;
  created: number;
  modified: number;
}

export interface PluginTaskRepeatCfg {
  id: string;
  projectId: string | null;
  title: string | null;
  tagIds: string[];
  isPaused: boolean;
  repeatCycle: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  repeatEvery: number;
  startDate?: string;
  startTime?: string;
  defaultEstimate?: number;
  monday?: boolean;
  tuesday?: boolean;
  wednesday?: boolean;
  thursday?: boolean;
  friday?: boolean;
  saturday?: boolean;
  sunday?: boolean;
  lastTaskCreationDay?: string;
  quickSetting?: string;
  remindAt?: string;
  skipOverdue?: boolean;
  repeatFromCompletionDate?: boolean;
  repeatUntilDay?: string;
}

/**
 * The schedule of a repeat config, as the app's repeat dialog sets it.
 * Accepted by `addTaskRepeatCfg` and `updateTaskRepeatCfg`; any other field
 * is rejected.
 *
 * A preset `quickSetting` derives the cycle, interval and weekdays from
 * `startDate` (e.g. `MONTHLY_NTH_WEEKDAY` with a start date on the second
 * Tuesday repeats every second Tuesday). Only `'CUSTOM'` accepts
 * `repeatCycle`, `repeatEvery` and the weekday flags; a weekly custom schedule
 * needs at least one weekday.
 */
export interface PluginTaskRepeatCfgSchedule {
  quickSetting?:
    | 'DAILY'
    | 'WEEKLY_CURRENT_WEEKDAY'
    | 'MONTHLY_CURRENT_DATE'
    | 'MONTHLY_FIRST_DAY'
    | 'MONTHLY_LAST_DAY'
    | 'MONTHLY_NTH_WEEKDAY'
    | 'MONDAY_TO_FRIDAY'
    | 'YEARLY_CURRENT_DATE'
    | 'CUSTOM';
  /** YYYY-MM-DD, the first day an instance may be created on. */
  startDate?: string;
  repeatCycle?: 'DAILY' | 'WEEKLY' | 'MONTHLY' | 'YEARLY';
  /** Integer from 1 to 1000. */
  repeatEvery?: number;
  monday?: boolean;
  tuesday?: boolean;
  wednesday?: boolean;
  thursday?: boolean;
  friday?: boolean;
  saturday?: boolean;
  sunday?: boolean;
  /**
   * `'CUSTOM'` only: count the interval from the day a copy is completed
   * ("every 3 days after I finish it"); the next copy is only created then.
   * A weekly interval is stored as days. A `'CUSTOM'` schedule change without
   * it keeps it; a preset or `false` turns it off, and new copies then no
   * longer wait for completion.
   */
  repeatFromCompletionDate?: boolean;
  isPaused?: boolean;
  /** Skip missed (overdue) instances instead of creating them. */
  skipOverdue?: boolean;
  /** YYYY-MM-DD, the last day a copy may be created on; `null` removes it. */
  repeatUntilDay?: string | null;
}

export interface PluginSimpleCounterFull {
  id: string;
  title: string;
  type: string;
  isEnabled: boolean;
  isOn?: boolean;
  countOnDay: { [day: string]: number };
}

export interface PluginAppState {
  readonly tasks: Readonly<{ [id: string]: Readonly<Task> }>;
  readonly projects: Readonly<{ [id: string]: Readonly<Project> }>;
  readonly tags: Readonly<{ [id: string]: Readonly<Tag> }>;
  readonly notes: Readonly<{ [id: string]: Readonly<PluginNote> }>;
  readonly taskRepeatCfgs: Readonly<{ [id: string]: Readonly<PluginTaskRepeatCfg> }>;
  readonly simpleCounters: Readonly<{
    [id: string]: Readonly<PluginSimpleCounterFull>;
  }>;
  readonly globalConfig: Readonly<Record<string, unknown>>;
}

export interface PluginRequestOptions extends PluginHttpOptions {
  method?: string;
  body?: unknown;
}

export interface PluginAPI {
  cfg: PluginBaseCfg;
  readonly Hooks: typeof PluginHooks;

  registerHook<T extends Hooks>(hook: T, fn: PluginHookHandler<T>): void;

  registerHeaderButton(headerBtnCfg: Omit<PluginHeaderBtnCfg, 'pluginId'>): void;

  registerMenuEntry(menuEntryCfg: Omit<PluginMenuEntryCfg, 'pluginId'>): void;

  /** Register an action in the task context menu's plugin submenu. */
  registerTaskContextMenuEntry(cfg: PluginTaskContextMenuEntryCfg): void;

  /** Register from plugin.js. Requires an iframe with index.html. Replaces the same ID on re-registration. */
  registerTaskDetailBlock(cfg: PluginTaskDetailBlockCfg): void;

  registerConfigHandler(handler: () => void): void;

  registerShortcut(
    shortcutCfg: Omit<PluginShortcutCfg, 'pluginId'> & { id?: string },
  ): void;

  /**
   * Remove a shortcut this plugin registered before, by the id it was
   * registered with (when `id` was omitted there, that is the sanitized label).
   * Registering the same id again replaces the existing entry, so this is only
   * needed when a shortcut disappears for good. The user's key binding is kept
   * in the keyboard settings, so re-registering the same id restores it.
   */
  unregisterShortcut(shortcutId: string): void;

  registerSidePanelButton(sidePanelBtnCfg: Omit<PluginSidePanelBtnCfg, 'pluginId'>): void;

  /**
   * Register a header button that is only visible when the active work
   * context matches one of the entries in `showFor`. The handler receives a
   * snapshot of the active context.
   *
   * Register this from your plugin's main script — not from an embedded
   * `index.html` — so the button and its handler outlive any work-view embed
   * the button toggles. A button registered from an embed iframe stops
   * working once that embed is closed.
   */
  registerWorkContextHeaderButton(
    cfg: Omit<PluginWorkContextHeaderBtnCfg, 'pluginId'>,
  ): void;

  registerIssueProvider(definition: IssueProviderPluginDefinition): void;

  /**
   * Returns the currently active project or tag. The TODAY tag has id
   * `'TODAY'`. A context stays active even on non-work-view routes (e.g. a
   * settings page) — it is the last one the user opened. Resolves to null
   * only if the app has not finished its initial data load.
   */
  getActiveWorkContext(): Promise<ActiveWorkContext | null>;

  /**
   * The user's logical day and its start-of-next-day offset. Re-read it on the DAY_CHANGE hook.
   * Feature-detect on older hosts.
   */
  getDayContext?(): Promise<PluginDayContext>;

  /**
   * Start tracking time on a task. Rejects for an unknown or done task (the play
   * button would reopen it) and for a parent whose subtasks are all done. For a
   * parent, tracks its first unfinished subtask. Feature-detect on older hosts.
   */
  startTracking?(taskId: string): Promise<void>;

  /** Stop time tracking. Feature-detect on older hosts. */
  stopTracking?(): Promise<void>;

  /**
   * Navigate to a project's task list, e.g. to show what the plugin just
   * created. Rejects for an unknown project. Feature-detect on older hosts.
   */
  openProject?(projectId: string): Promise<void>;

  /**
   * Mount this plugin's index.html inside the work-view body, in place of
   * the task list.
   *
   * The embed is shown **only while the active context is a project or the
   * TODAY tag**. For any other context (a regular tag, or a non-work-view
   * route) it is a silent no-op — nothing renders and no error is raised.
   * The embed automatically hides and reappears as the user navigates in
   * and out of eligible contexts; the request stays armed until
   * `closeWorkContextView` is called. To check whether a call will take
   * effect right now, read `getActiveWorkContext()` first.
   *
   * Call `closeWorkContextView` to revert to the normal task-list view.
   */
  showInWorkContext(): void;

  /**
   * Revert the work-view body to the normal task list. No-op unless this
   * plugin currently owns the embed.
   */
  closeWorkContextView(): void;

  // readiness signal — register a callback to run after the app confirms all
  // declared APIs (e.g. nodeExecution IPC bridge) are available. Put startup
  // init code here instead of at the top level of plugin.js. Optional so older
  // plugin API typings remain assignable; the host always provides it.
  onReady?(fn: () => void | Promise<void>): void;

  // teardown signal — register a callback the host invokes when the plugin is
  // disabled, reloaded, or uninstalled. Code-based plugins run directly in the
  // renderer: the host stops plain setTimeout/setInterval timers and ignores
  // API calls after unload, but listeners etc. survive unless cleared here
  // (removeEventListener, speechSynthesis.cancel, …). The returned promise is
  // NOT awaited — do cleanup and API calls before any await. In iframe
  // plugins this is a no-op: the iframe is unmounted on unload and takes its
  // timers with it. Registering again replaces the previous callback.
  // Optional so older plugin API typings remain assignable; the host always
  // provides it.
  onUnload?(fn: () => void | Promise<void>): void;

  // cross-process communication
  onMessage?(handler: (message: unknown) => Promise<unknown> | unknown): void;

  // ui bridge
  showSnack(snackCfg: SnackCfg): void;

  notify(notifyCfg: NotifyCfg): Promise<void>;

  showIndexHtmlAsView(): void;

  openDialog(dialogCfg: DialogCfg): Promise<DialogResult>;

  // tasks
  getTasks(): Promise<Task[]>;

  getArchivedTasks(): Promise<Task[]>;

  getCurrentContextTasks(): Promise<Task[]>;

  /**
   * Returns the task currently selected in the task detail panel, or null if
   * no task is selected. This is the stable task reader for side-panel plugins
   * that need to keep working after their iframe receives focus.
   */
  getSelectedTask(): Promise<Task | null>;

  /**
   * Returns the task row currently focused by the user, or null if no task row
   * has focus. Task-row focus is transient and is cleared when focus moves
   * elsewhere, including into an iframe side panel. Use `getSelectedTask()` when
   * the plugin needs persistent task context.
   */
  getFocusedTask(): Promise<Task | null>;

  /**
   * Returns a complete read-only snapshot of the application state including
   * tasks, projects, tags, notes, task repeat configurations, simple counters
   * and global config. The snapshot is taken at the moment of the call and
   * does not update reactively.
   */
  getAppState(): Promise<PluginAppState>;

  /**
   * Select a task, opening its detail panel in the app's right-hand panel.
   * Works regardless of the active view — including while a plugin embed
   * occupies the work-view body. Accepts a task or subtask id.
   */
  selectTask(taskId: string): Promise<void>;

  reInitData(): Promise<void>;

  /**
   * Update a task. Changing `projectId` moves it like the UI does: subtasks
   * follow, and for a recurring task the repeat config and every instance
   * (archived ones included) move without a confirmation.
   */
  updateTask(
    taskId: string,
    updates: Partial<Task>,
    options?: PluginUpdateTaskOptions,
  ): Promise<void>;

  addTask(taskData: PluginCreateTaskData): Promise<string>;

  deleteTask(taskId: string): Promise<void>;

  batchUpdateForProject(request: BatchUpdateRequest): Promise<BatchUpdateResult>;

  // sections
  /** Waits up to 10 seconds for hydration; never returns a misleading empty snapshot. */
  getSectionContext(context: PluginSectionContext): Promise<PluginSectionSnapshot>;
  /** Existing IDs in the same context are returned without changing their contents. */
  addSection(data: PluginCreateSection): Promise<string>;
  updateSection(id: string, changes: PluginSectionUpdate): Promise<void>;
  /** Idempotent; removes the section, not its tasks. */
  deleteSection(id: string): Promise<void>;
  /** Move after a section in the same context, or to the start with null. */
  moveSection(id: string, afterSectionId: string | null): Promise<void>;
  /** Atomic placement/order change. Does not schedule tasks or change their project. */
  moveTaskToSection(move: PluginSectionTaskMove): Promise<void>;

  // projects
  getAllProjects(): Promise<Project[]>;

  addProject(projectData: Partial<Project>): Promise<string>;

  updateProject(projectId: string, updates: Partial<Project>): Promise<void>;

  /**
   * Deletes a project AND the tasks it contains, matching what the UI's own
   * "Delete project" does — the cascade lives in ProjectService.remove().
   * Deleting the Inbox is refused. If the deleted project is the active work
   * context, the app falls back to Today.
   */
  deleteProject(projectId: string): Promise<void>;

  /**
   * The sidebar's project folders with the projects placed in them, in sidebar
   * order. Covers the projects `getAllProjects()` returns, except the Inbox.
   */
  getProjectTree(): Promise<ProjectTreeNode[]>;

  /**
   * Moves projects into folders (or to the root with `folderId: null`) in one
   * local write. Sync replaces the whole project tree, so concurrent reorders
   * on another device can be lost. A moved project is appended to its target
   * folder. One already in that folder keeps its position. Unknown project
   * or folder ids reject the whole batch.
   */
  moveProjectsToFolders(moves: ProjectFolderMove[]): Promise<void>;

  // tags
  getAllTags(): Promise<Tag[]>;

  addTag(tagData: Partial<Tag>): Promise<string>;

  updateTag(tagId: string, updates: Partial<Tag>): Promise<void>;

  // task repeat configs (read them via getAppState().taskRepeatCfgs)

  /**
   * Makes an existing top-level task repeat, like "Repeat" in the task's
   * schedule dialog: title, notes, tags, estimate, priority, day and time are
   * taken from the task. Without a schedule the task repeats daily from its
   * due day (or today). Rejects subtasks, tasks linked to an issue, tasks that
   * already repeat, invalid fields and a `startDate` before the task's day or
   * today. Resolves with the new repeat config's id.
   * Feature-detect this method before calling it on older hosts.
   */
  addTaskRepeatCfg(
    taskId: string,
    schedule?: PluginTaskRepeatCfgSchedule,
  ): Promise<string>;

  /**
   * Changes a repeat config's schedule or flags. Changing the schedule
   * requires `quickSetting`, since a preset is re-derived from the start date.
   * Rejects unknown ids and invalid fields.
   * Feature-detect this method before calling it on older hosts.
   */
  updateTaskRepeatCfg(
    repeatCfgId: string,
    updates: PluginTaskRepeatCfgSchedule,
  ): Promise<void>;

  // task ordering
  reorderTasks(
    taskIds: string[],
    contextId: string,
    contextType: 'project' | 'task',
  ): Promise<void>;

  // logging
  log: {
    critical: (...args: unknown[]) => void;
    err: (...args: unknown[]) => void;
    log: (...args: unknown[]) => void;
    info: (...args: unknown[]) => void;
    verbose: (...args: unknown[]) => void;
    debug: (...args: unknown[]) => void;
    error: (...args: unknown[]) => void;
    normal: (...args: unknown[]) => void;
    warn: (...args: unknown[]) => void;
  };

  // persistence
  //
  // The optional `key` splits a plugin's synced data into multiple
  // independently-LWW-resolved entries. Calls without a key target the
  // legacy single-blob entry. `key` must not contain ':' beyond what the
  // plugin chooses (the host reserves ':' only as the pluginId/key
  // delimiter and only enforces that the pluginId itself is clean).
  // Empty-string keys are equivalent to omitting the argument.
  persistDataSynced(dataStr: string, key?: string): Promise<void>;

  loadSyncedData(key?: string): Promise<string | null>;

  /**
   * Requests normal sync with the configured provider from plugin.js or an iframe.
   * The promise also resolves on handled errors (HANDLED_ERROR) and skipped syncs.
   * Resolution does not confirm successful sync or publication of specific plugin
   * data. Bridge promise rejections propagate to the caller. The iframe's 30-second
   * timeout does not cancel sync that has already started in the host.
   * Feature-detect this method before calling it on older hosts.
   */
  triggerSync(): Promise<void>;

  /**
   * Lists this plugin's sorted, non-empty keys from applied application state.
   * Excludes the legacy unkeyed entry. The optional prefix is matched literally.
   * New keys appear only after their writes reach applied application state.
   * Existing keys remain listed while replacements are pending or compressing.
   * Re-read after persistedDataChanged; this is not a disk or sync acknowledgement.
   */
  listSyncedDataKeys(prefix?: string): Promise<string[]>;

  getConfig<T = Record<string, unknown>>(): Promise<T | null>;

  // i18n
  translate(key: string, params?: Record<string, string | number>): string;

  formatDate(
    date: Date | string | number,
    format: 'short' | 'medium' | 'long' | 'time' | 'datetime',
  ): string;

  getCurrentLanguage(): string;

  // oauth
  startOAuthFlow(config: OAuthFlowConfig): Promise<OAuthTokenResult>;

  getOAuthToken(): Promise<string | null>;

  clearOAuthToken(): Promise<void>;

  // secret storage
  //
  // Local-only, per-plugin credential storage (IMAP passwords, API tokens, …).
  // Stored in a dedicated store that is never part of Super Productivity's
  // sync, exports, or backups, so secrets are per-device — the user re-enters
  // them on each device. (This is not protection against OS-level device
  // backups; values are stored unencrypted at rest, like plugin OAuth tokens.)
  // Use this instead of `persistDataSynced` / issue-provider config for
  // anything sensitive; those land in synced state, exports, and backups.
  // `key` must be a non-empty string.
  setSecret(key: string, value: string): Promise<void>;

  getSecret(key: string): Promise<string | null>;

  deleteSecret(key: string): Promise<void>;

  /**
   * Issue a host-side HTTP request through Super Productivity's guarded HTTP bridge.
   * Plugins must provide any Authorization headers themselves; the host only executes
   * the request and applies existing URL/private-network protections.
   *
   * Requires both `"http"` in `permissions` (the capability) and the target host
   * in `allowedHosts` (the scope). Missing either is rejected (fail-closed).
   */
  request<T = unknown>(url: string, options?: PluginRequestOptions): Promise<T>;

  // download file
  downloadFile(filename: string, data: string): Promise<void>;

  // node execution (Electron desktop only; requires the nodeExecution permission and
  // main-process user consent)
  executeNodeScript?(request: PluginNodeScriptRequest): Promise<PluginNodeScriptResult>;

  // action execution - dispatch NgRx actions (limited to allowed subset).
  // `{ type: '[Layout] Show PluginPanel', pluginId }` opens the plugin's own
  // side panel, e.g. from a shortcut; another plugin's id is rejected.
  dispatchAction(action: { type: string; [key: string]: unknown }): void;

  // window state
  isWindowFocused(): boolean;

  onWindowFocusChange?(handler: (isFocused: boolean) => void): void;

  // simple counters
  setCounter(id: string, value: number): Promise<void>;

  getCounter(id: string): Promise<number | null>;

  incrementCounter(id: string, incrementBy?: number): Promise<number>;

  decrementCounter(id: string, decrementBy?: number): Promise<number>;

  deleteCounter(id: string): Promise<void>;

  getAllCounters(): Promise<{ [id: string]: number }>;
}

export interface PluginInstance {
  manifest: PluginManifest;
  loaded: boolean;
  isEnabled: boolean;
  error?: string;
}

export interface PluginHookHandlerRegistration<T extends Hooks = Hooks> {
  pluginId: string;
  hook: T;
  handler: PluginHookHandler<T>;
}

export interface PluginCreateTaskData {
  /**
   * Fixed ID for the new task. Several devices creating a task with the same ID
   * end up with one task after syncing. If an active or archived task already
   * has this ID, nothing is created and the ID is returned. Without `projectId`, the task goes to the default
   * project instead of the open one, which may differ between devices.
   * 1 to 100 letters, digits, `-` and `_`; any other ID is rejected.
   * Default: a random ID.
   */
  id?: string;
  title: string;
  projectId?: string | null;
  tagIds?: string[];
  notes?: string;
  timeEstimate?: number;
  parentId?: string | null;
  isDone?: boolean;
  /** Due date as ISO date string (YYYY-MM-DD) */
  dueDay?: string | null;
  /**
   * Keep the title verbatim: skip short syntax parsing (`#tag`, `@date`,
   * `+project`, `30m/1h`). Set this when the title comes from user content or
   * a model rather than from the user typing short syntax.
   */
  isIgnoreShortSyntax?: boolean;
}

export interface PluginUpdateTaskOptions {
  /** Keep a changed title verbatim, see `PluginCreateTaskData.isIgnoreShortSyntax`. */
  isIgnoreShortSyntax?: boolean;
}

export interface PluginShortcutCfg {
  pluginId: string;
  id: string;
  label: string;
  onExec: () => void;
}

export interface BatchTaskCreate {
  type: 'create';
  tempId: string; // Temporary ID to reference in other operations
  data: {
    title: string;
    notes?: string;
    isDone?: boolean;
    parentId?: string | null; // Can reference tempId or existing task ID
    timeEstimate?: number;
  };
}

export interface BatchTaskUpdate {
  type: 'update';
  taskId: string; // Existing task ID
  updates: {
    title?: string;
    notes?: string;
    isDone?: boolean;
    parentId?: string | null;
    timeEstimate?: number;
    subTaskIds?: string[];
  };
}

export interface BatchTaskDelete {
  type: 'delete';
  taskId: string; // Existing task ID
}

export interface BatchTaskReorder {
  type: 'reorder';
  taskIds: string[]; // Can include tempIds for newly created tasks
}

export type BatchOperation =
  | BatchTaskCreate
  | BatchTaskUpdate
  | BatchTaskDelete
  | BatchTaskReorder;

export interface BatchUpdateRequest {
  projectId: string;
  operations: BatchOperation[];
}

export interface BatchUpdateResult {
  success: boolean;
  // Map temporary IDs to actual created task IDs
  createdTaskIds: { [tempId: string]: string };
  errors?: BatchUpdateError[];
}

export interface BatchUpdateError {
  operationIndex: number;
  type:
    | 'VALIDATION_ERROR'
    | 'CIRCULAR_DEPENDENCY'
    | 'TASK_NOT_FOUND'
    | 'OUTSIDE_PROJECT'
    | 'UNKNOWN';
  message: string;
}

/**
 * Enum for plugin iframe message types - used for communication between
 * plugin iframes and the host application
 */
export enum PluginIframeMessageType {
  // API communication
  API_CALL = 'PLUGIN_API_CALL',
  API_RESPONSE = 'PLUGIN_API_RESPONSE',
  API_ERROR = 'PLUGIN_API_ERROR',

  // Hook events
  HOOK_EVENT = 'PLUGIN_HOOK_EVENT',

  // Dialog interaction
  DIALOG_BUTTON_CLICK = 'PLUGIN_DIALOG_BUTTON_CLICK',
  DIALOG_BUTTON_RESPONSE = 'PLUGIN_DIALOG_BUTTON_RESPONSE',

  // Work-context header button click forwarded to the iframe
  WORK_CONTEXT_BTN_CLICK = 'PLUGIN_WORK_CONTEXT_BTN_CLICK',

  // Message forwarding
  MESSAGE = 'PLUGIN_MESSAGE',
  MESSAGE_RESPONSE = 'PLUGIN_MESSAGE_RESPONSE',
  MESSAGE_ERROR = 'PLUGIN_MESSAGE_ERROR',

  // Plugin lifecycle
  READY = 'plugin-ready',
}
