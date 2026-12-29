import { AppStateSnapshot } from '../../op-log/core/types/backup.types';
import { MenuTreeKind } from '../../features/menu-tree/store/menu-tree.model';

/**
 * What a person would call the facts about an entry: short text per field, a number where
 * something is counted. Written without the engine's own tables on purpose. A field that the
 * engine forgets has to be noticed here.
 */
export type Facts = Record<string, string | number>;
type Entity = Record<string, unknown> & { id: string };
type Slice = { ids: string[]; entities: Record<string, Entity | undefined> };
export type AppPart = Record<string, unknown>;

/** Worked out by the app, or only how something is shown on one device. */
const NOT_A_FACT: Record<string, RegExp> = {
  task: /^(id|modified|updated|timeSpent|subTaskIds|reminderId|_.*|issueWasUpdated|issueLastUpdated|issueLastSyncedValues|doneOn|hasPlannedTime|nestedUnderId)$/,
  project:
    /^(id|created|taskIds|backlogTaskIds|noteIds|updated|doneOn|issueIntegrationCfgs)$/,
  // The built-in ones are as old as the installation, on each device.
  tag: /^(id|created|taskIds|updated)$/,
  note: /^(id|modified)$/,
  habit: /^(id|isOn)$/,
  repeat: /^(id|lastTaskCreation|lastTaskCreationDay)$/,
  section: /^(id|taskIds|isExpanded)$/,
  board: /^(id|panels)$/,
  panel: /^(id|taskIds)$/,
  provider: /^(id)$/,
  metric: /^(id|focusSessions)$/,
  folder: /^(id|k|children|isExpanded)$/,
  plugin: /^(id)$/,
  pluginData: /^(id)$/,
  config: /^(id)$/,
};
/** These only make sense together: two halves of two plans would be a third. */
const TOGETHER: Record<string, Record<string, string>> = {
  task: {
    dueDay: 'plan',
    dueWithTime: 'plan',
    remindAt: 'plan',
    isDone: 'done',
    wontDoOn: 'done',
    deadlineDay: 'deadline',
    deadlineWithTime: 'deadline',
    deadlineRemindAt: 'deadline',
    projectId: 'home',
    parentId: 'home',
    issueId: 'issue',
    issueType: 'issue',
    issueProviderId: 'issue',
  },
  repeat: Object.fromEntries(
    'quickSetting repeatCycle startDate repeatEvery monday tuesday wednesday thursday friday saturday sunday monthlyWeekOfMonth monthlyWeekday monthlyLastDay repeatFromCompletionDate'
      .split(' ')
      .map((field) => [field, 'schedule']),
  ),
};
const COUNTED = /^(timeSpentOnDay|countOnDay)$/;
const SETS = /^(tagIds|deletedInstanceDates)$/;
/** One by one down to the single setting. */
const NESTED: Record<string, RegExp> = {
  project: /^(theme|advancedCfg)$/,
  tag: /^(theme|advancedCfg)$/,
  config: /./,
};

const hash = (text: string): string => {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
};
const sorted = (_key: string, value: unknown): unknown =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(
        Object.entries(value)
          .filter(([, v]) => v !== undefined && v !== null)
          .sort(([a], [b]) => (a < b ? -1 : 1)),
      )
    : value;
/** Nothing, no and none are the same to a person. Undefined stands for them. */
export const textOf = (value: unknown): string | undefined => {
  if (value === undefined || value === null || value === '' || value === false) return;
  if (value === 0) return;
  if (value === true) return 'yes';
  if (typeof value === 'object' && !Object.keys(value).length) return;
  const text = typeof value === 'object' ? JSON.stringify(value, sorted) : String(value);
  if (text === '{}') return;
  return text.length <= 40 ? text : `${text.slice(0, 28)}… #${hash(text)}`;
};

export const factsOf = (type: string, entity: object): Facts => {
  const facts: Facts = {};
  const groups: Record<string, Record<string, unknown>> = {};
  const put = (name: string, value: unknown): void => {
    const text = textOf(value);
    if (text !== undefined) facts[name] = text;
  };
  for (const [field, value] of Object.entries(entity)) {
    if (NOT_A_FACT[type]?.test(field)) continue;
    const group = TOGETHER[type]?.[field];
    if (group) (groups[group] ??= {})[field] = value;
    else if (COUNTED.test(field)) {
      for (const [day, n] of Object.entries((value as object) ?? {}))
        if (n) facts[`${field === 'countOnDay' ? 'count' : 'time'}@${day}`] = n;
    } else if (SETS.test(field))
      for (const member of (value as string[]) ?? []) put(`${field}@${member}`, true);
    else if (field === 'attachments')
      for (const item of (value as Entity[]) ?? []) put(`attachments@${item.id}`, item);
    else if (NESTED[type]?.test(field) && value && typeof value === 'object') {
      const down = (path: string, x: unknown): void => {
        if (x && typeof x === 'object' && !Array.isArray(x) && Object.keys(x).length)
          for (const [key, y] of Object.entries(x)) down(`${path}.${key}`, y);
        else put(path, x);
      };
      down(field, value);
    } else put(field, value);
  }
  for (const [name, { ...parts }] of Object.entries(groups)) {
    if (name === 'home')
      put(name, parts['parentId'] ? `in ${parts['parentId']}` : parts['projectId']);
    else if (name === 'done')
      put(name, parts['isDone'] ? (parts['wontDoOn'] ? "won't do" : 'done') : undefined);
    else if (name === 'plan')
      // The app keeps either a day or a time.
      put(
        name,
        parts['dueWithTime']
          ? { at: parts['dueWithTime'], remind: parts['remindAt'] }
          : { day: parts['dueDay'], remind: parts['remindAt'] },
      );
    else put(name, parts);
  }
  // The sum of its subtasks, not something anybody typed in.
  if ((entity as { subTaskIds?: string[] }).subTaskIds?.length)
    delete facts['timeEstimate'];
  return facts;
};

const ADAPTERS = {
  task: 'task',
  project: 'project',
  tag: 'tag',
  note: 'note',
  simpleCounter: 'habit',
  taskRepeatCfg: 'repeat',
  section: 'section',
  issueProvider: 'provider',
  metric: 'metric',
} as const;

interface TreeNode extends Entity {
  k: MenuTreeKind;
  children?: TreeNode[];
}

/** Every entry of a part that is not a table of its own, by name. */
const unfolded = (part: string, value: unknown): Map<string, Entity> => {
  const out = new Map<string, Entity>();
  if (part === 'globalConfig') {
    for (const [name, section] of Object.entries((value as object) ?? {}))
      // Which server to use belongs to the device.
      if (name !== 'sync' && section && typeof section === 'object')
        out.set(`config:${name}`, { ...(section as object), id: name });
  } else if (part === 'boards') {
    for (const board of (value as { boardCfgs: Entity[] })?.boardCfgs ?? []) {
      out.set(`board:${board.id}`, board);
      for (const panel of (board['panels'] as Entity[]) ?? [])
        out.set(`panel:${panel.id}`, panel);
    }
  } else if (part === 'menuTree') {
    const walk = (nodes: TreeNode[]): void => {
      for (const node of nodes)
        if (node.k === MenuTreeKind.FOLDER) {
          out.set(`folder:${node.id}`, node);
          walk(node.children ?? []);
        }
    };
    const trees = value as { projectTree: TreeNode[]; tagTree: TreeNode[] } | undefined;
    for (const tree of [trees?.projectTree, trees?.tagTree]) walk(tree ?? []);
  } else if (part === 'pluginUserData' || part === 'pluginMetadata') {
    const type = part === 'pluginUserData' ? 'pluginData' : 'plugin';
    for (const entry of (value as Entity[]) ?? []) out.set(`${type}:${entry.id}`, entry);
  }
  return out;
};
const UNFOLDED = [
  'globalConfig',
  'boards',
  'menuTree',
  'pluginUserData',
  'pluginMetadata',
];

/** Lists that say something about their members. */
const LISTS = {
  project: ['backlogTaskIds', () => 'backlog'],
  section: ['taskIds', (e: Entity) => `section@${e['contextId']}`],
} as const;

export interface Difference {
  key: string;
  /** The whole entry came or went. */
  isWhole?: 'new' | 'gone';
  before: Facts;
  after: Facts;
}

const changedIds = (a?: Slice, b?: Slice): string[] => {
  if (!a || !b || a.entities === b.entities) return [];
  const ids = b.ids.filter((id) => a.entities[id] !== b.entities[id]);
  for (const id of a.ids) if (!b.entities[id]) ids.push(id);
  return ids;
};

/** What is different between two states of the running app. Cheap where nothing changed. */
export const compareStates = (was: AppPart, now: AppPart): Difference[] => {
  const out: Difference[] = [];
  const add = (key: string, a: Entity | undefined, b: Entity | undefined): void => {
    const type = key.slice(0, key.indexOf(':'));
    out.push({
      key,
      ...(a && b ? {} : { isWhole: a ? ('gone' as const) : ('new' as const) }),
      before: a ? factsOf(type, a) : {},
      after: b ? factsOf(type, b) : {},
    });
  };
  for (const [part, type] of Object.entries(ADAPTERS)) {
    const [a, b] = [was[part], now[part]] as (Slice | undefined)[];
    for (const id of changedIds(a, b)) {
      add(`${type}:${id}`, a!.entities[id], b!.entities[id]);
      const list = LISTS[part as keyof typeof LISTS];
      if (!list) continue;
      const [x, y] = [a!.entities[id], b!.entities[id]];
      const [before, after] = [x, y].map(
        (e) => new Set((e?.[list[0]] as string[]) ?? []),
      );
      const tasks = (now['task'] as Slice).entities;
      const fact = list[1]((y ?? x)!);
      for (const task of new Set([...before, ...after]))
        if (tasks[task] && before.has(task) !== after.has(task))
          out.push({
            key: `task:${task}`,
            before: before.has(task) ? { [fact]: id } : {},
            after: after.has(task) ? { [fact]: id } : {},
          });
    }
  }
  for (const part of UNFOLDED) {
    if (was[part] === now[part]) continue;
    const [a, b] = [unfolded(part, was[part]), unfolded(part, now[part])];
    for (const key of new Set([...a.keys(), ...b.keys()]))
      if (a.get(key) !== b.get(key)) add(key, a.get(key), b.get(key));
  }
  return out;
};

export interface Everything {
  /** By entry. `place` says whether it is in the archive. */
  entries: Record<string, Facts>;
  /** Tasks that no list shows. */
  lost: string[];
}

/** All facts of a whole state, the archive included. */
export const allFacts = (state: AppStateSnapshot): Everything => {
  const parts = state as unknown as AppPart;
  const entries: Record<string, Facts> = {};
  for (const [part, type] of Object.entries(ADAPTERS))
    for (const entity of Object.values((parts[part] as Slice)?.entities ?? {}))
      if (entity) entries[`${type}:${entity.id}`] = factsOf(type, entity);
  for (const part of UNFOLDED)
    for (const [key, entity] of unfolded(part, parts[part]))
      entries[key] = factsOf(key.slice(0, key.indexOf(':')), entity);
  for (const archive of ['archiveYoung', 'archiveOld'])
    for (const entity of Object.values(
      (parts[archive] as { task: Slice })?.task?.entities ?? {},
    ))
      if (entity)
        entries[`task:${entity.id}`] = { ...factsOf('task', entity), place: 'archive' };

  // Time that is on a task although it has subtasks is shown on the first of them.
  for (const slice of [
    parts['task'],
    ...['archiveYoung', 'archiveOld'].map((a) => (parts[a] as { task: Slice })?.task),
  ] as Slice[])
    for (const parent of Object.values(slice?.entities ?? {})) {
      const ids = ((parent?.['subTaskIds'] as string[]) ?? []).filter(
        (id) => slice.entities[id],
      );
      if (!ids.length) continue;
      const times = entries[`task:${parent!.id}`];
      const first = entries[`task:${ids[0]}`];
      for (const fact of Object.keys(times).filter((f) => f.startsWith('time@'))) {
        const own = ids.reduce(
          (n, id) => n - Number(entries[`task:${id}`][fact] ?? 0),
          Number(times[fact]),
        );
        if (own > 0) first[fact] = Number(first[fact] ?? 0) + own;
      }
    }

  const shown = new Set<string>();
  for (const [part, [field, nameOf]] of Object.entries(LISTS))
    for (const entity of Object.values((parts[part] as Slice)?.entities ?? {}))
      for (const id of (entity?.[field] as string[]) ?? []) {
        if (part === 'project') shown.add(id);
        const task = entries[`task:${id}`];
        if (task && !task['place']) task[nameOf(entity!)] = entity!.id;
      }
  for (const project of Object.values((parts['project'] as Slice)?.entities ?? {}))
    for (const id of (project?.['taskIds'] as string[]) ?? []) shown.add(id);
  const tasks = (parts['task'] as Slice).entities;
  for (const task of Object.values(tasks))
    for (const id of (task?.['subTaskIds'] as string[]) ?? []) shown.add(id);
  return { entries, lost: Object.keys(tasks).filter((id) => !shown.has(id)) };
};
