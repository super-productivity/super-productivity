/* eslint-disable @typescript-eslint/naming-convention -- '#' marks an order inside a cell */
import { MenuTreeKind } from '../../features/menu-tree/store/menu-tree.model';
import { getDbDateStr } from '../../util/get-db-date-str';
import { AppStateSnapshot } from '../../op-log/core/types/backup.types';
import { DEFECT } from './defect';
import { DEVICE_SETTINGS, OPEN, RowType, SCHEMA } from './field-rules';
import { readCounter, Row } from './kernel';

export type Cells = Record<string, unknown>;
export type Entity = Record<string, unknown> & { id: string };
export interface Adapter {
  ids: string[];
  entities: Record<string, Entity | undefined>;
}
export interface List {
  cell: string;
  ids: string[];
  /** Set where the place also says what the entry is in: a section, a folder, a board. */
  in?: string;
}
export interface Flat {
  /** Whether the entry is in the state, also if it is left out here as unchanged. */
  has: (id: string) => boolean;
  cells: Map<string, Cells>;
  /** Absolute values per counter; a parent task has none, its time is a sum. */
  counters: Map<string, Record<string, number>>;
  lists: Map<string, List>;
  /** Start and end of a day's work per project and tag. */
  sessions: Map<string, { s?: number; e?: number }>;
  /** Cells that are worked out right now: that they are missing is not a change. */
  silent: Map<string, readonly string[]>;
}
export type TTMap = Record<string, Record<string, Record<string, number>>>;
export interface TreeNode {
  k: MenuTreeKind;
  id: string;
  name?: string;
  isExpanded?: boolean;
  children?: TreeNode[];
}

export const INBOX = 'INBOX_PROJECT';
export const TODAY = 'TODAY';
export const TREES = [
  ['projectTree', 'project', MenuTreeKind.PROJECT],
  ['tagTree', 'tag', MenuTreeKind.TAG],
] as const;

export const same = (a: unknown, b: unknown): boolean =>
  a === b || JSON.stringify(a) === JSON.stringify(b);
export const typeOf = (id: string): RowType => id.slice(0, id.indexOf(':')) as RowType;
export const nameOf = (id: string): string => id.slice(id.indexOf(':') + 1);
export const dayOf = (ms: number): string => getDbDateStr(new Date(ms));

// ------------------------------------------------------- one entry, by the table

/** Fields that the app keeps in its state although its types do not have them. */
export const UNDECLARED = new Set<string>();

export const ruleOf = (type: RowType, field: string): string[] => {
  const rule = (SCHEMA[type] as Record<string, string>)[field];
  if (rule) return rule.split(' ');
  if (OPEN.has(type) || DEFECT.is === 'syncUnknown') return ['cell'];
  UNDECLARED.add(`${type}.${field}`);
  return ['unknown'];
};

export const encode = (
  type: RowType,
  entity: object,
): { cells: Cells; counters: Record<string, number> } => {
  const cells: Cells = {};
  const counters: Record<string, number> = {};
  for (const [field, value] of Object.entries(entity)) {
    if (value === undefined) continue;
    const [kind, name] = ruleOf(type, field);
    if (kind === 'cell') cells[field] = value;
    else if (kind === 'view') cells[`view/${field}`] = value;
    else if (kind === 'with')
      cells[name] = { ...(cells[name] as object), [field]: value };
    else if (kind === 'keys') {
      // Down to the single setting: the export settings are an object in an object.
      const split = (path: string, v: unknown): void => {
        const isObject = v && typeof v === 'object' && !Array.isArray(v);
        if (isObject && Object.keys(v).length && DEFECT.is !== 'wholeSettings')
          for (const [key, x] of Object.entries(v)) split(`${path}/${key}`, x);
        else if (v !== undefined) cells[path] = v;
      };
      for (const [key, v] of Object.entries((value as object) ?? {}))
        split(`${name}/${key}`, v);
    } else if (kind === 'set') {
      for (const id of (value as string[]) ?? []) cells[`${name}/${id}`] = true;
    } else if (kind === 'items') {
      for (const item of (value as Entity[]) ?? []) cells[`${name}/${item.id}`] = item;
    } else if (kind === 'sum') {
      if (typeof value === 'number') counters[`${name}/all`] = value;
      else
        for (const [day, n] of Object.entries((value as object) ?? {}))
          counters[`${name}/${day}`] = n;
    } else if (kind === 'tally') {
      for (const n of (value as number[]) ?? [])
        counters[`${name}/${n}`] = (counters[`${name}/${n}`] ?? 0) + 1;
    }
  }
  return { cells, counters };
};

/** Cells that `decode` leaves to `project`. */
const isOwnRule = (cell: string): boolean =>
  /^(deleted|archived|backlog|day|at|s|e)$|^(pos|remind|gone|arch|s|e)\//.test(cell);

export const decode = (type: RowType, id: string, row: Row): Entity => {
  const entity: Entity = { id };
  const byName: Record<string, [field: string, kind: string]> = {};
  for (const field in SCHEMA[type]) {
    const [kind, name] = ruleOf(type, field);
    if (/^(keys|set|items|sum|tally)$/.test(kind)) {
      byName[name] = [field, kind];
      if (type !== 'tt') entity[field] = kind === 'keys' || kind === 'sum' ? {} : [];
    }
  }
  const counters = new Set<string>();
  const items: Record<string, [number, string, object][]> = {};
  for (const cell in row) {
    if (
      type === 'task' || type === 'tt'
        ? isOwnRule(cell)
        : /^(deleted$|pos\/|gone\/)/.test(cell)
    )
      continue;
    const value = row[cell][1];
    const slash = cell.indexOf('/');
    if (cell.startsWith('view/')) {
      if (value !== undefined) entity[cell.slice(slash + 1)] = value;
      continue;
    }
    const [field, kind] = (slash > 0 && byName[cell.slice(0, slash)]) || [];
    if (!field) {
      if (value === undefined) continue;
      if (Object.values(SCHEMA[type]).includes(`with ${cell}` as never))
        Object.assign(entity, value);
      else if (OPEN.has(type) || cell in SCHEMA[type]) entity[cell] = value;
      continue;
    }
    const key = cell.slice(slash + 1);
    if (kind === 'sum' || kind === 'tally') {
      counters.add(`${cell.slice(0, slash)}/${key.split('/')[0]}`);
    } else if (value !== undefined) {
      if (kind === 'keys') {
        const path = key.split('/');
        const last = path.pop()!;
        let at = entity[field] as Cells;
        for (const k of path) at = (at[k] ??= {}) as Cells;
        at[last] = value;
      } else if (kind === 'set') (entity[field] as string[]).push(key);
      else {
        const { '#': at, ...item } = value as { '#': number };
        (items[field] ??= []).push([at, key, item]);
      }
    }
  }
  for (const field in items)
    entity[field] = items[field]
      .sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1))
      .map(([, , item]) => item);
  for (const counter of [...counters].sort()) {
    const [name, key] = counter.split('/');
    const [field, kind] = byName[name];
    const n = readCounter(row, counter);
    if (kind === 'tally') {
      for (let i = 0; i < n; i++) (entity[field] as number[]).push(Number(key));
    } else if (type === 'tt') entity[field] = n;
    else if (n) (entity[field] as Record<string, number>)[key] = n;
  }
  for (const field in entity)
    if (Array.isArray(entity[field]) && ruleOf(type, field)[0] === 'set')
      (entity[field] as string[]).sort();
  return entity;
};

// ------------------------------------------------------------- the state as cells

type Slices = Record<string, Adapter> & {
  task: Adapter & {
    dismissedCalendarAutoImportEventIdsByProvider?: Record<string, string[]>;
  };
  note: Adapter & { todayOrder: string[] };
  timeTracking: Record<'project' | 'tag', TTMap>;
  archiveYoung: { task: Adapter; timeTracking?: Record<'project' | 'tag', TTMap> };
  archiveOld: { task: Adapter; timeTracking?: Record<'project' | 'tag', TTMap> };
  planner: { days: Record<string, string[]>; addPlannedTasksDialogLastShown?: string };
  boards: { boardCfgs: (Entity & { panels: Entity[] })[] };
  menuTree: Record<'projectTree' | 'tagTree', TreeNode[]>;
  globalConfig: Record<string, object | undefined>;
  pluginUserData?: Entity[];
  pluginMetadata?: Entity[];
};

/** Where the entries of a type are, for the types that sit in lists by id. */
const ADAPTERS: Partial<Record<RowType, string>> = {
  project: 'project',
  tag: 'tag',
  note: 'note',
  habit: 'simpleCounter',
  repeat: 'taskRepeatCfg',
  section: 'section',
  provider: 'issueProvider',
  metric: 'metric',
};

const NO_IDS: string[] = [];

/**
 * The state as cells, counters and lists. With `against`, only what is not the very same
 * object there: the state is immutable, so an entry that kept its reference kept its
 * content. Two states flattened against each other hold everything a change needs, and
 * that takes a moment even with thousands of tasks.
 */
export const flatten = (snapshot: AppStateSnapshot, against?: AppStateSnapshot): Flat => {
  const s = snapshot as unknown as Slices;
  const other = against as unknown as Slices | undefined;
  const flat: Flat = {
    has: (id) => flat.cells.has(id),
    cells: new Map(),
    counters: new Map(),
    lists: new Map(),
    sessions: new Map(),
    silent: new Map(),
  };
  const each = (
    adapter: Adapter,
    than: Adapter | undefined,
    fn: (entity: Entity) => void,
    also?: ReadonlySet<string>,
  ): void => {
    const isSame = !!than && adapter.entities === than.entities;
    if (isSame && !also?.size) return;
    for (const id of isSame ? also! : adapter.ids) {
      const entity = adapter.entities[id];
      if (entity && (entity !== than?.entities[id] || also?.has(id))) fn(entity);
    }
  };
  const put = (type: RowType, id: string, entity: object): Cells => {
    const { cells, counters } = encode(type, entity);
    flat.cells.set(`${type}:${id}`, cells);
    if (Object.values(SCHEMA[type]).some((r) => /^(sum|tally) /.test(r)))
      flat.counters.set(`${type}:${id}`, counters);
    return cells;
  };
  /** A list of ids of one type, unless it is the very same array in the other state. */
  const list = (
    key: string,
    cell: string,
    ids: string[] | undefined,
    than: string[] | undefined,
    type: RowType,
    inside?: string,
  ): void => {
    if (against && ids === than) return;
    flat.lists.set(key, {
      cell,
      ids: (ids ?? NO_IDS).map((id) => `${type}:${id}`),
      ...(inside === undefined ? {} : { in: inside }),
    });
  };
  const all = (slice: string, type: RowType, key: string): void => {
    each(s[slice], other?.[slice], (e) => put(type, e.id, e));
    list(key, 'pos/list', s[slice].ids, other?.[slice].ids, type);
  };

  if (against) {
    const folders = new Set<string>();
    const boards = new Set<string>();
    let isIndexed = false;
    const index = (): void => {
      isIndexed = true;
      const walk = (nodes: TreeNode[]): void => {
        for (const n of nodes)
          if (n.k === MenuTreeKind.FOLDER) {
            folders.add(n.id);
            walk(n.children ?? []);
          }
      };
      for (const [tree] of TREES) walk(s.menuTree[tree] ?? []);
      for (const board of s.boards.boardCfgs) {
        boards.add(`board:${board.id}`);
        for (const panel of board.panels) boards.add(`panel:${panel.id}`);
      }
    };
    flat.has = (key) => {
      if (flat.cells.has(key)) return true;
      const type = typeOf(key);
      const id = nameOf(key);
      if (type === 'task')
        return !!(
          s.task.entities[id] ??
          s.archiveYoung.task.entities[id] ??
          s.archiveOld.task.entities[id]
        );
      if (ADAPTERS[type]) return !!s[ADAPTERS[type]!].entities[id];
      if (type === 'pluginData') return !!s.pluginUserData?.some((e) => e.id === id);
      if (type === 'plugin') return !!s.pluginMetadata?.some((e) => e.id === id);
      if (type === 'dismissed')
        return !!s.task.dismissedCalendarAutoImportEventIdsByProvider?.[id];
      if (type === 'config') return !!s.globalConfig[id];
      if (type === 'app') return true;
      if (type === 'tt') {
        const [kind, ctx, day] = id.split(':') as ['project' | 'tag', string, string];
        return [
          s.timeTracking,
          s.archiveYoung.timeTracking,
          s.archiveOld.timeTracking,
        ].some((part) => !!part?.[kind]?.[ctx]?.[day]);
      }
      if (!isIndexed) index();
      return type === 'folder' ? folders.has(id) : boards.has(key);
    };
  }

  // Tasks that kept their reference although something about them changed: the backlog they
  // are in, and the first subtask, which shows what was tracked on its parent.
  const also = new Set<string>();
  if (other) {
    const differing = (a: string[], b: string[]): void => {
      if (a === b) return;
      const [x, y] = [new Set(a), new Set(b)];
      for (const id of a) if (!y.has(id)) also.add(id);
      for (const id of b) if (!x.has(id)) also.add(id);
    };
    const pairs = (slice: string, fn: (a?: Entity, b?: Entity) => void): void => {
      const [a, b] = [s[slice].entities, other[slice].entities];
      if (a === b) return;
      for (const id of s[slice].ids) if (a[id] !== b[id]) fn(a[id], b[id]);
      for (const id of other[slice].ids) if (!a[id]) fn(undefined, b[id]);
    };
    pairs('project', (a, b) =>
      differing(
        (a?.['backlogTaskIds'] as string[]) ?? NO_IDS,
        (b?.['backlogTaskIds'] as string[]) ?? NO_IDS,
      ),
    );
    pairs('task', (a, b) => {
      const [x, y] = [a?.['subTaskIds'], b?.['subTaskIds']] as (string[] | undefined)[];
      if (x !== y) for (const id of [x?.[0], y?.[0]]) if (id) also.add(id);
    });
  }

  const inBacklog = new Map<string, string>();
  const readBacklog = (projectId: string): void => {
    const ids = s['project'].entities[projectId]?.['backlogTaskIds'] as string[];
    for (const id of ids ?? []) inBacklog.set(id, projectId);
  };
  const backlogsRead = new Set<string>();

  const task = (
    entity: Entity,
    tasks: Adapter,
    than: Adapter | undefined,
    isArchived = false,
  ): void => {
    const cells = put('task', entity.id, entity);
    const time = flat.counters.get(`task:${entity.id}`)!;
    const silent: string[] = [];
    // Three cells for the plan: the day, the time with the day it is on, and the reminder
    // with the time or day it is for. A time is only read while the task is planned for its
    // day, so "today" from one device and "today at three" from another both hold.
    const at = entity['dueWithTime'] as number | undefined;
    const day = at ? dayOf(at) : ((entity['dueDay'] as string | null) ?? undefined);
    if (DEFECT.is === 'oneDue') {
      if (at || day)
        cells['day'] = {
          ...(at ? { dueWithTime: at } : { dueDay: day }),
          remindAt: entity['remindAt'],
        };
    } else {
      if (day) cells['day'] = day;
      if (at) cells['at'] = [at, day];
      if (entity['remindAt'] && !isArchived)
        cells[`remind/${at ?? day}`] = entity['remindAt'];
    }
    const subTaskIds = (entity['subTaskIds'] as string[]) ?? [];
    // Only a top-level task has the cell, and it names the subtasks that went with it. A
    // write on every subtask would bring back one that was deleted elsewhere. Which of the
    // app's two archives it sits in is not synced: the app moves tasks there by itself.
    if (isArchived && (!entity['parentId'] || DEFECT.is === 'ownFlag')) {
      cells['archived'] = true;
      // One cell per name, so that the names of two devices add up.
      for (const sub of subTaskIds) cells[`arch/task:${sub}`] = true;
    }
    if (subTaskIds.length) {
      // The app keeps the sum of the subtasks here. Synced as a value, an old sum survives.
      if (DEFECT.is !== 'ownEstimate') {
        delete cells['timeEstimate'];
        silent.push('timeEstimate');
      }
      if (DEFECT.is === 'parentTime') flat.counters.delete(`task:${entity.id}`);
      else {
        // What is on the parent beyond the sum of its subtasks, which is normally nothing.
        for (const id of subTaskIds) {
          const child = tasks.entities[id]?.['timeSpentOnDay'] as object | undefined;
          for (const [d, ms] of Object.entries(child ?? {}))
            time[`time/${d}`] = (time[`time/${d}`] ?? 0) - ms;
        }
        for (const name in time) if (time[name] <= 0) delete time[name];
      }
      // Always with the parent: which subtask is the first one matters for its time.
      list(`sub:${entity.id}`, 'pos/parent', subTaskIds, undefined, 'task');
    }
    if (
      entity['parentId'] &&
      tasks.entities[entity['parentId'] as string] &&
      DEFECT.is !== 'ownProject'
    )
      silent.push('projectId');
    else if (entity['projectId'] !== undefined) cells['projectId'] = entity['projectId'];
    if (!subTaskIds.length || DEFECT.is === 'ownEstimate')
      cells['timeEstimate'] = entity['timeEstimate'] ?? 0;
    const projectId = entity['projectId'] as string | undefined;
    if (projectId && !isArchived) {
      if (!backlogsRead.has(projectId)) {
        backlogsRead.add(projectId);
        readBacklog(projectId);
      }
      const home = inBacklog.get(entity.id);
      if (home) cells['backlog'] = DEFECT.is === 'plainBacklog' ? true : home;
    }
    if (silent.length) flat.silent.set(`task:${entity.id}`, silent);
  };
  for (const [slice, than, isArchived] of [
    [s.archiveOld.task, other?.archiveOld.task, true],
    [s.archiveYoung.task, other?.archiveYoung.task, true],
    [s.task, other?.task, false],
  ] as const)
    each(slice, than, (e) => task(e, slice, than, isArchived), also);
  const dismissed = s.task.dismissedCalendarAutoImportEventIdsByProvider ?? {};
  for (const [provider, events] of Object.entries(dismissed))
    if (events !== other?.task.dismissedCalendarAutoImportEventIdsByProvider?.[provider])
      put('dismissed', provider, { events });

  each(s['project'], other?.['project'], (e) => {
    const was = other?.['project'].entities[e.id];
    const ids = (field: string, type: RowType, key: string): void =>
      list(
        `${key}:${e.id}`,
        'pos/project',
        e[field] as string[],
        was?.[field] as string[],
        type,
      );
    ids('taskIds', 'task', 'tasks');
    ids('backlogTaskIds', 'task', 'backlog');
    ids('noteIds', 'note', 'notes');
  });
  all('project', 'project', 'projects');
  each(s['tag'], other?.['tag'], (e) =>
    list(
      `tag:${e.id}`,
      `pos/${e.id}`,
      e['taskIds'] as string[],
      other?.['tag'].entities[e.id]?.['taskIds'] as string[],
      'task',
    ),
  );
  all('tag', 'tag', 'tags');
  each(s.note, other?.note, (e) => put('note', e.id, e));
  list('todayNotes', 'pos/today', s.note.todayOrder, other?.note.todayOrder, 'note');
  all('simpleCounter', 'habit', 'habits');
  all('taskRepeatCfg', 'repeat', 'repeats');
  all('issueProvider', 'provider', 'providers');
  each(s['metric'], other?.['metric'], (e) => put('metric', e.id, e));
  for (const [slice, type] of [
    ['pluginUserData', 'pluginData'],
    ['pluginMetadata', 'plugin'],
  ] as const) {
    if (against && s[slice] === other?.[slice]) continue;
    const than = new Map((other?.[slice] ?? []).map((e) => [e.id, e]));
    for (const e of s[slice] ?? []) if (e !== than.get(e.id)) put(type, e.id, e);
  }

  // A task's place in a project's or Today's sections names the section it is in.
  all('section', 'section', 'sections');
  each(s['section'], other?.['section'], (e) =>
    list(
      `section:${e.id}`,
      `pos/section/${e['contextId']}`,
      e['taskIds'] as string[],
      other?.['section'].entities[e.id]?.['taskIds'] as string[],
      'task',
      e.id,
    ),
  );
  if (!against || s.boards.boardCfgs !== other?.boards.boardCfgs) {
    const than = new Map((other?.boards.boardCfgs ?? []).map((b) => [b.id, b]));
    for (const board of s.boards.boardCfgs) {
      const was = than.get(board.id);
      if (board === was) continue;
      put('board', board.id, board);
      const panels = new Map((was?.panels ?? []).map((p) => [p.id, p]));
      for (const panel of board.panels)
        if (panel !== panels.get(panel.id)) put('panel', panel.id, panel);
      list(
        `panels:${board.id}`,
        'pos/board',
        board.panels.map((p) => p.id),
        undefined,
        'panel',
        board.id,
      );
    }
    list(
      'boards',
      'pos/list',
      s.boards.boardCfgs.map((b) => b.id),
      undefined,
      'board',
    );
  }
  for (const [tree, type] of TREES) {
    if (against && s.menuTree[tree] === other?.menuTree[tree]) continue;
    const walk = (nodes: TreeNode[], folder: string): void => {
      const known = nodes.filter(
        (n) => n.k === MenuTreeKind.FOLDER || flat.has(`${type}:${n.id}`),
      );
      for (const n of known) {
        if (n.k !== MenuTreeKind.FOLDER) continue;
        put('folder', n.id, n)['tree'] = tree;
        walk(n.children ?? [], n.id);
      }
      flat.lists.set(`menu:${tree}:${folder}`, {
        cell: 'pos/menu',
        ids: known.map((n) => `${n.k === MenuTreeKind.FOLDER ? 'folder' : type}:${n.id}`),
        in: folder,
      });
    };
    walk(s.menuTree[tree] ?? [], '');
  }

  for (const [section, settings] of Object.entries(s.globalConfig)) {
    if (!settings || settings === other?.globalConfig[section]) continue;
    const own = Object.entries(settings).filter(
      ([key]) => !DEVICE_SETTINGS[section]?.includes(key),
    );
    put('config', section, Object.fromEntries(own));
  }
  const shown = s.planner.addPlannedTasksDialogLastShown;
  if (shown && (!other || shown !== other.planner.addPlannedTasksDialogLastShown))
    put('app', 'planner', { addPlannedTasksDialogLastShown: shown });
  for (const [day, ids] of Object.entries(s.planner.days))
    list(`plan:${day}`, 'pos/plan', ids, other?.planner.days[day], 'task');

  // The app moves old days to its archives by itself, so where they are is not synced.
  for (const [part, than] of [
    [s.archiveOld.timeTracking, other?.archiveOld.timeTracking],
    [s.archiveYoung.timeTracking, other?.archiveYoung.timeTracking],
    [s.timeTracking, other?.timeTracking],
  ])
    for (const type of ['project', 'tag'] as const) {
      if (against && part?.[type] === than?.[type]) continue;
      for (const [ctx, days] of Object.entries(part?.[type] ?? {})) {
        if (days === than?.[type]?.[ctx]) continue;
        for (const [day, data] of Object.entries(days)) {
          if (!Object.keys(data).length || data === than?.[type]?.[ctx]?.[day]) continue;
          const id = `${type}:${ctx}:${day}`;
          put('tt', id, data);
          flat.sessions.set(`tt:${id}`, { s: data['s'], e: data['e'] });
        }
      }
    }
  return flat;
};

/** The rows of a new install. Every install has the same, so they get the lowest stamp. */
export const defaultRows = (snapshot: AppStateSnapshot): Map<string, Row> => {
  const flat = flatten(snapshot);
  const rows = new Map<string, Row>();
  for (const [id, cells] of flat.cells) {
    const row: Row = {};
    for (const cell in cells) row[cell] = ['0', cells[cell]];
    rows.set(id, row);
  }
  for (const list of flat.lists.values()) {
    list.ids.forEach((id, i) => {
      const row = rows.get(id);
      if (row) row[list.cell] = ['0', list.in === undefined ? [i, ''] : [i, '', list.in]];
    });
  }
  return rows;
};
