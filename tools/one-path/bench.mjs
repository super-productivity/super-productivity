// node tools/one-path/bench.mjs speed <open> <archived> | people    against server.sh start
// speed: how long one call takes, also right after a restart.
// people: 50 at once, one call every 10 seconds each. Processor, memory, and what sync notices.
// The same calls as the bench of the connector with the copy, with texts of a realistic length.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readdirSync, readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { homedir } from 'node:os';
// Started from anywhere.
process.chdir(new URL('../..', import.meta.url).pathname);
import { call, connect, core, newUser, SYNC } from './link.mjs';

const DIR = `${homedir()}/.super-productivity-one-path`;
const PORT = SYNC.match(/\d+$/)[0];
const OUT = process.env.OUT ?? '.tmp/one-path/bench.csv';
const at = (list, p) =>
  [...list].sort((a, b) => a - b)[
    Math.min(list.length - 1, Math.floor((list.length * p) / 100))
  ];

// Real sentences, from the project's own documents.
const LINES = readdirSync('docs/wiki')
  .filter((f) => f.endsWith('.md'))
  .flatMap((f) => readFileSync(`docs/wiki/${f}`, 'utf8').split('\n'))
  .map((l) => l.replace(/[#*`|[\]()>_-]/g, '').trim())
  .filter((l) => l.length > 70);
let seed = 7;
const some = (n) => {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
};
const line = (n) => {
  const l = LINES[some(LINES.length)];
  const from = l.indexOf(' ', some(Math.max(1, l.length - n))) + 1;
  return l.slice(from, from + n).padEnd(25, ' again');
};
const id = () => randomBytes(16).toString('base64url').slice(0, 21);
const collect = (list) => ({
  ids: list.map((e) => e.id),
  entities: Object.fromEntries(list.map((e) => [e.id, e])),
});
const DAY = 86_400_000;
const makeState = (open, archived) => {
  const projects = ['INBOX_PROJECT', ...Array.from({ length: 29 }, id)].map((x) => ({
    id: x,
    title: x === 'INBOX_PROJECT' ? 'Inbox' : line(12).slice(0, 15),
    taskIds: [],
    backlogTaskIds: [],
    noteIds: [],
    isEnableBacklog: false,
    isArchived: false,
    isHiddenFromMenu: false,
    icon: null,
    advancedCfg: { worklogExportSettings: {} },
    theme: { primary: '#29a1aa' },
  }));
  const tags = ['TODAY', ...Array.from({ length: 20 }, id)].map((x) => ({
    id: x,
    title: x === 'TODAY' ? 'Today' : line(8).slice(0, 9),
    created: 1,
    taskIds: [],
    icon: null,
    color: null,
    advancedCfg: { worklogExportSettings: {} },
    theme: { primary: '#29a1aa' },
  }));
  const task = (i, isOld) => {
    const project = projects[some(projects.length)];
    const created = Date.now() - DAY * some(300);
    const day = new Date(created).toISOString().slice(0, 10);
    const t = {
      id: id(),
      title: line(25 + some(46)),
      projectId: project.id,
      subTaskIds: [],
      timeSpentOnDay: i % 3 ? {} : { [day]: 1_800_000 },
      timeSpent: i % 3 ? 0 : 1_800_000,
      timeEstimate: 0,
      isDone: isOld,
      created,
      attachments: [],
      tagIds: i % 3 ? [] : [tags[1 + some(20)].id],
      ...(i % 4
        ? {}
        : { notes: Array.from({ length: 1 + some(4) }, () => line(90)).join('\n') }),
      ...(isOld ? { doneOn: created + DAY } : i % 5 ? {} : { dueDay: day }),
    };
    if (!isOld) {
      project.taskIds.push(t.id);
      for (const tag of tags) if (t.tagIds.includes(tag.id)) tag.taskIds.push(t.id);
    }
    return t;
  };
  const list = (n, isOld) => Array.from({ length: n }, (_, i) => task(i, isOld));
  const live = list(open, false);
  const old = list(archived, true);
  return {
    ids: live.map((t) => t.id),
    state: {
      task: { ...collect(live), currentTaskId: null, selectedTaskId: null },
      project: collect(projects),
      tag: collect(tags),
      note: { ids: [], entities: {}, todayOrder: [] },
      taskRepeatCfg: { ids: [], entities: {} },
      planner: { days: {} },
      globalConfig: { misc: {}, tasks: {} },
      archiveYoung: { task: collect(old.slice(0, old.length / 10)) },
      archiveOld: { task: collect(old.slice(old.length / 10)) },
    },
    perTask: JSON.stringify([...live, ...old]).length / (open + archived),
  };
};

const account = async (open, archived) => {
  const { token } = await newUser();
  const { ids, state, perTask } = makeState(open, archived);
  const salt = core.newTaskSalt();
  const key = randomBytes(32).toString('base64');
  const { token: assistant, startKb } = await connect(token, { state, salt, key });
  return { token, assistant, ids, startKb, perTask };
};
const MIX = [
  ['find_tasks', () => ({ limit: 100 })],
  ['find_tasks', () => ({ query: 'project', source: 'all' })],
  ['get_tasks', (i, ids) => ({ ids: [ids[i % 500]] })],
  [
    'edit_tasks',
    (i, ids) => ({ tasks: [{ id: ids[i % 500], notes: `${line(90)} ${i}` }] }),
  ],
  ['create_tasks', () => ({ tasks: [{ title: `${line(40)} ${Math.random()}` }] })],
];
const MORE = [
  ['find_tasks', () => ({ limit: 1000 })],
  [
    'edit_tasks',
    (i, ids) => ({
      tasks: ids.slice(i * 20, i * 20 + 20).map((x) => ({ id: x, title: line(40) })),
    }),
  ],
  [
    'edit_tasks',
    (i, ids) => ({
      tasks: ids.slice(i * 50, i * 50 + 100).map((x) => ({ id: x, title: line(40) })),
    }),
  ],
  ['archive_tasks', (i, ids) => ({ ids: ids.slice(500 + i * 5, 505 + i * 5) })],
];
const say = (row) => {
  console.log(row.join(', '));
  appendFileSync(OUT, `${row.join(',')}\n`);
};
const usage = (name) => {
  const pid = readFileSync(`${DIR}/${name}`, 'utf8').trim();
  const s = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
  const status = readFileSync(`/proc/${pid}/status`, 'utf8');
  return {
    cpu: (Number(s[11]) + Number(s[12])) / 100,
    mb: /VmRSS:\s+(\d+)/.exec(status)[1] / 1024,
    top: /VmHWM:\s+(\d+)/.exec(status)[1] / 1024,
  };
};

if (process.argv[2] === 'speed') {
  const [open, archived] = process.argv.slice(3).map(Number);
  const { assistant, ids, startKb, perTask } = await account(open, archived);
  say([
    'start state KB',
    open,
    archived,
    Math.round(startKb),
    `${Math.round(perTask)} bytes per task`,
  ]);
  say([
    'very first call',
    open,
    archived,
    Math.round((await call(assistant, 'find_tasks', {})).ms),
  ]);
  for (const [name, args] of [...MIX, ...MORE]) {
    const ms = [];
    for (let i = 0; i < 11; i++) ms.push((await call(assistant, name, args(i, ids))).ms);
    const n = args(0, ids);
    const size = n.tasks?.length ?? n.ids?.length ?? n.limit ?? '';
    say([
      'call',
      open,
      archived,
      `${name} ${n.source ? 'with archive' : size}`,
      `p50 ${Math.round(at(ms, 50))}`,
      `p95 ${Math.round(at(ms, 95))}`,
    ]);
  }
  const first = [];
  for (let i = 0; i < 3; i++) {
    execFileSync('tools/one-path/server.sh', ['mcp'], { stdio: 'ignore' });
    for (;;) {
      if (
        await fetch(`http://127.0.0.1:${+PORT + 100}/health`).then(
          (r) => r.ok,
          () => false,
        )
      )
        break;
      await new Promise((r) => setTimeout(r, 20));
    }
    first.push(
      (await call(assistant, 'find_tasks', { query: 'project', source: 'all' })).ms,
    );
  }
  say([
    'first after a restart',
    open,
    archived,
    'find_tasks with archive',
    `max ${Math.round(Math.max(...first))}`,
  ]);
}

if (process.argv[2] === 'people') {
  const SECONDS = Number(process.env.SECONDS_EACH ?? 20);
  const people = [];
  for (let i = 0; i < 50; i++) people.push(await account(1000, 5000));
  for (const p of people) await call(p.assistant, 'find_tasks');
  const plain = await newUser();
  let isOver = false;
  const sync = async () => {
    const ms = [];
    const end = Date.now() + SECONDS * 1000;
    while (Date.now() < end) {
      const from = performance.now();
      const r = await fetch(`${SYNC}/api/sync/ops?sinceSeq=0&limit=100`, {
        headers: { authorization: `Bearer ${plain.token}` },
      });
      await r.text();
      if (r.ok) ms.push(performance.now() - from);
      await new Promise((x) => setTimeout(x, 100));
    }
    return ms;
  };
  // Quiet, busy, quiet, busy: so that a machine that gets slower is noticed.
  for (let round = 0; round < 2; round++) {
    const quiet = await sync();
    const before = usage(`mcp${PORT}.pid`);
    const from = Date.now();
    isOver = false;
    const calls = [];
    let failed = 0;
    const work = people.map(async (p, i) => {
      await new Promise((r) => setTimeout(r, (i / 50) * 10_000));
      for (let n = i; !isOver; n++) {
        const [name, args] = MIX[n % MIX.length];
        await call(p.assistant, name, args(n, p.ids)).then(
          (c) => calls.push(c.ms),
          () => failed++,
        );
        for (let t = 0; t < 100 && !isOver; t++)
          await new Promise((r) => setTimeout(r, 100));
      }
    });
    const busy = await sync();
    isOver = true;
    await Promise.all(work);
    const after = usage(`mcp${PORT}.pid`);
    say([
      '50 people',
      `round ${round + 1}`,
      `calls ${calls.length}`,
      `failed ${failed}`,
      `p50 ${Math.round(at(calls, 50))}`,
      `p95 ${Math.round(at(calls, 95))}`,
      `cores ${((after.cpu - before.cpu) / ((Date.now() - from) / 1000)).toFixed(3)}`,
      `MB ${Math.round(after.mb)}`,
      `highest MB ${Math.round(after.top)}`,
    ]);
    say([
      'sync median ms',
      `round ${round + 1}`,
      `quiet ${at(quiet, 50).toFixed(2)}`,
      `busy ${at(busy, 50).toFixed(2)}`,
      `p95 ${at(quiet, 95).toFixed(2)} ${at(busy, 95).toFixed(2)}`,
    ]);
  }
}
