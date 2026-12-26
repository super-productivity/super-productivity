import { out, boot, newDisk, Server, providerOf, wait } from './lib.mjs';
export const rng = (seed) => {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};
const IGNORED = new Set([
  'modified',
  'currentTaskId',
  'selectedTaskId',
  'lastCurrentTaskId',
  'taskDetailTargetPanel',
  'isDataLoaded',
  'updated',
]);
export const clean = (x, key) => {
  if (Array.isArray(x)) return x.map((y) => clean(y));
  if (x && typeof x === 'object') {
    const o = {};
    for (const k of Object.keys(x).sort()) {
      if (IGNORED.has(k)) continue;
      const v = clean(x[k], k);
      if (v === undefined) continue;
      o[k] = v;
    }
    return o;
  }
  return x;
};
/** What a person can see: the state without the archive, and the archive's tasks. */
export const view = (d) => {
  const s = d.state();
  const v = {};
  const ents = (slice, name, fn = (e) => e) => {
    for (const id of slice.ids) v[`${name}:${id}`] = clean(fn(slice.entities[id]));
  };
  const noEmpty = (o) => Object.fromEntries(Object.entries(o ?? {}).filter(([, n]) => n));
  const taskView = (t) => ({
    ...t,
    timeEstimate: t.subTaskIds?.length ? undefined : t.timeEstimate,
    tagIds: [...(t.tagIds ?? [])].sort(),
    timeSpentOnDay: noEmpty(t.timeSpentOnDay),
    dueDay: t.dueDay || undefined,
    dueWithTime: t.dueWithTime || undefined,
    remindAt: t.remindAt || undefined,
    attachments: t.attachments ?? [],
    subTasks: undefined,
    reminderId: undefined,
  });
  ents(s.tasks, 'task', taskView);
  ents(s.projects, 'project');
  // Which tasks are on today is worked out from their dates; the list only orders them.
  const isToday = (id) => {
    const t = s.tasks.entities[id];
    return (
      t &&
      (t.dueWithTime
        ? d.D.day(new Date(t.dueWithTime)) === d.today
        : t.dueDay === d.today)
    );
  };
  ents(s.tag, 'tag', (t) =>
    t.id === 'TODAY'
      ? { ...t, created: undefined, taskIds: undefined, order: t.taskIds.filter(isToday) }
      : t,
  );
  ents(s.note, 'note');
  v['note order'] = clean(s.note.todayOrder);
  ents(s.section, 'section');
  ents(s.simpleCounter, 'habit', (c) => ({
    ...c,
    isOn: undefined,
    countOnDay: noEmpty(c.countOnDay),
  }));
  ents(s.taskRepeatCfg, 'repeat', (c) => ({
    ...c,
    tagIds: [...c.tagIds].sort(),
    deletedInstanceDates: c.deletedInstanceDates?.length
      ? [...c.deletedInstanceDates].sort()
      : undefined,
  }));
  ents(s.metric, 'metric');
  for (const k of ['projects', 'tag', 'section', 'simpleCounter', 'taskRepeatCfg'])
    v[`order ${k}`] = [...s[k].ids];
  const drop = (o) => Object.fromEntries(Object.entries(o).filter(([, x]) => x.length));
  v['planner'] = drop(
    Object.fromEntries(
      Object.entries(s.planner.days).map(([k, x]) => [
        k,
        x.filter((id) => s.tasks.entities[id]?.dueDay === k),
      ]),
    ),
  );
  v['boards'] = clean(s.boards.boardCfgs);
  v['menuTree'] = clean({
    projectTree: s.menuTree.projectTree,
    tagTree: s.menuTree.tagTree,
  });
  v['config'] = clean(s.globalConfig);
  const tt = {};
  const eat = (part) => {
    for (const kind of ['project', 'tag'])
      for (const [ctx, days] of Object.entries(part?.[kind] ?? {}))
        for (const [day, data] of Object.entries(days))
          if (Object.values(data).some((x) => x))
            tt[`${kind}:${ctx}:${day}`] = clean(noEmpty(data));
  };
  eat(d.disk.old?.timeTracking);
  eat(d.disk.young?.timeTracking);
  eat(s.timeTracking);
  v['tt'] = tt;
  const seen = new Set();
  for (const part of [d.disk.young, d.disk.old])
    for (const id of part?.task.ids ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      const t = part.task.entities[id];
      if (!t) continue;
      const x = clean(taskView(t));
      delete x._hideSubTasksMode;
      x.doneOn = x.doneOn ? 'some time' : undefined;
      v[`archived:${id}`] = clean(x);
    }
  return v;
};
/** Lists that only order what the dates say: compared by what is in both. */
export const alike = (a, b) => {
  const [x, y] = [structuredClone(a), structuredClone(b)];
  const both = (p, q) => {
    const [m, n] = [new Set(p), new Set(q)];
    return [(p ?? []).filter((i) => n.has(i)), (q ?? []).filter((i) => m.has(i))];
  };
  for (const day of new Set([...Object.keys(x.planner), ...Object.keys(y.planner)]))
    [x.planner[day], y.planner[day]] = both(x.planner[day], y.planner[day]);
  [x['tag:TODAY'].order, y['tag:TODAY'].order] = both(
    x['tag:TODAY'].order,
    y['tag:TODAY'].order,
  );
  return [x, y];
};
export const diff = (a, b, path = '') => {
  const r = [];
  const walk = (x, y, p) => {
    if (r.length > 60) return;
    if (JSON.stringify(x) === JSON.stringify(y)) return;
    if (
      x &&
      y &&
      typeof x === 'object' &&
      typeof y === 'object' &&
      !Array.isArray(x) &&
      !Array.isArray(y)
    ) {
      for (const k of new Set([...Object.keys(x), ...Object.keys(y)]))
        walk(x[k], y[k], `${p}.${k}`);
      return;
    }
    r.push(
      `${p}: ${JSON.stringify(x)?.slice(0, 220)} | ${JSON.stringify(y)?.slice(0, 220)}`,
    );
  };
  walk(a, b, path);
  return r;
};
