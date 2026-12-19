import {
  AssistantAccessScope,
  ASSISTANT_CAPTURE_PATH,
  ASSISTANT_CAPTURE_TIMEOUT_MS,
  AssistantCaptureResult,
} from '../shared-with-frontend/assistant-access.model';
import { McpToolDefinition, McpToolResult } from './mcp-protocol';
import {
  ASSISTANT_UPDATE_PATH,
  ASSISTANT_TASK_STATUSES,
  isAssistantTaskUpdate,
} from '../shared-with-frontend/assistant-task-update.model';
import {
  DUE_DATE_PATTERN,
  DUE_TIME_PATTERN,
  ESTIMATE_MINUTES_MAX,
  REPEAT_CYCLES,
  REPEAT_EVERY_MAX,
  REPEAT_WEEKDAYS,
  validateCaptureSchedule,
} from './capture-args';
import {
  DEFAULT_LIST_LIMIT,
  MAX_LIST_LIMIT,
  MAX_NAMED_ENTITIES,
  MAX_NOTES_CHARS,
  MAX_TITLE_CHARS,
  MAX_FILTER_CHARS,
  MAX_RESPONSE_BYTES,
  ForwardToRenderer,
  RendererReply,
  ToolSpec,
  UNTRUSTED_NOTE,
  READ_ONLY_HINTS,
  describeTool,
  ok,
  fail,
  invalid,
  findUnknownArg,
  optionalString,
  optionalId,
  optionalIdList,
  optionalBoolean,
  isRecord,
  toTaskSummary,
  toNamedEntity,
  byteLength,
  fitToResponseCap,
  failFromRenderer,
  forwardSafely,
  isToolResult,
} from './mcp-tool-kit';

/**
 * The assistant tools, mapped onto the renderer routes the local REST API
 * already has. Scopes, argument validation, field projection and size caps
 * all happen here in the main process, so a tool can never hand an assistant
 * more than its grant allows, whatever the route returns.
 */

// Re-exported so the HTTP layer and the forwarder only know this module.
export { RendererTimeoutError } from './mcp-tool-kit';
export type { ForwardToRenderer } from './mcp-tool-kit';

export const MCP_API_VERSION = '1';

// --- tools -----------------------------------------------------------------------

const getStatus: ToolSpec = {
  definition: {
    name: 'get_status',
    ...describeTool('Check connection', READ_ONLY_HINTS),
    description:
      'Reports whether Super Productivity is ready and which permissions this connection has. Returns no task data.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  run: async (args, scopes, forward) => {
    const unknownArg = findUnknownArg(args, []);
    if (unknownArg) {
      return invalid(unknownArg);
    }
    // Only the status code is used; the route's payload is discarded.
    const reply = await forwardSafely(forward, { method: 'GET', path: '/status' });
    const isReady = !isToolResult(reply) && reply.status === 200;
    return ok({ isReady, apiVersion: MCP_API_VERSION, grantedScopes: [...scopes] });
  },
};

const listTasks: ToolSpec = {
  scope: 'tasks:read',
  definition: {
    name: 'list_tasks',
    ...describeTool('List tasks', READ_ONLY_HINTS),
    description:
      'Lists active (not archived) tasks as summaries, open tasks only unless includeDone is set. ' +
      'Filter by a title search, a project id or a tag id (use tagId "TODAY" for today\'s tasks). ' +
      `Returns at most ${MAX_LIST_LIMIT} tasks; "truncated" means there are more, so narrow the filter. ` +
      UNTRUSTED_NOTE,
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          maxLength: MAX_FILTER_CHARS,
          description: 'Case-insensitive text that must appear in the title.',
        },
        projectId: { type: 'string', description: 'Only tasks of this project.' },
        tagId: { type: 'string', description: 'Only tasks with this tag, or "TODAY".' },
        includeDone: { type: 'boolean', description: 'Also include completed tasks.' },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: MAX_LIST_LIMIT,
          description: `Maximum number of tasks (default ${DEFAULT_LIST_LIMIT}).`,
        },
      },
      additionalProperties: false,
    },
  },
  run: async (args, _scopes, forward) => {
    const unknownArg = findUnknownArg(args, [
      'query',
      'projectId',
      'tagId',
      'includeDone',
      'limit',
    ]);
    if (unknownArg) {
      return invalid(unknownArg);
    }
    const query = optionalString(args, 'query', MAX_FILTER_CHARS);
    const projectId = optionalId(args, 'projectId');
    const tagId = optionalId(args, 'tagId');
    const includeDone = optionalBoolean(args, 'includeDone');
    for (const value of [query, projectId, tagId, includeDone]) {
      if (value instanceof Error) {
        return invalid(value.message);
      }
    }
    const rawLimit = args.limit;
    if (
      rawLimit !== undefined &&
      (typeof rawLimit !== 'number' ||
        !Number.isInteger(rawLimit) ||
        rawLimit < 1 ||
        rawLimit > MAX_LIST_LIMIT)
    ) {
      return invalid(`limit must be an integer from 1 to ${MAX_LIST_LIMIT}`);
    }
    const limit = typeof rawLimit === 'number' ? rawLimit : DEFAULT_LIST_LIMIT;

    const routeQuery: Record<string, string> = {
      source: 'active',
      includeDone: includeDone === true ? 'true' : 'false',
    };
    if (typeof query === 'string' && query) routeQuery.query = query;
    if (typeof projectId === 'string') routeQuery.projectId = projectId;
    if (typeof tagId === 'string') routeQuery.tagId = tagId;

    const reply = await forwardSafely(forward, {
      method: 'GET',
      path: '/tasks',
      query: routeQuery,
    });
    if (isToolResult(reply)) {
      return reply;
    }
    if (!reply.body.ok || !Array.isArray(reply.body.data)) {
      return failFromRenderer(reply);
    }
    const all = reply.body.data.filter(isRecord);
    const page = all.slice(0, limit).map(toTaskSummary);
    const fitted = fitToResponseCap(page, (tasks) => ({ tasks, truncated: true }));
    return ok({ tasks: fitted, truncated: all.length > fitted.length });
  },
};

const getTask: ToolSpec = {
  scope: 'tasks:read',
  definition: {
    name: 'get_task',
    ...describeTool('Get task', READ_ONLY_HINTS),
    description:
      'Returns one active task by id, including its subtask ids. Notes are only included when ' +
      `includeNotes is set and this connection may read notes; they are cut at ${MAX_NOTES_CHARS} characters. ` +
      UNTRUSTED_NOTE,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The task id.' },
        includeNotes: { type: 'boolean', description: 'Also return the task notes.' },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  run: async (args, scopes, forward, getScopes) => {
    const unknownArg = findUnknownArg(args, ['id', 'includeNotes']);
    if (unknownArg) {
      return invalid(unknownArg);
    }
    const id = optionalId(args, 'id');
    const includeNotes = optionalBoolean(args, 'includeNotes');
    if (id === undefined || id instanceof Error) {
      return invalid('id must be a task id');
    }
    if (includeNotes instanceof Error) {
      return invalid(includeNotes.message);
    }
    if (includeNotes && !scopes.includes('tasks:read_notes')) {
      return fail(
        'NOTES_NOT_PERMITTED',
        'This connection may not read notes. The user can allow it in Super Productivity settings.',
      );
    }

    // `source=active` hides tasks of archived projects, like list_tasks does.
    const reply = await forwardSafely(forward, {
      method: 'GET',
      path: `/tasks/${id}`,
      query: { source: 'active' },
    });
    if (isToolResult(reply)) {
      return reply;
    }
    if (!reply.body.ok || !isRecord(reply.body.data)) {
      return failFromRenderer(reply);
    }
    const source = reply.body.data;
    const task: Record<string, unknown> = {
      ...toTaskSummary(source),
      subTaskIds: Array.isArray(source.subTaskIds) ? source.subTaskIds : [],
    };
    if (includeNotes && !getScopes().includes('tasks:read_notes')) {
      // Revoked while the task was being fetched.
      return fail(
        'NOTES_NOT_PERMITTED',
        'This connection may not read notes. The user can allow it in Super Productivity settings.',
      );
    }
    if (includeNotes) {
      const notes = typeof source.notes === 'string' ? source.notes : '';
      task.notes = notes.slice(0, MAX_NOTES_CHARS);
      task.notesTruncated = notes.length > MAX_NOTES_CHARS;
    }
    // Titles and subtask lists are not bounded by the app.
    if (byteLength({ task }) > MAX_RESPONSE_BYTES) {
      return fail('RESPONSE_TOO_LARGE', 'This task is too large to return.');
    }
    return ok({ task });
  },
};

const getCurrentTask: ToolSpec = {
  scope: 'tasks:read',
  definition: {
    name: 'get_current_task',
    ...describeTool('Get currently tracked task', READ_ONLY_HINTS),
    description:
      'Returns the task whose time is being tracked now, as a summary like list_tasks, or null. ' +
      UNTRUSTED_NOTE,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  run: async (args, _scopes, forward) => {
    const unknownArg = findUnknownArg(args, []);
    if (unknownArg) {
      return invalid(unknownArg);
    }
    const reply = await forwardSafely(forward, {
      method: 'GET',
      path: '/task-control/current',
    });
    if (isToolResult(reply)) {
      return reply;
    }
    if (!reply.body.ok) {
      return failFromRenderer(reply);
    }
    const task = isRecord(reply.body.data) ? toTaskSummary(reply.body.data) : null;

    // Titles are not bounded by the app.
    if (byteLength({ task }) > MAX_RESPONSE_BYTES) {
      return fail('RESPONSE_TOO_LARGE', 'This task is too large to return.');
    }
    return ok({ task });
  },
};

const namedEntityList = (
  name: 'list_projects' | 'list_tags',
  title: string,
  path: '/projects' | '/tags',
  key: 'projects' | 'tags',
  description: string,
): ToolSpec => ({
  scope: 'tasks:read',
  definition: {
    name,
    ...describeTool(title, READ_ONLY_HINTS),
    description,
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  run: async (args, _scopes, forward) => {
    const unknownArg = findUnknownArg(args, []);
    if (unknownArg) {
      return invalid(unknownArg);
    }
    const reply = await forwardSafely(forward, { method: 'GET', path });
    if (isToolResult(reply)) {
      return reply;
    }
    if (!reply.body.ok || !Array.isArray(reply.body.data)) {
      return failFromRenderer(reply);
    }
    const all = reply.body.data.filter(isRecord);
    const page = all.slice(0, MAX_NAMED_ENTITIES).map(toNamedEntity);
    const fitted = fitToResponseCap(page, (items) => ({ [key]: items, truncated: true }));
    return ok({ [key]: fitted, truncated: all.length > fitted.length });
  },
});

const listProjects = namedEntityList(
  'list_projects',
  'List projects',
  '/projects',
  'projects',
  'Lists the ids and titles of active projects, to interpret or filter tasks. ' +
    UNTRUSTED_NOTE,
);

const listTags = namedEntityList(
  'list_tags',
  'List tags',
  '/tags',
  'tags',
  'Lists the ids and titles of tags, to interpret or filter tasks. ' + UNTRUSTED_NOTE,
);

const CAPTURE_MESSAGES: Record<
  Exclude<AssistantCaptureResult['status'], 'created'>,
  string
> = {
  APP_BUSY: 'Super Productivity is applying synced changes. Retry in a few seconds.',
  PERSIST_DEGRADED:
    'Super Productivity could not save recent changes. Nothing was added; ask the user to check the app.',
  OUTCOME_UNKNOWN:
    'The task may or may not have been saved. Ask the user to check the Inbox before retrying.',
  TAG_NOT_FOUND:
    'A tag in tagIds does not exist. Nothing was added; call list_tags for the current ids.',
};

const createTask: ToolSpec = {
  scope: 'tasks:capture',
  definition: {
    name: 'create_task',
    // Adds and never overwrites; a repeated call adds another task.
    ...describeTool('Add task to Inbox', {
      readOnly: false,
      destructive: false,
      idempotent: false,
    }),
    description:
      "Adds a new task to the user's Inbox with the given title and optional notes, exactly as written. " +
      'It gets the same defaults as a task the user adds to the Inbox by hand; no project comes from ' +
      'the request, and #tags, +projects and dates in the title or notes are not parsed. ' +
      'Pass tagIds (ids from list_tags) to add existing tags. ' +
      'Pass dueDate (and optionally dueTime) to schedule the task, and repeat to make it recurring. ' +
      'Pass deadlineDate (and optionally deadlineTime) when the work is due, and estimateMinutes ' +
      'for how long it takes. Retrying after an error can create a duplicate.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: MAX_TITLE_CHARS },
        notes: { type: 'string', maxLength: MAX_NOTES_CHARS },
        tagIds: {
          type: 'array',
          description:
            'Optional ids of existing tags, from list_tags. NEVER use the TODAY tag',
          items: { type: 'string' },
          maxItems: MAX_NAMED_ENTITIES,
          uniqueItems: true,
        },
        dueDate: {
          type: 'string',
          description:
            "Optional day to schedule the task for, as YYYY-MM-DD in the user's " +
            'local calendar.',
          pattern: DUE_DATE_PATTERN,
        },
        dueTime: {
          type: 'string',
          description:
            "Optional start time on dueDate, as 24-hour HH:MM in the user's local " +
            'time zone. Requires dueDate. Without it the task is due on the day, ' +
            'with no time.',
          pattern: DUE_TIME_PATTERN,
        },
        repeat: {
          type: 'object',
          description:
            'Optional: make the task recurring, starting on dueDate (or today). ' +
            'dueTime, if given, is the time of every occurrence. A monthly or ' +
            "yearly task repeats on the start day's date.",
          properties: {
            cycle: { type: 'string', enum: [...REPEAT_CYCLES] },
            every: {
              type: 'integer',
              description: `Repeat every N cycles, 1 to ${REPEAT_EVERY_MAX}. Default 1.`,
              minimum: 1,
              maximum: REPEAT_EVERY_MAX,
            },
            weekdays: {
              type: 'array',
              description:
                "Weekly only: the days it repeats on. Default: the start day's weekday.",
              items: { type: 'string', enum: [...REPEAT_WEEKDAYS] },
              minItems: 1,
              uniqueItems: true,
            },
          },
          required: ['cycle'],
          additionalProperties: false,
        },
        deadlineDate: {
          type: 'string',
          description:
            "Optional day the work is due, as YYYY-MM-DD in the user's local calendar. " +
            'Separate from dueDate, the day to work on it. Not with repeat.',
          pattern: DUE_DATE_PATTERN,
        },
        deadlineTime: {
          type: 'string',
          description:
            "Optional time on deadlineDate, as 24-hour HH:MM in the user's local " +
            'time zone. Requires deadlineDate.',
          pattern: DUE_TIME_PATTERN,
        },
        estimateMinutes: {
          type: 'integer',
          description:
            `Optional estimate of the work in whole minutes, 1 to ${ESTIMATE_MINUTES_MAX}. ` +
            "Replaces the user's default estimate.",
          minimum: 1,
          maximum: ESTIMATE_MINUTES_MAX,
        },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  run: async (args, _scopes, forward) => {
    const unknownArg = findUnknownArg(args, [
      'title',
      'notes',
      'tagIds',
      'dueDate',
      'dueTime',
      'repeat',
      'deadlineDate',
      'deadlineTime',
      'estimateMinutes',
    ]);
    if (unknownArg) {
      return invalid(unknownArg);
    }
    const title = optionalString(args, 'title', MAX_TITLE_CHARS);
    const notes = optionalString(args, 'notes', MAX_NOTES_CHARS);
    if (typeof title !== 'string' || !title.trim()) {
      return invalid(
        `title must be a non-empty string of at most ${MAX_TITLE_CHARS} characters`,
      );
    }
    if (notes instanceof Error) {
      return invalid(notes.message);
    }
    const tagIds = optionalIdList(args, 'tagIds', MAX_NAMED_ENTITIES);
    if (tagIds instanceof Error) {
      return invalid(tagIds.message);
    }
    // TODAY is virtual: membership comes from the due day, never from tagIds.
    if (tagIds?.includes('TODAY')) {
      return invalid(
        'tagIds cannot contain TODAY; pass dueDate to plan the task for a day',
      );
    }
    const schedule = validateCaptureSchedule(args);
    if (typeof schedule === 'string') {
      return invalid(schedule);
    }

    let reply: RendererReply;
    try {
      reply = await forward({
        method: 'POST',
        path: ASSISTANT_CAPTURE_PATH,
        body: {
          title,
          ...(notes ? { notes } : {}),
          ...(tagIds?.length ? { tagIds } : {}),
          ...schedule,
        },
        source: 'mcp',
        timeoutMs: ASSISTANT_CAPTURE_TIMEOUT_MS,
      });
    } catch {
      // The command may already have been dispatched: never claim it was not.
      return fail('OUTCOME_UNKNOWN', CAPTURE_MESSAGES.OUTCOME_UNKNOWN);
    }
    if (!reply.body.ok || !isRecord(reply.body.data)) {
      return failFromRenderer(reply);
    }
    const result = reply.body.data as unknown as AssistantCaptureResult;
    if (result.status === 'created' && typeof result.id === 'string') {
      return ok({ id: result.id, status: 'created' });
    }
    const message = CAPTURE_MESSAGES[result.status as keyof typeof CAPTURE_MESSAGES];
    return message
      ? fail(result.status, message)
      : fail('OUTCOME_UNKNOWN', CAPTURE_MESSAGES.OUTCOME_UNKNOWN);
  },
};

const updateTask: ToolSpec = {
  scope: 'tasks:update',
  definition: {
    name: 'update_task',
    ...describeTool('Update task priority or status', {
      readOnly: false,
      destructive: true,
      idempotent: true,
      openWorld: true,
    }),
    description:
      'Set the priority or status of an active task by id. Omitted fields stay unchanged. Use null to clear priority. Linked issues may also change through configured integrations.',
    inputSchema: {
      type: 'object',
      required: ['id'],
      additionalProperties: false,
      properties: {
        id: { type: 'string' },
        priority: {
          enum: [1, 2, 3, null],
          description: '1 low, 2 medium, 3 high, or null to clear.',
        },
        status: { type: 'string', enum: [...ASSISTANT_TASK_STATUSES] },
      },
    },
  },
  run: async (args, _scopes, forward) => {
    if (!isAssistantTaskUpdate(args))
      return invalid('Expected id and at least one of priority or status.');
    const unknownOutcome = (): McpToolResult =>
      fail(
        'OUTCOME_UNKNOWN',
        'Check the task before retrying. Its final state could not be verified.',
      );
    let reply: RendererReply;
    try {
      reply = await forward({
        method: 'POST',
        path: ASSISTANT_UPDATE_PATH,
        source: 'mcp',
        body: args,
        timeoutMs: ASSISTANT_CAPTURE_TIMEOUT_MS,
      });
    } catch {
      return unknownOutcome();
    }
    if (!reply.body.ok) {
      return reply.status === 404 || reply.status === 503
        ? failFromRenderer(reply)
        : unknownOutcome();
    }
    const result = reply.body.data;
    if (!isRecord(result)) return unknownOutcome();
    if (result.status === 'APP_BUSY') return fail('APP_BUSY', CAPTURE_MESSAGES.APP_BUSY);
    if (result.status === 'PERSIST_DEGRADED')
      return fail('PERSIST_DEGRADED', 'Super Productivity cannot save changes.');
    if (result.status !== 'verified' || !isRecord(result.task)) return unknownOutcome();
    const task = result.task;
    if (
      task.id !== args.id ||
      (args.status !== undefined && args.status !== task.status) ||
      (args.priority !== undefined && args.priority !== task.priority)
    )
      return unknownOutcome();
    return ok({
      id: args.id,
      ...(args.status !== undefined && { status: task.status }),
      ...(args.priority !== undefined && { priority: task.priority }),
    });
  },
};

// A tracking write may have run even when the renderer did not answer. The user should check
const TRACKING_UNKNOWN =
  'Tracking may or may not have changed. Check the current task before retrying.';

const setCurrentTask: ToolSpec = {
  scope: 'tasks:track',
  definition: {
    name: 'set_current_task',
    ...describeTool('Track task', {
      readOnly: false,
      destructive: false,
      idempotent: true,
      openWorld: true,
    }),
    description:
      'Starts tracking time on an open task without subtasks, switching away from the task ' +
      'tracked now, and returns the previous task id (null if none). Issue integrations set ' +
      'to act when a task starts (such as Jira transitions) will do so.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'The task id.' } },
      required: ['id'],
      additionalProperties: false,
    },
  },
  run: async (args, _scopes, forward, getScopes) => {
    const unknownArg = findUnknownArg(args, ['id']);
    if (unknownArg) {
      return invalid(unknownArg);
    }
    const id = optionalId(args, 'id');
    if (id === undefined || id instanceof Error) {
      return invalid('id must be a task id');
    }

    const lookup = await forwardSafely(forward, {
      method: 'GET',
      path: `/tasks/${id}`,
      query: { source: 'active' },
    });
    if (isToolResult(lookup)) {
      return lookup;
    }
    if (!lookup.body.ok || !isRecord(lookup.body.data)) {
      return failFromRenderer(lookup);
    }
    if (lookup.body.data.isDone === true) {
      return fail('TASK_DONE', 'This task is done. Ask the user to reopen it first.');
    }
    const subTaskIds = lookup.body.data.subTaskIds;
    if (Array.isArray(subTaskIds) && subTaskIds.length > 0) {
      return fail('HAS_SUBTASKS', 'This task has subtasks. Track one of them instead.');
    }

    const current = await forwardSafely(forward, {
      method: 'GET',
      path: '/task-control/current',
    });
    if (isToolResult(current)) {
      return current;
    }
    if (!current.body.ok) {
      return failFromRenderer(current);
    }
    const previous = current.body.data;
    const previousTaskId =
      isRecord(previous) && typeof previous.id === 'string' ? previous.id : null;

    if (!getScopes().includes('tasks:track')) {
      // Revoked (or access switched off) during the lookups above.
      return fail('NOT_PERMITTED', 'This connection may not use this tool.');
    }

    let reply: RendererReply;
    try {
      reply = await forward({
        method: 'POST',
        path: '/task-control/current',
        body: { taskId: id },
      });
    } catch {
      return fail('OUTCOME_UNKNOWN', TRACKING_UNKNOWN);
    }
    if (!reply.body.ok) {
      return failFromRenderer(reply);
    }
    return ok({ currentTaskId: id, previousTaskId });
  },
};

const stopTracking: ToolSpec = {
  scope: 'tasks:track',
  definition: {
    name: 'stop_tracking',
    ...describeTool('Stop tracking', {
      readOnly: false,
      destructive: false,
      idempotent: true,
    }),
    description: 'Stops time tracking. Does nothing when no task is tracked.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
  run: async (args, _scopes, forward) => {
    const unknownArg = findUnknownArg(args, []);
    if (unknownArg) {
      return invalid(unknownArg);
    }

    let reply: RendererReply;
    try {
      reply = await forward({ method: 'POST', path: '/task-control/stop' });
    } catch {
      return fail('OUTCOME_UNKNOWN', TRACKING_UNKNOWN);
    }
    if (!reply.body.ok) {
      return failFromRenderer(reply);
    }
    return ok({ currentTaskId: null });
  },
};

const ALL_TOOLS: ToolSpec[] = [
  getStatus,
  listTasks,
  getTask,
  getCurrentTask,
  listProjects,
  listTags,
  createTask,
  setCurrentTask,
  stopTracking,
  updateTask,
];

const isGranted = (tool: ToolSpec, scopes: readonly AssistantAccessScope[]): boolean =>
  tool.scope === undefined || scopes.includes(tool.scope);

export const listGrantedTools = (
  scopes: readonly AssistantAccessScope[],
): McpToolDefinition[] =>
  ALL_TOOLS.filter((tool) => isGranted(tool, scopes)).map((tool) => tool.definition);

export const isToolGranted = (
  name: string,
  scopes: readonly AssistantAccessScope[],
): boolean =>
  ALL_TOOLS.some((tool) => tool.definition.name === name && isGranted(tool, scopes));

/**
 * Runs a granted tool. `getScopes` is read at call time, so a grant revoked
 * while the request was in flight is not honoured.
 */
export const runTool = async (
  name: string,
  args: Record<string, unknown>,
  getScopes: () => readonly AssistantAccessScope[],
  forward: ForwardToRenderer,
): Promise<McpToolResult> => {
  const scopes = getScopes();
  const tool = ALL_TOOLS.find(
    (candidate) => candidate.definition.name === name && isGranted(candidate, scopes),
  );
  if (!tool) {
    return fail('NOT_PERMITTED', 'This connection may not use this tool.');
  }
  const result = await tool.run(args, scopes, forward, getScopes);
  // A grant revoked (or access switched off) while the renderer was answering
  // must not still hand out the data. A write that already ran is reported
  // as such, since withholding it would invite a duplicate or a wrong retry.
  if (tool.definition.annotations.readOnlyHint && !isGranted(tool, getScopes())) {
    return fail('NOT_PERMITTED', 'This connection may not use this tool.');
  }
  return result;
};
