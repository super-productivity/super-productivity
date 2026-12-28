import { McpToolDefinition } from '../../../electron/mcp/mcp-protocol';
import {
  describeTool,
  READ_ONLY_HINTS,
  toTaskSummary,
  UNTRUSTED_NOTE,
} from '../../../electron/mcp/mcp-tool-kit';
import { DateService } from '../../../src/app/core/date/date.service';
import { AddTasksForTomorrowService } from '../../../src/app/features/add-tasks-for-tomorrow/add-tasks-for-tomorrow.service';
import { INBOX_PROJECT } from '../../../src/app/features/project/project.const';
import { TODAY_TAG } from '../../../src/app/features/tag/tag.const';
import { TaskArchiveService } from '../../../src/app/features/archive/task-archive.service';
import { ProjectService } from '../../../src/app/features/project/project.service';
import { TagService } from '../../../src/app/features/tag/tag.service';
import { TaskArchiveOrchestratorService } from '../../../src/app/features/tasks/task-archive-orchestrator.service';
import { TaskWithSubTasks } from '../../../src/app/features/tasks/task.model';
import { TaskService } from '../../../src/app/features/tasks/task.service';
import { firstValueFrom } from 'rxjs';
import { StateSnapshotService } from '../../../src/app/op-log/backup/state-snapshot.service';
import { Tool } from './account';
import { neutralizeAutoloadMedia, neutralizeTitle, whatIsWrong } from './check';
import { AppHost } from './app-host';

/**
 * What an assistant can do. Nearly everything is a request to the app's local API, which checks
 * it as it does for the desktop app. Only what that API can't do for many entries at once, or not
 * at all, calls the app's services.
 */

type Args = Record<string, unknown>;
type Schema = Record<string, unknown>;
export class ToolError extends Error {}

const text = { type: 'string', maxLength: 100_000 };
const flag = { type: 'boolean' };
const MAX_CALL_CHARS = 200_000;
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
  timeEstimate: { type: 'number', minimum: 0, maximum: 3.6e10, description: 'ms' },
  priority: { enum: ['low', 'medium', 'high'] },
};

const ask = async (
  host: AppHost,
  method: string,
  path: string,
  body?: unknown,
  query?: Record<string, string>,
): Promise<unknown> => {
  const { body: answer } = await host.ask(method, path, body, query);
  if ('error' in answer)
    throw new ToolError(`${answer.error.code}: ${answer.error.message}`);
  return answer.data;
};

const each = async (
  list: unknown,
  work: (entry: Args) => Promise<unknown>,
): Promise<{ done: number; results: unknown[] }> => {
  if (!Array.isArray(list) || !list.length || list.length > 100)
    throw new ToolError('INVALID_ARGUMENTS: between 1 and 100 entries');
  const results: unknown[] = [];
  for (const entry of list) results.push(await work(entry as Args));
  return { done: results.length, results };
};

const byId = (path: string, id: unknown, rest = ''): string =>
  `${path}/${encodeURIComponent(String(id))}${rest}`;

const task = (value: unknown): Args => toTaskSummary(value as Args);

/** Tasks with their subtasks, and an error if one of them doesn't exist. */
const load = async (host: AppHost, list: unknown): Promise<TaskWithSubTasks[]> =>
  (
    await each(list, async (id) => {
      const found = await firstValueFrom(
        host.get(TaskService).getByIdWithSubTaskData$(String(id)),
      );
      if (!found?.id) throw new ToolError(`TASK_NOT_FOUND: ${String(id)}`);
      return found;
    })
  ).results as TaskWithSubTasks[];

/** Text that a misled assistant puts into a linked task could end up in a public issue. */
const LINKED = 'NOT_ALLOWED: it is linked to an issue, so only the person can change it';
const checkFree = async (host: AppHost, list: unknown[]): Promise<void> => {
  const all = host.get(StateSnapshotService).getStateSnapshot().task as unknown as {
    entities: Record<string, Partial<TaskWithSubTasks> | undefined>;
  };
  const archive = host.get(TaskArchiveService);
  for (const id of list.map(String)) {
    const found =
      all.entities[id] ??
      ((await archive.hasTask(id)) ? await archive.getById(id) : undefined);
    const family = [id, found?.parentId, ...(found?.subTaskIds ?? [])];
    if (found?.issueId || family.some((x) => x && all.entities[x]?.issueId))
      throw new ToolError(`${LINKED}: ${id}`);
  }
};

const known = (names: string[], args: Args): Args =>
  Object.fromEntries(Object.entries(args).filter(([name]) => names.includes(name)));

const isObject = (v: unknown): v is Args =>
  !!v && typeof v === 'object' && !Array.isArray(v);

/** The local API doesn't check these for a new task, and the app would have to repair it. */
const newTask = (host: AppHost, entry: Args): Args => {
  if (!isObject(entry)) throw new ToolError('INVALID_ARGUMENTS');
  const { projectId, tagIds, parentId } = entry;
  const projects = host.get(ProjectService).list();
  if (projectId !== undefined && !projects.some((p) => p.id === projectId))
    throw new ToolError(`PROJECT_NOT_FOUND: ${String(projectId)}`);
  const tags = new Set(
    host
      .get(TagService)
      .tags()
      .map((t) => t.id),
  );
  if (Array.isArray(tagIds) && tagIds.some((id) => !tags.has(id)))
    throw new ToolError('TAG_NOT_FOUND');
  return {
    isIgnoreShortSyntax: true,
    // Without a day the app takes the one of the open view, and there is no view here.
    ...(parentId === undefined && !('dueWithTime' in entry) ? { dueDay: null } : {}),
    ...entry,
  };
};

const define = (
  name: string,
  title: string,
  description: string,
  properties: Schema,
  required: string[],
  tool: Omit<Tool, 'name'>,
): [string, Tool & { definition: McpToolDefinition }] => [
  name,
  {
    ...tool,
    name,
    run: async (host, args) => {
      if (JSON.stringify(args).length > MAX_CALL_CHARS)
        throw new ToolError('INVALID_ARGUMENTS: too much at once');
      const schema = {
        type: 'object',
        properties,
        required,
        additionalProperties: false,
      };
      const wrong = whatIsWrong(args, schema);
      if (wrong) throw new ToolError(`INVALID_ARGUMENTS: ${wrong}`);
      const clean = JSON.parse(JSON.stringify(args), (key, v) =>
        typeof v !== 'string'
          ? v
          : key === 'title'
            ? neutralizeTitle(v)
            : key === 'notes' || key === 'content'
              ? neutralizeAutoloadMedia(v)
              : v,
      ) as Args;
      if (tool.isWrite)
        await checkFree(
          host,
          [
            ...((clean['ids'] ?? []) as string[]),
            ...((clean['tasks'] ?? []) as Args[]).flatMap((t) => [
              t['id'],
              t['parentId'],
            ]),
            ...(/^track_time$/.test(name) ? [clean['id']] : []),
            (clean['settings'] as Args | undefined)?.['taskId'],
          ].filter(Boolean),
        );
      return tool.run(host, clean);
    },
    definition: {
      name,
      description: `${description} ${UNTRUSTED_NOTE}`,
      inputSchema: { type: 'object', properties, required, additionalProperties: false },
      ...describeTool(
        title,
        tool.isWrite
          ? { readOnly: false, destructive: true, idempotent: !tool.isOnceOnly }
          : READ_ONLY_HINTS,
      ),
    },
  },
];

export const TOOLS = new Map([
  define(
    'find_tasks',
    'Find tasks',
    'Lists tasks. tagId TODAY is the plan for today.',
    {
      query: text,
      projectId: text,
      tagId: text,
      includeDone: flag,
      source: { enum: ['active', 'archived', 'all'] },
      offset: { type: 'number', minimum: 0 },
      limit: { type: 'number', minimum: 1, maximum: 1000 },
    },
    [],
    {
      isWrite: false,
      run: async (host, { offset, limit, ...args }) => {
        const query = Object.fromEntries(
          Object.entries(args).map(([k, v]) => [k, String(v)]),
        );
        const all = (await ask(host, 'GET', '/tasks', undefined, query)) as Args[];
        const from = Number(offset ?? 0);
        return {
          total: all.length,
          tasks: all.slice(from, from + Math.min(Number(limit ?? 100), 1000)).map(task),
        };
      },
    },
  ),
  define(
    'get_tasks',
    'Read tasks',
    'Everything about tasks, archived ones too.',
    { ids },
    ['ids'],
    {
      isWrite: false,
      run: async (host, args) => {
        const { results } = await each(args.ids, async (id) => {
          const { status, body } = await host.ask('GET', byId('/tasks', id));
          if (status === 200 && 'data' in body) return body.data;
          const archive = host.get(TaskArchiveService);
          if (await archive.hasTask(String(id)))
            return { ...(await archive.getById(String(id))), isArchived: true };
          throw new ToolError(`TASK_NOT_FOUND: ${String(id)}`);
        });
        return { tasks: results };
      },
    },
  ),
  define(
    'create_tasks',
    'Add tasks',
    'Adds tasks, or subtasks with parentId.',
    {
      tasks: {
        type: 'array',
        minItems: 1,
        maxItems: 100,
        items: {
          type: 'object',
          properties: { ...FIELDS, parentId: text },
          required: ['title'],
          additionalProperties: false,
        },
      },
    },
    ['tasks'],
    {
      isWrite: true,
      isOnceOnly: true,
      run: (host, args) =>
        each(args.tasks, async (entry) =>
          task(await ask(host, 'POST', '/tasks', newTask(host, entry))),
        ),
    },
  ),
  define(
    'edit_tasks',
    'Change tasks',
    'Changes tasks: text, done, plan, deadline, project, tags, estimate.',
    {
      tasks: {
        type: 'array',
        minItems: 1,
        maxItems: 100,
        items: {
          type: 'object',
          properties: { id: text, ...FIELDS },
          required: ['id'],
          additionalProperties: false,
        },
      },
    },
    ['tasks'],
    {
      isWrite: true,
      run: (host, args) =>
        each(args.tasks, async ({ id, ...changes }) =>
          task(
            await ask(host, 'PATCH', byId('/tasks', id), {
              isIgnoreShortSyntax: true,
              ...changes,
            }),
          ),
        ),
    },
  ),
  define(
    'delete_tasks',
    'Delete tasks',
    'Deletes tasks with their subtasks.',
    { ids },
    ['ids'],
    {
      isWrite: true,
      run: async (host, args) => {
        const found = await load(host, args.ids);
        const service = host.get(TaskService);
        if (found.length === 1) service.remove(found[0]);
        else service.removeMultipleTasks(found.map((t) => t.id));
        return { done: found.length };
      },
    },
  ),
  define(
    'archive_tasks',
    'Archive tasks',
    'Moves tasks to the archive.',
    { ids },
    ['ids'],
    {
      isWrite: true,
      run: async (host, args) => {
        const found = await load(host, args.ids);
        if (found.some((t) => t.parentId))
          throw new ToolError(
            'INVALID_ARGUMENTS: archive the parent of a subtask instead',
          );
        await host.get(TaskArchiveOrchestratorService).moveToArchive(found);
        return { done: found.length };
      },
    },
  ),
  define(
    'restore_tasks',
    'Restore tasks',
    'Takes tasks out of the archive.',
    { ids },
    ['ids'],
    {
      isWrite: true,
      run: (host, args) =>
        each(args.ids, async (id) =>
          task(await ask(host, 'POST', byId('/tasks', id, '/restore'))),
        ),
    },
  ),
  define(
    'track_time',
    'Log time',
    'Adds time to a task, or sets the time of a day.',
    {
      id: text,
      date: day,
      duration: { type: 'number', minimum: 0, maximum: 86_400_000 },
      isSet: flag,
    },
    ['id', 'duration'],
    {
      isWrite: true,
      isOnceOnly: true,
      run: async (host, { id, isSet, ...entry }) => {
        const body = { date: host.get(DateService).todayStr(), ...entry };
        return task(
          await ask(host, isSet ? 'PUT' : 'POST', byId('/tasks', id, '/time'), body),
        );
      },
    },
  ),
  define(
    'list_projects_and_tags',
    'Projects and tags',
    'All projects and tags.',
    {},
    [],
    {
      isWrite: false,
      run: async (host) => {
        const names = (list: unknown): unknown[] =>
          (list as Args[]).map(({ id, title }) => ({ id, title }));
        return {
          projects: names(await ask(host, 'GET', '/projects')),
          tags: names(await ask(host, 'GET', '/tags')),
        };
      },
    },
  ),
  define(
    'change_project',
    'Change projects',
    'Adds a project (no id), changes it, or deletes it with all its tasks.',
    { id: text, title: text, isDelete: flag },
    [],
    {
      isWrite: true,
      isOnceOnly: true,
      run: async (host, args) => {
        const service = host.get(ProjectService);
        const changes = known(['title'], args);
        if (!args.id && !args.title) throw new ToolError('INVALID_ARGUMENTS: a title');
        if (!args.id) return { id: service.add(changes) };
        const project = service.list().find((p) => p.id === args.id);
        if (!project) throw new ToolError('PROJECT_NOT_FOUND');
        if (args.isDelete && project.id === INBOX_PROJECT.id)
          throw new ToolError('The inbox can not be deleted');
        if (args.isDelete) await service.remove(project);
        else service.update(project.id, changes);
        return { id: project.id };
      },
    },
  ),
  define(
    'change_tag',
    'Change tags',
    'Adds a tag (no id), changes it, or deletes it.',
    { id: text, title: text, isDelete: flag },
    [],
    {
      isWrite: true,
      isOnceOnly: true,
      run: async (host, args) => {
        const service = host.get(TagService);
        const changes = known(['title'], args);
        if (!args.id && !args.title) throw new ToolError('INVALID_ARGUMENTS: a title');
        if (!args.id) return { id: service.addTag(changes) };
        const tag = service.tags().find((t) => t.id === args.id);
        if (!tag) throw new ToolError('TAG_NOT_FOUND');
        if (args.isDelete && tag.id === TODAY_TAG.id)
          throw new ToolError('Today can not be deleted');
        if (args.isDelete) service.deleteTag(tag.id);
        else service.updateTag(tag.id, changes);
        return { id: tag.id };
      },
    },
  ),
  define(
    'notes',
    'Notes',
    'Reads the notes, or adds, changes (id) or deletes one.',
    { id: text, content: text, projectId: text, isPinnedToToday: flag, isDelete: flag },
    [],
    {
      isWrite: true,
      isOnceOnly: true,
      run: async (host, { id, isDelete, ...body }) => {
        if (isDelete) return ask(host, 'DELETE', byId('/notes', id));
        if (id) return ask(host, 'PATCH', byId('/notes', id), body);
        if (body.content) return ask(host, 'POST', '/notes', body);
        return { notes: await ask(host, 'GET', '/notes') };
      },
    },
  ),
  define(
    'start_day',
    'Start the day',
    "Adds today's repeating tasks, as the app does in the morning. Harmless if it was done.",
    {},
    [],
    {
      isWrite: true,
      run: async (host) => {
        await host.get(AddTasksForTomorrowService).addAllDueToday();
        return { done: true };
      },
    },
  ),
  define(
    'repeating_tasks',
    'Repeating tasks',
    'Reads the settings of repeating tasks, or adds, changes (id) or deletes one.',
    { id: text, settings: { type: 'object' }, isDelete: flag },
    [],
    {
      isWrite: true,
      isOnceOnly: true,
      run: async (host, { id, isDelete, settings }) => {
        if (isDelete) return ask(host, 'DELETE', byId('/task-repeat-cfgs', id));
        if (id) return ask(host, 'PATCH', byId('/task-repeat-cfgs', id), settings);
        if (settings) return ask(host, 'POST', '/task-repeat-cfgs', settings);
        return { repeating: await ask(host, 'GET', '/task-repeat-cfgs') };
      },
    },
  ),
]);
