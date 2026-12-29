// Every single field of every kind of data, one after another: set on one device, changed on
// the other, emptied again, and changed on both at once beside its neighbour. Afterwards both
// have to have the very same thing, and in the end so do a restarted and a new device. The
// fields come from the engine's own table and from the app's settings, so that a new one is
// played without a line here. Nothing is left to chance, so a red comes back every time.
//   node tools/field-sync/checks/fields.mjs [--show]
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const file = join(HERE, '.built/device.mjs');
process.env.DEVICE = file;
process.env.TZ ??= 'Europe/Berlin';
const { boot, close, newDisk, Server, providerOf, out } =
  await import('../review/lib.mjs');
const { makeActions } = await import('../review/actions.mjs');
const { rng } = await import('../review/fuzz-lib.mjs');
const { makeMoreActions } = await import('./more-actions.mjs');
const extra = await import(`${file}?A`);
const { SCHEMA, plugins, IssueProviderActions } = extra;
const t0 = Date.now();
const red = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

/** Where each kind sits in the state, and how one of its entries is changed. */
const KINDS = {
  task: ['tasks', (d, id, changes) => d.A.updateTask({ task: { id, changes } })],
  project: [
    'projects',
    (d, id, changes) => d.A.project.updateProject({ project: { id, changes } }),
  ],
  tag: ['tag', (d, id, changes) => d.A.tag.updateTag({ tag: { id, changes } })],
  note: ['note', (d, id, changes) => d.A.note.updateNote({ note: { id, changes } })],
  habit: [
    'simpleCounter',
    (d, id, changes) =>
      d.A.counter.updateSimpleCounter({ simpleCounter: { id, changes } }),
  ],
  repeat: [
    'taskRepeatCfg',
    (d, id, changes) =>
      d.A.repeat.updateTaskRepeatCfg({ taskRepeatCfg: { id, changes } }),
  ],
  section: [
    'section',
    (d, id, changes) => d.A.section.updateSection({ section: { id, changes } }),
  ],
  metric: [
    'metric',
    (d, id, changes) => d.A.metric.updateMetric({ metric: { id, changes } }),
  ],
  provider: [
    'issueProvider',
    (d, id, changes) =>
      IssueProviderActions.updateIssueProvider({ issueProvider: { id, changes } }),
  ],
  board: [
    'boards',
    (d, id, changes) =>
      d.A.boards.updateBoard({ id, updates: { ...entry(d, 'board', id), ...changes } }),
  ],
  panel: [
    'boards',
    (d, id, changes) =>
      d.A.boards.updatePanelCfg({
        panelCfg: { ...entry(d, 'panel', id), ...changes },
      }),
  ],
};
/** Has an action of its own that also moves other things, or points at something. */
const ELSEWHERE = {
  task: /^(projectId|parentId|nestedUnderId|repeatCfgId|issueProviderId|dueDay|dueWithTime|remindAt)$/,
  note: /^(projectId|isPinnedToToday)$/,
  repeat: /^projectId$/,
  section: /^context/,
  project: /^isArchived$/,
  metric: /^focusSessions$/,
};
const PROVIDER_FIELDS = ['name', 'color', 'icon', 'isEnabled', 'defaultNote', 'host'];
/** A field that has to keep its shape. */
const today = new Date().toLocaleDateString('sv');
const SHAPES = {
  tagIds: (n) => [`tag-${n}`],
  attachments: (n) => [{ id: `att-${n}`, title: `Link ${n}`, type: 'LINK', path: 'x' }],
  timeSpentOnDay: (n) => ({ [today]: n * 60_000 }),
  countOnDay: (n) => ({ [today]: n }),
  subTaskTemplates: (n) => [{ title: `Step ${n}`, notes: '', timeEstimate: n }],
  deletedInstanceDates: (n) => [`2026-01-0${n}`],
  advancedCfg: (n) => ({ worklogExportSettings: { separateWorkBy: `x${n}` } }),
  theme: (n) => ({ primary: `#00000${n}`, isAutoContrast: n % 2 === 0 }),
  issueIntegrationCfgs: (n) => ({ GITHUB: { repo: `r${n}` } }),
  issueLastSyncedValues: (n) => ({ title: `T${n}` }),
  projectIds: (n) => [`p${n}`],
  includedTagIds: (n) => [`t${n}`],
  excludedTagIds: (n) => [`t${n}`],
  reflections: (n) => [{ text: `Thought ${n}`, created: 1700000000000 + n }],
  // The app works out the hour from this one.
  startOfNextDayTime: (n) => `0${n}:00`,
  streakWeekDays: (n) => ({ [n % 7]: true }),
};
let count = 0;
const valueFor = (field, was, n) => {
  if (SHAPES[field]) return SHAPES[field](n);
  if (typeof was === 'boolean' || /^(is|should|skip|disable)[A-Z]|day$/.test(field))
    return n % 2 === 1 ? !was : !!was;
  if (typeof was === 'number') return was + n;
  if (Array.isArray(was)) return [`x${n}`];
  if (was && typeof was === 'object') return { ...was, [`extra${n}`]: n };
  return `${field} ${++count}`;
};
const list = (d, kind) => {
  const s = d.state()[KINDS[kind][0]];
  if (kind === 'board') return s.boardCfgs;
  if (kind === 'panel') return s.boardCfgs.flatMap((b) => b.panels);
  return s.ids.map((x) => s.entities[x]).filter(Boolean);
};
const entry = (d, kind, id) => list(d, kind).find((x) => x.id === id);

const server = new Server();
const disks = {};
const dev = {};
const use = (n) => (globalThis.indexedDB = disks[n].idb);
const start = async (n, isNew) => {
  disks[n] ??= newDisk();
  use(n);
  dev[n] = await boot(disks[n], { name: n, hasMeaningful: () => !isNew });
  dev[n].prov = providerOf(server, 1);
  dev[n].svc = dev[n].syncService();
  await dev[n].engine._rowsReady;
  dev[n].dispatch(
    dev[n].A.appState.setTodayString({ todayStr: today, startOfNextDayDiffMs: 0 }),
  );
};
const settle = async (n) => {
  use(n);
  await dev[n].handler.whenLocalOperationsSettled();
  await dev[n].engine.flush();
};
const sync = async (n) => {
  await settle(n);
  await dev[n].svc._exchange(dev[n].prov);
};
const act = async (n, action) => {
  use(n);
  dev[n].dispatch(action);
  await settle(n);
  // The next one's stamp has to be later.
  await wait(2);
};
/** Order of the names in an object says nothing; nothing and "not there" show the same. */
const text = (x) =>
  JSON.stringify(x, (_k, v) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v)
            .filter(([, y]) => y !== undefined && y !== null)
            .sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : v,
  ) ?? 'nothing';
const same = (a, b) => text(a) === text(b);
const short = (x) => text(x).slice(0, 90);

/** Everything on a device that goes to the others. */
const whole = (d) => {
  const lines = {};
  const s = d.state();
  for (const kind in KINDS)
    for (const x of list(d, kind))
      for (const f in x) {
        const rule = SCHEMA[kind][f];
        // The app makes this tag on every device by itself.
        if (x.id === 'TODAY' && f === 'created') continue;
        if (/^(device|view|derived)$/.test(rule ?? '')) continue;
        lines[`${kind} ${x.id} ${f}`] = text(x[f]);
      }
  for (const c in s.globalConfig)
    if (c !== 'sync')
      for (const f in s.globalConfig[c] ?? {})
        lines[`setting ${c}.${f}`] = text(s.globalConfig[c][f]);
  lines['plugin data'] = text(s.pluginUserData);
  lines['plugins'] = text(s.pluginMetadata);
  lines['menu'] = text(s.menuTree);
  lines['time'] = text(s.timeTracking);
  for (const k in lines)
    if (/^(null|""|\[\]|\{\}|nothing)$/.test(lines[k])) delete lines[k];
  return lines;
};
const compare = (what, a, b) => {
  const [x, y] = [whole(dev[a]), whole(dev[b])];
  let n = 0;
  for (const k of new Set([...Object.keys(x), ...Object.keys(y)]))
    if (x[k] !== y[k] && n++ < 5)
      red.push(
        `${what}: ${k} is ${(x[k] ?? 'nothing').slice(0, 80)} on ${a} and ${(y[k] ?? 'nothing').slice(0, 80)} on ${b}`,
      );
};

let played = 0;
try {
  await start('A', true);
  await start('B', true);
  await sync('A');
  await sync('B');
  use('A');
  const R = rng(4711);
  const actions = { ...makeActions(R), ...makeMoreActions(R, extra) };
  for (const name of [
    'addProject',
    'addTag',
    'addTask',
    'addTask',
    'addNote',
    'addHabit',
    'addSection',
    'addBoard',
    'addFolder',
    'repeat',
    'addProvider',
    'metric',
  ]) {
    let said;
    for (let i = 0; i < 20 && !said; i++) said = await actions[name](dev.A);
    if (!said) red.push(`"${name}" can't be played any more`);
    await settle('A');
  }
  // What the fields point at has to be there.
  for (const n of [1, 2, 3])
    await act(
      'A',
      dev.A.A.tag.addTag({ tag: { ...dev.A.D.tag, id: `tag-${n}`, title: `Tag ${n}` } }),
    );
  await act(
    'A',
    plugins.upsertPluginUserData({ pluginUserData: { id: 'plugin-1', data: 'a' } }),
  );
  await act(
    'A',
    plugins.upsertPluginMetadata({
      pluginMetadata: { id: 'plugin-1', isEnabled: true },
    }),
  );
  await sync('A');
  await sync('B');
  compare('at the start', 'A', 'B');

  const fields = [];
  for (const kind in KINDS) {
    const x = list(dev.A, kind).findLast(
      (e) => !/^(TODAY|INBOX_PROJECT|EM_|KANBAN|tag-)/.test(e.id),
    );
    if (!x) {
      red.push(`there is no ${kind} to change`);
      continue;
    }
    const names =
      kind === 'provider'
        ? PROVIDER_FIELDS
        : Object.entries(SCHEMA[kind])
            .filter(([, rule]) => !/^(id|derived|device|view)$/.test(rule))
            .map(([f]) => f)
            .filter((f) => !ELSEWHERE[kind]?.test(f));
    names.forEach((f, i) =>
      fields.push({
        name: `${kind}.${f}`,
        rule: SCHEMA[kind][f],
        get: (d) => entry(d, kind, x.id)?.[f],
        set: (d, v) => KINDS[kind][1](d, x.id, { [f]: v }),
        field: f,
        kind,
        next: names[(i + 1) % names.length],
      }),
    );
  }
  for (const [section, cfg] of Object.entries(dev.A.state().globalConfig)) {
    if (section === 'sync') continue;
    const names = Object.keys(cfg ?? {});
    names.forEach((f, i) =>
      fields.push({
        name: `setting ${section}.${f}`,
        get: (d) => d.state().globalConfig[section]?.[f],
        set: (d, v) =>
          d.A.config.updateGlobalConfigSection({
            sectionKey: section,
            sectionCfg: { [f]: v },
          }),
        field: f,
        kind: section,
        next: names[(i + 1) % names.length],
      }),
    );
  }
  const by = Object.fromEntries(fields.map((f) => [`${f.kind}.${f.field}`, f]));
  const seen = (f, what, expected) => {
    for (const n of ['A', 'B'])
      if (!same(f.get(dev[n]), expected))
        red.push(
          `${f.name}, ${what}: ${n} shows ${short(f.get(dev[n]))} instead of ${short(expected)}`,
        );
  };
  const both = async (first = 'A') => {
    const second = first === 'A' ? 'B' : 'A';
    for (const n of [first, second, first]) await sync(n);
  };
  for (const f of fields) {
    played++;
    const was = f.get(dev.A);
    for (const [n, who] of [
      [1, 'A'],
      [2, 'B'],
    ]) {
      await act(who, f.set(dev[who], valueFor(f.field, was, n)));
      const mine = f.get(dev[who]);
      await both(who);
      seen(f, `changed on ${who}`, mine);
    }
    // Both at once: each its own field, unless the two only make sense together.
    const g = by[`${f.kind}.${f.next}`];
    const isOne = /^startOfNextDay/.test(f.field) && /^startOfNextDay/.test(f.next);
    if (g && g !== f && !isOne && !(f.rule?.startsWith('with') && f.rule === g.rule)) {
      await act('A', f.set(dev.A, valueFor(f.field, was, 3)));
      const a = f.get(dev.A);
      await act('B', g.set(dev.B, valueFor(g.field, g.get(dev.B), 3)));
      const b = g.get(dev.B);
      await both();
      seen(f, `while B changed ${g.field}`, a);
      seen(g, `while A changed ${f.field}`, b);
    }
    // Back to what it was, which is empty for most of them.
    await act('A', f.set(dev.A, was));
    const end = f.get(dev.A);
    await both();
    seen(f, 'put back', end);
    if (red.length > 12) break;
  }
  compare('at the end', 'A', 'B');
  for (const n of ['A', 'B']) {
    await settle(n);
    const before = whole(dev[n]);
    await close(dev[n], n === 'A');
    await start(n, false);
    const after = whole(dev[n]);
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)]))
      if (before[k] !== after[k])
        red.push(
          `a restart of ${n} changes ${k}: ${before[k]?.slice(0, 80)} | ${after[k]?.slice(0, 80)}`,
        );
  }
  await start('C', true);
  await sync('C');
  compare('a new device', 'A', 'C');
} catch (e) {
  red.push(`stopped: ${String(e?.stack ?? e).slice(0, 600)}`);
}
if (red.length) out([...new Set(red)].slice(0, 25).join('\n'));
out(
  `${red.length ? 'RED' : 'GREEN'} fields: ${played} fields, ${Math.round((Date.now() - t0) / 1000)} s`,
);
process.exit(red.length ? 1 : 0);
