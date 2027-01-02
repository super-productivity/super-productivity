import {
  ASSISTANT_CAPTURE_TIMEOUT_MS,
  ASSISTANT_CHANGE_PATH,
  ASSISTANT_CHANGES_PER_DAY,
  AssistantChangeResult,
} from '../shared-with-frontend/assistant-access.model';
import {
  DUE_DATE_PATTERN,
  DUE_TIME_PATTERN,
  ESTIMATE_MINUTES_MAX,
  validateCaptureSchedule,
} from './capture-args';
import { McpToolResult } from './mcp-protocol';
import {
  describeTool,
  fail,
  failFromRenderer,
  findUnknownArg,
  ForwardToRenderer,
  invalid,
  isRecord,
  MAX_NAMED_ENTITIES,
  MAX_TITLE_CHARS,
  ok,
  optionalBoolean,
  optionalId,
  optionalIdList,
  optionalString,
  RendererReply,
  ToolSpec,
} from './mcp-tool-kit';

/**
 * The tools that change an existing task. Arguments are validated here; what may
 * be changed is decided in the renderer (assistant-change.service.ts), which knows
 * the task, right before it changes it.
 */

const CHANGE_MESSAGES: Record<Exclude<AssistantChangeResult['status'], 'ok'>, string> = {
  APP_BUSY: 'Super Productivity is applying synced changes. Retry in a few seconds.',
  PERSIST_DEGRADED:
    'Super Productivity could not save recent changes. Nothing was changed; ask the user to check the app.',
  OUTCOME_UNKNOWN:
    'The task may or may not have changed. Look at the task (get_task) or ask the user before retrying.',
  DAILY_LIMIT:
    `Assistants may change ${ASSISTANT_CHANGES_PER_DAY} tasks a day, and that is used up. ` +
    'Nothing was changed; the user can still do it in the app.',
  TASK_NOT_FOUND: 'No active task has this id.',
  TAG_NOT_FOUND:
    'A tag does not exist. Nothing was changed; call list_tags for the current ids. ' +
    'For Today, set dueDate instead of a tag.',
  PROJECT_NOT_FOUND:
    'This project does not exist or is archived. Nothing was changed; call list_projects for the current ids.',
  TASK_LINKED:
    'This task, or one that would change with it, is linked to an issue tracker or calendar, so ' +
    'assistants may not change it. Nothing was changed; the user can do it in the app.',
  TASK_IN_CALENDAR:
    'The user has the app write tasks to a calendar, and this change would show there, so ' +
    'assistants may not make it. Nothing was changed; the user can do it in the app.',
  PROJECT_SHARED:
    'New tasks of this project are sent to an issue tracker or a shared space, so assistants may ' +
    'not rename its tasks or move tasks into or out of it. Nothing was changed; the user can do ' +
    'it in the app.',
  HAS_SUBTASKS:
    'The estimate of a task with subtasks is their sum. Nothing was changed; estimate the subtasks instead.',
  IS_SUBTASK:
    'A subtask is always in the project of its parent. Nothing was changed; move the parent instead.',
  IS_REPEATING:
    'Moving a repeating task moves all its repetitions. Nothing was changed; the user can do it in the app.',
};

const sendChange = async (
  change: Record<string, unknown>,
  forward: ForwardToRenderer,
): Promise<McpToolResult> => {
  let reply: RendererReply;
  try {
    reply = await forward({
      method: 'POST',
      path: ASSISTANT_CHANGE_PATH,
      body: change,
      source: 'mcp',
      timeoutMs: ASSISTANT_CAPTURE_TIMEOUT_MS,
    });
  } catch {
    return fail('OUTCOME_UNKNOWN', CHANGE_MESSAGES.OUTCOME_UNKNOWN);
  }
  if ('error' in reply.body && reply.body.error.code === 'APP_NOT_READY') {
    return failFromRenderer(reply);
  }
  const result =
    reply.body.ok && isRecord(reply.body.data)
      ? (reply.body.data as unknown as AssistantChangeResult)
      : undefined;
  if (result?.status === 'ok' && Array.isArray(result.changed)) {
    return ok({
      id: change.id,
      changed: result.changed,
      ...(result.notChanged?.length ? { notChanged: result.notChanged } : {}),
    });
  }
  const code =
    result && Object.prototype.hasOwnProperty.call(CHANGE_MESSAGES, result.status)
      ? (result.status as keyof typeof CHANGE_MESSAGES)
      : 'OUTCOME_UNKNOWN';
  return fail(code, CHANGE_MESSAGES[code]);
};

const REFUSED_NOTE =
  'Tasks linked to an issue tracker or shown in a calendar are refused, and for ' +
  'a subtask of a linked task only day, time and tags can change. Changing a subtask of a repeating task ' +
  'can also change its later repetitions.';

export const updateTask: ToolSpec = {
  scope: 'tasks:change',
  definition: {
    name: 'update_task',
    // Whatever would reach a tracker or calendar is refused. Open-world still, for
    // the user's plugins and automations, which see the change.
    ...describeTool('Change task', {
      readOnly: false,
      destructive: true,
      idempotent: true,
      openWorld: true,
    }),
    description:
      'Changes one existing task; only the fields you pass change. Use it to rename a task, ' +
      'plan it for a day or time, estimate it, add or remove tags, or move it to another ' +
      'project. To finish a task use set_task_done. Notes and deadlines cannot be ' +
      'changed, and tasks cannot be deleted. ' +
      'Call it once per task. Returns the fields that changed; one that is missing there ' +
      `was already as asked, unless notChanged lists it: the app kept that, for example the ` +
      `day of a subtask whose parent is planned for today. There is no undo. ${REFUSED_NOTE}`,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The task id.' },
        title: {
          type: 'string',
          minLength: 1,
          maxLength: MAX_TITLE_CHARS,
          description: 'The new title, stored exactly as written.',
        },
        dueDate: {
          type: ['string', 'null'],
          pattern: DUE_DATE_PATTERN,
          description:
            "The day to work on the task, as YYYY-MM-DD in the user's local calendar " +
            '(get_status returns today and its weekday). A task that has a time keeps it on the new day. ' +
            'null removes the planned day and time, and so takes the task off Today. Not a deadline.',
        },
        dueTime: {
          type: 'string',
          pattern: DUE_TIME_PATTERN,
          description:
            "Start time on dueDate, as 24-hour HH:MM in the user's local time zone. " +
            'Requires dueDate; to change only the time, repeat the planned day. If the day in the app starts later than midnight, a time ' +
            'before that start falls in the night after dueDate.',
        },
        estimateMinutes: {
          type: 'integer',
          minimum: 1,
          maximum: ESTIMATE_MINUTES_MAX,
          description:
            'How long the task takes in total, in whole minutes. Not for a task with subtasks.',
        },
        addTagIds: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: MAX_NAMED_ENTITIES,
          uniqueItems: true,
          description:
            'Ids of existing tags to add, from list_tags, never TODAY (set dueDate instead). ' +
            'Other tags stay.',
        },
        removeTagIds: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: MAX_NAMED_ENTITIES,
          uniqueItems: true,
          description: 'Ids of tags to remove.',
        },
        projectId: {
          type: 'string',
          description:
            'Id of the project to move the task to, from list_projects, together with ' +
            'its subtasks. Not for a subtask or a repeating task, nor into or out of a ' +
            'project whose tasks are sent to an issue tracker or shared space.',
        },
      },
      required: ['id'],
      additionalProperties: false,
    },
  },
  run: async (args, _scopes, forward) => {
    const unknownArg = findUnknownArg(args, [
      'id',
      'title',
      'dueDate',
      'dueTime',
      'estimateMinutes',
      'addTagIds',
      'removeTagIds',
      'projectId',
    ]);
    if (unknownArg) {
      return invalid(unknownArg);
    }
    const id = optionalId(args, 'id');
    if (id === undefined || id instanceof Error) {
      return invalid('id must be a task id');
    }
    if (Object.keys(args).length === 1) {
      return invalid('Pass at least one field to change');
    }
    const title = optionalString(args, 'title', MAX_TITLE_CHARS);
    if (title instanceof Error || (title !== undefined && !title.trim())) {
      return invalid(
        `title must be a non-empty string of at most ${MAX_TITLE_CHARS} characters`,
      );
    }
    const addTagIds = optionalIdList(args, 'addTagIds', MAX_NAMED_ENTITIES);
    const removeTagIds = optionalIdList(args, 'removeTagIds', MAX_NAMED_ENTITIES);
    const projectId = optionalId(args, 'projectId');
    for (const value of [addTagIds, removeTagIds, projectId]) {
      if (value instanceof Error) {
        return invalid(value.message);
      }
    }
    const isUnplan = args.dueDate === null;
    if (isUnplan && args.dueTime !== undefined) {
      return invalid('dueTime cannot be combined with dueDate null');
    }
    const schedule = validateCaptureSchedule({
      ...args,
      ...(isUnplan ? { dueDate: undefined } : {}),
    });
    if (typeof schedule === 'string') {
      return invalid(schedule);
    }
    return sendChange(
      {
        id,
        ...(title === undefined ? {} : { title }),
        ...schedule,
        ...(isUnplan ? { dueDate: null } : {}),
        ...(addTagIds === undefined ? {} : { addTagIds }),
        ...(removeTagIds === undefined ? {} : { removeTagIds }),
        ...(projectId === undefined ? {} : { projectId }),
      },
      forward,
    );
  },
};

export const setTaskDone: ToolSpec = {
  scope: 'tasks:change',
  definition: {
    name: 'set_task_done',
    // Open-world: finishing the tracked task can start the next one, which runs
    // the issue start actions the user set up, as when finishing it by hand.
    ...describeTool('Finish or reopen task', {
      readOnly: false,
      destructive: false,
      idempotent: true,
      openWorld: true,
    }),
    description:
      'Marks one task as done, or opens it again with done: false. Works like the checkbox in ' +
      'the app: finishing the task being tracked stops tracking or starts the next task, and ' +
      'finishing the last open subtask can finish its parent, depending on the settings. ' +
      'Finishing a repeating task can bring up its next repetition. ' +
      `Finishing a task does not finish its subtasks. ${REFUSED_NOTE}`,
    inputSchema: {
      type: 'object',
      properties: {
        id: { type: 'string', description: 'The task id.' },
        done: { type: 'boolean', description: 'true to finish, false to reopen.' },
      },
      required: ['id', 'done'],
      additionalProperties: false,
    },
  },
  run: async (args, _scopes, forward) => {
    const unknownArg = findUnknownArg(args, ['id', 'done']);
    if (unknownArg) {
      return invalid(unknownArg);
    }
    const id = optionalId(args, 'id');
    if (id === undefined || id instanceof Error) {
      return invalid('id must be a task id');
    }
    const isDone = optionalBoolean(args, 'done');
    if (typeof isDone !== 'boolean') {
      return invalid('done must be a boolean');
    }
    return sendChange({ id, isDone }, forward);
  },
};
