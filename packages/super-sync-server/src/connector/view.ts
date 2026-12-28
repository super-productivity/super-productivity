import { randomBytes } from 'crypto';
import {
  AssistantCopy,
  AssistantEntry as Entry,
  AssistantRequest,
  AssistantTask,
  isSameValue,
  neutralizeAutoloadMedia,
  neutralizeTitle,
  printOfEntry,
} from '@sp/sync-core';

/**
 * What the assistant sees: the copy, and on top of it everything that assistants asked for and no
 * app has carried out yet. The app decides what a change does; this only shows plain fields that
 * were asked for. What would follow from them is marked as `unsure` and never compared.
 */

export class ToolError extends Error {}
export type Seen = AssistantTask & {
  isWaiting?: true;
  isNotAddedYet?: true;
  isArchived?: true;
};

const FOLLOWS: Record<string, string[]> = {
  isDone: ['doneOn'],
  dueDay: ['dueWithTime'],
  dueWithTime: ['dueDay'],
  deadlineDay: ['deadlineWithTime'],
  projectId: ['repeatCfgId'],
};
const TIMES = ['timeSpentOnDay', 'timeSpent', 'timeEstimate'];
const total = (days: Record<string, number>): number =>
  Object.values(days).reduce((a, b) => a + b, 0);
const newId = (): string => randomBytes(15).toString('base64url');
const LISTS = ['tasks', 'projects', 'tags', 'notes', 'repeating'] as const;

/** The full copy with its later parts over it. */
export const mergeParts = (parts: AssistantCopy[]): AssistantCopy => {
  if (parts.length === 1) return parts[0];
  // A later part leaves out what has not changed.
  const out: AssistantCopy = Object.assign({}, ...parts);
  for (const name of LISTS) {
    const all = new Map<unknown, Entry>();
    for (const part of parts) {
      for (const id of part.gone?.[name] ?? []) all.delete(id);
      for (const e of (part[name] ?? []) as Entry[]) all.set(e['id'], e);
    }
    out[name] = [...all.values()] as never;
  }
  return out;
};

/** What the app says about an entry that must not be changed from outside. */
const assertFree = (entry: Entry, what = 'It'): void => {
  if (entry['fixed'])
    throw new ToolError(
      `NOT_ALLOWED: ${what} can't be changed. ${String(entry['fixed'])}`,
    );
};

export class View {
  readonly tasks = new Map<string, Seen>();
  readonly archived = new Map<string, Seen>();
  readonly projects: Map<string, Entry>;
  readonly tags: Map<string, Entry>;
  readonly notes: Map<string, Entry>;
  readonly repeating: Map<string, Entry>;
  readonly today: string;
  private readonly _days: Intl.DateTimeFormat;
  /** Tasks that a waiting request deletes. */
  readonly goingAway = new Set<string>();
  private readonly _unsure = new Map<string, Set<string>>();
  /** Tasks with time that was added today and is waiting. */
  private readonly _tracked = new Set<string>();

  constructor(
    private readonly _copy: AssistantCopy,
    archive: AssistantTask[],
  ) {
    const index = (list: Entry[] = []): Map<string, Entry> =>
      new Map(list.map((e) => [e['id'] as string, e]));
    for (const t of _copy.tasks ?? []) this.tasks.set(t.id, t);
    for (const t of archive) this.archived.set(t.id, { ...t, isArchived: true });
    this.projects = index(_copy.projects);
    this.tags = index(_copy.tags);
    this.notes = index(_copy.notes);
    this.repeating = index(_copy.repeating);
    // Made once: a new one for each task takes longer than all the rest.
    this._days = new Intl.DateTimeFormat('sv', { timeZone: _copy.timeZone });
    this.today = this.dayOf(Date.now());
    // The app adds only the newest one of each when the day starts.
    const due = new Map<string, AssistantTask>();
    for (const t of _copy.upcoming ?? [])
      if ((t['dueDay'] as string) <= this.today && !this.tasks.has(t.id))
        due.set(t['repeatCfgId'] as string, t);
    for (const t of due.values())
      if (!this.archived.has(t.id)) this.tasks.set(t.id, { ...t, isNotAddedYet: true });
  }

  /** What the app works out by itself. Called once all waiting changes are in. */
  finish(): void {
    for (const t of [...this.tasks.values()]) this._planToday(t);
  }

  /** The time of a parent is the sum of its subtasks, its estimate what is left of theirs. */
  private _sumUp(parentId: unknown, fields: ('time' | 'estimate')[]): void {
    const parent = this.tasks.get(parentId as string);
    if (!parent) return;
    const subTasks = ((parent['subTaskIds'] ?? []) as string[]).flatMap(
      (s) => this.tasks.get(s) ?? [],
    );
    const days: Record<string, number> = {};
    for (const t of subTasks)
      for (const [day, ms] of Object.entries(t['timeSpentOnDay'] ?? {}))
        days[day] = (days[day] ?? 0) + (ms as number);
    const left = (t: Seen): number =>
      t['isDone']
        ? 0
        : Math.max(0, Number(t['timeEstimate'] ?? 0) - Number(t['timeSpent'] ?? 0));
    this._change(parent, {
      ...(fields.includes('time')
        ? { timeSpentOnDay: days, timeSpent: total(days) }
        : {}),
      ...(fields.includes('estimate')
        ? { timeEstimate: subTasks.reduce((n, t) => n + left(t), 0) }
        : {}),
    });
    this._doubt(parent.id, TIMES);
  }

  /** Every morning the app plans what is due by today, and during the day what is worked on. */
  private _planToday(t: Seen): void {
    const { today } = this;
    const planOf = (x?: Seen): string | undefined =>
      x?.['dueWithTime']
        ? this.dayOf(x['dueWithTime'] as number)
        : (x?.['dueDay'] as string | undefined);
    const plan = planOf(t);
    const isWorkedOn = !!this._copy.plansTracked && this._tracked.has(t.id) && !plan;
    const isDue = !t['isDone'] && t['deadlineDay'] === today && (plan ?? '') < today;
    if (!isWorkedOn && !isDue) return;
    if (planOf(this.tasks.get(t['parentId'] as string)) === today) return;
    this.tasks.set(t.id, { ...t, dueDay: today, dueWithTime: undefined });
    this._doubt(t.id, ['dueDay', 'dueWithTime']);
  }

  dayOf(time: number): string {
    return this._days.format(time - this._copy.startOfNextDayDiffMs);
  }

  isToday(task: Seen): boolean {
    return task['dueWithTime']
      ? this.dayOf(task['dueWithTime'] as number) === this.today
      : task['dueDay'] === this.today;
  }

  /** A repeating task of an earlier day that an assistant has changed on that day. */
  private _wake(id: string): Seen | undefined {
    const known = this.tasks.get(id);
    if (known) return known;
    const coming = this._copy.upcoming?.find((t) => t.id === id);
    if (!coming || this.archived.has(id) || this.goingAway.has(id)) return undefined;
    const task: Seen = { ...coming, isNotAddedYet: true };
    this.tasks.set(id, task);
    return task;
  }

  /** Checks a call against what the assistant can know, and fills in ids and `was`. */
  prepare(tool: string, args: Entry): Pick<AssistantRequest, 'tool' | 'args'> {
    const tasks = (args['tasks'] ?? []) as Entry[];
    const ids = (args['ids'] ?? []) as string[];
    const id = args['id'] as string;
    const some = (from: Map<string, Entry>, wanted: unknown, what: string): Entry => {
      const found = from.get(wanted as string);
      if (!found) throw new ToolError(`${what}_NOT_FOUND: ${String(wanted)}`);
      return found;
    };
    const live = (x: unknown): Seen => some(this.tasks, x, 'TASK') as Seen;
    const family = (t: Seen): Seen[] => [
      t,
      ...((t['subTaskIds'] ?? []) as string[]).flatMap((s) => this.tasks.get(s) ?? []),
    ];
    const free = (x: unknown): Seen => {
      const task = live(x);
      family(task).forEach((t) => assertFree(t, 'This task'));
      return task;
    };
    const check = (t: Entry): void => {
      if (t['projectId'] !== undefined)
        assertFree(some(this.projects, t['projectId'], 'PROJECT'), 'This project');
      if (typeof t['title'] === 'string' && !t['title'].trim())
        throw new ToolError('A title is empty');
      if (t['dueWithTime'] && this._copy.noTime)
        throw new ToolError(`NOT_ALLOWED: ${this._copy.noTime}`);
      if ((t['dueDay'] || t['deadlineDay']) && this._copy.noDay)
        throw new ToolError(`NOT_ALLOWED: ${this._copy.noDay}`);
      if (t['dueDay'] && t['dueWithTime'])
        throw new ToolError('Set dueDay or dueWithTime, not both');
      for (const tag of (t['tagIds'] ?? []) as string[]) {
        if (tag === 'TODAY')
          throw new ToolError('TODAY is no tag of a task. Set dueDay to today instead');
        some(this.tags, tag, 'TAG');
      }
    };
    const was = (now: Entry, wanted: Entry): Entry =>
      Object.fromEntries(
        Object.keys(wanted)
          .flatMap((f) => [
            f,
            ...(/^(due|deadline)/.test(f)
              ? (FOLLOWS[f] ?? []).filter((x) => x.slice(0, 3) === f.slice(0, 3))
              : []),
          ])
          .filter((f) => !this._unsure.get(now['id'] as string)?.has(f))
          .map((f) => [f, now[f] ?? null]),
      );
    const prints = (list: Seen[]): Entry =>
      Object.fromEntries(
        list.map((t) => {
          if (t.isNotAddedYet) return [t.id, { isComing: true }];
          const unsure = [...(this._unsure.get(t.id) ?? [])];
          return [t.id, { print: printOfEntry(plain(t), unsure), unsure }];
        }),
      );
    /** The app plans a deadline of today for today. Said here, as it may only run days later. */
    const plan = (t: Entry, now: Entry = {}): Entry =>
      t['deadlineDay'] === this.today &&
      !('dueDay' in t || 'dueWithTime' in t || now['dueDay'] || now['dueWithTime']) &&
      !this._copy.noDay
        ? { ...t, dueDay: this.today }
        : t;
    const clean = (t: Entry, field: string): Entry =>
      typeof t[field] === 'string'
        ? { ...t, [field]: neutralizeAutoloadMedia(t[field]) }
        : t;
    const trim = (t: Entry): Entry =>
      typeof t['title'] === 'string'
        ? { ...t, title: neutralizeTitle(t['title'].trim()) }
        : t;
    switch (tool) {
      case 'create_tasks':
        return {
          tool,
          args: {
            tasks: tasks.map((t) => {
              check(t);
              if (t['parentId'] !== undefined) {
                if (free(t['parentId'])['parentId'])
                  throw new ToolError('A subtask can not have subtasks');
                if ('projectId' in t || 'tagIds' in t)
                  throw new ToolError('A subtask has the project and tags of its parent');
              }
              return { ...clean(trim(plan(t)), 'notes'), id: newId() };
            }),
          },
        };
      case 'edit_tasks':
        if (new Set(tasks.map((t) => t['id'])).size < tasks.length)
          throw new ToolError('Each task only once');
        return {
          tool,
          args: {
            tasks: tasks.map(({ id: x, ...raw }) => {
              const now = free(x);
              const parent = this.tasks.get(now['parentId'] as string);
              if (parent) assertFree(parent, 'The parent of this task');
              check(raw);
              if ('title' in raw && this._copy.noTitle)
                throw new ToolError(`NOT_ALLOWED: ${this._copy.noTitle}`);
              const project = this.projects.get(now['projectId'] as string);
              if (project && ('title' in raw || 'projectId' in raw))
                assertFree(project, 'A task in this project');
              const wanted = clean(trim(plan(raw, now)), 'notes');
              if ('timeEstimate' in raw && (now['subTaskIds'] as string[])?.length)
                throw new ToolError(
                  'The estimate of a task with subtasks is their sum. Use a subtask',
                );
              if (raw['projectId'] !== undefined && now['repeatCfgId'])
                throw new ToolError(
                  "A repeating task can't be moved: the app asks about the whole series",
                );
              if (
                now['parentId'] &&
                wanted['projectId'] !== undefined &&
                wanted['projectId'] !== now['projectId']
              )
                throw new ToolError('Move the parent of a subtask instead');
              return { id: x, ...wanted, was: was(now, wanted) };
            }),
          },
        };
      case 'delete_tasks':
        return {
          tool,
          args: { tasks: ids.map((x) => ({ id: x, was: prints(family(free(x))) })) },
        };
      case 'archive_tasks':
        for (const x of ids)
          if (free(x)['parentId'])
            throw new ToolError('Archive the parent of a subtask instead');
        return {
          tool,
          args: {
            tasks: ids.map((x) => ({
              id: x,
              was: {
                isDone: !!live(x)['isDone'],
                subTaskIds: live(x)['subTaskIds'] ?? [],
              },
            })),
          },
        };
      case 'restore_tasks':
        for (const x of ids) {
          const task = some(this.archived, x, 'TASK');
          assertFree(task, 'This task');
          if (task['parentId'])
            throw new ToolError('Restore the parent of a subtask instead');
          const project = this.projects.get(task['projectId'] as string);
          if (project) assertFree(project, 'A task in this project');
        }
        return { tool, args: { tasks: ids.map((x) => ({ id: x })) } };
      case 'track_time': {
        const task = free(id);
        const parent = this.tasks.get(task['parentId'] as string);
        if (parent) assertFree(parent, 'The parent of this task');
        if ((task['subTaskIds'] as string[] | undefined)?.length)
          throw new ToolError(
            'The time of a task with subtasks is their sum. Use a subtask',
          );
        // The app would plan the task for today.
        if (this._copy.noDay && !args['isSet'] && !task['dueDay'] && !task['dueWithTime'])
          throw new ToolError(`NOT_ALLOWED: ${this._copy.noDay}`);
        const date = (args['date'] as string) ?? this.today;
        const before = ((task['timeSpentOnDay'] ?? {}) as Record<string, number>)[date];
        return { tool, args: { ...args, date, was: before ?? 0 } };
      }
      case 'change_project':
      case 'change_tag': {
        const [from, what] =
          tool === 'change_tag'
            ? ([this.tags, 'TAG'] as const)
            : ([this.projects, 'PROJECT'] as const);
        if (!id) {
          if (!(args['title'] as string | undefined)?.trim())
            throw new ToolError('A new one needs a title');
          return { tool, args: { ...trim(args), id: newId(), isNew: true } };
        }
        const now = some(from, id, what);
        assertFree(now, what === 'TAG' ? 'This tag' : 'This project');
        if (!args['isDelete'] && !(args['title'] as string | undefined)?.trim())
          throw new ToolError('Nothing to change');
        if (args['isDelete'] && (id === 'INBOX_PROJECT' || id === 'TODAY'))
          throw new ToolError('This one can not be deleted');
        const isDelete = !!args['isDelete'];
        const isWhole = isDelete && what === 'PROJECT';
        if (isDelete)
          for (const t of this.tasks.values())
            if (isWhole ? t['projectId'] === id : (t['tagIds'] as string[])?.includes(id))
              assertFree(t, 'One of its tasks');
        return {
          tool,
          args: {
            ...trim(args),
            was: {
              title: now['title'],
              ...(isWhole
                ? {
                    tasks: prints(
                      [...this.tasks.values()].filter(
                        (t) => t['projectId'] === id && !t.isNotAddedYet,
                      ),
                    ),
                    notes: [...this.notes.values()]
                      .filter((n) => n['projectId'] === id)
                      .map((n) => n['content']),
                    repeating: [...this.repeating.values()]
                      .filter((c) => c['projectId'] === id)
                      .map((c) => c['title']),
                  }
                : isDelete
                  ? {
                      usedBy: [...this.tasks.values()]
                        .filter((t) =>
                          (t['tagIds'] as string[] | undefined)?.includes(id),
                        )
                        .map((t) => t.id),
                    }
                  : {}),
            },
          },
        };
      }
      case 'notes':
        if (args['projectId'] !== undefined)
          some(this.projects, args['projectId'], 'PROJECT');
        if (!id) {
          if (!args['projectId'] && !args['isPinnedToToday'])
            throw new ToolError('A note needs a projectId or isPinnedToToday: true');
          return { tool, args: { ...clean(args, 'content'), id: newId(), isNew: true } };
        }
        return {
          tool,
          args: {
            ...clean(args, 'content'),
            was: was(some(this.notes, id, 'NOTE'), {
              content: 1,
              projectId: 1,
              isPinnedToToday: 1,
            }),
          },
        };
      case 'repeating_tasks': {
        // A schedule plans its tasks.
        if (this._copy.noDay && !args['isDelete'])
          throw new ToolError(`NOT_ALLOWED: ${this._copy.noDay}`);
        if (!id) {
          const settings = args['settings'] as Entry;
          if (!settings) throw new ToolError('Settings are missing');
          const task = free(settings['taskId']);
          if (task['parentId'] || task['repeatCfgId'])
            throw new ToolError("A subtask or a repeating task can't be made to repeat");
          const project = this.projects.get(task['projectId'] as string);
          if (project) assertFree(project, 'A task in this project');
          // The app may only run days later, so the day it starts is said here.
          const start = { startDate: (task['dueDay'] as string) ?? this.today };
          return {
            tool,
            args: { id: newId(), isNew: true, settings: { ...start, ...settings } },
          };
        }
        const now = some(this.repeating, id, 'REPEATING_TASK');
        const wanted = args['isDelete'] ? { title: 1 } : (args['settings'] as Entry);
        if (!wanted) throw new ToolError('Nothing to change');
        return { tool, args: { ...args, was: was(now, wanted) } };
      }
      default:
        return { tool, args };
    }
  }

  /** What the account will probably look like once an app has done this. */
  expect({ tool, args, at }: AssistantRequest, isBegun = false): void {
    const id = args['id'] as string;
    const tasks = (args['tasks'] ?? []) as Entry[];
    switch (tool) {
      case 'create_tasks':
        for (const { ...t } of tasks) {
          const parent = this.tasks.get(t['parentId'] as string);
          if (parent)
            this._change(parent, {
              subTaskIds: [...((parent['subTaskIds'] ?? []) as string[]), t['id']],
            });
          // The first subtask takes over what its parent had.
          const isFirst = !!parent && !((parent['subTaskIds'] ?? []) as string[]).length;
          this._change({ id: t['id'] as string } as Seen, {
            ...(isFirst
              ? Object.fromEntries(TIMES.map((f) => [f, (parent as Seen)[f]]))
              : {}),
            ...t,
            projectId: parent?.['projectId'] ?? t['projectId'] ?? 'INBOX_PROJECT',
            created: at,
          });
          this._sumUp(parent?.id, ['time', 'estimate']);
          this._doubt(t['id'] as string, ['projectId', ...TIMES]);
        }
        return;
      case 'edit_tasks':
        for (const { id: x, ...entry } of tasks) {
          const wanted = { ...entry };
          delete wanted['was'];
          const task = this._wake(x as string);
          if (!task) continue;
          for (const f of Object.keys(wanted)) this._doubt(task.id, FOLLOWS[f] ?? []);
          const other = 'dueWithTime' in wanted && wanted['dueWithTime'];
          this._change(task, {
            ...(other ? { dueDay: undefined } : {}),
            ...('dueDay' in wanted ? { dueWithTime: undefined } : {}),
            ...wanted,
          });
          if ('timeEstimate' in wanted || 'isDone' in wanted)
            this._sumUp(task['parentId'], ['estimate']);
          if (wanted['projectId'])
            for (const s of (task['subTaskIds'] ?? []) as string[]) {
              const sub = this.tasks.get(s);
              if (sub) this._change(sub, { projectId: wanted['projectId'] });
            }
        }
        return;
      case 'delete_tasks':
      case 'archive_tasks':
        for (const { id: x } of tasks) {
          const task = this._wake(x as string);
          if (!task) continue;
          const all = [
            task,
            ...((task['subTaskIds'] ?? []) as string[]).flatMap(
              (s) => this.tasks.get(s) ?? [],
            ),
          ];
          for (const t of all) {
            this.tasks.delete(t.id);
            if (tool === 'delete_tasks') this.goingAway.add(t.id);
            if (tool === 'archive_tasks')
              this.archived.set(t.id, {
                ...t,
                // The app clears the plan, and leaves open subtasks open.
                dueDay: undefined,
                dueWithTime: undefined,
                isDone: t['parentId'] ? t['isDone'] : true,
                isArchived: true,
                isWaiting: true,
              });
          }
          const parent = this.tasks.get(task['parentId'] as string);
          if (!parent) continue;
          const others = (parent['subTaskIds'] as string[]).filter((s) => s !== x);
          this._change(parent, {
            subTaskIds: others,
            // The last one leaves its time and its estimate to the parent.
            ...(others.length ? {} : Object.fromEntries(TIMES.map((f) => [f, task[f]]))),
          });
          if (others.length) this._sumUp(parent.id, ['time', 'estimate']);
          else this._doubt(parent.id, TIMES);
        }
        return;
      case 'restore_tasks':
        for (const { id: x } of tasks) {
          const task = this.archived.get(x as string);
          const all = task
            ? [task, ...((task['subTaskIds'] ?? []) as string[])].map((t) =>
                typeof t === 'string' ? this.archived.get(t) : t,
              )
            : [];
          for (const t of all) {
            if (!t) continue;
            this.archived.delete(t.id);
            this._change(
              { ...t, isArchived: undefined },
              t.id === x ? { isDone: false } : {},
            );
            this.tasks.set(t.id, { ...(this.tasks.get(t.id) ?? t), isWaiting: true });
            this._doubt(t.id, ['isDone', 'doneOn', 'dueDay', 'dueWithTime']);
          }
        }
        return;
      case 'track_time': {
        const task = this._wake(id);
        if (!task) return;
        const date = args['date'] as string;
        const days = { ...((task['timeSpentOnDay'] ?? {}) as Record<string, number>) };
        // An app has begun this and may have sent it before it could say so.
        const added = (args['was'] as number) + (args['duration'] as number);
        if (isBegun && !args['isSet'] && (days[date] ?? 0) >= added) return;
        days[date] =
          (args['duration'] as number) + (args['isSet'] ? 0 : (days[date] ?? 0));
        const more = days[date] - Number((task['timeSpentOnDay'] as Entry)?.[date] ?? 0);
        this._change(task, { timeSpentOnDay: days, timeSpent: total(days) });
        const parent = this.tasks.get(task['parentId'] as string);
        if (parent) {
          const all = { ...((parent['timeSpentOnDay'] ?? {}) as Record<string, number>) };
          all[date] = Math.max(0, (all[date] ?? 0) + more);
          this._change(parent, { timeSpentOnDay: all, timeSpent: total(all) });
          this._doubt(parent.id, TIMES);
        }
        // Setting the time of a day doesn't plan the task, adding to it does.
        if (!args['isSet'] && args['duration'] && date === this.today)
          this._tracked.add(id);
        return;
      }
      case 'change_project':
        if (args['isDelete'])
          for (const t of [...this.tasks.values()])
            if (t['projectId'] === id) {
              this.tasks.delete(t.id);
              this.goingAway.add(t.id);
            }
        if (args['isDelete'])
          for (const list of [this.notes, this.repeating, this.archived])
            for (const e of [...list.values()])
              if (e['projectId'] === id) list.delete(e['id'] as string);
        return this._changeEntry(this.projects, args, ['title']);
      case 'change_tag':
        if (args['isDelete'])
          for (const t of [...this.tasks.values()])
            if ((t['tagIds'] as string[] | undefined)?.includes(id))
              this._change(t, {
                tagIds: (t['tagIds'] as string[]).filter((x) => x !== id),
              });
        return this._changeEntry(this.tags, args, ['title']);
      case 'notes':
        return this._changeEntry(this.notes, args, [
          'content',
          'projectId',
          'isPinnedToToday',
        ]);
      case 'repeating_tasks':
        if (args['isNew']) {
          const settings = args['settings'] as Entry;
          const task = this.tasks.get(settings['taskId'] as string);
          this._changeEntry(
            this.repeating,
            { ...settings, title: task?.['title'], projectId: task?.['projectId'], id },
            ['title', 'projectId', ...Object.keys(settings)],
          );
          if (!task) return;
          // The app moves its first copy to a day of the schedule.
          this._change(task, { repeatCfgId: id });
          this._doubt(task.id, ['dueDay', 'dueWithTime', 'timeEstimate']);
        } else {
          for (const t of [...this.tasks.values()])
            if (t['repeatCfgId'] === id && args['isDelete']) {
              if (t.isNotAddedYet && !t.isWaiting) this.tasks.delete(t.id);
              else this._change(t, { repeatCfgId: undefined });
            }
          this._changeEntry(
            this.repeating,
            { ...(args['settings'] as Entry), id, isDelete: args['isDelete'] },
            Object.keys((args['settings'] as Entry) ?? {}),
          );
        }
        return;
    }
  }

  private _change(task: Seen, changes: Entry): void {
    if (
      Object.entries(changes).every(([k, v]) => isSameValue(task[k], v)) &&
      task.isWaiting
    )
      return;
    this.tasks.set(task.id, { ...task, ...changes, isWaiting: true });
  }

  private _changeEntry(list: Map<string, Entry>, args: Entry, fields: string[]): void {
    const id = args['id'] as string;
    if (args['isDelete']) return void list.delete(id);
    const changes = Object.fromEntries(
      fields.filter((f) => args[f] !== undefined).map((f) => [f, args[f]]),
    );
    list.set(id, { ...(list.get(id) ?? { id }), ...changes, isWaiting: true });
  }

  private _doubt(id: string, fields: string[]): void {
    const all = this._unsure.get(id) ?? new Set();
    for (const f of fields) all.add(f);
    this._unsure.set(id, all);
  }
}

/** Without what only the view knows. */
const plain = (task: Seen): Entry =>
  Object.fromEntries(
    Object.entries(task).filter(([k]) => !/^is(Waiting|Archived|NotAddedYet)$/.test(k)),
  );
