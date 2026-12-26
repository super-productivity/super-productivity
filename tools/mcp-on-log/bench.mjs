// Speed and size of the trial. The trial gets processor 0 and 1, everything else 2 and 3.
//   node tools/mcp-on-log/bench.mjs calls <token file> [<rounds>]   each call alone, and after a restart
//   node tools/mcp-on-log/bench.mjs load <token files,> <people> <seconds> [quiet|pairs]
// `pairs` stops the assistants every other 10 seconds: how much do they slow the sync of others?
import { execFileSync, spawn } from 'node:child_process';
import {
  appendFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { call as callAt, SYNC } from './client.mjs';

const [what, files, a3, a4, a5] = process.argv.slice(2);
const OUT = process.env.OUT ?? '.tmp/bench.jsonl';
const BUNDLE = process.env.BUNDLE ?? '.tmp/mcp-on-log';
const PORT = 1923;
const MCP = `http://127.0.0.1:${PORT}`;
const dir = mkdtempSync(path.join(tmpdir(), 'mcp-bench-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (n) => Math.round(n * 10) / 10;
const at = (list, p) =>
  round(
    [...list].sort((a, b) => a - b)[
      Math.min(list.length - 1, Math.floor((list.length * p) / 100))
    ] ?? 0,
  );
const sum = (list) => ({
  n: list.length,
  p50: at(list, 50),
  p95: at(list, 95),
  max: at(list, 100),
});
const say = (row) => {
  console.log(JSON.stringify(row));
  appendFileSync(OUT, `${JSON.stringify(row)}\n`);
};

let trial;
const start = async () => {
  trial = spawn(
    'taskset',
    [
      '-c',
      '0,1',
      'node',
      `--max-old-space-size=${process.env.HEAP ?? 1400}`,
      '-r',
      './tools/mcp-on-log/shim.cjs',
      `${BUNDLE}/server.cjs`,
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
  const gone = new Promise((r) => trial.once('exit', r));
  trial.kill('SIGKILL');
  await gone;
};
const connect = async (syncToken) =>
  (
    await (
      await fetch(`${MCP}/connect`, {
        method: 'POST',
        body: JSON.stringify({
          url: SYNC,
          syncToken,
          password: 'bench-pw',
          timeZone: 'Europe/Berlin',
        }),
      })
    ).json()
  ).token;
const call = (token, tool, args) => callAt(token, tool, args, MCP);
const timed = async (work) => {
  const from = performance.now();
  const answer = await work();
  return [performance.now() - from, answer];
};

// ------------------------------------------------ what processes use
const statOf = (pid) => {
  try {
    const cpu = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ');
    const mem = readFileSync(`/proc/${pid}/status`, 'utf8');
    const kb = (k) => +(new RegExp(`${k}:\\s+(\\d+)`).exec(mem)?.[1] ?? 0);
    return {
      ms: (+cpu[11] + +cpu[12]) * 10,
      own: kb('RssAnon') / 1024,
      rss: kb('VmRSS') / 1024,
      top: kb('VmHWM') / 1024,
    };
  } catch {
    return { ms: 0, own: 0, rss: 0, top: 0 };
  }
};
const pids = (pattern) => {
  try {
    return execFileSync('pgrep', ['-f', pattern])
      .toString()
      .trim()
      .split('\n')
      .map(Number);
  } catch {
    return [];
  }
};
const usage = () => {
  const all = (list) =>
    list
      .map(statOf)
      .reduce((a, b) => ({ ms: a.ms + b.ms, own: a.own + b.own }), { ms: 0, own: 0 });
  return {
    trial: statOf(trial.pid),
    server: all(pids('node dist/src/index.js')),
    postgres: all(pids('^postgres|bin/postgres')),
  };
};
const cpuOf = (from, to, seconds) =>
  Object.fromEntries(
    Object.keys(from).map((k) => [
      k,
      {
        cores: round(((to[k].ms - from[k].ms) / 1000 / seconds) * 100) / 100,
        mb: Math.round(to[k].own),
      },
    ]),
  );

const TOOLS = {
  readAll: (t) => call(t, 'find_tasks', { limit: 1000 }),
  today: (t) => call(t, 'find_tasks', { tagId: 'TODAY' }),
  searchArchive: (t) =>
    call(t, 'find_tasks', { source: 'archived', query: 'garden', limit: 50 }),
  change20: (t, i, ids) =>
    call(t, 'edit_tasks', {
      tasks: ids.slice(0, 20).map((id) => ({ id, title: `c${i} ${id}` })),
    }),
  change100: (t, i, ids) =>
    call(t, 'edit_tasks', {
      tasks: ids.slice(0, 100).map((id) => ({ id, title: `d${i} ${id}` })),
    }),
  done1: (t, i, ids) => call(t, 'edit_tasks', { tasks: [{ id: ids[i], isDone: true }] }),
  add1: (t, i) =>
    call(t, 'create_tasks', { tasks: [{ title: `added ${i} ${Date.now()}` }] }),
  archive5: (t, i, ids) =>
    call(t, 'archive_tasks', { ids: ids.slice(200 + i * 5, 205 + i * 5) }),
  time: (t, i, ids) => call(t, 'track_time', { id: ids[100 + i], duration: 60000 + i }),
};

const calls = async () => {
  const name = path.basename(files);
  const token0 = readFileSync(files, 'utf8').trim();
  await start();
  const token = await connect(token0);
  const [first] = await timed(() => TOOLS.today(token));
  say({ what: 'first call ever', name, ms: round(first) });
  const { tasks } = await call(token, 'find_tasks', { limit: 1000 });
  const ids = tasks.filter((t) => !t.parentId).map((t) => t.id);
  const rounds = +(a3 ?? 12);
  for (const [tool, run] of Object.entries(TOOLS)) {
    const ms = [];
    for (let i = 0; i < rounds; i++) ms.push((await timed(() => run(token, i, ids)))[0]);
    say({ what: tool, name, ...sum(ms) });
  }
  const after = { first: [], start: [] };
  for (let i = 0; i < 6; i++) {
    await stop();
    after.start.push(await start());
    after.first.push(
      (
        await timed(() =>
          i % 2 ? TOOLS.change20(token, 100 + i, ids) : TOOLS.readAll(token),
        )
      )[0],
    );
  }
  say({
    what: 'first call after a restart',
    name,
    ...sum(after.first),
    processStart: at(after.start, 50),
  });
  const kept = readdirSync(dir)
    .filter((f) => !f.endsWith('.tmp'))
    .map((f) => [f.slice(65), Math.round(statSync(path.join(dir, f)).size / 1024)]);
  say({
    what: 'after all that',
    name,
    mb: usage().trial,
    kept: Object.fromEntries(kept),
  });
};

/** What apps do all day: ask for news and send a change. Its answer times are what must not suffer. */
const traffic = (tokens, seconds, perSecond, isBusy) => {
  const ms = { ask: [], send: [], askQuiet: [], sendQuiet: [] };
  const until = performance.now() + seconds * 1000;
  let i = 0;
  let refused = 0;
  const waiting = [];
  const one = async () => {
    const n = i++;
    const token = tokens[n % tokens.length];
    const client = `N_${n % tokens.length}`;
    const isSend = n % 3 === 0;
    const id = crypto.randomUUID();
    const body = {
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
    };
    const from = performance.now();
    const r = await fetch(
      `${SYNC}/api/sync/ops${isSend ? '' : `?sinceSeq=${tokens.seq?.[n % tokens.length] ?? 0}&limit=500`}`,
      {
        method: isSend ? 'POST' : 'GET',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          'x-forwarded-for': `10.200.${n % 250}.${n % 199}`,
        },
        ...(isSend ? { body: JSON.stringify(body) } : {}),
      },
    );
    await r.arrayBuffer();
    if (!r.ok) refused++;
    ms[(isSend ? 'send' : 'ask') + (isBusy(from) ? '' : 'Quiet')].push(
      performance.now() - from,
    );
  };
  return (async () => {
    while (performance.now() < until) {
      waiting.push(one().catch(() => refused++));
      await wait((1000 / perSecond) * (0.5 + Math.random()));
    }
    await Promise.all(waiting);
    return {
      ...Object.fromEntries(Object.entries(ms).map(([k, v]) => [k, sum(v)])),
      refused,
    };
  })();
};

const load = async () => {
  const people = +a3;
  const seconds = +a4;
  await start();
  const accounts = files.split(',').map((f) => readFileSync(f, 'utf8').trim());
  // Apps that sync meanwhile have accounts of their own.
  const apps = Array.from({ length: 20 }, () => 0);
  const appTokens = [];
  for (const _ of apps)
    appTokens.push(
      (
        await (
          await fetch(`${SYNC}/api/test/create-user`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              email: `app-${crypto.randomUUID()}@test.local`,
              password: 'TestPassword123!',
            }),
          })
        ).json()
      ).token,
    );
  const perSecond = +(process.env.TRAFFIC ?? 20);
  const tokens = [];
  const ids = [];
  if (a5 !== 'quiet')
    for (let i = 0; i < people; i++) {
      tokens.push(await connect(accounts[i % accounts.length]));
      const { tasks } = await call(tokens[i], 'find_tasks', { limit: 1000 });
      ids.push(tasks.map((t) => t.id));
    }
  await wait(2000);
  const ms = { read: [], write: [] };
  const errors = {};
  const from = usage();
  const top = [];
  const watch = setInterval(() => top.push(statOf(trial.pid).rss), 500);
  const begin = performance.now();
  const until = begin + seconds * 1000;
  const isBusy = (now) => a5 !== 'pairs' || Math.floor((now - begin) / 10_000) % 2 === 1;
  const person = async (i) => {
    await wait(Math.random() * 10_000);
    for (let n = 0; performance.now() < until; n++) {
      if (!isBusy(performance.now())) {
        await wait(10_000);
        continue;
      }
      // Six of ten calls read.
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
      const start = performance.now();
      await TOOLS[tool](tokens[i], n + i, ids[i]).then(
        () => ms[kind].push(performance.now() - start),
        (e) => (errors[e.message] = (errors[e.message] ?? 0) + 1),
      );
      await wait(Math.max(0, 10_000 - (performance.now() - start)));
    }
  };
  const [sync] = await Promise.all([
    traffic(appTokens, seconds, perSecond, isBusy),
    ...tokens.map((_, i) => person(i)),
  ]);
  clearInterval(watch);
  say({
    what: a5 === 'quiet' ? 'sync alone' : 'load',
    files: files
      .split(',')
      .map((f) => path.basename(f))
      .join(','),
    people: tokens.length,
    seconds,
    perSecond,
    ...(tokens.length ? { read: sum(ms.read), write: sum(ms.write), errors } : {}),
    sync,
    used: cpuOf(from, usage(), seconds),
    topRssMb: Math.round(Math.max(...top)),
  });
};

await (what === 'calls' ? calls() : load());
await stop();
process.exit(0);
