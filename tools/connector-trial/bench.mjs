// node tools/connector-trial/bench.mjs speed|people    against server.sh start
// speed: how long one call takes in a normal and a large account, also right after a restart.
// people: 50 at once, one call every 10 seconds each. Processor, memory, and what sync notices.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import {
  assistantKeyId,
  lockForAssistant,
  newAssistantKey,
} from '../../packages/sync-core/dist/index.mjs';

const URL = process.env.SYNC_URL ?? 'http://127.0.0.1:1911';
const DIR = `${homedir()}/.super-productivity-connector-trial`;
const OUT = process.env.OUT ?? '.tmp/connector/bench.csv';
const at = (list, p) =>
  [...list].sort((a, b) => a - b)[
    Math.min(list.length - 1, Math.floor((list.length * p) / 100))
  ];
const post = async (path, body, token, method = 'POST') => {
  const r = await fetch(`${URL}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body && JSON.stringify(body),
  });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
};
const call = async (token, name, args = {}) => {
  const from = performance.now();
  const { result } = await post(
    '/mcp',
    { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
    token,
  );
  if (result.isError) throw new Error(result.content[0].text);
  return { ms: performance.now() - from, answer: result.structuredContent };
};

const WORDS =
  'call plan write garden report invoice kitchen review draft ship order paint'.split(
    ' ',
  );
const task = (i, more = {}) => ({
  id: `task-${String(i).padStart(16, '0')}`,
  title: `${WORDS[i % 12]} ${WORDS[(i * 7) % 12]} ${WORDS[(i * 5) % 12]} number ${i}`,
  projectId: `project-${i % 30}`,
  created: 1.79e12 + i * 1000,
  ...(i % 5
    ? {}
    : { notes: Array.from({ length: 80 }, (_, k) => WORDS[(i * k) % 12] + k).join(' ') }),
  ...(i % 3 ? {} : { tagIds: [`tag-${i % 20}`], dueDay: '2026-12-28' }),
  ...(i % 4 ? {} : { timeSpent: 3.6e6, timeSpentOnDay: { '2026-12-20': 3.6e6 } }),
  ...more,
});
let users = 0;
const account = async (open, archived) => {
  const { token, userId } = await post('/api/test/create-user', {
    email: `bench-${Date.now()}-${++users}@test.local`,
    password: 'TestPassword123!',
  });
  const spki = await crypto.subtle.exportKey(
    'spki',
    (
      await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
        'deriveBits',
      ])
    ).publicKey,
  );
  await post(
    '/api/capture/key',
    { publicKey: Buffer.from(spki).toString('base64') },
    token,
    'PUT',
  );
  const key = newAssistantKey();
  const keyId = await assistantKeyId(key);
  const granted = { access: 'change', key, keyId };
  const { token: assistant } = await post(
    '/api/capture/tokens',
    { clientName: 'x', granted },
    token,
  );
  const list = (n, make) => Array.from({ length: n }, (_, i) => make(i));
  const archive = list(archived, (i) => task(1e6 + i, { isDone: true }));
  const copy = {
    v: 1,
    at: Date.now(),
    timeZone: 'Europe/Berlin',
    startOfNextDayDiffMs: 0,
    noTime: '',
    noDay: '',
    upcoming: [],
    tasks: list(open, (i) => task(i)),
    projects: list(30, (i) => ({ id: `project-${i}`, title: `Project ${i}` })),
    tags: list(20, (i) => ({ id: `tag-${i}`, title: `tag ${i}` })),
    notes: [],
    repeating: [],
  };
  const live = await lockForAssistant(key, 'live base 0', copy);
  const young = await lockForAssistant(key, 'archiveYoung', archive.slice(0, 500));
  const old = await lockForAssistant(key, 'archiveOld', archive.slice(500));
  await post(
    '/api/assistant/copy',
    {
      keyId,
      deviceId: 'bench',
      base: 'base',
      part: 0,
      seq: 0,
      included: [],
      pending: [],
      live,
      archives: { archiveYoung: young, archiveOld: old },
      prints: { archiveYoung: 'a', archiveOld: 'b' },
      done: [],
    },
    token,
  );
  return {
    token,
    assistant,
    userId,
    kb: { live: live.length / 1024, archives: (young.length + old.length) / 1024 },
  };
};
const MIX = [
  ['find_tasks', () => ({ limit: 100 })],
  ['find_tasks', () => ({ query: 'garden', source: 'all' })],
  ['get_tasks', (i) => ({ ids: [task(i % 500).id] })],
  [
    'edit_tasks',
    (i) => ({ tasks: [{ id: task(i % 500).id, notes: `n${i} ${Math.random()}` }] }),
  ],
  ['create_tasks', (i) => ({ tasks: [{ title: `new ${i} ${Math.random()}` }] })],
];
const pid = () => Number(readFileSync(`${DIR}/pid`, 'utf8'));
const usage = () => {
  const s = readFileSync(`/proc/${pid()}/stat`, 'utf8').split(') ')[1].split(' ');
  const mem = /VmRSS:\s+(\d+)/.exec(readFileSync(`/proc/${pid()}/status`, 'utf8'))[1];
  return { cpu: (Number(s[11]) + Number(s[12])) / 100, mb: mem / 1024 };
};
const say = (row) => {
  console.log(row.join(', '));
  appendFileSync(OUT, `${row.join(',')}\n`);
};

if (process.argv[2] === 'speed')
  for (const [open, archived] of [
    [1000, 5000],
    [10000, 20000],
  ]) {
    const { assistant, kb } = await account(open, archived);
    say(['copy KB', open, archived, Math.round(kb.live), Math.round(kb.archives)]);
    for (const [name, args] of MIX) {
      const ms = [];
      for (let i = 0; i < 16; i++) ms.push((await call(assistant, name, args(i))).ms);
      say([
        'call',
        open,
        archived,
        `${name} ${JSON.stringify(args(0)).includes('all') ? 'with archive' : ''}`.trim(),
        `p50 ${Math.round(at(ms, 50))}`,
        `p95 ${Math.round(at(ms, 95))}`,
      ]);
      await new Promise((r) => setTimeout(r, 11_000));
    }
    const first = [];
    for (let i = 0; i < 3; i++) {
      execFileSync('tools/connector-trial/server.sh', ['restart'], { stdio: 'ignore' });
      first.push(
        (await call(assistant, 'find_tasks', { query: 'garden', source: 'all' })).ms,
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
  const SECONDS = Number(process.env.SECONDS_EACH ?? 40);
  const people = [];
  for (let i = 0; i < 50; i++) people.push(await account(1000, 5000));
  const plain = await account(10, 0);
  let isOver = false;
  const sync = async () => {
    const ms = [];
    const end = Date.now() + SECONDS * 1000;
    while (Date.now() < end) {
      const from = performance.now();
      const r = await fetch(`${URL}/api/sync/ops?sinceSeq=0&limit=100`, {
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
    const before = usage();
    const from = Date.now();
    isOver = false;
    const calls = [];
    let failed = 0;
    const work = people.map(async (p, i) => {
      await new Promise((r) => setTimeout(r, (i / 50) * 10_000));
      for (let n = i; !isOver; n++) {
        const [name, args] = MIX[n % MIX.length];
        await call(p.assistant, name, args(n)).then(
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
    const after = usage();
    say([
      '50 people',
      `round ${round + 1}`,
      `calls ${calls.length}`,
      `failed ${failed}`,
      `p50 ${Math.round(at(calls, 50))}`,
      `p95 ${Math.round(at(calls, 95))}`,
      `cores ${((after.cpu - before.cpu) / ((Date.now() - from) / 1000)).toFixed(3)}`,
      `MB ${Math.round(after.mb)}`,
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
