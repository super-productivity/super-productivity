/* eslint-disable @typescript-eslint/naming-convention -- '#' marks an order inside a cell */
import { DEFAULT_METRIC_FOR_DAY } from '../../../../features/metric/metric.const';
import { MenuTreeKind } from '../../../../features/menu-tree/store/menu-tree.model';
import { Task } from '../../../../features/tasks/task.model';
import { sumSubTaskTimeLeft } from '../../../../features/tasks/util/sum-sub-task-time-left';
import { getDbDateStr } from '../../../../util/get-db-date-str';
import { AppStateSnapshot } from '../../../backup/state-snapshot.service';
import {
  Clock,
  comparePos,
  CounterBase,
  hasContentAfter,
  isDeleted,
  LocalStore,
  Pos,
  read,
  readCounter,
  repositions,
  Row,
  sharesOf,
  Stamp,
  sync,
  Transport,
} from './cells-kernel';
import { DEVICE_SETTINGS, OPEN, RowType, SCHEMA } from './cells-schema';
import { Folder, OneFile, RecordServer } from './cells-transports';
import { DEFECT, NAMED_WRITES } from './cells-defect';

/**
 * Scratch prototype: runs the app's real reducers on top of the cell kernel.
 * `flatten` reads the app state as cells, counters and lists; `capture` writes
 * the difference to the state the store last produced; `project` builds the app
 * state from the rows, deriving every list and applying the read rules. How a
 * field is stored is in `cells-schema.ts`; here is only what a table cannot say.
 */
type Cells = Record<string, unknown>;
type Entity = Record<string, unknown> & { id: string };
interface Adapter {
  ids: string[];
  entities: Record<string, Entity | undefined>;
}
interface List {
  cell: string;
  ids: string[];
  /** Set where the place also says what the entry is in: a section, a folder, a board. */
  in?: string;
}
export interface Flat {
  cells: Map<string, Cells>;
  /** Absolute values per counter; a parent task has none, its time is a sum. */
  counters: Map<string, Record<string, number>>;
  lists: Map<string, List>;
  /** Start and end of a day's work per project and tag. */
  sessions: Map<string, { s?: number; e?: number }>;
  /** Cells that are worked out right now: that they are missing is not a change. */
  silent: Map<string, readonly string[]>;
}
type TTMap = Record<string, Record<string, Record<string, number>>>;
interface TreeNode {
  k: MenuTreeKind;
  id: string;
  name?: string;
  isExpanded?: boolean;
  children?: TreeNode[];
}

const INBOX = 'INBOX_PROJECT';
const TODAY = 'TODAY';
const TREES = [
  ['projectTree', 'project', MenuTreeKind.PROJECT],
  ['tagTree', 'tag', MenuTreeKind.TAG],
] as const;

const same = (a: unknown, b: unknown): boolean =>
  a === b || JSON.stringify(a) === JSON.stringify(b);
const typeOf = (id: string): RowType => id.slice(0, id.indexOf(':')) as RowType;
const nameOf = (id: string): string => id.slice(id.indexOf(':') + 1);
const dayOf = (ms: number): string => getDbDateStr(new Date(ms));

// ------------------------------------------------------- one entry, by the table

/** Fields that the app keeps in its state although its types do not have them. */
export const UNDECLARED = new Set<string>();

const ruleOf = (type: RowType, field: string): string[] => {
  const rule = (SCHEMA[type] as Record<string, string>)[field];
  if (rule) return rule.split(' ');
  if (OPEN.has(type) || DEFECT.is === 'syncUnknown') return ['cell'];
  UNDECLARED.add(`${type}.${field}`);
  return ['unknown'];
};

const encode = (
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

const decode = (type: RowType, id: string, row: Row): Entity => {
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

export const flatten = (snapshot: AppStateSnapshot): Flat => {
  const s = snapshot as unknown as Record<string, Adapter> & {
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
  const flat: Flat = {
    cells: new Map(),
    counters: new Map(),
    lists: new Map(),
    sessions: new Map(),
    silent: new Map(),
  };
  const each = (adapter: Adapter, fn: (entity: Entity) => void): void => {
    for (const id of adapter.ids) {
      const entity = adapter.entities[id];
      if (entity) fn(entity);
    }
  };
  const put = (type: RowType, id: string, entity: object): Cells => {
    const { cells, counters } = encode(type, entity);
    flat.cells.set(`${type}:${id}`, cells);
    if (Object.values(SCHEMA[type]).some((r) => /^(sum|tally) /.test(r)))
      flat.counters.set(`${type}:${id}`, counters);
    return cells;
  };
  const list = (key: string, cell: string, ids: string[], inside?: string): void => {
    flat.lists.set(key, { cell, ids, ...(inside === undefined ? {} : { in: inside }) });
  };
  const all = (adapter: Adapter, type: RowType, key: string): void => {
    each(adapter, (e) => put(type, e.id, e));
    list(
      key,
      'pos/list',
      adapter.ids.map((id) => `${type}:${id}`),
    );
  };

  const task = (entity: Entity, tasks: Adapter, isArchived = false): void => {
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
      list(
        `sub:${entity.id}`,
        'pos/parent',
        subTaskIds.map((x) => `task:${x}`),
      );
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
    if (silent.length) flat.silent.set(`task:${entity.id}`, silent);
  };
  each(s.archiveOld.task, (e) => task(e, s.archiveOld.task, true));
  each(s.archiveYoung.task, (e) => task(e, s.archiveYoung.task, true));
  each(s['task'], (e) => task(e, s['task']));
  for (const [provider, events] of Object.entries(
    s.task.dismissedCalendarAutoImportEventIdsByProvider ?? {},
  ))
    put('dismissed', provider, { events });

  each(s['project'], (e) => {
    const ids = (field: string, type: string): string[] =>
      ((e[field] as string[]) ?? []).map((x) => `${type}:${x}`);
    list(`tasks:${e.id}`, 'pos/project', ids('taskIds', 'task'));
    const backlog = ids('backlogTaskIds', 'task');
    list(`backlog:${e.id}`, 'pos/project', backlog);
    for (const id of backlog) {
      const cells = flat.cells.get(id);
      if (cells) cells['backlog'] = DEFECT.is === 'plainBacklog' ? true : e.id;
    }
    list(`notes:${e.id}`, 'pos/project', ids('noteIds', 'note'));
  });
  all(s['project'], 'project', 'projects');
  each(s['tag'], (e) =>
    list(
      `tag:${e.id}`,
      `pos/${e.id}`,
      ((e['taskIds'] as string[]) ?? []).map((x) => `task:${x}`),
    ),
  );
  all(s['tag'], 'tag', 'tags');
  each(s.note, (e) => put('note', e.id, e));
  list(
    'todayNotes',
    'pos/today',
    s.note.todayOrder.map((x) => `note:${x}`),
  );
  all(s['simpleCounter'], 'habit', 'habits');
  all(s['taskRepeatCfg'], 'repeat', 'repeats');
  all(s['issueProvider'], 'provider', 'providers');
  each(s['metric'], (e) => put('metric', e.id, e));
  for (const e of s.pluginUserData ?? []) put('pluginData', e.id, e);
  for (const e of s.pluginMetadata ?? []) put('plugin', e.id, e);

  // A task's place in a project's or Today's sections names the section it is in.
  all(s['section'], 'section', 'sections');
  each(s['section'], (e) =>
    list(
      `section:${e.id}`,
      `pos/section/${e['contextId']}`,
      ((e['taskIds'] as string[]) ?? []).map((x) => `task:${x}`),
      e.id,
    ),
  );
  for (const board of s.boards.boardCfgs) {
    put('board', board.id, board);
    for (const panel of board.panels) put('panel', panel.id, panel);
    list(
      `panels:${board.id}`,
      'pos/board',
      board.panels.map((p) => `panel:${p.id}`),
      board.id,
    );
  }
  list(
    'boards',
    'pos/list',
    s.boards.boardCfgs.map((b) => `board:${b.id}`),
  );
  for (const [tree, type] of TREES) {
    const walk = (nodes: TreeNode[], folder: string): void => {
      const known = nodes.filter(
        (n) => n.k === MenuTreeKind.FOLDER || flat.cells.has(`${type}:${n.id}`),
      );
      for (const n of known) {
        if (n.k !== MenuTreeKind.FOLDER) continue;
        put('folder', n.id, n)['tree'] = tree;
        walk(n.children ?? [], n.id);
      }
      list(
        `menu:${tree}:${folder}`,
        'pos/menu',
        known.map((n) => `${n.k === MenuTreeKind.FOLDER ? 'folder' : type}:${n.id}`),
        folder,
      );
    };
    walk(s.menuTree[tree] ?? [], '');
  }

  for (const [section, settings] of Object.entries(s.globalConfig)) {
    if (!settings) continue;
    const own = Object.entries(settings).filter(
      ([key]) => !DEVICE_SETTINGS[section]?.includes(key),
    );
    put('config', section, Object.fromEntries(own));
  }
  if (s.planner.addPlannedTasksDialogLastShown)
    put('app', 'planner', {
      addPlannedTasksDialogLastShown: s.planner.addPlannedTasksDialogLastShown,
    });
  for (const [day, ids] of Object.entries(s.planner.days))
    list(
      `plan:${day}`,
      'pos/plan',
      ids.map((x) => `task:${x}`),
    );

  // The app moves old days to its archives by itself, so where they are is not synced.
  for (const part of [
    s.archiveOld.timeTracking,
    s.archiveYoung.timeTracking,
    s.timeTracking,
  ])
    for (const type of ['project', 'tag'] as const)
      for (const [ctx, days] of Object.entries(part?.[type] ?? {}))
        for (const [day, data] of Object.entries(days)) {
          if (!Object.keys(data).length) continue;
          const id = `${type}:${ctx}:${day}`;
          put('tt', id, data);
          flat.sessions.set(`tt:${id}`, { s: data['s'], e: data['e'] });
        }
  return flat;
};

// ----------------------------------------------------------- what a change writes

/** The cell that holds a field, if a plain cell does. */
const cellOf = (type: RowType, field: string): string | undefined => {
  if (type === 'task' && /^(dueDay|dueWithTime|remindAt)$/.test(field)) return 'day';
  if (field.includes('.')) return undefined;
  const [kind, name] = ruleOf(type, field);
  if (kind === 'view') return `view/${field}`;
  return kind === 'with' ? name : kind === 'cell' || kind === 'own' ? field : undefined;
};

const isValueCell = (name: string): boolean =>
  name !== 'deleted' && !/^(pos|time|count|focus|b|bt|s|e)\//.test(name);

/** Every cell a restore has to clear, even if this device never saw it set. */
const optionalCells = (type: RowType): string[] => [
  ...new Set(
    Object.keys(SCHEMA[type])
      .map((field) => cellOf(type, field)!)
      .filter(Boolean)
      .concat(type === 'task' ? ['at', 'archived', 'backlog'] : []),
  ),
];

/** What a new entry has without anybody choosing it. */
const DEFAULTS: Partial<Record<RowType, object>> = { metric: DEFAULT_METRIC_FOR_DAY };

/**
 * Writes what changed since `was`, with one stamp for the whole intent. `force`
 * (restore a backup, "use this device's data") writes everything again, so it
 * wins over every older write, seen or not. Returns the number of cells written.
 */
export const capture = (
  store: LocalStore,
  was: Flat,
  now: Flat,
  force = false,
  named: ReadonlyMap<string, readonly string[]> = new Map(),
  /**
   * Set (to the start of the day) when the app wrote this by itself and not on request.
   * It must not undo what a person did elsewhere and this device had not seen.
   */
  automaticSince?: number,
  /** Entries of which the command only means the named fields. */
  only: ReadonlySet<string> = new Set(),
  /** Whether a command counted a number up or down, or somebody typed it in. */
  numbers: ReadonlyMap<string, 'add' | 'set'> = new Map(),
): number => {
  const byDay =
    automaticSince === undefined
      ? store.clock.next()
      : store.clock.automatic(automaticSince);
  let written = 0;
  const writeAutomatic = (id: string, cells: Cells): void => {
    const row = store.rows.get(id);
    // An entry the app adds by itself only fills in what nobody has written: its copy may
    // have been finished, planned or deleted elsewhere long before its day (#12913).
    const isNew = !was.cells.has(id);
    const mine: Row = {};
    for (const c in cells) {
      const stamp = store.clock.after(isNew ? undefined : row?.[c]?.[0]);
      mine[c] = cells[c] === undefined ? [stamp] : [stamp, cells[c]];
    }
    written += store.add(id, mine);
  };
  const write = (id: string, cells: Cells): void => {
    const isTry = DEFECT.is === 'dayStamp' || DEFECT.is === 'dayChange';
    if (automaticSince !== undefined && !isTry) return writeAutomatic(id, cells);
    const isNew = automaticSince !== undefined && !was.cells.has(id);
    const stamp = isNew && DEFECT.is !== 'dayStamp' ? store.clock.automatic(0) : byDay;
    const row = automaticSince === undefined ? undefined : store.rows.get(id);
    for (const c in cells) if (row?.[c] && row[c][0] >= stamp) delete cells[c];
    const n = Object.keys(cells).length;
    if (!n) return;
    written += n;
    store.write(id, cells, stamp);
  };
  /** What the plan needs so that reading the row back gives what the device shows. */
  const planCells = (row: Row | undefined, cells: Cells, changed: Cells): void => {
    if (!Object.keys(changed).some((c) => /^(day|at)$|^remind\//.test(c))) return;
    const at = row && (read(row, 'at') as [number, string] | undefined);
    // A time on another day is not read any more; clearing it could undo a time that
    // another device has set meanwhile for the day this one plans.
    if (!cells['at']) {
      if (at && at[1] === cells['day']) changed['at'] = undefined;
      else delete changed['at'];
    }
    const current = `remind/${(cells['at'] as [number])?.[0] ?? cells['day']}`;
    for (const c in changed)
      if (c.startsWith('remind/') && c !== current && !force) delete changed[c];
    if (row && !(current in cells) && read(row, current) !== undefined)
      changed[current] = undefined;
  };
  /** Moved to another project: the mark for the old one is not read any more. */
  const backlogCells = (row: Row | undefined, cells: Cells, changed: Cells): void => {
    if (!('backlog' in changed || 'projectId' in changed) || cells['backlog']) return;
    if (row && read(row, 'backlog') === cells['projectId'])
      changed['backlog'] = undefined;
    else delete changed['backlog'];
  };
  /**
   * The app also takes a deleted tag, project, provider or repeat setting out of everything
   * that points to it. Reading ignores such a pointer, so that is not written: it would
   * bring back entries that were deleted elsewhere, and be lost if the tag comes back.
   */
  const isPointerToNothing = (type: RowType, cell: string, before?: Cells): boolean => {
    if (DEFECT.is === 'clearPointers') return false;
    const isGone = (what: string): boolean => was.cells.has(what) && !now.cells.has(what);
    if (cell.startsWith('tag/')) return isGone(`tag:${cell.slice(4)}`);
    if (cell === 'repeatCfgId') return isGone(`repeat:${before?.[cell]}`);
    if (type === 'task' && cell.startsWith('issue'))
      return isGone(
        `provider:${(before?.['issue'] as Cells | undefined)?.['issueProviderId'] ?? before?.['issueProviderId']}`,
      );
    if (/^(projectId|defaultProjectId)$/.test(cell))
      return isGone(`project:${before?.[cell]}`);
    return false;
  };
  /** Things in a list keep their order: a new one comes last. */
  const numbered = (id: string, changed: Cells): void => {
    const names = Object.entries(SCHEMA[typeOf(id)]).flatMap(([, rule]) =>
      rule.startsWith('items ') ? [`${rule.slice(6)}/`] : [],
    );
    const row = store.rows.get(id) ?? {};
    const orderOf = (c: string): number | undefined =>
      (read(row, c) as { '#': number } | undefined)?.['#'];
    for (const prefix of names) {
      let last = Math.max(
        -1,
        ...Object.keys(row)
          .filter((c) => c.startsWith(prefix))
          .map((c) => orderOf(c) ?? -1),
      );
      for (const c in changed)
        if (c.startsWith(prefix) && changed[c])
          changed[c] = { ...(changed[c] as object), '#': orderOf(c) ?? ++last };
    }
  };

  for (const [id, cells] of now.cells) {
    const before = was.cells.get(id);
    const row = store.rows.get(id);
    const silent = now.silent.get(id) ?? [];
    const changed: Cells = {};
    if (before && !force) {
      for (const name of new Set([...Object.keys(before), ...Object.keys(cells)])) {
        if (!(name in cells) && silent.includes(name)) continue;
        if (same(before[name], cells[name])) continue;
        if (!isPointerToNothing(typeOf(id), name, before)) changed[name] = cells[name];
      }
      // Comparing states cannot see a write of the value that was already there
      // (locking a locked note, archiving a task without a schedule). A command
      // names the cells it writes, so take its word for it.
      for (const field of named.get(id) ?? []) {
        const cell = cellOf(typeOf(id), field);
        if (cell && !silent.includes(cell)) changed[cell] = cells[cell];
      }
    } else {
      const defaults = encode(typeOf(id), DEFAULTS[typeOf(id)] ?? {}).cells;
      for (const name in cells) {
        if (!force && !row && name in defaults && same(cells[name], defaults[name])) {
          // Two devices may start the same day's evaluation. What nobody chose must not
          // beat what somebody did.
          if (DEFECT.is !== 'realDefaults') {
            written += store.add(id, { [name]: [store.clock.after(), cells[name]] });
            continue;
          }
        }
        const isKnown = row && same(read(row, name), cells[name]);
        if (force || !isKnown) changed[name] = cells[name];
      }
      for (const name in row ?? {}) {
        if (isValueCell(name) && !(name in cells) && read(row!, name) !== undefined) {
          if (!silent.includes(name)) changed[name] = undefined;
        }
      }
      for (const name of force ? optionalCells(typeOf(id)) : []) {
        if (!(name in cells) && !silent.includes(name)) changed[name] = undefined;
      }
      if (row && read(row, 'deleted')) changed['deleted'] = undefined;
    }
    if (typeOf(id) === 'task' && !force) {
      planCells(row, cells, changed);
      backlogCells(row, cells, changed);
      // Moved to a project: from now on it is nobody's subtask, whatever another device says.
      if (
        before &&
        'projectId' in changed &&
        !cells['parentId'] &&
        !only.has(id) &&
        DEFECT.is !== 'twoPlaces'
      )
        changed['parentId'] = undefined;
    }
    numbered(id, changed);
    if (before && !force && only.has(id)) {
      // What a command changes beyond its purpose must not beat what a person chose.
      const purpose = (named.get(id) ?? []).map((field) => cellOf(typeOf(id), field));
      const aside = Object.keys(changed).filter((c) => !purpose.includes(c));
      writeAutomatic(id, Object.fromEntries(aside.map((c) => [c, changed[c]])));
      for (const c of aside) delete changed[c];
    }
    if (Object.keys(changed).length || !store.rows.has(id)) write(id, changed);
  }

  /** What an entry was in, by the list whose places name it. */
  const homeOf = (flat: Flat, id: string, cell: string): string | undefined => {
    for (const l of flat.lists.values())
      if (l.cell === cell && l.in !== undefined && l.ids.includes(id)) return l.in;
    return undefined;
  };
  const isGone = (id: string): boolean => was.cells.has(id) && !now.cells.has(id);
  const parentOfGone = (id: string): string =>
    `task:${was.cells.get(id)!['parentId'] ?? ''}`;
  /** The deleted project that this task or note was in. */
  const projectOfGone = (id: string): string | undefined => {
    const parent = parentOfGone(id);
    const home = was.cells.has(parent) ? parent : id;
    const project = `project:${was.cells.get(home)!['projectId']}`;
    return isGone(project) ? project : undefined;
  };
  /** The mark and what went with it, one cell per name: the names of two devices add up. */
  const graveOf = (names: string[]): Cells => ({
    deleted: true,
    ...Object.fromEntries(names.map((name) => [`gone/${name}`, true])),
  });
  const goneWith = new Map<string, string[]>();
  for (const id of was.cells.keys()) {
    if (!isGone(id) || !/^(task|note):/.test(id)) continue;
    const project = projectOfGone(id);
    // An archived task goes with its project without being named: there can be thousands.
    const top = was.cells.has(parentOfGone(id)) ? parentOfGone(id) : id;
    if (project && !was.cells.get(top)!['archived'])
      goneWith.set(project, [...(goneWith.get(project) ?? []), id]);
  }
  for (const id of was.cells.keys()) {
    if (!isGone(id)) continue;
    if (DEFECT.is !== 'deleteEach' && !force) {
      // Columns go and come back with their board, subtasks with their task, and tasks,
      // notes, sections and repeating tasks with their project.
      const type = typeOf(id);
      if (type === 'panel' && isGone(`board:${homeOf(was, id, 'pos/board')}`)) continue;
      if (type === 'section' && isGone(`project:${was.cells.get(id)!['contextId']}`))
        continue;
      if (type === 'repeat' && isGone(`project:${was.cells.get(id)!['projectId']}`))
        continue;
      if (type === 'project') {
        write(id, graveOf(goneWith.get(id) ?? []));
        continue;
      }
      if (type === 'note' && projectOfGone(id)) continue;
      if (type === 'task') {
        if (projectOfGone(id) || isGone(parentOfGone(id))) continue;
        write(id, graveOf(was.lists.get(`sub:${nameOf(id)}`)?.ids.filter(isGone) ?? []));
        continue;
      }
    }
    write(id, { deleted: true });
  }

  const namesIn = (row: Row): string[] => [
    ...new Set(
      Object.keys(row)
        .filter((c) => /^(time|count|focus|b|bt)\//.test(c))
        .map((c) => c.split('/').slice(0, 2).join('/')),
    ),
  ];
  /**
   * Time that was tracked on a task before it got subtasks stays there and is shown on the
   * first of them, see `project`. The app moves it, so what it shows is compared with that.
   */
  const shownElsewhere = (flat: Flat): Map<string, Record<string, number>> => {
    const moved = new Map<string, Record<string, number>>();
    if (/^(parentTime|moveTime)$/.test(DEFECT.is ?? '')) return moved;
    const add = (id: string, name: string, n: number): void => {
      const mine = moved.get(id) ?? {};
      mine[name] = (mine[name] ?? 0) + n;
      moved.set(id, mine);
    };
    for (const [key, { ids }] of flat.lists) {
      const parent = `task:${key.slice(4)}`;
      const row =
        key.startsWith('sub:') && ids.length ? store.rows.get(parent) : undefined;
      for (const name of row ? namesIn(row) : []) {
        const own = readCounter(row!, name);
        if (own) add(parent, name, -own);
        if (own) add(ids[0], name, own);
      }
    }
    return moved;
  };
  const movedBefore = shownElsewhere(was);
  const movedNow = shownElsewhere(now);
  const wrote: [string, Cells][] = [];
  for (const [id, counters] of now.counters) {
    const row = store.rows.get(id) ?? {};
    const before = was.counters.get(id);
    const [m0, m1] = [movedBefore.get(id) ?? {}, movedNow.get(id) ?? {}];
    const changed: Cells = {};
    for (const name of new Set([
      ...namesIn(row),
      ...[counters, m0, m1].flatMap((x) => Object.keys(x)),
    ])) {
      const old =
        before && DEFECT.is !== 'parentTime'
          ? (before[name] ?? 0) - (m0[name] ?? 0)
          : readCounter(row, name);
      const delta = (counters[name] ?? 0) - (m1[name] ?? 0) - old;
      if (force || DEFECT.is === 'totalTime') {
        if (!force && delta === 0) continue;
        const base: CounterBase = {
          total: counters[name] ?? 0,
          seen: sharesOf(row, name),
        };
        changed[name] = base;
      } else if (delta !== 0) {
        // Typed in, or taken away because a task was moved: doing that on two devices must
        // not count twice. What another device tracks meanwhile still comes on top.
        const how =
          numbers.get(id) ?? (delta < 0 && typeOf(id) === 'task' ? 'set' : 'add');
        if (how === 'set' && DEFECT.is !== 'subtract') {
          const base: CounterBase = {
            total: readCounter(row, name) + delta,
            seen: sharesOf(row, name),
          };
          changed[name] = base;
        } else {
          const mine = `${name}/${store.clock.device}`;
          changed[mine] = ((read(row, mine) as number) ?? 0) + delta;
        }
      }
    }
    wrote.push([id, changed]);
  }
  for (const [id, changed] of wrote) write(id, changed);
  // Every device notes when it saw the day start and end; the earliest and the latest
  // count. Only an edit by hand can move a start back or an end forward.
  for (const [id, session] of now.sessions) {
    const before = was.sessions.get(id) ?? {};
    const changed: Cells = {};
    for (const edge of ['s', 'e'] as const) {
      const [old, value] = [before[edge], session[edge]];
      if (value === undefined || (value === old && !force)) continue;
      const isWider = old === undefined || (edge === 's' ? value < old : value > old);
      const isPlain = force || !isWider || DEFECT.is === 'newestSession';
      changed[isPlain ? edge : `${edge}/${store.clock.device}`] = value;
    }
    write(id, changed);
  }

  if (DEFECT.is === 'noOrder') return written;
  const homes = new Set<string>();
  for (const [key, list] of now.lists) {
    if (list.in !== undefined) for (const id of list.ids) homes.add(`${list.cell} ${id}`);
    if (!force && same(was.lists.get(key)?.ids ?? [], list.ids)) continue;
    const ids = list.ids.filter((id) => now.cells.has(id));
    const posOf = (id: string): Pos | undefined => {
      const pos = read(store.rows.get(id)!, list.cell) as Pos | undefined;
      return pos && (list.in === undefined || pos[2] === list.in) ? pos : undefined;
    };
    for (const [id, [slot, fraction]] of repositions(ids, posOf))
      write(id, {
        [list.cell]: list.in === undefined ? [slot, fraction] : [slot, fraction, list.in],
      });
  }
  // Taken out of a section or folder that is still there.
  for (const list of was.lists.values()) {
    if (list.in === undefined || list.cell === 'pos/board') continue;
    const type = list.cell === 'pos/menu' ? 'folder' : 'section';
    if (list.in && !now.cells.has(`${type}:${list.in}`)) continue;
    for (const id of list.ids)
      if (now.cells.has(id) && !homes.has(`${list.cell} ${id}`))
        write(id, { [list.cell]: undefined });
  }
  return written;
};

// ------------------------------------------------------------- the rows as state

/** The app state that the rows mean. Pure: nothing is repaired or written back. */
export const project = (
  rows: ReadonlyMap<string, Row>,
  base: AppStateSnapshot,
  todayStr: string,
): AppStateSnapshot => {
  const b = base as unknown as Record<string, Record<string, unknown>>;
  const live: Partial<Record<RowType, Map<string, Row>>> = {};
  /** When something was named by the mark on what it was in. */
  const nameIn = (row: Row, mark: string, name: string): Stamp | undefined => {
    const [stamp, isNamed] = row[name] ?? [];
    // An earlier version kept the names in the mark, so the newer mark replaced the older.
    if (!isNamed || (DEFECT.is === 'oneMark' && stamp !== row[mark][0])) return undefined;
    return stamp;
  };
  /**
   * A deleted task or project names what went with it. What has left it since, what was
   * changed later and what the deleting device had not seen stays.
   */
  const goesWith = (
    id: string,
    row: Row,
    home: string,
    isInArchive = !!read(row, 'archived'),
  ): boolean => {
    const at = rows.get(home);
    if (!at || !isDeleted(at)) return false;
    // Archived tasks go with their project without being named.
    const since =
      home.startsWith('project:') && isInArchive
        ? at['deleted'][0]
        : nameIn(at, 'deleted', `gone/${id}`);
    return !!since && !hasContentAfter(row, since);
  };
  const isGoneTask = (id: string, row: Row): boolean => {
    const parentId = read(row, 'parentId');
    const parent = parentId ? rows.get(`task:${parentId}`) : undefined;
    if (!parent) return goesWith(id, row, `project:${read(row, 'projectId')}`);
    if (goesWith(id, row, `task:${parentId}`)) return true;
    // With its task into the deleted project's grave, unless it was changed later.
    return (
      !isDeleted(parent) &&
      isGoneTask(`task:${parentId}`, parent) &&
      goesWith(
        id,
        row,
        `project:${read(parent, 'projectId')}`,
        !!read(parent, 'archived'),
      )
    );
  };
  for (const [id, row] of rows) {
    if (isDeleted(row)) continue;
    const type = typeOf(id);
    if (type === 'task' && isGoneTask(id, row)) continue;
    if (type === 'note' && goesWith(id, row, `project:${read(row, 'projectId')}`))
      continue;
    if (type === 'repeat') {
      const home = rows.get(`project:${read(row, 'projectId')}`);
      if (home && isDeleted(home) && !hasContentAfter(row, home['deleted'][0])) continue;
    }
    (live[type] ??= new Map()).set(nameOf(id), row);
  }
  const of = (type: RowType): Map<string, Row> => live[type] ?? new Map();
  const posIn = (type: RowType, id: string, cell: string): Pos | undefined =>
    read(of(type).get(id)!, cell) as Pos | undefined;
  const sorted = (ids: string[], type: RowType, cell: string): string[] =>
    ids.sort(
      (x, y) =>
        comparePos(posIn(type, x, cell), posIn(type, y, cell)) || (x < y ? -1 : 1),
    );
  const withModified = (entity: Entity, row: Row): Entity => {
    // `modified` needs no field of its own: it is the newest stamp.
    const newest = Object.values(row).reduce((m, [stamp]) => (stamp > m ? stamp : m), '');
    entity['modified'] = parseInt(newest.slice(0, 9), 36);
    return entity;
  };
  /** What a field pointed to is gone: read it as the default. */
  const homeProject = (entity: Entity): void => {
    if (entity['projectId'] && !of('project').has(entity['projectId'] as string))
      entity['projectId'] = INBOX;
  };

  // ---- tasks
  const projects = of('project');
  const tags = of('tag');
  const tasks = of('task');
  const parentOf = (id: string): Row | undefined => {
    const parent = tasks.get(read(tasks.get(id)!, 'parentId') as string);
    return parent && !read(parent, 'parentId') ? parent : undefined;
  };
  /** A subtask is where its parent is, unless the parent was archived without it. */
  const isArchived = (id: string): boolean => {
    const parent = DEFECT.is === 'ownFlag' ? undefined : parentOf(id);
    if (!parent) return !!read(tasks.get(id)!, 'archived');
    return !!read(parent, 'archived') && !!nameIn(parent, 'archived', `arch/task:${id}`);
  };
  const entities = new Map<string, Entity>();
  const children = new Map<string, string[]>();
  for (const [id, row] of tasks) {
    const entity = withModified(decode('task', id, row), row);
    entity['subTaskIds'] = [];
    entity['tagIds'] = (entity['tagIds'] as string[]).filter((tag) => tags.has(tag));
    entity['timeEstimate'] ??= 0;
    const day = read(row, 'day') as string | undefined;
    if (DEFECT.is === 'oneDue') Object.assign(entity, day);
    else {
      // A time only counts while the task is planned for its day.
      const at = read(row, 'at') as [number, string] | undefined;
      const time = at && at[1] === day ? at[0] : undefined;
      if (time) entity['dueWithTime'] = time;
      else if (day) entity['dueDay'] = day;
      const remindAt = read(row, `remind/${time ?? day}`);
      if (remindAt) entity['remindAt'] = remindAt;
    }
    // Read rules: no such project means the inbox, no such parent means top level. A
    // subtask without its task stays in the project where that was.
    const lost = !entity['projectId'] && rows.get(`task:${entity['parentId']}`);
    if (lost) entity['projectId'] = read(lost, 'projectId');
    if (!projects.has(entity['projectId'] as string)) entity['projectId'] = INBOX;
    if (entity['repeatCfgId'] && !of('repeat').has(entity['repeatCfgId'] as string))
      delete entity['repeatCfgId'];
    if (
      entity['issueProviderId'] &&
      !of('provider').has(entity['issueProviderId'] as string)
    )
      for (const field in entity) if (field.startsWith('issue')) delete entity[field];
    const parentId = entity['parentId'] as string | undefined;
    if (parentId) {
      const parent = tasks.get(parentId);
      if (
        parent &&
        !read(parent, 'parentId') &&
        isArchived(parentId) === isArchived(id)
      ) {
        children.set(parentId, [...(children.get(parentId) ?? []), id]);
      } else delete entity['parentId'];
    }
    // An archived task reads the way the app writes it on archiving (mapTasksToArchiveFormat),
    // also when another device reopened or planned it without knowing. Nothing is written back.
    if (isArchived(id) && DEFECT.is !== 'rawArchive') {
      for (const name of ['dueDay', 'dueWithTime', 'remindAt', 'reminderId'])
        delete entity[name];
      if (!entity['parentId']) {
        entity['isDone'] = true;
        entity['doneOn'] ??= parseInt(row['archived'][0].slice(0, 9), 36);
      }
    }
    entities.set(id, entity);
  }
  type Days = Record<string, number>;
  const add = (to: Entity, days: Days): void => {
    const sum = { ...(to['timeSpentOnDay'] as Days) };
    for (const day in days) sum[day] = (sum[day] ?? 0) + days[day];
    to['timeSpentOnDay'] = sum;
  };
  for (const [parentId, ids] of children) {
    const parent = entities.get(parentId)!;
    parent['subTaskIds'] = sorted(ids, 'task', 'pos/parent');
    const own = parent['timeSpentOnDay'] as Days;
    if (DEFECT.is !== 'parentTime') {
      // Tracked on the task while another device gave it its first subtask. The app moves
      // such time to that subtask, so this is where it is shown.
      parent['timeSpentOnDay'] = {};
      add(entities.get(ids[0])!, own);
    }
    for (const id of ids) {
      const child = entities.get(id)!;
      child['projectId'] = parent['projectId'];
      add(parent, child['timeSpentOnDay'] as Days);
    }
  }
  for (const entity of entities.values()) {
    entity['timeSpent'] = Object.values(entity['timeSpentOnDay'] as Days).reduce(
      (x, y) => x + y,
      0,
    );
  }
  for (const [parentId, ids] of DEFECT.is === 'ownEstimate' ? [] : children) {
    entities.get(parentId)!['timeEstimate'] = sumSubTaskTimeLeft(
      ids.map((id) => entities.get(id)! as unknown as Task),
    );
  }

  // ---- lists of tasks
  const active = [...entities.keys()].filter((id) => !isArchived(id)).sort();
  const adapter = (ids: string[], from: Map<string, Entity>): Adapter => ({
    ids,
    entities: Object.fromEntries(ids.map((id) => [id, from.get(id)!])),
  });
  const isToday = (e: Entity): boolean =>
    e['dueWithTime']
      ? dayOf(e['dueWithTime'] as number) === todayStr
      : e['dueDay'] === todayStr;
  const top = active.filter((id) => !entities.get(id)!['parentId']);
  const inTag = (tagId: string): string[] =>
    tagId === TODAY
      ? active.filter((id) => {
          const e = entities.get(id)!;
          const parent = entities.get((e['parentId'] as string) ?? '');
          return isToday(e) && !(parent && isToday(parent));
        })
      : active.filter((id) => (entities.get(id)!['tagIds'] as string[]).includes(tagId));
  const inSection = new Map<string, string[]>();
  for (const id of active) {
    const row = tasks.get(id)!;
    for (const cell in row) {
      if (!cell.startsWith('pos/section/')) continue;
      const context = cell.slice('pos/section/'.length);
      const section = (row[cell][1] as Pos | undefined)?.[2];
      if (!section || (context !== TODAY && entities.get(id)!['projectId'] !== context))
        continue;
      inSection.set(section, [...(inSection.get(section) ?? []), id]);
    }
  }

  // ---- everything else
  /** All entries of a type, each read by the table; `extra` adds what is worked out. */
  const read1 = (
    type: RowType,
    extra: (entity: Entity, row: Row) => object = () => ({}),
  ): Map<string, Entity> =>
    new Map(
      [...of(type)].map(([id, row]) => {
        const entity = decode(type, id, row);
        return [id, { ...entity, ...extra(entity, row) }] as const;
      }),
    );
  const byPlace = (type: RowType, from: Map<string, Entity>): Adapter =>
    adapter(sorted([...from.keys()], type, 'pos/list'), from);
  const byId = (from: Map<string, Entity>): Adapter =>
    adapter([...from.keys()].sort(), from);
  const kept = (slice: string, id: string, field: string): unknown =>
    (b[slice] as unknown as Adapter | undefined)?.entities?.[id]?.[field];

  const notes = read1('note', (e, row) => {
    homeProject(e);
    return withModified(e, row);
  });
  const noteIds = [...notes.keys()].sort();
  /** The mark names its project: moved to another one, a task is on the normal list there. */
  const isBacklog = (t: string): boolean => {
    const mark = read(tasks.get(t)!, 'backlog');
    return mark === true || (!!mark && mark === entities.get(t)!['projectId']);
  };
  const projectEntities = read1('project', ({ id }) => {
    const mine = top.filter((t) => entities.get(t)!['projectId'] === id);
    return {
      taskIds: sorted(
        mine.filter((t) => !isBacklog(t)),
        'task',
        'pos/project',
      ),
      backlogTaskIds: sorted(mine.filter(isBacklog), 'task', 'pos/project'),
      noteIds: sorted(
        noteIds.filter((n) => notes.get(n)!['projectId'] === id),
        'note',
        'pos/project',
      ),
    };
  });
  const tagEntities = read1('tag', ({ id }) => ({
    taskIds: sorted(inTag(id), 'task', `pos/${id}`),
  }));
  const habits = read1('habit', ({ id }) => ({
    isOn: kept('simpleCounter', id, 'isOn') ?? false,
  }));
  const repeats = read1('repeat', (e) => {
    homeProject(e);
    return { tagIds: (e['tagIds'] as string[]).filter((tag) => tags.has(tag)) };
  });
  const sections = read1('section', (e) => ({
    taskIds: sorted(inSection.get(e.id) ?? [], 'task', `pos/section/${e['contextId']}`),
  }));
  for (const [id, e] of sections)
    if (e['contextId'] !== TODAY && !projects.has(e['contextId'] as string))
      sections.delete(id);
  const providers = read1('provider', (e) =>
    e['defaultProjectId'] && !projects.has(e['defaultProjectId'] as string)
      ? { defaultProjectId: null }
      : {},
  );

  const panels = read1('panel', (e) => ({
    taskIds: (e['taskIds'] as string[]).filter((id) => entities.has(id)),
  }));
  const boardCfgs = sorted([...of('board').keys()], 'board', 'pos/list').map((id) => ({
    ...decode('board', id, of('board').get(id)!),
    panels: sorted(
      [...panels.keys()].filter((p) => posIn('panel', p, 'pos/board')?.[2] === id),
      'panel',
      'pos/board',
    ).map((p) => panels.get(p)!),
  }));

  // A folder whose folder is gone is at the top. If two devices put two folders into each
  // other, the newer move counts and the other folder goes to the top.
  const menuTree: Record<string, TreeNode[]> = {};
  for (const [tree, type, kind] of TREES) {
    const folders = new Map(
      [...of('folder')].filter(([, r]) => read(r, 'tree') === tree),
    );
    const homeOf = (id: string): string => {
      const home = posIn('folder', id, 'pos/menu')?.[2] ?? '';
      return folders.has(home) ? home : '';
    };
    const cut = new Set<string>();
    const moved = (id: string): string => folders.get(id)!['pos/menu']?.[0] ?? '';
    for (const id of DEFECT.is === 'folderLoop' ? [] : [...folders.keys()].sort()) {
      const way: string[] = [];
      for (let at = id; at && !cut.has(at) && !way.includes(at); at = homeOf(at)) {
        way.push(at);
        if (homeOf(at) === id)
          cut.add(way.reduce((x, y) => (moved(y) < moved(x) ? y : x)));
      }
    }
    const inside = new Map<string, [RowType, string][]>();
    const place = (home: string, node: [RowType, string]): void =>
      void inside.set(home, [...(inside.get(home) ?? []), node]);
    for (const id of folders.keys()) place(cut.has(id) ? '' : homeOf(id), ['folder', id]);
    for (const id of of(type).keys()) {
      const pos = posIn(type, id, 'pos/menu');
      // Not in the tree: the menu shows it after all others.
      if (pos && (!pos[2] || folders.has(pos[2]))) place(pos[2] ?? '', [type, id]);
    }
    const nodesIn = (home: string): TreeNode[] =>
      (inside.get(home) ?? [])
        .sort(
          (x, y) =>
            comparePos(posIn(...x, 'pos/menu'), posIn(...y, 'pos/menu')) ||
            (x[1] < y[1] ? -1 : 1),
        )
        .map(([what, id]) => {
          if (what !== 'folder') return { k: kind, id };
          return {
            ...decode('folder', id, folders.get(id)!),
            k: MenuTreeKind.FOLDER,
            children: nodesIn(id),
          } as unknown as TreeNode;
        });
    menuTree[tree] = nodesIn('');
  }

  const globalConfig: Record<string, unknown> = { ...b['globalConfig'] };
  for (const [section, row] of of('config')) {
    const settings: Record<string, unknown> = { ...decode('config', section, row) };
    delete settings['id'];
    const here = b['globalConfig']?.[section] as Cells | undefined;
    for (const key of DEVICE_SETTINGS[section] ?? [])
      if (here && key in here) settings[key] = here[key];
    globalConfig[section] = settings;
  }

  // ---- work sessions, kept where this device keeps them
  type Sessions = Record<string, TTMap>;
  const parts: Record<'archiveOld' | 'archiveYoung' | 'timeTracking', Sessions> = {
    archiveOld: { project: {}, tag: {} },
    archiveYoung: { project: {}, tag: {} },
    timeTracking: { project: {}, tag: {} },
  };
  for (const [id, row] of of('tt')) {
    const [type, ctx, day] = id.split(':');
    const data: Record<string, unknown> = { ...decode('tt', id, row) };
    delete data['id'];
    for (const edge of ['s', 'e']) {
      // The widest any device has seen since somebody last set it by hand.
      const since = row[edge]?.[0] ?? '';
      const seen = Object.keys(row)
        .filter((c) => c === edge || (c.startsWith(`${edge}/`) && row[c][0] > since))
        .map((c) => row[c][1] as number)
        .filter((n) => n !== undefined);
      if (seen.length)
        (data as Cells)[edge] = edge === 's' ? Math.min(...seen) : Math.max(...seen);
    }
    const isIn = (part: 'archiveOld' | 'archiveYoung'): boolean =>
      !!(b[part]?.['timeTracking'] as Sessions | undefined)?.[type]?.[ctx]?.[day];
    const part = isIn('archiveOld')
      ? 'archiveOld'
      : isIn('archiveYoung')
        ? 'archiveYoung'
        : 'timeTracking';
    ((parts[part][type][ctx] ??= {})[day] as unknown) = data;
  }

  // A future day lists the tasks due then, without subtasks whose parent is on the same day.
  const days: Record<string, string[]> = {};
  for (const id of active) {
    const e = entities.get(id)!;
    const day = e['dueWithTime'] ? undefined : (e['dueDay'] as string | undefined);
    if (!day || day <= todayStr) continue;
    const parent = entities.get((e['parentId'] as string) ?? '');
    if (parent && parent['dueDay'] === day) continue;
    (days[day] ??= []).push(id);
  }
  for (const day in days) sorted(days[day], 'task', 'pos/plan');
  const old = new Set((b['archiveOld']['task'] as Adapter | undefined)?.ids);
  const isOld = (id: string): boolean =>
    old.has((entities.get(id)!['parentId'] as string) ?? id);
  const archived = [...entities.keys()].filter(isArchived).sort();
  const archive = (slice: 'archiveYoung' | 'archiveOld'): object => ({
    ...b[slice],
    timeTracking: parts[slice],
    task: adapter(
      archived.filter((id) => isOld(id) === (slice === 'archiveOld')),
      entities,
    ),
  });
  const dismissed = [...of('dismissed')].map(
    ([id, row]) => [id, decode('dismissed', id, row)['events']] as const,
  );
  const plannerRow = of('app').get('planner');
  return {
    ...base,
    task: {
      ...b['task'],
      ...adapter(active, entities),
      ...(dismissed.length
        ? { dismissedCalendarAutoImportEventIdsByProvider: Object.fromEntries(dismissed) }
        : {}),
    },
    project: { ...b['project'], ...byPlace('project', projectEntities) },
    tag: { ...b['tag'], ...byPlace('tag', tagEntities) },
    note: {
      ...b['note'],
      ...byId(notes),
      todayOrder: sorted(
        noteIds.filter((n) => notes.get(n)!['isPinnedToToday']),
        'note',
        'pos/today',
      ),
    },
    simpleCounter: { ...b['simpleCounter'], ...byPlace('habit', habits) },
    taskRepeatCfg: { ...b['taskRepeatCfg'], ...byPlace('repeat', repeats) },
    section: { ...b['section'], ...byPlace('section', sections) },
    issueProvider: { ...b['issueProvider'], ...byPlace('provider', providers) },
    metric: { ...b['metric'], ...byId(read1('metric')) },
    boards: { ...b['boards'], boardCfgs },
    menuTree,
    globalConfig,
    pluginUserData: byId(read1('pluginData')).ids.map((id) =>
      read1('pluginData').get(id),
    ),
    pluginMetadata: byId(read1('plugin')).ids.map((id) => read1('plugin').get(id)),
    planner: {
      ...b['planner'],
      days,
      ...(plannerRow
        ? {
            addPlannedTasksDialogLastShown: read(
              plannerRow,
              'addPlannedTasksDialogLastShown',
            ),
          }
        : {}),
    },
    timeTracking: parts.timeTracking,
    archiveYoung: archive('archiveYoung'),
    archiveOld: archive('archiveOld'),
  } as unknown as AppStateSnapshot;
};

export interface CellDevice {
  store: LocalStore;
  /** The app state as the store last produced or captured it. */
  known: Flat;
  remote: Transport;
  /** For the harness ledger only; the kernel has no vector clocks. */
  vc: Record<string, number>;
}

/** What a command writes, as far as two states cannot show it. */
export interface CellWrite {
  entity: string;
  field: string;
  isOnly?: boolean;
  number?: 'add' | 'set';
}

export interface CellReplacement {
  clock: Record<string, number>;
  clientId: string;
  time: number;
  state: AppStateSnapshot;
}

/** What would look different if the state were rebuilt from the rows right now. */
const jumps = (shown: Flat, rebuilt: Flat): string[] => {
  const out: string[] = [];
  for (const id of new Set([...shown.cells.keys(), ...rebuilt.cells.keys()])) {
    const type = id.slice(0, id.indexOf(':'));
    const a = shown.cells.get(id);
    const b = rebuilt.cells.get(id);
    if (!a || !b) {
      out.push(`${type} ${a ? 'vanishes' : 'appears'}`);
      continue;
    }
    for (const name of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!same(a[name], b[name])) out.push(`${type}.${name.split('/')[0]}`);
    }
  }
  for (const [id, counters] of shown.counters) {
    const other = rebuilt.counters.get(id) ?? {};
    for (const name of new Set([...Object.keys(counters), ...Object.keys(other)])) {
      if ((counters[name] ?? 0) !== (other[name] ?? 0))
        out.push(`${id.split(':')[0]} ${name.split('/')[0]}`);
    }
  }
  for (const [id, session] of shown.sessions)
    if (!same(session, rebuilt.sessions.get(id))) out.push('session');
  for (const key of new Set([...shown.lists.keys(), ...rebuilt.lists.keys()])) {
    const a = shown.lists.get(key)?.ids ?? [];
    const b = rebuilt.lists.get(key)?.ids ?? [];
    if (!same(a, b)) {
      const isOrder = same([...a].sort(), [...b].sort());
      out.push(
        `list ${key.replace(/:(?!TODAY).*/, '')} ${isOrder ? 'order' : 'members'}`,
      );
    }
  }
  return out;
};

/** One device's side of the prototype, driven by the harness. */
export class CellCore {
  readonly server = new RecordServer();
  readonly folder = new Folder();
  readonly file = new OneFile();
  /** Off for the regular days: comparing with a rebuild after every intent is only a diagnosis. */
  static isCheckingJumps = true;
  readonly replacements: CellReplacement[] = [];
  readonly stats: Record<string, number> = { intents: 0, cells: 0 };
  private readonly _devices = new Map<string, CellDevice>();
  private readonly _landed: Record<string, number> = {};

  constructor(private readonly _useFolder: boolean | 'file' = false) {}

  /** Moves whenever a device published something. */
  get head(): number {
    return this._useFolder === 'file'
      ? this.file.rev
      : this._useFolder
        ? this.folder.writes
        : this.server.head;
  }

  of(name: string): CellDevice {
    let device = this._devices.get(name);
    if (!device) {
      const store = new LocalStore(new Clock(name, () => Date.now()));
      const created: CellDevice = {
        store,
        known: {
          cells: new Map(),
          counters: new Map(),
          lists: new Map(),
          sessions: new Map(),
          silent: new Map(),
        },
        vc: {},
        remote:
          this._useFolder === 'file'
            ? this.file.client(() => created.store.rows)
            : this._useFolder
              ? this.folder.client(name, () =>
                  [...created.store.rows].map(([id, row]) => ({ id, version: 0, row })),
                )
              : this.server.client(50),
      };
      device = created;
      this._devices.set(name, device);
    }
    return device;
  }

  /** The user's data starts empty, but every install has the same defaults. */
  adoptDefaults(name: string, snapshot: AppStateSnapshot): void {
    const device = this.of(name);
    device.known = flatten(snapshot);
    for (const [id, cells] of device.known.cells) {
      const row: Row = {};
      for (const cell in cells) row[cell] = ['0', cells[cell]];
      device.store.rows.set(id, row);
    }
    for (const list of device.known.lists.values()) {
      list.ids.forEach((id, i) => {
        const row = device.store.rows.get(id);
        if (row)
          row[list.cell] = ['0', list.in === undefined ? [i, ''] : [i, '', list.in]];
      });
    }
  }

  captureIntent(
    name: string,
    clientId: string,
    snapshot: AppStateSnapshot,
    force: boolean,
    writes: readonly CellWrite[],
    todayStr: string,
    automaticSince?: number,
  ): void {
    const device = this.of(name);
    device.vc = { ...device.vc, [clientId]: (device.vc[clientId] ?? 0) + 1 };
    const now = flatten(snapshot);
    this.stats['intents']++;
    const named = new Map<string, string[]>();
    for (const w of NAMED_WRITES.on ? writes : []) {
      named.set(w.entity, [...(named.get(w.entity) ?? []), w.field]);
    }
    this.stats['cells'] += capture(
      device.store,
      device.known,
      now,
      force,
      named,
      automaticSince,
      new Set(
        DEFECT.is === 'allMeant'
          ? []
          : writes.filter((w) => w.isOnly).map((w) => w.entity),
      ),
      new Map(writes.flatMap((w) => (w.number ? [[w.entity, w.number] as const] : []))),
    );
    device.known = now;
    for (const what of !CellCore.isCheckingJumps
      ? []
      : new Set(jumps(now, flatten(project(device.store.rows, snapshot, todayStr))))) {
      this.stats[`jump: ${what}`] = (this.stats[`jump: ${what}`] ?? 0) + 1;
    }
    if (force) {
      this.replacements.push({
        clock: device.vc,
        clientId,
        time: Date.now(),
        state: JSON.parse(JSON.stringify(snapshot)),
      });
    }
  }

  sync(name: string, isPullOnly = false): void {
    const device = this.of(name);
    sync(device.store, device.remote, undefined, isPullOnly);
    for (const id of new Set([...Object.keys(device.vc), ...Object.keys(this._landed)])) {
      this._landed[id] = Math.max(device.vc[id] ?? 0, this._landed[id] ?? 0);
    }
    device.vc = { ...this._landed };
  }

  reload(name: string): void {
    const device = this.of(name);
    device.store = LocalStore.load(
      device.store.save(),
      new Clock(name, () => Date.now()),
    );
  }

  view(name: string, base: AppStateSnapshot, todayStr: string): AppStateSnapshot {
    const device = this.of(name);
    const view = project(device.store.rows, base, todayStr);
    device.known = flatten(view);
    return view;
  }
}
