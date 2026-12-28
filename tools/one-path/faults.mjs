// What goes wrong on the way: lost answers, a killed process, somebody faster, a newer app, a
// stolen disk. No browser. A second connection of the same account is the other device.
//   node tools/one-path/faults.mjs [<folder with server.cjs>] [<name to run>]
import { execFileSync, spawn } from 'node:child_process';
import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  call as callAt,
  connect as connectAt,
  core,
  leaveStart,
  newUser,
  post as postTo,
  SYNC,
} from './link.mjs';

process.chdir(new URL('../..', import.meta.url).pathname);

const [bundle = '.tmp/mcp-on-log', only = ''] = process.argv.slice(2);
const dir = mkdtempSync(path.join(tmpdir(), 'mcp-faults-'));
const PORT = 1913;
const URL_MCP = `http://127.0.0.1:${PORT}`;
const URL_OTHER = 'http://127.0.0.1:1915';
const otherDir = mkdtempSync(path.join(tmpdir(), 'mcp-other-'));
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let trial;
/** The assistant's server goes through the proxy. The other device has one of its own. */
const run = async (port, folder, env) => {
  const child = spawn(
    'node',
    ['-r', './tools/mcp-on-log/shim.cjs', `${bundle}/server.cjs`],
    {
      env: { ...process.env, MCP_PORT: port, MCP_DIR: folder, MCP_DEBUG: 1, ...env },
      stdio: ['ignore', 'ignore', process.env.VERBOSE ? 'inherit' : 'ignore'],
    },
  );
  for (let i = 0; i < 100; i++) {
    const isUp = await fetch(`http://127.0.0.1:${port}/health`).then(
      (r) => r.ok,
      () => false,
    );
    if (isUp) return child;
    await wait(50);
  }
  throw new Error('The trial did not start');
};
const start = async (env = {}) => {
  trial = await run(PORT, dir, { SYNC_URL: 'http://127.0.0.1:1914', ...env });
};
const stop = async () => {
  const gone = new Promise((r) => trial.once('exit', r));
  if (trial.exitCode === null && trial.kill('SIGKILL')) await gone;
};

/** Between the trial and the sync server: `rule` may lose an answer, wait, or change a request. */
let rule;
const proxy = createServer(async (req, res) => {
  const parts = [];
  for await (const p of req) parts.push(p);
  let body = Buffer.concat(parts);
  const isUpload = req.method === 'POST';
  const act = (isUpload && rule?.(isUpload)) || {};
  await act.before?.(() => JSON.parse(gunzipSync(body)));
  if (act.change)
    body = gzipSync(JSON.stringify(act.change(JSON.parse(gunzipSync(body)))));
  if (act.isRefused) return res.writeHead(413).end();
  const headers = { ...req.headers };
  for (const h of ['host', 'connection', 'content-length', 'transfer-encoding'])
    delete headers[h];
  const answer = await fetch(SYNC + req.url, {
    method: req.method,
    headers,
    ...(body.length ? { body } : {}),
  });
  const text = await answer.text();
  if (act.isLost) return req.socket.destroy();
  res.writeHead(answer.status, { 'content-type': 'application/json' }).end(text);
});
await new Promise((r) => proxy.listen(1914, '127.0.0.1', r));

/** Which server a connection belongs to. */
const home = new Map();
const connect = async (user, url = URL_OTHER) => {
  const link = await connectAt(user.token, user, url);
  home.set(link.token, { ...link, url });
  return link.token;
};
const call = async (token, tool, args) =>
  (await callAt(token, tool, args, home.get(token)?.url ?? URL_MCP)).answer;
const dump = (token) => postTo(`${home.get(token).url}/dump`, {}, token);
const refusal = (p) =>
  p.then(
    () => undefined,
    (e) => e.message,
  );
const titles = async (token) =>
  (
    await call(token, 'find_tasks', { source: 'all', includeDone: true, limit: 1000 })
  ).tasks
    .map((t) => t.title)
    .sort();

let failed = 0;
const check = (what, isOk, seen) => {
  if (!isOk) failed++;
  console.log(
    `${isOk ? 'ok  ' : 'FAIL'} ${what}${isOk && !process.env.VERBOSE ? '' : ` ${JSON.stringify(seen)?.slice(0, 400)}`}`,
  );
};
/** The assistant goes through the proxy, the other device doesn't. */
const account = async (n = 3) => {
  const user = {
    ...(await newUser()),
    salt: core.newTaskSalt(),
    key: randomBytes(32).toString('base64'),
  };
  const other = await connect(user);
  const made = await call(other, 'create_tasks', {
    tasks: Array.from({ length: n }, (_, i) => ({ title: `t${i}` })),
  });
  const mcp = await connect(user, URL_MCP);
  await call(mcp, 'find_tasks');
  return { user, other, mcp, ids: made.results.map((t) => t.id) };
};
/** Both connections and one that starts from nothing believe the same. */
const same = async (name, { user, other, mcp }) => {
  rule = undefined;
  const lines = (v, at, out) => {
    if (!v || typeof v !== 'object' || Array.isArray(v))
      out.push(`${at}=${JSON.stringify(v)}`);
    else
      for (const k of Object.keys(v).sort())
        if (
          ![
            'modified',
            'doneOn',
            'isDataLoaded',
            'currentTaskId',
            'lastCurrentTaskId',
          ].includes(k)
        )
          `${at}.${k}` !== '.tag.entities.TODAY.created' &&
            lines(v[k], `${at}.${k}`, out);
    return out;
  };
  const all = (await Promise.all([mcp, other, await connect(user)].map(dump))).map((s) =>
    lines(s, '', []),
  );
  const differ = [0, 1].flatMap((i) =>
    all[i]
      .filter((l) => !all[2].includes(l))
      .concat(all[2].filter((l) => !all[i].includes(l)).map((l) => `fresh ${l}`)),
  );
  check(`${name}: all see the same`, !differ.length, differ);
};
const once = (act) => {
  let left = 1;
  return () => (left-- > 0 ? act : undefined);
};

const TESTS = {
  'an answer gets lost': async () => {
    const a = await account();
    rule = once({ isLost: true });
    await call(a.mcp, 'create_tasks', { tasks: [{ title: 'new' }] });
    check(
      'lost once: there once',
      (await titles(a.other)).filter((t) => t === 'new').length === 1,
      await titles(a.other),
    );
    rule = () => ({ isLost: true });
    const said = await refusal(
      call(a.mcp, 'create_tasks', { tasks: [{ title: 'new2' }] }),
    );
    rule = undefined;
    check('lost for good: the assistant gets an error', !!said, said);
    await call(a.mcp, 'create_tasks', { tasks: [{ title: 'new2' }] });
    check(
      'asked again: there once',
      (await titles(a.other)).filter((t) => t === 'new2').length === 1,
      await titles(a.other),
    );
    await same('lost', a);
  },
  'the process is killed after the upload': async () => {
    const a = await account();
    await stop();
    await start({ MCP_DIE_AFTER_UPLOAD: 1 });
    const args = { tasks: [{ title: 'k1' }, { title: 'k2' }] };
    const said = await refusal(call(a.mcp, 'create_tasks', args));
    await wait(200);
    check('killed', !!said && trial.exitCode === 9, [said, trial.exitCode]);
    await start();
    await call(a.mcp, 'create_tasks', args);
    check(
      'asked again: there once',
      (await titles(a.other)).filter((t) => t[0] === 'k').length === 2,
      await titles(a.other),
    );
    await same('killed', a);
  },
  'killed between two parts of a call': async () => {
    const a = await account();
    await stop();
    await start({ MCP_DIE_AFTER_UPLOAD: 1 });
    // Two changes for each task, so 200 in all: two uploads.
    const tasks = Array.from({ length: 100 }, (_, i) => ({
      title: `s${i}`,
      deadlineDay: '2030-01-05',
    }));
    await refusal(call(a.mcp, 'create_tasks', { tasks }));
    await wait(200);
    await start();
    const half = await titles(a.other);
    check('half of it is there', half.length > 3 && half.length < 103, half.length);
    await call(a.mcp, 'create_tasks', { tasks });
    const { tasks: found } = await call(a.other, 'find_tasks', { limit: 1000 });
    const now = [];
    for (let i = 0; i < found.length; i += 100)
      now.push(
        ...(
          await call(a.other, 'get_tasks', {
            ids: found.slice(i, i + 100).map((t) => t.id),
          })
        ).tasks,
      );
    const mine = now.filter((t) => t.title[0] === 's');
    check(
      'asked again: the rest is added, nothing twice',
      mine.length === 100 && mine.every((t) => t.deadlineDay),
      [mine.length, mine[0]],
    );
    await same('two parts', a);
  },
  'a call that broke off does not come back later': async () => {
    const a = await account(100);
    let n = 0;
    // Of 200 changes the second hundred never arrives.
    rule = () => (n++ > 0 ? { isRefused: true } : undefined);
    const tasks = a.ids.map((id, i) => ({
      id,
      title: `A${i}`,
      deadlineDay: '2030-01-05',
    }));
    const said = await refusal(call(a.mcp, 'edit_tasks', { tasks }));
    check('the assistant gets an error', !!said, said);
    const list = await call(a.mcp, 'find_tasks').then(
      () => undefined,
      (e) => e.message,
    );
    check('it can still read while nothing can be sent', !list, list);
    rule = undefined;
    await call(a.other, 'edit_tasks', {
      tasks: [{ id: a.ids[99], title: 'much later' }],
    });
    await call(a.mcp, 'find_tasks');
    await call(a.mcp, 'edit_tasks', { tasks: [{ id: a.ids[0], notes: 'x' }] });
    const [last] = (await call(a.other, 'get_tasks', { ids: [a.ids[99]] })).tasks;
    check(
      'the newer change stays',
      last.title === 'much later' && !last.deadlineDay,
      last,
    );
    await same('broke off', a);
  },
  'the same call twice on purpose': async () => {
    const a = await account();
    for (let i = 0; i < 2; i++)
      await call(a.mcp, 'track_time', { id: a.ids[0], duration: 60000 });
    const [t] = (await call(a.other, 'get_tasks', { ids: [a.ids[0]] })).tasks;
    check('the time counts twice', t.timeSpent === 120000, t.timeSpent);
  },
  'the server was restored from a backup': async () => {
    const a = await account();
    const own = async () => {
      const ops = await fetchOps(a.user);
      const id = ops.at(-1).op.clientId;
      return ops.at(-1).op.vectorClock[id];
    };
    for (let i = 0; i < 30; i++)
      await call(a.mcp, 'edit_tasks', { tasks: [{ id: a.ids[0], title: `r${i}` }] });
    const before = await own();
    const id = Number(a.user.userId);
    const sql = (text) => execFileSync('tools/one-path/server.sh', ['sql', text]);
    sql(`DELETE FROM operations WHERE user_id = ${id} AND server_seq > 20;
      UPDATE user_sync_state SET last_seq = 20 WHERE user_id = ${id}`);
    const said = await refusal(call(a.mcp, 'find_tasks'));
    check('it waits for an app', /open an up-to-date app/.test(said ?? ''), said);
    // The app has seen all 30, and says so with the state that it leaves.
    const clock = (await fetchOps(a.user)).at(-1).op.vectorClock;
    const [mine] = Object.keys(clock).filter((k) => clock[k] > 10);
    await leaveStart(
      a.user.token,
      { ...home.get(a.mcp), seq: 20, clock: { ...clock, [mine]: before } },
      URL_MCP,
    );
    await call(a.mcp, 'create_tasks', { tasks: [{ title: 'after' }] });
    check('its clock does not start again', (await own()) > before && before === 30, [
      before,
      await own(),
    ]);
    sql(`DELETE FROM operations WHERE user_id = ${id};
      DELETE FROM user_sync_state WHERE user_id = ${id}`);
    const empty = await refusal(call(a.mcp, 'find_tasks'));
    check(
      'an emptied server: it waits, too',
      /open an up-to-date/.test(empty ?? ''),
      empty,
    );
  },
  'what must not be possible': async () => {
    const a = await account();
    for (const [tool, args] of [
      ['change_project', { id: 'INBOX_PROJECT', isDelete: true }],
      ['change_tag', { id: 'TODAY', isDelete: true }],
      ['change_project', { isDelete: true }],
      ['create_tasks', { tasks: [{ title: 'x', projectId: 'nope' }] }],
      ['create_tasks', { tasks: [{ title: 'x', tagIds: ['nope'] }] }],
    ]) {
      const said = await refusal(call(a.mcp, tool, args));
      check(`refused: ${tool} ${JSON.stringify(args)}`, !!said, said);
    }
    await call(a.mcp, 'create_tasks', { tasks: [{ title: 'no day' }] });
    const { tasks } = await call(a.mcp, 'find_tasks', { query: 'no day' });
    check('a task without a day is not planned', !tasks[0].dueDay, tasks);
  },
  'somebody is faster': async () => {
    const a = await account(100);
    // While the assistant's change is on its way, the other device changes the same task.
    rule = once({
      before: () =>
        call(a.other, 'edit_tasks', { tasks: [{ id: a.ids[0], notes: 'other' }] }),
    });
    await call(a.mcp, 'edit_tasks', { tasks: [{ id: a.ids[0], title: 'mine' }] });
    const [one] = (await call(a.other, 'get_tasks', { ids: [a.ids[0]] })).tasks;
    check(
      'one task: both changes are there',
      one.title === 'mine' && one.notes === 'other',
      one,
    );
    rule = once({
      before: () =>
        call(a.other, 'edit_tasks', { tasks: [{ id: a.ids[50], notes: 'other' }] }),
    });
    await call(a.mcp, 'edit_tasks', {
      tasks: a.ids.map((id, i) => ({ id, title: `m${i}` })),
    });
    const { tasks: results } = await call(a.other, 'get_tasks', { ids: a.ids });
    check(
      '100 tasks, one refused: all changes are there',
      results.every((t, i) => t.title === `m${i}`) && results[50].notes === 'other',
      results.filter((t, i) => t.title !== `m${i}`),
    );
    rule = once({ before: () => call(a.other, 'delete_tasks', { ids: [a.ids[1]] }) });
    const said = await refusal(
      call(a.mcp, 'edit_tasks', { tasks: [{ id: a.ids[1], title: 'gone' }] }),
    );
    check('deleted meanwhile: it says so', /NOT_FOUND/.test(said ?? ''), said);
    rule = once({
      before: () =>
        call(a.other, 'edit_tasks', { tasks: [{ id: a.ids[2], notes: 'late' }] }),
    });
    await call(a.mcp, 'archive_tasks', { ids: [a.ids[2]] });
    const [old] = (await call(a.other, 'get_tasks', { ids: [a.ids[2]] })).tasks;
    check(
      'archived with what came in meanwhile',
      old.isArchived && old.notes === 'late',
      old,
    );
    await same('faster', a);
  },
  'two assistants at once': async () => {
    const a = await account(20);
    await Promise.all(
      a.ids.flatMap((id, i) => [
        call(a.mcp, 'edit_tasks', { tasks: [{ id, notes: `mcp${i}` }] }),
        call(a.other, 'edit_tasks', { tasks: [{ id, title: `o${i}` }] }),
      ]),
    );
    const { tasks: results } = await call(a.other, 'get_tasks', { ids: a.ids });
    check(
      '40 calls: nothing is lost',
      results.every((t, i) => t.notes === `mcp${i}` && t.title === `o${i}`),
      results.map((t) => [t.title, t.notes]),
    );
    await same('two assistants', a);
  },
  'a newer app': async () => {
    const a = await account();
    const { compile } = await wire(a.user);
    await compile({
      actionType: '[Task Shared] somethingNew',
      opType: 'UPD',
      entityType: 'TASK',
      entityId: a.ids[0],
      payload: { actionPayload: { id: a.ids[0], x: 1 }, entityChanges: [] },
    });
    await compile({
      actionType: '[Task Shared] updateTask',
      opType: 'UPD',
      entityType: 'TASK',
      entityId: a.ids[1],
      payload: {
        actionPayload: { task: { id: a.ids[1], changes: { newField: { deep: [1] } } } },
        entityChanges: [],
      },
    });
    await call(a.mcp, 'edit_tasks', {
      tasks: [
        { id: a.ids[0], title: 'still works' },
        { id: a.ids[1], title: 'keeps' },
      ],
    });
    const { hasNewerChanges } = await call(a.mcp, 'find_tasks');
    check(
      'an unknown action: the answer says that something is missing',
      !!hasNewerChanges,
    );
    const [t0, t1] = (await call(a.other, 'get_tasks', { ids: a.ids })).tasks;
    check('an unknown action does no harm', t0.title === 'still works', t0);
    check(
      'an unknown field stays',
      t1.title === 'keeps' && t1.newField?.deep[0] === 1,
      t1,
    );
    await call(a.mcp, 'archive_tasks', { ids: [a.ids[1]] });
    await call(a.mcp, 'restore_tasks', { ids: [a.ids[1]] });
    const [back] = (await call(a.other, 'get_tasks', { ids: [a.ids[1]] })).tasks;
    check('also through the archive and back', back.newField?.deep[0] === 1, back);
    await same('newer app', a);
    await compile({
      actionType: '[Task Shared] updateTask',
      opType: 'UPD',
      entityType: 'TASK',
      entityId: a.ids[0],
      schemaVersion: 99,
      payload: {
        actionPayload: { task: { id: a.ids[0], changes: {} } },
        entityChanges: [],
      },
    });
    const said = await refusal(
      call(a.mcp, 'edit_tasks', { tasks: [{ id: a.ids[0], title: 'no' }] }),
    );
    check('a format it does not know: it stops', /newer app/.test(said ?? ''), said);
  },
  'a stolen disk': async () => {
    const a = await account();
    await call(a.mcp, 'create_tasks', { tasks: [{ title: 'very secret title' }] });
    const { link, secret } = home.get(a.mcp);
    const files = readdirSync(dir).filter((f) => f.startsWith(link));
    const all = Buffer.concat(files.map((f) => readFileSync(path.join(dir, f))));
    const secrets = [
      secret,
      a.mcp.split('.')[1],
      a.user.token,
      a.user.key,
      'secret title',
    ];
    check(
      'nothing readable in the files',
      files.length >= 4 && !secrets.some((x) => all.includes(x)),
      files,
    );
    const said = await refusal(call(`${a.mcp.slice(0, -2)}xx`, 'find_tasks'));
    check('another token opens nothing', /401/.test(said ?? ''), said);
    const stranger = await newUser();
    for (const what of ['keys', 'start', 'disconnect']) {
      const no = await refusal(
        postTo(`${URL_MCP}/link/${what}`, { link, seq: 1 }, stranger.token),
      );
      check(`somebody else can't send: ${what}`, /403/.test(no ?? ''), no);
    }
    await postTo(`${URL_MCP}/link/disconnect`, { link }, a.user.token);
    check(
      'nothing is left afterwards',
      !readdirSync(dir).some((f) => f.startsWith(link)),
    );
    const cut = await refusal(call(a.mcp, 'find_tasks'));
    check('and the token is worth nothing', /401/.test(cut ?? ''), cut);
  },
  'two people at once in one process': async () => {
    // Where it is always another day, and with a day that starts at another hour.
    const zones = ['Pacific/Kiritimati', 'Pacific/Honolulu'];
    const people = [];
    for (const [i, timeZone] of zones.entries()) {
      const user = {
        ...(await newUser()),
        salt: core.newTaskSalt(),
        key: randomBytes(32).toString('base64'),
        timeZone,
      };
      people.push({ token: await connect(user, URL_MCP), i, timeZone });
    }
    await Promise.all(
      people.flatMap(({ token, i }) =>
        Array.from({ length: 12 }, async (_, k) => {
          const { results } = await call(token, 'create_tasks', {
            tasks: [{ title: `p${i} ${k}` }],
          });
          await call(token, 'track_time', { id: results[0].id, duration: 60000 });
          await call(token, 'change_tag', { title: `p${i} tag ${k}` });
          if (k % 3 === 0) await call(token, 'archive_tasks', { ids: [results[0].id] });
        }),
      ),
    );
    for (const { token, i, timeZone } of people) {
      const all = JSON.stringify(await dump(token));
      const day = new Date().toLocaleDateString('sv', { timeZone });
      check(
        `person ${i} has all of their own and nothing else`,
        !all.includes(`p${1 - i} `) && all.split(`"p${i} `).length - 1 === 24,
        all.split(`"p${i} `).length - 1,
      );
      check(
        `and their own day`,
        all.split(`"timeSpentOnDay":{"${day}"`).length - 1 === 12,
      );
    }
  },
  'a device wins, and the assistant hears of it': async () => {
    const a = await account();
    await call(a.mcp, 'track_time', { id: a.ids[0], duration: 600000 });
    await call(a.mcp, 'edit_tasks', { tasks: [{ id: a.ids[1], notes: 'mine' }] });
    await call(a.other, 'track_time', { id: a.ids[0], duration: 60000 });
    const quiet = await call(a.mcp, 'find_tasks');
    check('more time is no news', !quiet.earlierChanges, quiet.earlierChanges);
    await call(a.other, 'track_time', { id: a.ids[0], duration: 1000, isSet: true });
    await call(a.other, 'edit_tasks', { tasks: [{ id: a.ids[1], notes: 'other' }] });
    const { earlierChanges } = await call(a.mcp, 'find_tasks');
    const told = JSON.stringify(earlierChanges ?? '');
    check(
      'less time and another note are',
      a.ids.slice(0, 2).every((id) => told.includes(id)),
      told,
    );
    check('and only once', !(await call(a.mcp, 'find_tasks')).earlierChanges);
  },
  'a large body from nobody': async () => {
    let sent = 0;
    const body = new ReadableStream({
      pull(c) {
        if ((sent += 65536) > 40e6) return c.close();
        c.enqueue(new Uint8Array(65536));
      },
    });
    const r = await fetch(`${URL_MCP}/link/start`, {
      method: 'POST',
      body,
      duplex: 'half',
      headers: { authorization: 'Bearer a.b.c' },
    }).then(
      (x) => x.status,
      () => 'closed',
    );
    check('it is refused before it is read', r !== 200 && sent < 5e6, [r, sent]);
  },
  'all data is replaced': async () => {
    const a = await account();
    await call(a.mcp, 'create_tasks', { tasks: [{ title: 'old' }] });
    const { replace } = await wire(a.user);
    await replace();
    const said = await refusal(
      call(a.mcp, 'create_tasks', { tasks: [{ title: 'late' }] }),
    );
    check('it stops and says why', /All data was replaced/.test(said ?? ''), said);
    const { serverSeq, op } = (await fetchOps(a.user)).at(-1);
    await leaveStart(
      a.user.token,
      { ...home.get(a.mcp), seq: serverSeq, clock: op.vectorClock },
      URL_MCP,
    );
    check('with a new start state it goes on', !(await titles(a.mcp)).length);
  },
};

const fetchOps = async (user) =>
  (
    await (
      await fetch(`${SYNC}/api/sync/ops?sinceSeq=0&limit=1000`, {
        headers: { authorization: `Bearer ${user.token}` },
      })
    ).json()
  ).ops;

/** An app that sends what we like, with the key of the tasks or, for a whole state, another one. */
const wire = async (user) => {
  const clientId = `B_${randomBytes(3).toString('hex')}`;
  const seal = (value, salt, key) => {
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', key, iv);
    return Buffer.concat([
      salt,
      iv,
      c.update(JSON.stringify(value)),
      c.final(),
      c.getAuthTag(),
    ]).toString('base64');
  };
  const send = async (at, body) => {
    const r = await fetch(SYNC + at, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${user.token}`,
      },
      body: JSON.stringify(body),
    });
    const json = await r.json();
    if (!r.ok || json.results?.some((x) => !x.accepted) || json.accepted === false)
      throw new Error(JSON.stringify(json));
  };
  let n = 0;
  return {
    compile: async (op) => {
      const clock = {};
      for (const { op: o } of await fetchOps(user))
        for (const [k, v] of Object.entries(o.vectorClock))
          clock[k] = Math.max(clock[k] ?? 0, v);
      clock[clientId] = ++n;
      const { payload, ...rest } = op;
      await send('/api/sync/ops', {
        clientId,
        ops: [
          {
            id: uuid(),
            clientId,
            vectorClock: clock,
            timestamp: Date.now(),
            schemaVersion: 2,
            ...rest,
            payload: seal(
              payload,
              Buffer.from(user.salt, 'base64'),
              Buffer.from(user.key, 'base64'),
            ),
            isPayloadEncrypted: true,
          },
        ],
      });
    },
    replace: async () => {
      await send('/api/sync/snapshot', {
        state: seal({ task: {} }, randomBytes(16), randomBytes(32)),
        clientId,
        reason: 'initial',
        vectorClock: { [clientId]: 1 },
        schemaVersion: 2,
        isPayloadEncrypted: true,
        isCleanSlate: true,
        opId: uuid(),
        snapshotOpType: 'SYNC_IMPORT',
        syncImportReason: 'PASSWORD_CHANGED',
      });
    },
  };
};
const uuid = () => {
  const t = Date.now().toString(16).padStart(12, '0');
  return `${t.slice(0, 8)}-${t.slice(8)}-7${randomUUID().slice(15)}`;
};

await start();
const second = await run(1915, otherDir, { SYNC_URL: SYNC });
for (const [name, test] of Object.entries(TESTS)) {
  if (!name.includes(only)) continue;
  rule = undefined;
  const late = wait(60_000).then(() =>
    Promise.reject(new Error('took longer than a minute')),
  );
  late.catch(() => undefined);
  await Promise.race([test(), late]).catch((e) => check(`${name}: ${e.stack}`, false));
}
await stop();
second.kill('SIGKILL');
console.log(failed ? `${failed} failed` : 'all right');
process.exit(failed ? 1 : 0);
