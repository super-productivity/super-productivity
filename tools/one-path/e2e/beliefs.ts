import { State } from './device';

/** What an assistant was told, against what is there. */
export interface Drift {
  kind: string;
  id: string;
  field: string;
  told?: unknown;
  real?: unknown;
  /** What it belongs to: if that stayed because the assistant was refused, so did this. */
  owners?: string[];
}

const FIELDS = [
  'title',
  'notes',
  'isDone',
  'projectId',
  'tagIds',
  'dueDay',
  'dueWithTime',
  'deadlineDay',
  'timeSpentOnDay',
  'subTaskIds',
  'parentId',
  'content',
  'isPinnedToToday',
  'timeEstimate',
];
const isEmpty = (v: any): boolean =>
  !v || (typeof v === 'object' && !Object.keys(v).length);
const text = (v: any): string =>
  isEmpty(v)
    ? ''
    : JSON.stringify(
        Array.isArray(v)
          ? [...v].sort()
          : v && typeof v === 'object'
            ? Object.entries(v).sort()
            : v,
      );

const listsOf = (s: State): Record<string, any> => ({
  task: s.task.entities,
  archived: { ...s.archiveOld?.task?.entities, ...s.archiveYoung?.task?.entities },
  project: s.project.entities,
  tag: s.tag.entities,
  note: s.note.entities,
  repeat: s.taskRepeatCfg.entities,
});

export const drift = (told: State, real: State): Drift[] => {
  const out: Drift[] = [];
  const [a, b] = [listsOf(told), listsOf(real)];
  for (const kind of Object.keys(a))
    for (const id of new Set([...Object.keys(a[kind]), ...Object.keys(b[kind])])) {
      const [x, y] = [a[kind][id], b[kind][id]];
      if (!x || !y) {
        // Hidden system entries, archived projects and tasks that come with the day are not told.
        if (kind === 'project' && y?.isArchived) continue;
        if (!x && kind === 'tag' && /^(TODAY|EM_|KANBAN)/.test(id)) continue;
        if (!y && x.isNotAddedYet) continue;
        const { projectId, parentId } = x ?? y;
        out.push({
          kind,
          id,
          field: x ? 'only told' : 'not told',
          owners: [projectId, parentId],
        });
        continue;
      }
      for (const field of FIELDS)
        if (text(x[field]) !== text(y[field]))
          out.push({ kind, id, field, told: x[field], real: y[field] });
    }
  return out;
};

/** What of this call can't be found in what the assistant sees afterwards. */
export const missing = (tool: string, args: any, s: State): string[] => {
  const l = listsOf(s);
  const out: string[] = [];
  const need = (isThere: unknown, what: string): void => {
    if (!isThere) out.push(`${tool} ${what}`);
  };
  const by = (list: any, title: string): any =>
    Object.values<any>(list).find((e) => (e.title ?? e.content) === title);
  const has = (entry: any, wanted: any): boolean =>
    !!entry &&
    Object.entries(wanted).every(([k, v]) => k === 'id' || text(entry[k]) === text(v));
  switch (tool) {
    case 'create_tasks':
      for (const t of args.tasks) need(has(by(l.task, t.title), t), t.title);
      break;
    case 'edit_tasks':
      for (const t of args.tasks) need(has(l.task[t.id], t), t.id);
      break;
    case 'delete_tasks':
      for (const id of args.ids) need(!l.task[id], id);
      break;
    case 'archive_tasks':
      for (const id of args.ids) need(!l.task[id] && l.archived[id], id);
      break;
    case 'restore_tasks':
      for (const id of args.ids) need(l.task[id] && !l.archived[id], id);
      break;
    case 'track_time':
      need(
        Object.values<any>(l.task[args.id]?.timeSpentOnDay ?? {}).some(
          (ms) => ms >= args.duration,
        ),
        args.id,
      );
      break;
    case 'change_project':
    case 'change_tag':
    case 'notes': {
      const list = tool === 'notes' ? l.note : tool === 'change_tag' ? l.tag : l.project;
      const { id, isDelete, ...wanted } = args;
      if (isDelete) need(!list[id], id);
      else
        need(
          has(id ? list[id] : by(list, args.title ?? args.content), wanted),
          id ?? 'new',
        );
      break;
    }
    case 'repeating_tasks':
      if (!args.id)
        need(
          Object.values<any>(l.repeat).some((r) => r.isWaiting),
          'new',
        );
  }
  return out;
};

/** Every entry the assistant was told about because it didn't come out as asked. */
export const problemIds = (heard: { answer: any }[]): Set<string> => {
  const ids = new Set<string>();
  for (const { answer } of heard) {
    const lists = [
      answer?.problems,
      ...(answer?.earlierChanges ?? []).map((r: any) => r.problems),
    ];
    for (const list of lists) for (const p of list ?? []) if (p.id) ids.add(p.id);
  }
  return ids;
};

/** Which fields of which entries the assistant has set itself. */
export const asks = (all: Map<string, Set<string>>, tool: string, args: any): void => {
  const add = (id: string, fields: string[]): void => {
    all.set(id, new Set([...(all.get(id) ?? []), ...fields]));
  };
  for (const t of args.tasks ?? []) if (t.id) add(t.id, Object.keys(t));
  for (const id of args.ids ?? []) add(id, ['only told', 'not told']);
  // Time adds up with what the person has tracked, unless it is set.
  if (tool === 'track_time') add(args.id, args.isSet ? ['timeSpentOnDay'] : []);
  else if (args.id)
    add(args.id, [...Object.keys(args), ...(args.isDelete ? ['not told'] : [])]);
};
export const isAskedFor = (all: Map<string, Set<string>>, d: Drift): boolean =>
  !!all.get(d.id)?.has(d.field);

/**
 * The app removes an untouched copy of a repeating task from an earlier day once a newer one is
 * there (task-repeat-cleanup.effects.ts). It does so with an ordinary second device, too.
 */
export const isCleanedUp = (d: Drift, told: State, real: State): boolean => {
  if (d.kind !== 'task' || d.field !== 'only told') return false;
  const old = told.task.entities[d.id];
  return (
    !!old.repeatCfgId &&
    !old.isDone &&
    !old.timeSpent &&
    !old.isWaiting &&
    [real.task.entities, real.archiveYoung.task.entities].some((list) =>
      Object.values<any>(list).some(
        (t) => t.repeatCfgId === old.repeatCfgId && t.created > old.created,
      ),
    )
  );
};

export const isTold = (told: Set<string>, d: Drift): boolean =>
  [d.id, ...(d.owners ?? [])].some((id) => told.has(id));

/** What the person did offline, and what of it no device has any more at the end. */
export const ownChanges = (
  before: State,
  touched: State,
  end: State,
): { own: number; lost: string[] } => {
  const [then, now] = [listsOf(touched), listsOf(end)];
  const find = (lists: Record<string, any>, kind: string, id: string): any =>
    lists[kind][id] ??
    (kind === 'task' ? lists.archived[id] : kind === 'archived' ? lists.task[id] : null);
  const all = drift(before, touched);
  const lost = all
    .filter(({ kind, id, field }) => {
      const [mine, left] = [find(then, kind, id), find(now, kind, id)];
      if (field === 'only told')
        return kind !== 'archived' && !!now[kind][id] && !then[kind][id];
      if (!left) return true;
      if (field === 'not told') return false;
      if (field === 'timeSpentOnDay')
        return Object.entries<any>(mine[field] ?? {}).some(
          ([day, ms]) => (left[field]?.[day] ?? 0) < ms,
        );
      if (field === 'subTaskIds')
        return (mine[field] ?? []).some((x: string) => !left[field]?.includes(x));
      return text(mine[field]) !== text(left[field]);
    })
    .map(({ kind, id, field }) => {
      const e = find(then, kind, id) ?? listsOf(before)[kind][id];
      return `${field} of ${e?.title ?? e?.content ?? id}`;
    });
  return { own: all.length, lost: [...new Set(lost)].sort() };
};
