/**
 * Assistant access: an opt-in MCP endpoint at /mcp on the local REST API
 * listener. Everything here is device-local and owned by the Electron main
 * process; none of it is part of the synced config.
 */

export const ASSISTANT_ACCESS_PATH = '/mcp';

export const ASSISTANT_ACCESS_SCOPES = [
  'tasks:read',
  'tasks:read_notes',
  'tasks:capture',
  'tasks:track',
  'tasks:change',
] as const;

export type AssistantAccessScope = (typeof ASSISTANT_ACCESS_SCOPES)[number];

export interface AssistantAccessState {
  isEnabled: boolean;
  scopes: AssistantAccessScope[];
  hasCredential: boolean;
  /** Whether the shared loopback listener is up. */
  isListening: boolean;
  error?: 'PORT_IN_USE' | 'PERMISSION_DENIED' | 'UNKNOWN';
}

export interface AssistantAccessCredentialResult {
  /** Shown once; only a verifier is kept on disk. */
  credential: string;
  state: AssistantAccessState;
}

/**
 * Internal renderer route for capture. Main only forwards it for MCP calls and
 * marks them `source: 'mcp'`; the renderer rejects it from any other source, so
 * it is not reachable through the REST API.
 */
export const ASSISTANT_CAPTURE_PATH = '/assistant/capture';

// A capture waits for the op to reach IndexedDB, which can take longer than the
// REST API's 15s budget when many writes are queued.
export const ASSISTANT_CAPTURE_TIMEOUT_MS = 45000;

export type AssistantCaptureResult =
  | { status: 'created'; id: string }
  | {
      status: 'APP_BUSY' | 'PERSIST_DEGRADED' | 'OUTCOME_UNKNOWN' | 'TAG_NOT_FOUND';
      id?: string;
    };

/** Internal renderer routes like the one above, for the same reasons. */
export const ASSISTANT_CHANGE_PATH = '/assistant/change';
export const ASSISTANT_OVERDUE_PATH = '/assistant/overdue';

/** Tasks an assistant may change per day; there is no undo for most edits. */
export const ASSISTANT_CHANGES_PER_DAY = 200;

/** Why nothing was changed. */
export type AssistantChangeRefusal =
  | 'APP_BUSY'
  | 'PERSIST_DEGRADED'
  | 'DAILY_LIMIT'
  | 'TASK_NOT_FOUND'
  | 'TAG_NOT_FOUND'
  | 'PROJECT_NOT_FOUND'
  | 'TASK_LINKED'
  | 'TASK_IN_CALENDAR'
  | 'PROJECT_SHARED'
  | 'HAS_SUBTASKS'
  | 'IS_SUBTASK'
  | 'IS_REPEATING';

export type AssistantChangeResult =
  // `notChanged`: the app kept these. What is in neither list was already as asked.
  | { status: 'ok'; changed: string[]; notChanged?: string[] }
  | { status: AssistantChangeRefusal | 'OUTCOME_UNKNOWN' };
