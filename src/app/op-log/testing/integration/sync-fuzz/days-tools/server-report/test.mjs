// Checks regular-days.sql, open-apps.sql and assistants.sql on made-up data. usage: node test.mjs
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
const db = new PGlite();
await db.exec(`
  CREATE TABLE operations (id text PRIMARY KEY, user_id integer NOT NULL, client_id text NOT NULL, server_seq integer NOT NULL,
    action_type text NOT NULL, op_type text NOT NULL, entity_type text NOT NULL, entity_id text, entity_ids text[] NOT NULL DEFAULT '{}',
    payload_bytes bigint NOT NULL DEFAULT 0, client_timestamp bigint NOT NULL, received_at bigint NOT NULL);
  CREATE INDEX operations_user_id_received_at_server_seq_idx ON operations (user_id, received_at, server_seq);
  CREATE TABLE sync_devices (client_id text, user_id integer, last_seen_at bigint NOT NULL, PRIMARY KEY (user_id, client_id));
`);
const D = 86400000,
  today = Math.floor(Date.now() / D) * D;
let n = 0;
const op = (
  user,
  client,
  daysAgo,
  entity,
  {
    wait = 2000,
    type = '[Task Shared] updateTask',
    opType = 'UPD',
    ids = [],
    bytes = 500,
  } = {},
) => {
  const at = today - daysAgo * D + 3600000 * 10 + ++n;
  return db.query(
    'INSERT INTO operations VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)',
    [`o${n}`, user, client, n, type, opType, 'TASK', entity, ids, bytes, at - wait, at],
  );
};
const dev = (user, client, daysAgo = 1) =>
  db.query('INSERT INTO sync_devices VALUES ($1,$2,$3)', [
    client,
    user,
    today - daysAgo * D,
  ]);
// account 1: two devices. Day -1: both change t1 (one entry in a list of ids), one late. Day -2: both write, b after a conflict it won.
await dev(1, 'a');
await dev(1, 'b');
await op(1, 'a', 1, 't1');
await op(1, 'b', 1, 't9', { ids: ['t9', 't1'], wait: 120000 });
await op(1, 'a', 2, 't1');
await op(1, 'b', 2, 't2', { type: '[TASK] LWW Update' });
// account 2: one device, tracks time, 4 changes on one day; one full upload that must not count as a change
await dev(2, 'c');
for (let i = 0; i < 4; i++)
  await op(2, 'c', 3, 't1', { type: '[TimeTracking] Sync time spent' });
await op(2, 'c', 3, 'x', { opType: 'SYNC_IMPORT', bytes: 90000 });
// account 3: two devices, a conflict the uploader won; an old change outside the window
await dev(3, 'd');
await dev(3, 'e');
await op(3, 'd', 4, 't1', { type: '[TASK] LWW Update' });
await op(3, 'e', 4, 't5', { wait: 2 * 3600000 });
await op(3, 'e', 20, 't1');
// account 4: device not seen for a month
await dev(4, 'f', 30);
await op(4, 'f', 30, 't1');
const sql = readFileSync(new URL('./regular-days.sql', import.meta.url), 'utf8').replace(
  /^--.*$/gm,
  '',
);
const [, query] = sql.split(/SET statement_timeout = '60s';/);
const { rows } = await db.query(query);
const got = rows.map((r) => Number(r.value));
for (const r of rows) console.log(String(r.nr).padStart(2), r.what.padEnd(64), r.value);
//            accounts, 2+dev %, days, median, p90, tracked %, two wrote %, conflict day %, per 1000, late day %, bytes, state, hour late %, day late %, hour late and conflict %
const want = [3, 66.7, 4, 2, 3.4, 25, 75, 66.7, 333.33, 66.7, 500, 90000, 33.3, 0, 33.3];
const bad = want.flatMap((w, i) =>
  Math.abs(w - got[i]) > 0.051 ? [`${rows[i].what}: ${got[i]} instead of ${w}`] : [],
);
console.log(
  bad.length ? `WRONG\n${bad.join('\n')}` : `all ${want.length} values as expected`,
);
const plan = await db.query('EXPLAIN ' + query);
console.log(
  plan.rows
    .map((r) => r['QUERY PLAN'])
    .filter((l) => /operations/.test(l))
    .join('\n'),
);

// open-apps.sql. Account 1: desktop open now, phone two hours ago. 2: a tab half an hour ago.
// 3: phone open now. 4: phone three days ago. 5: desktop eight days ago, so not counted.
await db.exec('DELETE FROM sync_devices');
for (const [user, client, minutesAgo] of [
  [1, 'E_a', 1],
  [1, 'A_b', 120],
  [2, 'B_c', 30],
  [3, 'I_d', 2],
  [4, 'A_e', 3 * 1440],
  [5, 'E_f', 8 * 1440],
])
  await db.query('INSERT INTO sync_devices VALUES ($1,$2,$3)', [
    client,
    user,
    Date.now() - minutesAgo * 60000,
  ]);
const [, openApps] = readFileSync(new URL('./open-apps.sql', import.meta.url), 'utf8')
  .replace(/^--.*$/gm, '')
  .split(/SET statement_timeout = '60s';/);
const [open] = (await db.query(openApps)).rows;
delete open.utc;
const seen = Object.values(open).map(Number).join(' ');
//              accounts, open now %, last hour %, last day %, desktop %, browser %, phone %
const wantSeen = '4 50 75 75 25 0 25';
console.log(
  seen === wantSeen
    ? 'open apps as expected'
    : `WRONG open apps: ${seen} instead of ${wantSeen}`,
);

// assistants.sql. The five accounts above were all seen within 30 days. 1: two connections, one used
// two days ago. 2: connected 100 days ago, last used 40 days ago. 3: connected five days ago, never used.
await db.exec(
  'CREATE TABLE capture_grants (user_id integer NOT NULL, created_at bigint NOT NULL, last_used_at bigint)',
);
const [, assistants] = readFileSync(new URL('./assistants.sql', import.meta.url), 'utf8')
  .replace(/^--.*$/gm, '')
  .split(/SET statement_timeout = '60s';/);
const users = async () =>
  Object.values((await db.query(assistants)).rows[0])
    .map(Number)
    .join(' ');
const nobody = await users();
for (const [user, connected, used] of [
  [1, 10, 2],
  [1, 9, null],
  [2, 100, 40],
  [3, 5, null],
])
  await db.query('INSERT INTO capture_grants VALUES ($1,$2,$3)', [
    user,
    Date.now() - connected * D,
    used === null ? null : Date.now() - used * D,
  ]);
const some = await users();
//                      accounts, with an assistant, new, used
console.log(
  nobody === '5 0 0 0' && some === '5 3 2 1'
    ? 'assistants as expected'
    : `WRONG assistants: ${nobody} instead of 5 0 0 0, ${some} instead of 5 3 2 1`,
);
