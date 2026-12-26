import {
  isSame,
  MailboxCopy,
  MailboxRequest,
  MailboxTask,
  printOf,
} from '../../../src/app/features/tasks/agent-mailbox/mailbox-model';

/**
 * What the assistant sees: the copy, and on top of it what it has asked for and no app has done
 * yet. The second half is a guess at what the app will do, for a handful of plain fields. Fields
 * that would only follow from others are marked as `unsure` and never compared.
 */

type Entry = Record<string, unknown>;
export class ToolError extends Error {}
export type Seen = MailboxTask & {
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
const newId = (): string =>
  Buffer.from(crypto.getRandomValues(new Uint8Array(15))).toString('base64url');

export class View {
  readonly tasks = new Map<string, Seen>();
  readonly archived = new Map<string, Seen>();
  readonly projects: Map<string, Entry>;
  readonly tags: Map<string, Entry>;
  readonly notes: Map<string, Entry>;
  readonly repeating: Map<string, Entry>;
  readonly today: string;
  /** Tasks that a waiting request deletes. */
  readonly goingAway = new Set<string>();
  private readonly _unsure = new Map<string, Set<string>>();

  constructor(
    private readonly _copy: MailboxCopy,
    archive: MailboxTask[],
  ) {
    const index = (list: Entry[]): Map<string, Entry> =>
      new Map(list.map((e) => [e['id'] as string, e]));
    for (const t of _copy.tasks) this.tasks.set(t.id, t);
    for (const t of archive) this.archived.set(t.id, { ...t, isArchived: true });
    this.projects = index(_copy.projects);
    this.tags = index(_copy.tags);
    this.notes = index(_copy.notes);
    this.repeating = index(_copy.repeating);
    this.today = this.dayOf(Date.now());
    // The app adds only the newest one of each when the day starts.
    const due = new Map<string, MailboxTask>();
    for (const t of _copy.upcoming)
      if ((t['dueDay'] as string) <= this.today && !this.tasks.has(t.id))
        due.set(t['repeatCfgId'] as string, t);
    for (const t of due.values())
      this.tasks.set(t.id, { ...t, isNotAddedYet: true, isWaiting: undefined });
  }

  dayOf(time: number): string {
    return new Date(time - this._copy.startOfNextDayDiffMs).toLocaleDateString('sv', {
      timeZone: this._copy.timeZone,
    });
  }

  isToday(task: Seen): boolean {
    return task['dueWithTime']
      ? this.dayOf(task['dueWithTime'] as number) === this.today
      : task['dueDay'] === this.today;
  }

  /** Checks a call against what the assistant can know, and fills in ids and `was`. */
  prepare(tool: string, args: Entry): MailboxRequest {
    const tasks = (args['tasks'] ?? []) as Entry[];
    const ids = (args['ids'] ?? []) as string[];
    const id = args['id'] as string;
    const some = (from: Map<string, Entry>, wanted: unknown, what: string): Entry => {
      const found = from.get(wanted as string);
      if (!found) throw new ToolError(`${what}_NOT_FOUND: ${String(wanted)}`);
      return found;
    };
    const live = (x: unknown): Seen => some(this.tasks, x, 'TASK') as Seen;
    const check = (t: Entry): void => {
      if (t['projectId'] !== undefined) some(this.projects, t['projectId'], 'PROJECT');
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
          return [t.id, { print: printOf(plain(t), unsure), unsure }];
        }),
      );
    const family = (t: Seen): Seen[] => [
      t,
      ...((t['subTaskIds'] ?? []) as string[]).flatMap((s) => this.tasks.get(s) ?? []),
    ];
    switch (tool) {
      case 'create_tasks':
        return {
          tool,
          args: {
            tasks: tasks.map((t) => {
              check(t);
              if (!(t['title'] as string).trim()) throw new ToolError('A title is empty');
              if (t['parentId'] !== undefined) {
                if (live(t['parentId'])['parentId'])
                  throw new ToolError('A subtask can not have subtasks');
                if ('projectId' in t || 'tagIds' in t)
                  throw new ToolError('A subtask has the project and tags of its parent');
              }
              return { ...t, title: (t['title'] as string).trim(), id: newId() };
            }),
          },
        };
      case 'edit_tasks':
        if (new Set(tasks.map((t) => t['id'])).size < tasks.length)
          throw new ToolError('Each task only once');
        return {
          tool,
          args: {
            tasks: tasks.map(({ id: x, ...wanted }) => {
              const now = live(x);
              check(wanted);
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
          args: { tasks: ids.map((x) => ({ id: x, was: prints(family(live(x))) })) },
        };
      case 'archive_tasks':
        for (const x of ids)
          if (live(x)['parentId'])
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
        for (const x of ids)
          if (some(this.archived, x, 'TASK')['parentId'])
            throw new ToolError('Restore the parent of a subtask instead');
        return { tool, args: { tasks: ids.map((x) => ({ id: x })) } };
      case 'track_time': {
        const task = live(id);
        if ((task['subTaskIds'] as string[] | undefined)?.length)
          throw new ToolError(
            'The time of a task with subtasks is their sum. Use a subtask',
          );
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
          return { tool, args: { ...args, id: newId(), isNew: true } };
        }
        const now = some(from, id, what);
        if (args['isDelete'] && (id === 'INBOX_PROJECT' || id === 'TODAY'))
          throw new ToolError('This one can not be deleted');
        const isDelete = !!args['isDelete'];
        const isWhole = isDelete && what === 'PROJECT';
        return {
          tool,
          args: {
            ...args,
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
          return { tool, args: { ...args, id: newId(), isNew: true } };
        }
        return {
          tool,
          args: {
            ...args,
            was: was(some(this.notes, id, 'NOTE'), {
              content: 1,
              projectId: 1,
              isPinnedToToday: 1,
            }),
          },
        };
      case 'repeating_tasks': {
        if (!id) return { tool, args };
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
  expect({ tool, args }: MailboxRequest): void {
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
          this._change({ id: t['id'] as string } as Seen, {
            ...t,
            projectId: parent?.['projectId'] ?? t['projectId'] ?? 'INBOX_PROJECT',
            created: Date.now(),
          });
          this._doubt(t['id'] as string, ['created', 'projectId', 'timeEstimate']);
          this._planDeadline(t['id'] as string);
        }
        return;
      case 'edit_tasks':
        for (const { id: x, ...entry } of tasks) {
          const wanted = { ...entry };
          delete wanted['was'];
          const task = this.tasks.get(x as string);
          if (!task) continue;
          for (const f of Object.keys(wanted)) this._doubt(task.id, FOLLOWS[f] ?? []);
          const other = 'dueWithTime' in wanted && wanted['dueWithTime'];
          this._change(task, {
            ...(other ? { dueDay: undefined } : {}),
            ...('dueDay' in wanted ? { dueWithTime: undefined } : {}),
            ...wanted,
          });
          if ('deadlineDay' in wanted) this._planDeadline(task.id);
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
          const task = this.tasks.get(x as string);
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
              this.archived.set(t.id, { ...t, isArchived: true, isWaiting: true });
          }
          const parent = this.tasks.get(task['parentId'] as string);
          if (parent)
            this._change(parent, {
              subTaskIds: (parent['subTaskIds'] as string[]).filter((s) => s !== x),
            });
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
        const task = this.tasks.get(id);
        if (!task) return;
        const date = args['date'] as string;
        const days = { ...((task['timeSpentOnDay'] ?? {}) as Record<string, number>) };
        days[date] =
          (args['duration'] as number) + (args['isSet'] ? 0 : (days[date] ?? 0));
        const sum = (all: Record<string, number>): number =>
          Object.values(all).reduce((a, b) => a + b, 0);
        this._change(task, { timeSpentOnDay: days, timeSpent: sum(days) });
        const parent = this.tasks.get(task['parentId'] as string);
        if (parent) {
          const all: Record<string, number> = {};
          for (const s of parent['subTaskIds'] as string[])
            for (const [d, ms] of Object.entries(
              this.tasks.get(s)?.['timeSpentOnDay'] ?? {},
            ))
              all[d] = (all[d] ?? 0) + (ms as number);
          this._change(parent, { timeSpentOnDay: all, timeSpent: sum(all) });
          this._doubt(parent.id, ['timeSpentOnDay', 'timeSpent']);
        }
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
          for (const n of [...this.notes.values()])
            if (n['projectId'] === id) this.notes.delete(n['id'] as string);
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
        if (id)
          this._changeEntry(
            this.repeating,
            { ...(args['settings'] as Entry), id, isDelete: args['isDelete'] },
            Object.keys((args['settings'] as Entry) ?? {}),
          );
        return;
    }
  }

  /** A deadline today also plans the task for today, if it isn't planned yet. */
  private _planDeadline(id: string): void {
    const task = this.tasks.get(id);
    if (task?.['deadlineDay'] !== this.today) return;
    if (!task['dueDay'] && !task['dueWithTime'])
      this._change(task, { dueDay: this.today });
    this._doubt(id, ['dueDay', 'dueWithTime']);
  }

  private _change(task: Seen, changes: Entry): void {
    if (Object.entries(changes).every(([k, v]) => isSame(task[k], v)) && task.isWaiting)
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
const plain = ({ isWaiting, isArchived, isNotAddedYet, ...task }: Seen): Entry => task;
