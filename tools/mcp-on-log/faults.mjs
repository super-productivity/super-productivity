// What goes wrong on the way: lost answers, a killed process, somebody faster, a newer app, a
// stolen disk. No browser. A second connection of the same account is the other device.
//   node tools/mcp-on-log/faults.mjs [<folder with server.cjs>] [<name to run>]
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { gunzipSync, gzipSync } from 'node:zlib';
import { call as callAt, createUser, SYNC } from './client.mjs';

const [bundle = '.tmp/mcp-on-log', only = ''] = process.argv.slice(2);
const dir = mkdtempSync(path.join(tmpdir(), 'mcp-faults-'));
const PORT = 1913;
const URL_MCP = `http://127.0.0.1:${PORT}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

let trial;
const start = async (env = {}) => {
  trial = spawn('node', ['-r', './tools/mcp-on-log/shim.cjs', `${bundle}/server.cjs`], {
    env: { ...process.env, MCP_PORT: PORT, MCP_DIR: dir, MCP_DEBUG: 1, ...env },
    stdio: ['ignore', 'ignore', process.env.VERBOSE ? 'inherit' : 'ignore'],
  });
  for (let i = 0; i < 100; i++) {
    if (
      await fetch(`${URL_MCP}/health`).then(
        (r) => r.ok,
        () => false,
      )
    )
      return;
    await wait(50);
  }
  throw new Error('The trial did not start');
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

const post = async (at, body, token) => {
  const r = await fetch(URL_MCP + at, {
    method: 'POST',
    body: JSON.stringify(body),
    headers: token ? { authorization: `Bearer ${token}` } : {},
  });
  if (!r.ok) throw new Error(`${at}: ${r.status}`);
  return r.json();
};
const connect = async (user, password = 'pw', url = SYNC) =>
  (
    await post('/connect', {
      url,
      syncToken: user.token,
      password,
      timeZone: 'Europe/Berlin',
    })
  ).token;
const call = (token, tool, args) => callAt(token, tool, args, URL_MCP);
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
  const user = await createUser(`fault-${randomUUID()}`);
  const other = await connect(user);
  const made = await call(other, 'create_tasks', {
    tasks: Array.from({ length: n }, (_, i) => ({ title: `t${i}` })),
  });
  const mcp = await connect(user, 'pw', 'http://127.0.0.1:1914');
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
  const all = (
    await Promise.all([mcp, other, await connect(user)].map((t) => post('/dump', {}, t)))
  ).map((s) => lines(s, '', []));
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
      title: `s${i} @tomorrow`,
      isIgnoreShortSyntax: false,
    }));
    await refusal(call(a.mcp, 'create_tasks', { tasks }));
    await wait(200);
    await start();
    const half = await titles(a.other);
    check('half of it is there', half.length > 3 && half.length < 103, half.length);
    await call(a.mcp, 'create_tasks', { tasks });
    const { tasks: now } = await call(a.other, 'find_tasks', { limit: 1000 });
    const mine = now.filter((t) => t.title[0] === 's');
    check(
      'asked again: the rest is added, nothing twice',
      mine.length === 100 && mine.every((t) => !t.title.includes('@')),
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
    const [last] = (await call(a.other, 'get_tasks', { ids: [a.ids[99]] })).results;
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
    const [t] = (await call(a.other, 'get_tasks', { ids: [a.ids[0]] })).results;
    check('the time counts twice', t.timeSpent === 120000, t.timeSpent);
  },
  'the server was restored from a backup': async () => {
    const a = await account();
    const own = async () => {
      const r = await fetch(`${SYNC}/api/sync/ops?sinceSeq=0&limit=1000`, {
        headers: { authorization: `Bearer ${a.user.token}` },
      });
      const { ops } = await r.json();
      const id = ops.at(-1).op.clientId;
      return ops.at(-1).op.vectorClock[id];
    };
    for (let i = 0; i < 30; i++)
      await call(a.mcp, 'edit_tasks', { tasks: [{ id: a.ids[0], title: `r${i}` }] });
    const before = await own();
    const id = Number(a.user.userId);
    const sql = (text) => execFileSync('tools/mcp-on-log/server.sh', ['sql', text]);
    sql(`DELETE FROM operations WHERE user_id = ${id} AND server_seq > 20;
      UPDATE user_sync_state SET last_seq = 20 WHERE user_id = ${id}`);
    await call(a.mcp, 'create_tasks', { tasks: [{ title: 'after' }] });
    // It counts on at least from the last state it saved, which is after 25 changes.
    check('its clock does not start again', (await own()) > 20 && before === 30, [
      before,
      await own(),
    ]);
    check(
      'and the change is there',
      (await titles(await connect(a.user))).includes('after'),
    );
    sql(`DELETE FROM operations WHERE user_id = ${id};
      DELETE FROM user_sync_state WHERE user_id = ${id}`);
    const said = await refusal(
      call(a.mcp, 'create_tasks', { tasks: [{ title: 'first' }] }),
    );
    check(
      'an emptied server: it waits for an app',
      /Open the app/.test(said ?? ''),
      said,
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
    const [one] = (await call(a.other, 'get_tasks', { ids: [a.ids[0]] })).results;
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
    const { results } = await call(a.other, 'get_tasks', { ids: a.ids });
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
    const [old] = (await call(a.other, 'get_tasks', { ids: [a.ids[2]] })).results;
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
    const { results } = await call(a.other, 'get_tasks', { ids: a.ids });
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
    const [t0, t1] = (await call(a.other, 'get_tasks', { ids: a.ids })).results;
    check('an unknown action does no harm', t0.title === 'still works', t0);
    check(
      'an unknown field stays',
      t1.title === 'keeps' && t1.newField?.deep[0] === 1,
      t1,
    );
    await call(a.mcp, 'archive_tasks', { ids: [a.ids[1]] });
    await call(a.mcp, 'restore_tasks', { ids: [a.ids[1]] });
    const [back] = (await call(a.other, 'get_tasks', { ids: [a.ids[1]] })).results;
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
    const id = createHash('sha256').update(a.mcp).digest('hex');
    const files = readdirSync(dir).filter((f) => f.startsWith(id));
    const all = Buffer.concat(files.map((f) => readFileSync(path.join(dir, f)))).toString(
      'latin1',
    );
    check(
      'nothing readable in the files',
      files.length >= 4 &&
        ![a.mcp, a.user.token, 'secret title'].some((s) => all.includes(s)),
      files,
    );
    const said = await refusal(call(`${a.mcp.slice(0, -2)}xx`, 'find_tasks'));
    check('another token opens nothing', /Unknown connection/.test(said ?? ''), said);
    await post('/disconnect', {}, a.mcp);
    check('nothing is left afterwards', !readdirSync(dir).some((f) => f.startsWith(id)));
  },
  'the password is changed': async () => {
    const a = await account();
    const { replace } = await wire(a.user);
    await replace('another password');
    const said = await refusal(
      call(a.mcp, 'create_tasks', { tasks: [{ title: 'late' }] }),
    );
    check('it stops and says why', /password was changed/.test(said ?? ''), said);
    const again = await connect(a.user, 'another password');
    check(
      'connected again it works',
      !(await titles(again)).includes('late'),
      await titles(again),
    );
  },
};

/** An app that sends what we like: with the same encryption, written here a second time. */
const wire = async (user) => {
  const { argon2id } = createRequire(import.meta.url)('hash-wasm');
  const { createCipheriv, randomBytes } = await import('node:crypto');
  const clientId = `B_${randomBytes(3).toString('hex')}`;
  const seal = async (value, password) => {
    const salt = randomBytes(16),
      iv = randomBytes(12);
    const key = await argon2id({
      password,
      salt,
      hashLength: 32,
      parallelism: 1,
      iterations: 3,
      memorySize: 65536,
      outputType: 'binary',
    });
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
  const ops = async () =>
    (
      await (
        await fetch(`${SYNC}/api/sync/ops?sinceSeq=0&limit=1000`, {
          headers: { authorization: `Bearer ${user.token}` },
        })
      ).json()
    ).ops;
  let n = 0;
  return {
    compile: async (op) => {
      const clock = {};
      for (const { op: o } of await ops())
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
            payload: await seal(payload, 'pw'),
            isPayloadEncrypted: true,
          },
        ],
      });
    },
    replace: async (password) => {
      const other = await connect(user);
      const state = await post('/dump', {}, other);
      await send('/api/sync/snapshot', {
        state: await seal(state, password),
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
console.log(failed ? `${failed} failed` : 'all right');
process.exit(failed ? 1 : 0);
