import { out } from './lib.mjs';
import { replay, tree, useModule } from './replay.mjs';
import { rng, view, diff } from './fuzz-lib.mjs';
// node campaign.mjs from to length seconds [kinds] [module]
const [
  ,
  ,
  from,
  to,
  length = '30',
  seconds = '100',
  kinds = '',
  module = './device.mjs',
] = process.argv;
useModule(module);
const t0 = Date.now();
const left = () => Number(seconds) * 1000 - (Date.now() - t0);
export const generate = (seed) => {
  const R = rng(seed);
  const pick = (a) => a[Math.floor(R() * a.length)];
  const tasks = ['T1', 'T2'];
  const lines = [
    'A addTask T1 in INBOX_PROJECT',
    'A addTask T2 in INBOX_PROJECT',
    'A syncs',
    'B syncs',
  ];
  const projects = ['INBOX_PROJECT'];
  const tags = [];
  let n = 2;
  const make = {
    addTask: () => {
      const id = `T${++n}`;
      tasks.push(id);
      return `addTask ${id} in ${pick(projects)} today=${R() < 0.4}`;
    },
    addSub: () => {
      const p = pick(tasks);
      const id = `S${++n}`;
      tasks.push(id);
      return `addSub ${id} to ${p}`;
    },
    title: () => `title ${pick(tasks)}`,
    done: () => `done ${pick(tasks)} -> ${R() < 0.7}`,
    spent: () => `spent ${pick(tasks)}`,
    archive: () => `archive ${pick(tasks)}`,
    restore: () => `restore ${pick(tasks)}`,
    editArchived: () => `editArchived ${pick(tasks)} title`,
    delete: () => `delete ${pick(tasks)}`,
    'delete+undo': () => `delete+undo ${pick(tasks)}`,
    toMain: () => `toMain ${pick(tasks)}`,
    toSub: () => `toSub ${pick(tasks)} -> ${pick(tasks)}`,
    moveSub: () => `moveSub ${pick(tasks)} src -> ${pick(tasks)}`,
    addProject: () => {
      const id = `P${++n}`;
      projects.push(id);
      return `addProject ${id}`;
    },
    deleteProject: () =>
      projects.length > 1 ? `deleteProject ${pick(projects.slice(1))}` : undefined,
    moveProject: () => `moveProject ${pick(tasks)} -> ${pick(projects)}`,
    addTag: () => {
      const id = `G${++n}`;
      tags.push(id);
      return `addTag ${id}`;
    },
    deleteTag: () => (tags.length ? `deleteTag ${pick(tags)}` : undefined),
    tag: () => (tags.length ? `tag ${pick(tasks)} with ${pick(tags)}` : undefined),
    untag: () => (tags.length ? `untag ${pick(tasks)} of ${pick(tags)}` : undefined),
    plan: () => `plan ${pick(tasks)} on ${pick([0, 1, 2])}`,
    schedule: () => `schedule ${pick(tasks)} at ${pick([1, 5, 30])}`,
    unschedule: () => `unschedule ${pick(tasks)}`,
    restartA: () => 'restart',
  };
  const weight = {
    addTask: 2,
    addSub: 5,
    archive: 5,
    restore: 4,
    delete: 3,
    done: 1,
    restartA: 2,
  };
  const allowed = kinds ? kinds.split(',') : Object.keys(make);
  const bag = allowed.flatMap((k) => Array(weight[k] ?? 1).fill(k));
  for (let i = 0; i < Number(length); i++) {
    const d = pick(['A', 'B']);
    const x = R();
    if (x < 0.22) {
      lines.push(`${d} syncs`);
      continue;
    }
    if (x < 0.27) {
      lines.push('A syncs', 'B syncs', 'A syncs');
      continue;
    }
    const text = make[pick(bag)]();
    if (!text) continue;
    lines.push(
      text === 'restart'
        ? `${d} ${pick(['closed', 'killed'])} and started`
        : `${d} ${text}`,
    );
  }
  // everything is archived or deleted at the end, on one device
  const all = pick(['archiveAll', 'archiveAll', 'none', 'deleteAll']);
  lines.push('A syncs', 'B syncs', 'A syncs', 'B syncs');
  if (all !== 'none') lines.push(`${pick(['A', 'B'])} ${all}`);
  return lines;
};
export const judge = async (lines) => {
  const r = await replay(lines);
  const found = r.found.filter(
    (f) => !/\.archived:\w+\.(parentId|subTaskIds|timeEstimate|remindAt)/.test(f),
  );
  const { dev } = r;
  const last = lines.at(-1);
  if (/archiveAll|deleteAll/.test(last))
    for (const n of ['A', 'B', 'C'])
      for (const t of Object.values(dev[n].state().tasks.entities))
        if (t) found.push(`${n} STILL LISTED after ${last.slice(2)}: ${t.title}`);
  for (const n of ['A', 'B', 'C']) {
    const e = dev[n].state().tasks.entities;
    for (const part of [dev[n].disk.young, dev[n].disk.old])
      for (const id of part?.task.ids ?? [])
        if (e[id]) found.push(`${n} IN LIST AND ARCHIVE: ${id}`);
    if (dev[n].errors.length) found.push(`${n} ERROR ${dev[n].errors[0]}`);
  }
  return found;
};
const kindOf = (f) =>
  f
    .replace(/[TSPG]\d+/g, '#')
    .replace(/\d{4}-\d\d-\d\d/g, 'day')
    .split(/: /)[0]
    .slice(0, 60);
const main = async () => {
  const seen = new Map();
  let runs = 0;
  for (let seed = Number(from); seed <= Number(to) && left() > 0; seed++) {
    let lines = generate(seed);
    let found;
    try {
      found = await judge(lines);
    } catch (e) {
      out(`seed ${seed} THREW ${e?.stack?.split('\n').slice(0, 6).join('\n')}`);
      continue;
    }
    runs++;
    if (!found.length) continue;
    const kind = [...new Set(found.map(kindOf))].sort()[0];
    const last = lines.at(-1);
    const isBad = async (ls) => {
      try {
        return (await judge(ls)).some((f) => kindOf(f) === kind);
      } catch {
        return false;
      }
    };
    let size = Math.ceil(lines.length / 2);
    while (size >= 1 && left() > 0) {
      let changed = false;
      for (let i = 0; i < lines.length && left() > 0; ) {
        const less = [...lines.slice(0, i), ...lines.slice(i + size)];
        if (less.length && (await isBad(less))) {
          lines = less;
          changed = true;
        } else i += size;
      }
      if (size === 1 && !changed) break;
      size = size === 1 ? 1 : Math.ceil(size / 2);
    }
    const shape = lines.map((l) => l.trim().replace(/[TSPG]\d+/g, '#')).join(' / ');
    seen.set(shape, (seen.get(shape) ?? 0) + 1);
    if (seen.get(shape) > 1) continue;
    out(`== seed ${seed} (${lines.length} lines)`);
    out(lines.map((l) => '   ' + l.trim()).join('\n'));
    out(
      (await judge(lines))
        .slice(0, 5)
        .map((f) => '   => ' + f.slice(0, 260))
        .join('\n'),
    );
  }
  out(`${runs} runs in ${Math.round((Date.now() - t0) / 1000)} s`);
};
try {
  await main();
} catch (e) {
  out(e?.stack ?? e);
}
process.exit(0);
