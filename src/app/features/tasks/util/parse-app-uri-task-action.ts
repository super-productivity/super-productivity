import { isValidDBDateStr } from '../../../util/get-db-date-str';

export interface AppUriAddTaskAction {
  type: 'add';
  title: string;
  notes?: string;
  projectId?: string;
  /** Raw param value; check with `isValidAppUriDueDay` before using it. */
  dueDay?: string;
}

export interface AppUriCompleteTaskAction {
  type: 'complete';
  title: string;
}

export type AppUriTaskAction = AppUriAddTaskAction | AppUriCompleteTaskAction;

/**
 * Every action host this parser recognizes. Exported so
 * `tools/verify-android-url-hosts.test.js` can check that
 * `AndroidManifest.xml` declares each one; the parser branches on this list so
 * the two cannot drift.
 */
export const TASK_ACTION_HOSTS = ['create-task', 'complete-task'] as const;

const isTaskActionHost = (host: string): boolean =>
  (TASK_ACTION_HOSTS as readonly string[]).includes(host);

/** `dueDay` value for "no planned day", even when the Today view is open. */
export const APP_URI_DUE_DAY_NONE = 'none';

export const isValidAppUriDueDay = (dueDay: string): boolean =>
  dueDay === APP_URI_DUE_DAY_NONE || isValidDBDateStr(dueDay);

/**
 * Parses the `com.super-productivity.app://create-task?title=...` and
 * `.../complete-task?title=...` custom URL scheme actions (used by iOS
 * Shortcuts' "Open URLs" action and Android automation apps — both platforms
 * declare VIEW filters for these hosts and route through the same Capacitor
 * `appUrlOpen` listener). `create-task` (not `add-task`) matches the
 * desktop Electron protocol action name — desktop's own `add-task` action
 * already means something unrelated (opens the quick-add-task input bar).
 * Returns `null` for any other/unrecognized URL, including the existing
 * `.../oauth-callback` action handled elsewhere.
 *
 * The title is forwarded verbatim (untrimmed). A present-but-empty or
 * whitespace-only title is intentionally NOT rejected here: it is forwarded so
 * `AppUriTaskActionsService` surfaces the empty-title error snack, matching the
 * desktop protocol path. Only a missing `title` param (`null`) yields no action.
 * `dueDay` is likewise forwarded as is, so an empty or invalid one shows an error.
 * All trimming and empty/length validation lives in the service, so both
 * platforms behave identically.
 */
export const parseAppUriTaskAction = (url: string): AppUriTaskAction | null => {
  let urlObj: URL;
  try {
    urlObj = new URL(url);
  } catch {
    return null;
  }

  // Custom URL schemes are non-special per the WHATWG URL spec, so the host
  // component is not auto-lowercased (unlike http/https) — normalize
  // explicitly, matching OAuthCallbackHandlerService's own parsing.
  const action = urlObj.hostname.toLowerCase();
  if (!isTaskActionHost(action)) {
    return null;
  }

  const title = urlObj.searchParams.get('title');
  if (title === null) {
    return null;
  }

  if (action === 'create-task') {
    const dueDay = urlObj.searchParams.get('dueDay');
    return {
      type: 'add',
      title,
      ...(urlObj.searchParams.get('notes')
        ? { notes: urlObj.searchParams.get('notes')! }
        : {}),
      ...(urlObj.searchParams.get('projectId')
        ? { projectId: urlObj.searchParams.get('projectId')! }
        : {}),
      ...(dueDay !== null ? { dueDay } : {}),
    };
  }

  return { type: 'complete', title };
};
