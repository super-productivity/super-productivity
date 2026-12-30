import { LOCAL_ONLY_SYNC_KEYS } from '../../../../features/config/local-only-sync-settings.util';
import { Task, TaskState } from '../../../../features/tasks/task.model';
import { sumSubTaskTimeLeft } from '../../../../features/tasks/util/sum-sub-task-time-left';
import { computeOrderedTaskIdsForToday } from '../../../../features/work-context/store/work-context.selectors';
import { getDbDateStr } from '../../../../util/get-db-date-str';
import { AppStateSnapshot } from '../../../backup/state-snapshot.service';

/**
 * A test for the field sync trial. Reads any app state as a flat list of facts and
 * judges what became of two changes made at the same time. Knows nothing about a sync
 * engine, and shares no code with the prototype, so a mistake there cannot hide here.
 *
 * Fact names: `Task t` (its place), `Task t.title`, `Task t#g1` (a member of a set),
 * `Task t@2026-12-26` (a number that several devices add to).
 */
export interface Facts {
  values: Map<string, unknown>;
  lists: Map<string, string[]>;
  /** What the app itself would call inconsistent. */
  odd: string[];
}
type Obj = Record<string, unknown>;
interface Adapter {
  ids: string[];
  entities: Record<string, Obj | undefined>;
}

const dayOf = (ms: unknown): string => getDbDateStr(new Date(Number(ms)));

/** The estimate of a task with subtasks. It is their sum, so it says nothing itself. */
const SUM = 'sum of its subtasks';

const same = (a: unknown, b: unknown): boolean =>
  a === b || JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
/** Key order never matters. */
const sorted = (v: unknown): unknown =>
  Array.isArray(v)
    ? v.map(sorted)
    : v && typeof v === 'object'
      ? Object.fromEntries(
          Object.entries(v)
            .filter(([, x]) => x !== undefined)
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([k, x]) => [k, sorted(x)]),
        )
      : v;

export const factsOf = (snapshot: AppStateSnapshot, today: string): Facts => {
  const s = JSON.parse(JSON.stringify(snapshot)) as Record<string, Adapter> & {
    task: Adapter;
    archiveYoung: { task: Adapter; timeTracking?: Obj };
    archiveOld: { task: Adapter; timeTracking?: Obj };
    note: Adapter & { todayOrder: string[] };
    boards: { boardCfgs: Obj[] };
    menuTree: Record<string, Obj[]>;
    globalConfig: Record<string, Obj>;
    planner: { days: Record<string, string[]> };
    timeTracking: Obj;
    pluginUserData: Obj[];
    pluginMetadata: Obj[];
  };
  const values = new Map<string, unknown>();
  const lists = new Map<string, string[]>();
  const odd: string[] = [];
  /** Nothing, null and empty read the same everywhere in the app. */
  const put = (name: string, v: unknown): void => {
    const isEmpty =
      v === undefined ||
      v === null ||
      v === '' ||
      v === false ||
      (Array.isArray(v) && !v.length) ||
      (typeof v === 'object' && !Object.keys(v as object).length);
    // Every engine stamps "done" a few ms apart on each device.
    if (!isEmpty)
      values.set(name, name.endsWith('.doneOn') ? Math.floor(Number(v) / 60_000) : v);
  };
  const fields = (name: string, e: Obj, but: string[], deep: string[] = []): void => {
    for (const [f, v] of Object.entries(e)) {
      // Nobody sees when something was changed last, and not every engine keeps it.
      if (f === 'id' || f === 'modified' || but.includes(f)) continue;
      if (deep.includes(f)) {
        for (const [k, x] of Object.entries((v as object) ?? {}))
          if (x && typeof x === 'object' && !Array.isArray(x))
            for (const [k2, x2] of Object.entries(x)) put(`${name}.${f}.${k}.${k2}`, x2);
          else put(`${name}.${f}.${k}`, x);
      } else put(`${name}.${f}`, v);
    }
  };
  const set = (name: string, ids: unknown): void => {
    for (const id of (ids as string[]) ?? []) values.set(`${name}#${id}`, true);
  };
  const numbers = (name: string, byDay: unknown): void => {
    for (const [day, n] of Object.entries((byDay as object) ?? {}))
      if (n) values.set(`${name}@${day}`, n);
  };
  const each = (a: Adapter | undefined, fn: (e: Obj, id: string) => void): void => {
    for (const id of a?.ids ?? []) {
      const e = a!.entities[id];
      if (e) fn(e, id);
      else odd.push(`listed but not there: ${id}`);
    }
  };

  // ---- tasks
  const place = new Map<string, string>();
  for (const [where, adapter] of [
    ['archive', s.archiveOld.task],
    ['archive', s.archiveYoung.task],
    ['open', s.task],
  ] as const)
    each(adapter, (t, id) => {
      if (place.has(id)) odd.push(`twice: Task ${id}`);
      place.set(id, where);
      values.set(`Task ${id}`, where);
      const parent = t['parentId']
        ? adapter.entities[t['parentId'] as string]
        : undefined;
      fields(`Task ${id}`, t, [
        'modified',
        'timeSpent',
        'timeSpentOnDay',
        'subTaskIds',
        'subTasks',
        'tagIds',
        'attachments',
        'timeEstimate',
        // With a time, the day says nothing more. The app sometimes keeps both.
        ...(t['dueWithTime'] && t['dueDay'] === dayOf(t['dueWithTime'])
          ? ['dueDay']
          : []),
        // An archived task shows no plan.
        ...(where === 'archive' ? ['dueDay', 'dueWithTime', 'remindAt'] : []),
      ]);
      const subs = (t['subTaskIds'] as string[]) ?? [];
      // A parent's own estimate is worked out from its subtasks.
      put(`Task ${id}.timeEstimate`, subs.length ? SUM : t['timeEstimate'] || undefined);
      numbers(`Task ${id}`, t['timeSpentOnDay']);
      set(`Task ${id}`, t['tagIds']);
      for (const a of (t['attachments'] as Obj[]) ?? [])
        values.set(`Task ${id}.attachment ${a['id']}`, a);
      if (subs.length) lists.set(`subtasks of ${id}`, subs);
      if (t['parentId'] && !parent) odd.push(`parent missing: ${id}`);
      if (parent && parent['projectId'] !== t['projectId'])
        odd.push(`subtask in another project than its parent: ${id}`);
      if (parent && !(parent['subTaskIds'] as string[]).includes(id))
        odd.push(`parent does not list ${id}`);
      const spent = Object.values((t['timeSpentOnDay'] as object) ?? {}).reduce(
        (x: number, y: number) => x + y,
        0,
      );
      if (spent !== (t['timeSpent'] ?? 0)) odd.push(`total time: Task ${id}`);
      if (subs.length) {
        const sum = subs.reduce(
          (n, x) => n + Number(adapter.entities[x]?.['timeSpent'] ?? 0),
          0,
        );
        if (sum !== spent) odd.push(`time of subtasks: Task ${id} ${spent} ${sum}`);
        const left = sumSubTaskTimeLeft(
          subs.flatMap((x) => (adapter.entities[x] as unknown as Task) ?? []),
        );
        if (left !== (t['timeEstimate'] ?? 0))
          odd.push(`estimate of subtasks: Task ${id}`);
      }
      if (where === 'archive' && !t['parentId']) {
        if (!t['isDone']) odd.push(`archived but not done: ${id}`);
        if (t['dueDay'] || t['dueWithTime']) odd.push(`archived but planned: ${id}`);
      }
    });
  const isOpen = (id: string): boolean => place.get(id) === 'open';

  // ---- projects, tags, notes, habits, repeating tasks
  const context = ['taskIds', 'backlogTaskIds', 'noteIds'];
  each(s['project'], (p, id) => {
    values.set(`Project ${id}`, true);
    fields(`Project ${id}`, p, context, ['theme', 'advancedCfg']);
    for (const list of context)
      lists.set(`${list} of ${id}`, (p[list] as string[]) ?? []);
  });
  each(s['tag'], (t, id) => {
    values.set(`Tag ${id}`, true);
    fields(`Tag ${id}`, t, ['modified', 'taskIds'], ['theme', 'advancedCfg']);
    if (id !== 'TODAY') lists.set(`tasks of tag ${id}`, (t['taskIds'] as string[]) ?? []);
  });
  lists.set(
    'today',
    computeOrderedTaskIdsForToday(
      s['tag'].entities['TODAY'] as never,
      s.task.entities as unknown as TaskState['entities'],
      today,
      0,
    ),
  );
  each(s.note, (n, id) => {
    values.set(`Note ${id}`, true);
    fields(`Note ${id}`, n, ['modified']);
  });
  lists.set('notes of today', s.note.todayOrder);
  each(s['simpleCounter'], (h, id) => {
    values.set(`Habit ${id}`, true);
    fields(`Habit ${id}`, h, ['countOnDay', 'isOn'], ['streakWeekDays']);
    numbers(`Habit ${id}`, h['countOnDay']);
  });
  each(s['taskRepeatCfg'], (r, id) => {
    values.set(`Repeat ${id}`, true);
    fields(`Repeat ${id}`, r, ['deletedInstanceDates', 'tagIds']);
    set(`Repeat ${id}`, r['tagIds']);
    set(`Repeat ${id}.skip`, r['deletedInstanceDates']);
  });

  // ---- sections, boards, the menu
  each(s['section'], (c, id) => {
    values.set(`Section ${id}`, true);
    fields(`Section ${id}`, c, ['taskIds']);
    lists.set(
      `tasks of section ${id}`,
      ((c['taskIds'] as string[]) ?? []).filter(isOpen),
    );
  });
  for (const b of s.boards.boardCfgs) {
    values.set(`Board ${b['id']}`, true);
    fields(`Board ${b['id']}`, b, ['panels']);
    // Today's sync can bring a deleted board back without any.
    if (!b['panels']) odd.push(`no columns: Board ${b['id']}`);
    const panels = (b['panels'] ?? []) as Obj[];
    lists.set(
      `panels of ${b['id']}`,
      panels.map((p) => p['id'] as string),
    );
    for (const p of panels) {
      values.set(`Panel ${p['id']}`, b['id']);
      fields(`Panel ${p['id']}`, p, ['taskIds']);
      lists.set(`cards of ${p['id']}`, ((p['taskIds'] as string[]) ?? []).filter(isOpen));
    }
  }
  lists.set(
    'boards',
    s.boards.boardCfgs.map((b) => b['id'] as string),
  );
  for (const [tree, kind] of [
    ['projectTree', 'project'],
    ['tagTree', 'tag'],
  ]) {
    const seen = new Set<string>();
    const walk = (nodes: Obj[], folder: string): void => {
      const ids: string[] = [];
      for (const n of nodes) {
        const id = n['id'] as string;
        const isFolder = Array.isArray(n['children']);
        // A project that is gone is not shown.
        if (!isFolder && !s[kind].entities[id]) continue;
        ids.push(id);
        if (seen.has(id)) odd.push(`twice in the menu: ${id}`);
        seen.add(id);
        values.set(isFolder ? `Folder ${id}` : `Menu ${id}`, folder || 'top');
        if (isFolder) {
          fields(`Folder ${id}`, n, ['children', 'k']);
          walk(n['children'] as Obj[], id);
        }
      }
      lists.set(`menu ${tree} ${folder}`, ids);
    };
    walk(s.menuTree[tree] ?? [], '');
  }

  // ---- everything else
  for (const [section, settings] of Object.entries(s.globalConfig))
    fields(
      `Setting ${section}`,
      settings ?? {},
      // These stay on the device by design, today as well.
      section === 'sync' ? [...LOCAL_ONLY_SYNC_KEYS] : [],
    );
  each(s['metric'], (m, id) => {
    fields(`Evaluation ${id}`, m, ['focusSessions']);
    const n: Record<string, number> = {};
    for (const ms of (m['focusSessions'] as number[]) ?? []) n[ms] = (n[ms] ?? 0) + 1;
    numbers(`Evaluation ${id}.focus`, n);
  });
  each(s['issueProvider'], (p, id) => {
    values.set(`Provider ${id}`, true);
    fields(`Provider ${id}`, p, []);
  });
  for (const p of s.pluginUserData ?? []) values.set(`PluginData ${p['id']}`, p['data']);
  for (const p of s.pluginMetadata ?? [])
    values.set(`Plugin ${p['id']}`, !!p['isEnabled']);
  for (const [provider, events] of Object.entries(
    (s.task as unknown as Obj)['dismissedCalendarAutoImportEventIdsByProvider'] ?? {},
  ))
    set(`Dismissed ${provider}`, events);
  for (const type of ['project', 'tag', 'section', 'issueProvider', 'simpleCounter'])
    lists.set(`all ${type}`, s[type].ids);
  lists.set('all repeats', s['taskRepeatCfg'].ids);
  for (const [day, ids] of Object.entries(s.planner.days))
    if (day > today) lists.set(`plan ${day}`, ids.filter(isOpen));
  for (const part of [
    s.timeTracking,
    s.archiveYoung.timeTracking,
    s.archiveOld.timeTracking,
  ])
    for (const type of ['project', 'tag'])
      for (const [ctx, days] of Object.entries((part?.[type] as object) ?? {}))
        for (const [day, data] of Object.entries(days as object))
          for (const [edge, v] of Object.entries((data as object) ?? {}))
            put(`Work ${type} ${ctx} ${day}.${edge}`, v);

  // Where it belongs, it has to be listed, and once.
  const listed = (name: string, id: string): number =>
    (lists.get(name) ?? []).filter((x) => x === id).length;
  each(s.task, (task, id) => {
    if (task['parentId']) return;
    const n =
      listed(`taskIds of ${task['projectId']}`, id) +
      listed(`backlogTaskIds of ${task['projectId']}`, id);
    if (n !== 1) odd.push(`${n} times in its project: ${id}`);
    for (const tag of (task['tagIds'] as string[]) ?? [])
      if (listed(`tasks of tag ${tag}`, id) !== 1) odd.push(`not in tag ${tag}: ${id}`);
  });
  each(s.note, (n, id) => {
    if (n['projectId'] && listed(`noteIds of ${n['projectId']}`, id) !== 1)
      odd.push(`not in its project: note ${id}`);
  });
  // A place in a list means nothing for something that is not there any more.
  for (const [name, ids] of lists)
    if (/^(taskIds|backlogTaskIds|tasks of|plan)/.test(name)) {
      for (const id of ids)
        if (!isOpen(id)) odd.push(`${name}: ${id} is not an open task`);
    }
  return { values, lists, odd };
};

// ---------------------------------------------------------------------- the judge

const thingOf = (name: string): string => /^(\w+ [^.#@ ]+)/.exec(name)?.[1] ?? name;
/** These have no fact that says they exist, so none of them can be gone as a whole. */
export const ALWAYS_THERE = /^(Setting|Evaluation|Dismissed|Work) /;

export type Finding = [kind: string, what: string];

/** One action: what its device showed right before and right after it. */
export interface Step {
  who: string;
  name: string;
  before: Facts;
  after: Facts;
  /** What it was about. The facts can't show it if it wrote the same value once more. */
  touched?: string[];
  /** Whose numbers were typed in and not counted up. */
  typed?: string[];
  /** What it deleted and brought back, by undoing. */
  undone?: string[];
  /** The app did it, nobody asked: a person's change counts more. */
  isAutomatic?: boolean;
}

/** Not a loss, but worth a look. */
export const SOFT =
  /^(order|later change gone|gone with what it was in|time on another task|work session)$/;

/** Sums, links and places: what an action on something else changes here as well. */
const CONSEQUENCE =
  /^(itself|@.*|\.(issue\w*|repeatCfgId|projectId|parentId|defaultProjectId|timeEstimate|isExpanded|_hideSubTasksMode|lastTaskCreation\w*))$/;

const ARCHIVE_SAYS_NOT = /\.(dueDay|dueWithTime|remindAt|isDone|doneOn)$/;
const PLAN = ['.dueDay', '.dueWithTime', '.remindAt'];
const DEADLINE = ['.deadlineDay', '.deadlineWithTime', '.deadlineRemindAt'];

/** Lists whose members do not follow from a fact about the member. */
export const OWN_LIST = /^(backlogTaskIds of|tasks of section|cards of) /;

/**
 * Whether a list shows this member. A section lists tasks that it does not show: done ones,
 * and in Today those that are not planned for today any more.
 */
const isShown = (f: Facts, list: string, id: string): boolean => {
  if (!list.startsWith('tasks of section ')) return true;
  if (f.values.get(`Task ${id}.isDone`) === true) return false;
  const context = f.values.get(`Section ${list.split(' ').pop()}.contextId`);
  // It left the project that this section is in.
  if (context !== 'TODAY') return f.values.get(`Task ${id}.projectId`) === context;
  return !!f.lists.get('today')?.includes(id);
};

/** What a thing is in, by its own facts. */
const homesIn = (values: ReadonlyMap<string, unknown>, thing: string): string[] =>
  [
    ['.parentId', 'Task'],
    ['.projectId', 'Project'],
    ['.contextId', 'Project'],
    ...(thing.startsWith('Panel ') ? [['', 'Board']] : []),
  ].flatMap(([field, type]) => {
    const id = values.get(`${thing}${field}`);
    return id ? [`${type} ${id}`] : [];
  });

/** Tracked time per day, counted once: a parent shows the sum of its subtasks. */
const allTime = (f: Facts): Map<string, number> => {
  const parents = new Set<unknown>();
  for (const [name, v] of f.values) if (/^Task .*\.parentId$/.test(name)) parents.add(v);
  const sum = new Map<string, number>();
  for (const [name, v] of f.values) {
    const [, id, day] = /^Task ([^.#@ ]+)@(.*)$/.exec(name) ?? [];
    if (id && !parents.has(id)) sum.set(day, (sum.get(day) ?? 0) + Number(v));
  }
  return sum;
};

/**
 * `base`: what every device had. `steps`: the actions in the order of time. `one`: all of
 * them on a single device. Every fact that somebody changed has to be there, numbers add
 * up, and of different values the latest one counts. What was deleted stays deleted unless
 * another device changed it later. What the single device ends up with is fine as well.
 * What had been moved out of a deleted task or project stays, what is added to it later
 * stays too, and if it comes back, so does everything that went with it.
 * `other`: the single device again, with the two actions the other way round. That counts
 * for facts that only one of them changed.
 */
export const judge = (
  final: Facts,
  base: Facts,
  steps: Step[],
  one: Facts,
  other?: Facts,
  /** Which step the single device could not do. What it wrote is no excuse then. */
  skipped = -1,
): Finding[] => {
  const out: Finding[] = [];
  const short = (v: unknown): string =>
    (typeof v === 'string' ? v : JSON.stringify(v))?.slice(0, 40) ?? 'nothing';
  const isThing = (f: Facts, thing: string): boolean =>
    ALWAYS_THERE.test(thing) || f.values.has(thing);
  const wanted = new Map(base.values);
  const members = new Map(
    [...base.lists]
      .filter(([n]) => OWN_LIST.test(n))
      .map(([n, ids]) => [n, new Set(ids)]),
  );
  const time = allTime(base);
  const by = new Map<string, string>();
  const writers = new Map<string, Set<string>>();
  /** Every value a fact was given, and in which step. */
  const history = new Map<string, { step: number; to: unknown }[]>();
  const state = new Map<string, 'removed' | 'revived'>();
  /** What was changed on something that another device had deleted. */
  const later = new Map<string, { what: string[]; isContent: boolean }>();
  /** What was deleted only because it was in something that was deleted. */
  const wentWith = new Map<string, Set<string>>();
  const deletedItself = new Set<string>();
  const changedByPerson = new Set<string>();
  const removedByApp = new Set<string>();
  const movedOut = new Set<string>();
  const addedLater = new Set<string>();
  /** Links that went only because what they lead to was deleted. */
  const cutLinks = new Map<string, { to: string; was: unknown; step: number }>();
  const numbers = new Map<string, { who: string; n: number; typed?: number }[]>();
  for (const [step, { who, name: action, before, after, ...more }] of steps.entries()) {
    // Undoing a deletion says that it is wanted, as a change does.
    const touched = new Set(
      [...(more.touched ?? []), ...(more.undone ?? [])].filter((x) => isThing(after, x)),
    );
    const removed: string[] = [];
    const isGoneNow = (thing: string): boolean =>
      isThing(before, thing) && !isThing(after, thing) && !isOut(thing);
    /** Another device had moved it somewhere else, which this one did not know. */
    const isOut = (thing: string): boolean =>
      isThing(before, thing) &&
      !isThing(after, thing) &&
      homesIn(before.values, thing).some(isGoneNow) &&
      !homesIn(wanted, thing).some(isGoneNow);
    const outNow = new Set([...before.values.keys()].map(thingOf).filter(isOut));
    const goneNow = new Set([...before.values.keys()].map(thingOf).filter(isGoneNow));
    for (const thing of outNow) movedOut.add(thing);
    for (const name of new Set([...before.values.keys(), ...after.values.keys()])) {
      const [from, to] = [before.values.get(name), after.values.get(name)];
      if (same(from, to)) continue;
      const thing = thingOf(name);
      if (outNow.has(thing)) continue;
      by.set(name, `${who} ${action}`);
      const target =
        to === undefined &&
        (name.includes('#')
          ? `Tag ${name.split('#')[1]}`
          : /\.(projectId|defaultProjectId)$/.test(name)
            ? `Project ${from}`
            : name.endsWith('.repeatCfgId')
              ? `Repeat ${from}`
              : false);
      if (target && isThing(after, thing) && goneNow.has(target))
        cutLinks.set(name, { to: target, was: from, step });
      if (/@/.test(name) && isThing(after, thing))
        numbers.set(name, [
          ...(numbers.get(name) ?? []),
          {
            who,
            n: Number(to ?? 0) - Number(from ?? 0),
            ...(more.typed?.includes(thing) ? { typed: Number(to ?? 0) } : {}),
          },
        ]);
      if (
        name === thing &&
        from === undefined &&
        /^(Task|Note) /.test(thing) &&
        homesIn(after.values, thing).some((x) => state.get(x) === 'removed')
      )
        addedLater.add(thing);
      writers.set(name, (writers.get(name) ?? new Set()).add(who));
      history.set(name, [...(history.get(name) ?? []), { step, to }]);
      if (isThing(after, thing) || !/^\w+ [^.#@ ]+[.#@]/.test(name)) {
        touched.add(thing);
        const isPersons = history.get(name)!.some((x) => !steps[x.step].isAutomatic);
        if (!more.isAutomatic || !isPersons)
          wanted.set(
            name,
            /@/.test(name)
              ? Number(wanted.get(name) ?? 0) + Number(to ?? 0) - Number(from ?? 0)
              : to,
          );
      }
      if (name === thing && to === undefined) removed.push(thing);
    }
    const [t0, t1] = [allTime(before), allTime(after)];
    for (const day of new Set([...t0.keys(), ...t1.keys()]))
      time.set(day, (time.get(day) ?? 0) + (t1.get(day) ?? 0) - (t0.get(day) ?? 0));
    for (const name of new Set([...before.lists.keys(), ...after.lists.keys()])) {
      if (!OWN_LIST.test(name)) continue;
      const [l0, l1] = [before.lists.get(name) ?? [], after.lists.get(name) ?? []];
      const isSection = name.startsWith('tasks of section');
      for (const id of new Set([...l0, ...l1])) {
        if (l0.includes(id) === l1.includes(id)) continue;
        // Only in one section at a time, so the latest place is the only one.
        if (isSection)
          for (const [n, ids] of members)
            if (n.startsWith('tasks of section')) ids.delete(id);
        const mine = members.get(name) ?? new Set();
        if (l1.includes(id)) mine.add(id);
        else mine.delete(id);
        members.set(name, mine);
        by.set(`${name} ${id}`, `${who} ${action}`);
        if (isThing(after, `Task ${id}`)) touched.add(`Task ${id}`);
      }
    }
    for (const thing of removed) {
      const gone = homesIn(before.values, thing).filter((x) => goneNow.has(x));
      if (gone.length) wentWith.set(thing, new Set(gone));
      else deletedItself.add(thing);
      state.set(thing, 'removed');
      if (more.isAutomatic) removedByApp.add(thing);
      later.delete(thing);
      touched.delete(thing);
    }
    for (const thing of more.isAutomatic ? [] : touched) {
      changedByPerson.add(thing);
      if (state.has(thing)) {
        const names = [...new Set([...before.values.keys(), ...after.values.keys()])]
          .filter((name) => thingOf(name) === thing)
          .filter((name) => !same(before.values.get(name), after.values.get(name)))
          .map((name) => name.slice(thing.length) || 'itself');
        const entry = later.get(thing) ?? { what: [], isContent: false };
        entry.what.push(`${who} ${action}: ${names.join(' ') || 'nothing of its own'}`);
        entry.isContent ||= names.some(
          (name) =>
            !CONSEQUENCE.test(name) &&
            !(name.startsWith('#') && !after.values.has(`${thing}${name}`)),
        );
        later.set(thing, entry);
      }
      if (state.get(thing) !== 'removed') continue;
      // Only this device still knows what it looks like.
      state.set(thing, 'revived');
      for (const [name, v] of after.values)
        if (thingOf(name) === thing) wanted.set(name, v);
    }
  }

  const isThere = (id: unknown, f = final): boolean =>
    [
      'Task',
      'Note',
      'Project',
      'Tag',
      'Section',
      'Panel',
      'Folder',
      'Board',
      'Repeat',
    ].some((type) => isThing(f, `${type} ${id}`));
  const isRevived = (id: unknown): boolean =>
    !!id && [...state].some(([x, how]) => how === 'revived' && x.endsWith(` ${id}`));
  const views = [final, ...steps.flatMap((s) => [s.before, s.after])];
  /** What it is or was in, on any device. */
  const homes = (thing: string): unknown[] => [
    thing.split(' ')[1],
    ...views.flatMap((f) => [
      f.values.get(thing),
      ...['parentId', 'projectId', 'contextId'].map((x) => f.values.get(`${thing}.${x}`)),
    ]),
  ];
  const isBackWithHome = (thing: string, depth = 0): boolean =>
    homes(thing).some(
      (id) =>
        isRevived(id) || (!!id && depth < 2 && isBackWithHome(`Task ${id}`, depth + 1)),
    );
  const things = new Set([...wanted.keys(), ...final.values.keys()].map(thingOf));
  const unjudged = new Set<string>();
  for (const thing of things) {
    const how = state.get(thing);
    if (isThing(final, thing)) {
      if (how !== 'removed') continue;
      // The app tidied it away, and somebody had changed it: it stays, and is judged.
      if (removedByApp.has(thing) && changedByPerson.has(thing)) continue;
      unjudged.add(thing);
      if (!isThing(one, thing) && !isBackWithHome(thing))
        out.push(['deleted, but back', `${thing} (${by.get(thing)})`]);
      continue;
    }
    unjudged.add(thing);
    if (how !== 'removed' && movedOut.has(thing) && isThing(one, thing)) {
      out.push(['moved out, but gone', thing]);
      continue;
    }
    if (addedLater.has(thing) && !deletedItself.has(thing)) {
      out.push(['added later, but gone', thing]);
      continue;
    }
    const backAgain = [...(wentWith.get(thing) ?? [])].find(
      (home) =>
        state.get(home) === 'revived' && isThing(final, home) && !isThing(one, home),
    );
    if (how === 'removed' && backAgain && !deletedItself.has(thing))
      out.push(['back without what was in it', `${backAgain} without ${thing}`]);
    if (how === 'removed' || (!isThing(base, thing) && !by.has(thing))) continue;
    // Its folder is gone: the menu shows it after all others.
    if (
      thing.startsWith('Menu ') &&
      (!isThere(wanted.get(thing)) || !isThere(homes(thing)[0]))
    )
      continue;
    const isInGone = homes(thing).some((id) =>
      [...state].some(([x, s]) => s === 'removed' && x.endsWith(` ${id}`)),
    );
    if (how === 'revived') {
      const { what, isContent } = later.get(thing)!;
      // A column goes with its board and a section with its project, also if renamed since.
      const isPart = /^(Panel|Section) /.test(thing);
      out.push([
        isContent && !isPart ? 'later change lost' : 'later change gone',
        `${thing} (${what.join(', ')})`,
      ]);
    } else out.push([isInGone ? 'gone with what it was in' : 'gone', thing]);
  }
  const timeNow = allTime(final);
  for (const name of new Set([...wanted.keys(), ...final.values.keys()])) {
    const thing = thingOf(name);
    if (unjudged.has(thing)) continue;
    const [v, w0, v1] = [final.values, wanted, one.values].map((x) => x.get(name));
    // Two devices took away the same time: there can't be less than none.
    const w = /^Task .*@/.test(name) && Number(w0) < 0 ? undefined : w0;
    const isNumber = /@/.test(name);
    // The archive shows no plan, and only what is done. Of a parent, the time is a sum.
    if (final.values.get(thing) === 'archive' && ARCHIVE_SAYS_NOT.test(name)) continue;
    if (isNumber && thing.startsWith('Task '))
      if (final.lists.get(`subtasks of ${thing.slice(5)}`)?.length) continue;
    // The work time of a project or tag that is gone.
    const [, , context] = /^Work (project|tag) (\S+)/.exec(name) ?? [];
    if (context && !isThere(context)) continue;
    // A plan or a deadline is one thing: the latest day or time counts, with its reminder.
    const unit = /\.due|\.remindAt$/.test(name)
      ? PLAN
      : /\.deadline/.test(name)
        ? DEADLINE
        : [];
    const planned = Math.max(
      -1,
      ...unit.slice(0, 2).map((f) => history.get(`${thing}${f}`)?.at(-1)?.step ?? -1),
    );
    if (planned >= 0) {
      const facts = name.endsWith('emindAt') ? unit : unit.slice(0, 2);
      const said = steps[planned].after.values;
      if (facts.every((f) => same(final.values.get(thing + f), said.get(thing + f))))
        continue;
    }
    const log = numbers.get(name) ?? [];
    const lastTyped = log.map((x) => x.typed !== undefined).lastIndexOf(true);
    if (isNumber && lastTyped >= 0 && !same(v, v1)) {
      // The last number typed in counts, plus what was counted since. What another device
      // had counted before may come on top, because the person could not see it.
      const { who, typed } = log[lastTyped];
      const since = log.slice(lastTyped + 1).reduce((n, x) => n + x.n, typed ?? 0);
      const unseen = log
        .slice(0, lastTyped)
        .filter((x) => x.typed === undefined && x.who !== who);
      const isFine = unseen
        .reduce((all, x) => all.flatMap((n) => [n, n + x.n]), [since])
        .includes(Number(v ?? 0));
      if (!isFine)
        out.push(['typed in', `${name}: ${short(v)}, not ${since} or ${short(v1)}`]);
      continue;
    }
    const isOne = same(v, v1) && !history.get(name)?.some((x) => x.step === skipped);
    if (same(v, w) || isOne || (isNumber && Number(v ?? 0) === Number(w ?? 0))) continue;
    if (other && (writers.get(name)?.size ?? 0) < 2 && same(v, other.values.get(name)))
      continue;
    if (v === SUM || w === SUM) continue;
    // It came back, and with it what had been written into it before it was deleted.
    if (state.get(thing) === 'revived') {
      const written = (history.get(name) ?? []).filter(({ to }) => to !== undefined);
      if (written.length && same(v, written.at(-1)!.to)) continue;
    }
    // Two folders were put into each other: the newer move counts, this one is at the top.
    if (name === thing && thing.startsWith('Folder ') && v === 'top' && by.has(name)) {
      const above = new Set<unknown>();
      for (
        let at = w;
        at && at !== 'top' && !above.has(at);
        at = final.values.get(`Folder ${at}`)
      )
        above.add(at);
      if (above.has(thing.split(' ')[1])) continue;
      // The folder it was put into is gone. The other device did not know what was in it.
      if (!isThere(w)) continue;
    }
    // The reminder of the old time was dismissed, this one belongs to the new time.
    const when = `${thing}.dueWithTime`;
    if (
      name.endsWith('.remindAt') &&
      !w &&
      final.values.has(when) &&
      !same(final.values.get(when), base.values.get(when))
    )
      continue;
    const stepOf = (fact: string): number => history.get(fact)?.at(-1)?.step ?? -1;
    const parentFact = `${thing}.parentId`;
    // A subtask is where its task is.
    if (thing.startsWith('Task ') && name.endsWith('.projectId')) {
      // Unless it was moved there on its own, after another device had put it under a task.
      const [under, moved] = [stepOf(parentFact), stepOf(name)];
      const isMovedLater =
        under >= 0 && under < moved && !steps[moved].after.values.has(parentFact);
      if (final.values.has(parentFact) && !isMovedLater) continue;
    }
    // Later on it was moved to another project, where it can't be anybody's subtask.
    if (name === parentFact && !v && stepOf(`${thing}.projectId`) > stepOf(name))
      continue;
    // Becoming a subtask also drops the plan. What somebody else had planned holds.
    if (/\.(dueDay|dueWithTime|remindAt)$/.test(name) && by.has(name)) {
      const values = history.get(name)!;
      const isSub = history.get(parentFact)?.at(-1)?.to !== undefined;
      if (isSub && stepOf(parentFact) === stepOf(name) && same(v, values.at(-2)?.to))
        continue;
    }
    if (/\.(projectId|parentId|repeatCfgId|defaultProjectId)$/.test(name)) {
      // It pointed to something that is gone, or that went to the archive without it.
      if (w !== undefined && !isThere(w)) continue;
      const parent = final.values.get(`Task ${w}`);
      if (name.endsWith('.parentId') && !v && parent !== final.values.get(thing))
        continue;
      // A subtask can't have subtasks. Nothing is lost if this one stands on its own.
      const above = final.values.get(`Task ${w}.parentId`);
      if (name.endsWith('.parentId') && above && (!v || v === above)) continue;
    }
    // The tag is gone. A skipped day or a dismissed event is no such thing.
    if (/^\w+ [^.#]+#/.test(name) && !name.startsWith('Dismissed '))
      if (v === undefined && !isThere(name.split('#')[1])) continue;
    // Taken out of its parent on one device while another archived that parent.
    if (name === thing && v === 'open' && w === 'archive' && by.has(`${thing}.parentId`))
      continue;
    // The link to something that was deleted and came back is back as well.
    if (/#|\.(issue\w*|repeatCfgId|projectId|defaultProjectId)$/.test(name)) {
      const provider = base.values.get(`${thing}.issueProviderId`);
      const target = /\.issue/.test(name)
        ? provider
        : (name.split('#')[1] ?? base.values.get(name));
      if (isRevived(target) && same(v, base.values.get(name))) continue;
    }
    // The provider of the issue is gone.
    if (
      /^Task .*\.issue/.test(name) &&
      !v &&
      !final.values.has(`${thing}.issueProviderId`)
    )
      continue;
    // The start, end and breaks of a day are noted while tracking, and can be typed in.
    const typedWork = steps.filter((x) => x.typed?.includes(name)).at(-1);
    if (typedWork && same(v, typedWork.after.values.get(name))) continue;
    const day = name.split('@')[1];
    const isElsewhere =
      name.startsWith('Task ') &&
      isNumber &&
      // More than anybody spent is as wrong as less.
      [time.get(day) ?? 0, allTime(one).get(day) ?? 0].includes(timeNow.get(day) ?? 0);
    out.push([
      isElsewhere
        ? 'time on another task'
        : name.startsWith('Work ') && !typedWork
          ? 'work session'
          : by.has(name)
            ? 'wrong'
            : 'changed by nobody',
      `${name}: ${short(v)}, not ${short(w)}${same(w, v1) ? '' : ` or ${short(v1)}`} (${by.get(name) ?? 'nobody'})`,
    ]);
  }
  // It came back, so everything that pointed to it has to do so again.
  for (const [name, { to, was, step }] of cutLinks) {
    const thing = thingOf(name);
    if (state.get(to) !== 'revived' || !isThing(final, to) || isThing(one, to)) continue;
    if (!isThing(final, thing) || state.has(thing)) continue;
    if (history.get(name)?.some((x) => x.step !== step)) continue;
    if (!same(final.values.get(name), was))
      out.push(['link gone', `${name}: ${to} is back, the link is not`]);
  }
  for (const name of new Set([...members.keys(), ...final.lists.keys()])) {
    if (!OWN_LIST.test(name) || !isThere(name.split(' ').pop())) continue;
    const [mine, l1] = [final.lists.get(name) ?? [], one.lists.get(name) ?? []];
    const owner = name.split(' ').pop();
    const isBack =
      isRevived(owner) ||
      ['Section', 'Panel'].some((x) => isBackWithHome(`${x} ${owner}`));
    const off = [...new Set([...mine, ...(members.get(name) ?? [])])].filter((id) => {
      const isIn = mine.includes(id);
      if (!isShown(final, name, id)) return false;
      if (isIn === !!members.get(name)?.has(id)) return false;
      const isSkipped =
        skipped >= 0 && by.get(`${name} ${id}`)?.startsWith(`${steps[skipped].who} `);
      if (isIn === l1.includes(id) && !isSkipped) return false;
      // Undone: it may be back in all its places, also those that the app forgets.
      if (
        isIn &&
        base.lists.get(name)?.includes(id) &&
        steps.some((x) => x.undone?.includes(`Task ${id}`))
      )
        return false;
      // It came back with what was in it.
      if (isBack && isIn === !!base.lists.get(name)?.includes(id)) return false;
      if (other && isIn === !!other.lists.get(name)?.includes(id)) return false;
      const task = `Task ${id}`;
      // Archived on one device, used again on the other: it is back with its places.
      if (base.values.get(task) === 'open' && wanted.get(task) === 'archive')
        return false;
      return final.values.get(task) === 'open' && !unjudged.has(task) && !isRevived(id);
    });
    if (off.length)
      out.push([
        // A column shows what its filter finds, the list only says in which order.
        name.startsWith('cards of') ? 'order' : 'list',
        `${name}: ${off.map((id) => `${mine.includes(id) ? '+' : '-'}${id} (${by.get(`${name} ${id}`) ?? 'nobody'})`).join(' ')}`,
      ]);
  }
  if (steps.length === 2) {
    const [a, b] = steps.map((s) => s.after);
    for (const [name, l] of final.lists) {
      const [l0, la, lb, l1] = [base, a, b, one].map((f) => f.lists.get(name) ?? []);
      const isBefore = (x: string[], i: string, j: string): boolean | undefined =>
        x.includes(i) && x.includes(j) ? x.indexOf(i) < x.indexOf(j) : undefined;
      const isOff = l.some((x, i) =>
        l.slice(i + 1).some((y) => {
          const [o0, oa, ob, o1] = [l0, la, lb, l1].map((list) => isBefore(list, x, y));
          const order = oa !== undefined && oa !== o0 ? oa : (ob ?? oa ?? o0);
          return order === false && o1 !== true;
        }),
      );
      if (isOff)
        out.push(['order', `${name}: ${l.join()} | ${la.join()} | ${lb.join()}`]);
    }
  }
  const known = [base, one, ...views.slice(1)];
  for (const o of final.odd)
    if (!known.some((f) => f.odd.includes(o))) out.push(['invalid', o]);
  return out;
};

/** What two devices that have seen everything show differently; `order:` is only the order. */
export const differences = (
  x: Facts,
  y: Facts,
  typed: readonly string[] = [],
): string[] => {
  const out: string[] = [];
  for (const name of new Set([...x.values.keys(), ...y.values.keys()]))
    if (!same(x.values.get(name), y.values.get(name)))
      out.push(
        name.startsWith('Work ') && !typed.includes(name) ? `order: ${name}` : name,
      );
  for (const name of new Set([...x.lists.keys(), ...y.lists.keys()])) {
    const [a, b] = [x, y].map((f) =>
      (f.lists.get(name) ?? []).filter((id) => isShown(f, name, id)),
    );
    if (same(a, b)) continue;
    out.push(same([...a].sort(), [...b].sort()) ? `order: ${name}` : name);
  }
  return out;
};
