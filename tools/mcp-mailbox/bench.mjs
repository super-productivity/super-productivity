// Speed and size of the mailbox server, with people's apps played by this script.
//   node tools/mcp-mailbox/bench.mjs calls <open> <archived>    each kind of call alone
//   node tools/mcp-mailbox/bench.mjs load <people> <seconds>    and ordinary sync beside it
//   node tools/mcp-mailbox/bench.mjs box <people> <seconds>     the same for the server without a key
//   node tools/mcp-mailbox/bench.mjs program <open> <archived>  the program, a new process each time
// The server gets processor 0 and 1, everything else 2 and 3, as in the trial before.
import { spawn } from 'node:child_process';
import { gzipSync, gunzipSync } from 'node:zlib';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { call as callAt, createUser, SYNC } from '../mcp-on-log/client.mjs';

const [what, a, b] = process.argv.slice(2);
const isBox = what === 'box' || what === 'program';
const PORT = 1933;
const MCP = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(path.join(tmpdir(), 'mailbox-bench-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (n) => Math.round(n * 10) / 10;
const at = (list, p) =>
  round(
    [...list].sort((x, y) => x - y)[
      Math.min(list.length - 1, Math.floor((list.length * p) / 100))
    ] ?? 0,
  );
const sum = (l) => ({ n: l.length, p50: at(l, 50), p95: at(l, 95), max: at(l, 100) });
const say = (row) => console.log(JSON.stringify(row));

let server;
const start = async () => {
  server = spawn(
    'taskset',
    [
      '-c',
      '0,1',
      'node',
      '--max-old-space-size=1400',
      `.tmp/mcp-mailbox/${isBox ? 'box' : 'server'}.cjs`,
    ],
    {
      env: { ...process.env, MCP_PORT: PORT, MCP_DIR: dir },
      stdio: ['ignore', 'ignore', 'inherit'],
    },
  );
  const from = performance.now();
  while (
    !(await fetch(`${MCP}/health`).then(
      (r) => r.ok,
      () => false,
    ))
  )
    await wait(20);
  return performance.now() - from;
};
const stop = async () => {
  const gone = new Promise((r) => server.once('exit', r));
  server.kill('SIGKILL');
  await gone;
};
const stat = () => {
  const cpu = readFileSync(`/proc/${server.pid}/stat`, 'utf8').split(') ')[1].split(' ');
  const mem = readFileSync(`/proc/${server.pid}/status`, 'utf8');
  return { ms: (+cpu[11] + +cpu[12]) * 10, mb: +/VmRSS:\s+(\d+)/.exec(mem)[1] / 1024 };
};

// ------------------------------------------------ an app, as far as the server can tell
const lock = (key, name, value) => {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(name));
  const text = c.update(gzipSync(JSON.stringify(value)));
  return Buffer.concat([iv, text, c.final(), c.getAuthTag()]).toString('base64');
};
const unlock = (key, name, text) => {
  const bytes = Buffer.from(text, 'base64');
  const d = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
  d.setAAD(Buffer.from(name));
  d.setAuthTag(bytes.subarray(-16));
  return JSON.parse(
    gunzipSync(Buffer.concat([d.update(bytes.subarray(12, -16)), d.final()])),
  );
};
const words =
  'call mail fix plan review invoice sync notes buy draft test release garden meeting report update clean book'.split(
    ' ',
  );
let seed = 1;
const some = (n) => Math.floor(((seed = (seed * 48271) % 2147483647) / 2147483647) * n);
const text = (n) => Array.from({ length: n }, () => words[some(18)]).join(' ');
const day = (plus) => new Date(Date.now() + plus * 86_400_000).toISOString().slice(0, 10);
/** Tasks like those of the trial before: every third with 20 to 80 words of notes. */
const makeTasks = (n, isOld) =>
  Array.from({ length: n }, () => ({
    id: randomBytes(16).toString('base64url').slice(0, 21),
    title: text(3 + some(6)),
    projectId: `p${some(15)}`,
    created: Date.now(),
    timeEstimate: 3_600_000,
    timeSpentOnDay: { [day(-some(5))]: 600_000 },
    timeSpent: 600_000,
    ...(some(10) < 6 ? { tagIds: [`t${some(11)}`] } : {}),
    ...(some(10) < 3 ? { notes: text(20 + some(60)) } : {}),
    ...(isOld ? { isDone: true } : some(10) < 3 ? { dueDay: day(some(30)) } : {}),
  }));
const makeCopy = (open, archived) => ({
  tasks: makeTasks(open, false),
  old: makeTasks(archived, true),
});
const PRINTS = { archiveYoung: 'archiveYoung', archiveOld: 'archiveOld' };
const person = async ({ tasks, old }) => {
  const user = await createUser(`bench-${randomUUID()}`);
  const key = randomBytes(32);
  const post = async (route, body) =>
    (
      await fetch(`${MCP}/app/${route}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${user.token}` },
        body: JSON.stringify({ keyId: 'k', ...body }),
      })
    ).json();
  const mine = randomBytes(32);
  const userId = JSON.parse(Buffer.from(user.token.split('.')[1], 'base64url')).userId;
  const own = `sp_box_${userId}_${randomBytes(32).toString('base64url')}`;
  const { token = own } = await post('connect', {
    key: key.toString('base64'),
    newKeyId: 'k',
    isNewKey: true,
    assistants: [{ id: 'a', tokenHash: createHash('sha256').update(own).digest('hex') }],
    slots: { a: lock(mine, 'slot', key.toString('base64')) },
  });
  const live = lock(key, 'live', {
    v: 1,
    timeZone: 'Europe/Berlin',
    startOfNextDayDiffMs: 0,
    at: Date.now(),
    tasks,
    upcoming: [],
    projects: Array.from({ length: 15 }, (_, i) => ({ id: `p${i}`, title: `p${i}` })),
    tags: Array.from({ length: 11 }, (_, i) => ({ id: `t${i}`, title: `t${i}` })),
    notes: [],
    repeating: [],
    archives: PRINTS,
    turn: 1,
  });
  const tenth = Math.floor(old.length / 10);
  const archive = (name, tasks) =>
    lock(key, name, isBox ? { print: name, tasks } : tasks);
  const parts = {
    live,
    archiveYoung: archive('archiveYoung', old.slice(0, tenth)),
    archiveOld: archive('archiveOld', old.slice(tenth)),
  };
  await post('done', { device: 'd', seq: 0, done: [], parts, prints: PRINTS });
  let isOpen = true;
  /** Does what is asked at once and sends a whole new copy, as the app would. */
  const app = async () => {
    while (isOpen) {
      const { isWaiting } = await post('wait', { device: 'd' });
      if (!isWaiting) continue;
      const { requests } = await post('claim', { device: 'd' });
      const done = requests.map(({ id, locked }) => {
        const { args } = unlock(key, `request ${id}`, locked);
        return {
          id,
          locked: lock(key, `result ${id}`, {
            results: (args.tasks ?? [args]).map((t) => ({ id: t.id })),
          }),
        };
      });
      await post('done', { device: 'd', seq: 0, done, parts: { live }, prints: PRINTS });
    }
  };
  const size = Object.fromEntries(
    Object.entries(parts).map(([k, v]) => [k, Math.round((v.length * 0.75) / 1024)]),
  );
  const box = { url: MCP, token, key: mine.toString('base64') };
  return {
    token,
    box,
    ids: tasks.map((t) => t.id),
    app,
    close: () => (isOpen = false),
    size,
  };
};

/** The program: one file for each person, with their box in it. */
const fileOf = (p) => {
  if (!p.file) {
    p.file = path.join(dir, `sp-${randomUUID()}.mjs`);
    const text = readFileSync('.tmp/mcp-mailbox/sp.mjs', 'utf8');
    writeFileSync(p.file, text.replace('__SP_BOX__', JSON.stringify(p.box)));
  }
  return p.file;
};
/** For the load it stays open as an MCP server, or this script would mostly start processes. */
const viaMcp = (p, name, args) => {
  if (!p.child) {
    p.child = spawn('taskset', ['-c', '2,3', 'node', fileOf(p), 'mcp'], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    p.open = new Map();
    createInterface({ input: p.child.stdout }).on('line', (line) => {
      const m = JSON.parse(line);
      p.open.get(m.id)(m.result);
      p.open.delete(m.id);
    });
  }
  const id = (p.next = (p.next ?? 0) + 1);
  return new Promise((done, fail) => {
    p.open.set(id, (r) =>
      r.isError ? fail(new Error(r.content[0].text)) : done(r.structuredContent),
    );
    p.child.stdin.write(
      `${JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })}\n`,
    );
  });
};
const viaProcess = (p, name, args) =>
  new Promise((done, fail) => {
    const child = spawn('node', [fileOf(p), name], {
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.on('close', (code) => (code ? fail(new Error(out)) : done(JSON.parse(out))));
    child.stdin.end(JSON.stringify(args));
  });
const call = (p, tool, args) =>
  what === 'box'
    ? viaMcp(p, tool, args)
    : what === 'program'
      ? viaProcess(p, tool, args)
      : callAt(p.token, tool, args, MCP);
const TOOLS = {
  readAll: (p) => call(p, 'find_tasks', { limit: 1000 }),
  today: (p) => call(p, 'find_tasks', { tagId: 'TODAY' }),
  searchArchive: (p) =>
    call(p, 'find_tasks', { source: 'archived', query: 'garden', limit: 50 }),
  change20: (p, i) =>
    call(p, 'edit_tasks', {
      tasks: p.ids.slice(0, 20).map((id) => ({ id, title: `c${i}` })),
    }),
  change100: (p, i) =>
    call(p, 'edit_tasks', {
      tasks: p.ids.slice(0, 100).map((id) => ({ id, title: `c${i}` })),
    }),
  add1: (p, i) => call(p, 'create_tasks', { tasks: [{ title: `n${i}` }] }),
  done1: (p, i) =>
    call(p, 'edit_tasks', { tasks: [{ id: p.ids[i % 500], isDone: true }] }),
  time: (p, i) => call(p, 'track_time', { id: p.ids[i % 500], duration: 60_000 }),
};
const timed = async (work) => {
  const from = performance.now();
  await work();
  return performance.now() - from;
};

const calls = async () => {
  await start();
  const p = await person(makeCopy(+a, +b));
  say({ what: 'copy in KB', open: +a, archived: +b, ...p.size });
  await wait(4200);
  for (const tool of ['readAll', 'today', 'searchArchive']) {
    const ms = [];
    for (let i = 0; i < 40; i++) ms.push(await timed(() => TOOLS[tool](p)));
    say({ what: tool, ...sum(ms) });
  }
  // Only the server's part of a change: nobody is there, so it is just put in the mailbox.
  for (const tool of ['add1', 'change20', 'change100']) {
    const ms = [];
    for (let i = 0; i < 20; i++) ms.push(await timed(() => TOOLS[tool](p, i)));
    say({ what: `${tool}, no app open`, ...sum(ms) });
  }
  say({
    what: 'read with 60 waiting requests',
    ...sum([await timed(() => TOOLS.readAll(p))]),
  });
  const first = [];
  const up = [];
  for (let i = 0; i < 6; i++) {
    await stop();
    up.push(await start());
    first.push(await timed(() => TOOLS[i % 2 ? 'searchArchive' : 'readAll'](p)));
  }
  say({ what: 'first call after a restart', ...sum(first), processStart: at(up, 50) });
  say({ what: 'memory', mb: Math.round(stat().mb) });
};

/** What apps do all day: ask for news and send a change. */
const traffic = async (tokens, seconds, isBusy) => {
  const ms = { ask: [], send: [], askQuiet: [], sendQuiet: [] };
  const until = performance.now() + seconds * 1000;
  let refused = 0;
  const all = [];
  for (let n = 0; performance.now() < until; n++) {
    const client = `N_${n % tokens.length}`;
    const isSend = n % 3 === 0;
    const id = randomUUID();
    const from = performance.now();
    all.push(
      fetch(`${SYNC}/api/sync/ops${isSend ? '' : '?sinceSeq=0&limit=20'}`, {
        method: isSend ? 'POST' : 'GET',
        headers: {
          authorization: `Bearer ${tokens[n % tokens.length]}`,
          'content-type': 'application/json',
          'x-forwarded-for': `10.200.${n % 250}.${n % 199}`,
        },
        ...(isSend
          ? {
              body: JSON.stringify({
                clientId: client,
                ops: [
                  {
                    id: `${id.slice(0, 14)}7${id.slice(15)}`,
                    clientId: client,
                    actionType: '[Task Shared] updateTask',
                    opType: 'UPD',
                    entityType: 'TASK',
                    entityId: `n${n}`,
                    payload: Buffer.alloc(300, n).toString('base64'),
                    isPayloadEncrypted: true,
                    vectorClock: { [client]: n + 1 },
                    timestamp: Date.now(),
                    schemaVersion: 2,
                  },
                ],
              }),
            }
          : {}),
      }).then(
        async (r) => {
          await r.arrayBuffer();
          if (!r.ok) refused++;
          ms[(isSend ? 'send' : 'ask') + (isBusy(from) ? '' : 'Quiet')].push(
            performance.now() - from,
          );
        },
        () => refused++,
      ),
    );
    await wait(25 + Math.random() * 50);
  }
  await Promise.all(all);
  return {
    ...Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, sum(v)])),
    refused,
  };
};

const load = async () => {
  const people = +a;
  const seconds = +b;
  await start();
  const small = makeCopy(1000, 5000);
  const large = makeCopy(10_000, 20_000);
  const all = [];
  for (let i = 0; i < people; i++) all.push(await person(i % 10 === 9 ? large : small));
  const appTokens = [];
  for (let i = 0; i < 20; i++)
    appTokens.push((await createUser(`app-${randomUUID()}`)).token);
  for (const p of all) void p.app();
  await wait(1500);
  const ms = { read: [], write: [] };
  const errors = {};
  const before = stat();
  let top = 0;
  const watch = setInterval(() => (top = Math.max(top, stat().mb)), 300);
  const begin = performance.now();
  const isBusy = (now) => Math.floor((now - begin) / 10_000) % 2 === 1;
  const one = async (p, i) => {
    await wait(Math.random() * 10_000);
    for (let n = 0; performance.now() < begin + seconds * 1000; n++) {
      const from = performance.now();
      const isWarm = process.env.PAIRS && !isBusy(from);
      if (!isWarm) {
        const [kind, tool] = [
          ['read', 'readAll'],
          ['write', 'change20'],
          ['read', 'today'],
          ['write', 'add1'],
          ['read', 'searchArchive'],
          ['read', 'today'],
          ['write', 'done1'],
          ['read', 'readAll'],
          ['write', 'time'],
          ['read', 'today'],
        ][(n + i) % 10];
        await TOOLS[tool](p, n + i).then(
          () => ms[kind].push(performance.now() - from),
          (e) =>
            (errors[e.message.slice(0, 80)] = (errors[e.message.slice(0, 80)] ?? 0) + 1),
        );
      }
      await wait(Math.max(0, 10_000 - (performance.now() - from)));
    }
  };
  const [sync] = await Promise.all([
    traffic(appTokens, seconds, isBusy),
    ...all.map(one),
  ]);
  clearInterval(watch);
  const after = stat();
  say({
    what: 'load',
    people,
    seconds,
    read: sum(ms.read),
    write: sum(ms.write),
    errors,
    sync,
    cores: Math.round(((after.ms - before.ms) / 1000 / seconds) * 100) / 100,
    topMb: Math.round(top),
    diskMb: Math.round(
      readdirSync(dir, { recursive: true }).reduce(
        (s, f) => s + statSync(path.join(dir, f)).size,
        0,
      ) / 1e6,
    ),
  });
};

await (what === 'calls' || what === 'program' ? calls() : load());
await stop();
process.exit(0);
