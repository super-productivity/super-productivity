// Did your data come through whole? Compares two backups of Super Productivity: the one you
// put in, and the one that another device gave back.
//   node tools/field-sync/own-test/compare-backup.mjs <before.json> <after.json>
// It prints counts and the names of fields, never what is in them. It reads only these two
// files, writes nothing and sends nothing.
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

/** Different for a reason, and nothing of yours is lost: which field, how, and why. */
export const EXPECTED = [
  [/\.modified$/, /./, 'when it was changed last is worked out anew'],
  [/^settings\.sync(\.|$)/, /./, 'which server to use stays on each device'],
  [/^settings\./, /^(was empty|new)$/, 'a setting that is newer than the backup'],
  [/^archive\./, /./, 'the app moves old tasks there by itself'],
  [/^plugin$/, /^new$/, 'comes with the app'],
  [
    /^issue provider\.plugin(Id|Config)/,
    /^was empty$/,
    'the app has made a plugin of it',
  ],
  [/^project \(inbox\)$/, /^new$/, 'every account has one'],
  [/\(copy of a repeating task\)$/, /./, "the app made today's copy of a repeating task"],
  [
    /^repeating task\.lastTaskCreation(Day)?$/,
    /./,
    "the app made today's copy of a repeating task",
  ],
  [
    /\(moved to its first subtask\)/,
    /./,
    'time on a task with subtasks is shown on the first of them',
  ],
  [
    /\(old field\)$/,
    /^empty now$/,
    'a field of an old version that this one does not know',
  ],
  [/^board section\.projectIds$/, /^was empty$/, 'a newer way to say "all projects"'],
  [
    /\(of a task that is gone\)$/,
    /^empty now$/,
    'the app repairs that when a backup is put in',
  ],
  [/\.tagIds$/, /^in another order$/, 'the tags of a task are kept without an order'],
  [/^planned day \(past\)$/, /./, 'the plan of a day that is over'],
];

/** The fields that this version of the app has, from the table of the sync engine. */
const FIELDS = (() => {
  const text = readFileSync(
    new URL('../../../src/app/field-sync/core/field-rules.ts', import.meta.url),
    'utf8',
  );
  const of = (name) =>
    new Set(
      [
        ...new RegExp(`const ${name} = \\{([^]*?)\\n\\}`)
          .exec(text)[1]
          .matchAll(/^ {2}(\w+):/gm),
      ].map((m) => m[1]),
    );
  const work = [...of('work')];
  const task = of('TASK');
  return {
    task,
    'archived task': task,
    project: new Set([...of('PROJECT'), ...work]),
    tag: new Set([...of('TAG'), ...work]),
    note: of('NOTE'),
    habit: of('HABIT'),
    'repeating task': of('REPEAT'),
    section: of('SECTION'),
    board: of('BOARD'),
    'board section': of('PANEL'),
    metric: of('METRIC'),
  };
})();

const isPlain = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
/** Not there, empty, no and none say the same to the app. */
const isNothing = (x) =>
  x === undefined ||
  x === null ||
  x === false ||
  x === '' ||
  x === 0 ||
  (typeof x === 'object' && !Object.keys(x).length);
const isSame = (a, b) => {
  if (a === b || (isNothing(a) && isNothing(b))) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((x, i) => isSame(x, b[i]));
  if (!isPlain(a) || !isPlain(b)) return false;
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every((k) =>
    isSame(a[k], b[k]),
  );
};

/** Every entry of a backup by kind and id. */
const entriesOf = (backup) => {
  const s = backup.data ?? backup;
  const kinds = {};
  const kind = (name) => (kinds[name] ??= new Map());
  const table = (name, slice) => {
    const map = kind(name);
    for (const e of Object.values(slice?.entities ?? {})) if (e) map.set(e.id, e);
  };
  const list = (name, items) => {
    const map = kind(name);
    for (const e of items ?? []) if (e) map.set(e.id, e);
  };
  table('task', s.task);
  table('archived task', s.archiveYoung?.task ?? s.taskArchive);
  table('archived task', s.archiveOld?.task);
  table('project', s.project);
  table('tag', s.tag);
  table('note', s.note);
  table('habit', s.simpleCounter);
  table('repeating task', s.taskRepeatCfg);
  table('section', s.section);
  table('issue provider', s.issueProvider);
  table('metric', s.metric);
  list(
    'board',
    s.boards?.boardCfgs?.map(({ panels, ...board }) => ({
      ...board,
      sectionIds: panels?.map((p) => p.id),
    })),
  );
  list(
    'board section',
    s.boards?.boardCfgs?.flatMap(({ panels }) => panels ?? []),
  );
  list('plugin data', s.pluginUserData);
  list('plugin', s.pluginMetadata);
  // Nothing writes these any more, but an old account can still have some.
  list('old reminder', Array.isArray(s.reminders) ? s.reminders : []);
  table('old reminder', s.reminders);
  if (s.planner?.addPlannedTasksDialogLastShown)
    kind('planner').set('planner', {
      dialogLastShown: s.planner.addPlannedTasksDialogLastShown,
    });
  const days = kind('work day');
  for (const part of [s.archiveOld, s.archiveYoung, s])
    for (const type of ['project', 'tag'])
      for (const [context, byDay] of Object.entries(part?.timeTracking?.[type] ?? {}))
        for (const [day, data] of Object.entries(byDay))
          if (Object.keys(data).length) days.set(`${type} ${context} ${day}`, data);
  const settings = kind('settings');
  for (const [name, section] of Object.entries(s.globalConfig ?? {}))
    settings.set(name, isPlain(section) ? section : { value: section });
  const folders = kind('menu folder');
  const walk = (nodes, at) => {
    for (const node of nodes ?? [])
      if (Array.isArray(node.children)) {
        folders.set(node.id, { name: node.name, isExpanded: node.isExpanded, in: at });
        walk(node.children, node.id);
      } else kind('place in the menu').set(`${node.k} ${node.id}`, { in: at });
  };
  walk(s.menuTree?.projectTree, 'top');
  walk(s.menuTree?.tagTree, 'top');
  const planned = kind('planned day');
  for (const [day, ids] of Object.entries(s.planner?.days ?? {}))
    if (ids?.length) planned.set(day, { tasks: ids });
  return kinds;
};
const LISTS = /Ids$|^tasks$/;

export const compareBackups = (before, after) => {
  const [a, b] = [before, after].map(entriesOf);
  const counts = [];
  const differences = [];
  const note = (field, how) => {
    const why = EXPECTED.find((e) => e[0].test(field) && e[1].test(how))?.[2];
    const old = differences.find((d) => d.field === field && d.how === how);
    if (old) old.count++;
    else differences.push({ field, how, count: 1, why });
  };
  const today = new Date().toISOString().slice(0, 10);
  const nameOf = (kind, id) =>
    kind === 'project' && id === 'INBOX_PROJECT'
      ? 'project (inbox)'
      : /task$/.test(kind) && /^rpt_/.test(id)
        ? `${kind} (copy of a repeating task)`
        : kind === 'planned day' && id < today
          ? 'planned day (past)'
          : kind;
  /** Without what comes and goes with the copies of repeating tasks. */
  const isSameButCopies = (x, y) =>
    isSame(...[x, y].map((ids) => (ids ?? []).filter((id) => !/^rpt_/.test(id))));
  /** A task with subtasks shows the sum of theirs. */
  const isFamilyTime = (kind, entry, other) => {
    const parent = (map) => map.get(entry.parentId ?? entry.id);
    const [x, y] = [a, b].map((s) => parent(s[kind]));
    return !!(
      (entry.parentId ?? other.parentId ?? entry.subTaskIds?.length) &&
      x &&
      y &&
      isSame(x.timeSpentOnDay, y.timeSpentOnDay)
    );
  };
  for (const kind of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const [was, is] = [a[kind] ?? new Map(), b[kind] ?? new Map()];
    counts.push({ kind, before: was.size, after: is.size });
    for (const [id, entry] of was) {
      const other = is.get(id);
      if (!other) {
        note(kind === 'settings' ? `settings.${id}` : nameOf(kind, id), 'missing');
        continue;
      }
      const compare = (path, x, y) => {
        if (isSame(x, y)) return;
        const isDeep = isPlain(x) && isPlain(y) && !/OnDay$/.test(path);
        if (isDeep)
          for (const k of new Set([...Object.keys(x), ...Object.keys(y)]))
            compare(`${path}.${/^\d|^[\w-]{15,}$/.test(k) ? '*' : k}`, x[k], y[k]);
        else if (
          LISTS.test(path) &&
          Array.isArray(x) &&
          Array.isArray(y) &&
          isSame([...x].sort(), [...y].sort())
        )
          note(path, 'in another order');
        else
          note(
            path,
            isNothing(y) ? 'empty now' : isNothing(x) ? 'was empty' : 'different',
          );
      };
      const path = kind === 'settings' ? `settings.${id}` : kind;
      for (const field of new Set([...Object.keys(entry), ...Object.keys(other)])) {
        const isKnown =
          !FIELDS[kind] || FIELDS[kind].has(field) || field === 'sectionIds';
        const more = !isKnown
          ? ' (old field)'
          : field === 'parentId' && entry.parentId && !was.has(entry.parentId)
            ? ' (of a task that is gone)'
            : /^timeSpent/.test(field) && isFamilyTime(kind, entry, other)
              ? ' (moved to its first subtask)'
              : LISTS.test(field) &&
                  Array.isArray(other[field]) &&
                  !isSame(entry[field], other[field]) &&
                  isSameButCopies(entry[field], other[field])
                ? ' (copy of a repeating task)'
                : '';
        // Which tasks are for today is worked out from their plans, this is only an order.
        if (kind === 'tag' && id === 'TODAY' && field === 'taskIds') continue;
        compare(`${path}.${field}${more}`, entry[field], other[field]);
      }
    }
    for (const id of is.keys())
      if (!was.has(id))
        note(kind === 'settings' ? `settings.${id}` : nameOf(kind, id), 'new');
  }
  const sum = (kinds) => {
    let ms = 0;
    for (const kind of ['task', 'archived task'])
      for (const t of kinds[kind].values())
        if (!t.parentId || !kinds[kind].has(t.parentId))
          for (const n of Object.values(t.timeSpentOnDay ?? {})) ms += n;
    return ms;
  };
  return { counts, differences, tracked: [sum(a), sum(b)] };
};

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const files = process.argv.slice(2);
  if (files.length !== 2) {
    console.error('Name two backups: the one from before, then the one from after.');
    process.exit(2);
  }
  const { counts, differences, tracked } = compareBackups(
    ...files.map((file) => JSON.parse(readFileSync(file, 'utf8'))),
  );
  console.log('                       before     after');
  for (const { kind, before, after } of counts)
    if (before || after)
      console.log(
        `${kind.padEnd(20)} ${String(before).padStart(8)}  ${String(after).padStart(8)}${before === after ? '' : '   <-'}`,
      );
  const hours = (ms) => (ms / 3_600_000).toFixed(2).padStart(8);
  console.log(`${'hours tracked'.padEnd(20)} ${hours(tracked[0])}  ${hours(tracked[1])}`);
  const known = differences.filter((d) => d.why);
  const others = differences.filter((d) => !d.why);
  const show = (d) =>
    console.log(`  ${d.field}: ${d.how} (${d.count})${d.why ? `: ${d.why}` : ''}`);
  if (known.length) {
    console.log('\nDifferent for a known reason:');
    known.forEach(show);
  }
  if (others.length) {
    console.log('\nDIFFERENT, and there is no known reason:');
    others.forEach(show);
    console.log('\nPlease send this output. There is nothing of your tasks in it.');
  } else console.log('\nEverything else is the same.');
  process.exit(others.length ? 1 : 0);
}
