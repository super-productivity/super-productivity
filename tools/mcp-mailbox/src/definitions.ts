import { McpToolDefinition } from '../../../electron/mcp/mcp-protocol';
import {
  describeTool,
  READ_ONLY_HINTS,
  UNTRUSTED_NOTE,
} from '../../../electron/mcp/mcp-tool-kit';

/** The 14 tools of the trial before, with the same names and arguments, and one to look after requests. */

type Schema = Record<string, unknown>;
const text = { type: 'string', maxLength: 100_000 };
const flag = { type: 'boolean' };
const number = { type: 'number' };
const ids = { type: 'array', items: text, minItems: 1, maxItems: 100 };
const day = { type: 'string', format: 'date', description: 'YYYY-MM-DD' };
const FIELDS: Schema = {
  title: text,
  notes: text,
  isDone: flag,
  projectId: text,
  tagIds: { type: 'array', items: text },
  dueDay: { ...day, type: ['string', 'null'] },
  dueWithTime: {
    type: ['number', 'null'],
    minimum: Date.UTC(2000, 0),
    maximum: Date.UTC(2100, 0),
    description: 'Unix time in ms',
  },
  deadlineDay: { ...day, type: ['string', 'null'] },
  timeEstimate: { ...number, minimum: 0, maximum: 3.6e10, description: 'ms' },
  priority: { enum: ['low', 'medium', 'high'] },
};
const listOf = (properties: Schema, required: string[]): Schema => ({
  tasks: {
    type: 'array',
    minItems: 1,
    maxItems: 100,
    items: { type: 'object', properties, required, additionalProperties: false },
  },
});

const WRITE_NOTE =
  "The person's own app does this. If one is open, the answer says `done`. If not, it says " +
  '`waiting`: then it has NOT happened yet, and you must tell the person so. Ids in the answer are ' +
  'valid at once. What the app sees was changed since you looked is left as it is and listed in `problems`.';

const define = (
  name: string,
  title: string,
  description: string,
  properties: Schema,
  required: string[],
  isWrite = true,
): McpToolDefinition => ({
  name,
  description: `${description} ${isWrite ? WRITE_NOTE : ''} ${UNTRUSTED_NOTE}`,
  inputSchema: { type: 'object', properties, required, additionalProperties: false },
  ...describeTool(
    title,
    isWrite ? { readOnly: false, destructive: true, idempotent: false } : READ_ONLY_HINTS,
  ),
});

export const DEFINITIONS = [
  define(
    'find_tasks',
    'Find tasks',
    'Lists tasks. tagId TODAY is the plan for today. Done ones only with includeDone, except in the archive.',
    {
      query: text,
      projectId: text,
      tagId: text,
      includeDone: flag,
      source: { enum: ['active', 'archived', 'all'] },
      offset: { ...number, minimum: 0 },
      limit: { ...number, minimum: 1, maximum: 1000 },
    },
    [],
    false,
  ),
  define(
    'get_tasks',
    'Read tasks',
    'Everything about tasks, archived ones too.',
    { ids },
    ['ids'],
    false,
  ),
  define(
    'list_projects_and_tags',
    'Projects and tags',
    'All projects and tags.',
    {},
    [],
    false,
  ),
  define(
    'create_tasks',
    'Add tasks',
    'Adds tasks, or subtasks with parentId.',
    listOf({ ...FIELDS, parentId: text }, ['title']),
    ['tasks'],
  ),
  define(
    'edit_tasks',
    'Change tasks',
    'Changes tasks: text, done, plan, deadline, project, tags, estimate.',
    listOf({ id: text, ...FIELDS }, ['id']),
    ['tasks'],
  ),
  define('delete_tasks', 'Delete tasks', 'Deletes tasks with their subtasks.', { ids }, [
    'ids',
  ]),
  define('archive_tasks', 'Archive tasks', 'Moves tasks to the archive.', { ids }, [
    'ids',
  ]),
  define('restore_tasks', 'Restore tasks', 'Takes tasks out of the archive.', { ids }, [
    'ids',
  ]),
  define(
    'track_time',
    'Log time',
    'Adds time to a task, or sets the time of a day.',
    {
      id: text,
      date: day,
      duration: { ...number, minimum: 0, maximum: 86_400_000 },
      isSet: flag,
    },
    ['id', 'duration'],
  ),
  define(
    'change_project',
    'Change projects',
    'Adds a project (no id), changes it, or deletes it with all its tasks.',
    { id: text, title: text, isDelete: flag },
    [],
  ),
  define(
    'change_tag',
    'Change tags',
    'Adds a tag (no id), changes it, or deletes it.',
    { id: text, title: text, isDelete: flag },
    [],
  ),
  define(
    'notes',
    'Notes',
    'Reads the notes, or adds, changes (id) or deletes one.',
    { id: text, content: text, projectId: text, isPinnedToToday: flag, isDelete: flag },
    [],
  ),
  define(
    'start_day',
    'Start the day',
    "Adds today's repeating tasks, as the app does in the morning. Harmless if it was done.",
    {},
    [],
  ),
  define(
    'repeating_tasks',
    'Repeating tasks',
    'Reads the settings of repeating tasks, or adds, changes (id) or deletes one.',
    { id: text, settings: { type: 'object' }, isDelete: flag },
    [],
  ),
  define(
    'waiting_requests',
    'Waiting requests',
    'Lists what no app has carried out yet. With cancel, takes requests back that no app has begun.',
    { cancel: ids },
    [],
    false,
  ),
];

// It can take requests back, so it doesn't only read.
Object.assign(DEFINITIONS.at(-1)!.annotations, { readOnlyHint: false });

/** The first thing that is wrong with the arguments, so that it isn't found out only in the app. */
export const whatIsWrong = (
  value: unknown,
  schema: Schema,
  at = 'arguments',
): string | undefined => {
  if (schema['enum'])
    return (schema['enum'] as unknown[]).includes(value)
      ? undefined
      : `${at} must be one of ${(schema['enum'] as string[]).join(', ')}`;
  const kind = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  const kinds = [schema['type']].flat() as string[];
  if (!kinds.includes(kind)) return `${at} must be ${kinds.join(' or ')}`;
  if (kind === 'number') {
    const n = value as number;
    if (!Number.isFinite(n)) return `${at} must be a number`;
    if (n < ((schema['minimum'] as number) ?? -Infinity)) return `${at} is too small`;
    if (n > ((schema['maximum'] as number) ?? Infinity)) return `${at} is too large`;
  }
  if (kind === 'string') {
    if ((value as string).length > ((schema['maxLength'] as number) ?? Infinity))
      return `${at} is too long`;
    if (
      schema['format'] === 'date' &&
      new Date(`${value as string}T12:00:00Z`).toJSON()?.slice(0, 10) !== value
    )
      return `${at} must be a day as YYYY-MM-DD`;
  }
  if (kind === 'array') {
    const list = value as unknown[];
    if (
      list.length < ((schema['minItems'] as number) ?? 0) ||
      list.length > ((schema['maxItems'] as number) ?? 1000)
    )
      return `${at}: between 1 and 100 entries`;
    for (const [i, x] of list.entries()) {
      const wrong = whatIsWrong(x, schema['items'] as Schema, `${at}[${i}]`);
      if (wrong) return wrong;
    }
  }
  if (kind === 'object' && schema['properties']) {
    const known = schema['properties'] as Record<string, Schema>;
    for (const key of (schema['required'] as string[]) ?? [])
      if (!Object.hasOwn(value as object, key)) return `${at}.${key} is missing`;
    for (const [key, x] of Object.entries(value as object)) {
      if (!Object.hasOwn(known, key)) return `${at}.${key} is unknown`;
      const wrong = whatIsWrong(x, known[key], `${at}.${key}`);
      if (wrong) return wrong;
    }
  }
  return undefined;
};
