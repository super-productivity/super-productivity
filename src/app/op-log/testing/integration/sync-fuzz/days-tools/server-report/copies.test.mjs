// Checks copies.sql and assistant-apps.sql on made-up data. usage: node copies.test.mjs
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
const db = new PGlite();
await db.exec(`
  CREATE TABLE operations (id text PRIMARY KEY, user_id integer NOT NULL, client_id text NOT NULL, server_seq integer NOT NULL,
    action_type text NOT NULL, op_type text NOT NULL, entity_type text NOT NULL, entity_id text,
    client_timestamp bigint NOT NULL, received_at bigint NOT NULL);
  CREATE INDEX operations_user_id_received_at_server_seq_idx ON operations (user_id, received_at, server_seq);
  CREATE TABLE sync_devices (client_id text, user_id integer, last_seen_at bigint NOT NULL, app_version text, PRIMARY KEY (user_id, client_id));
  CREATE TABLE capture_grants (id text, user_id integer, last_used_at bigint);
`);
const D = 86400000;
const today = Math.floor(Date.now() / D) * D;
let seq = 0;
let user = 0;
const ADD = '[Task Shared] addTask';
const SETTLE = '[TASK] LWW Update';
const op = (
  dev,
  action,
  second,
  item = 'rpt_x_2026-12-26',
  type = 'TASK',
  opType = 'UPD',
) => {
  const at = today - 2 * D + 36000000 + second * 1000;
  return db.query('INSERT INTO operations VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [
    `o${++seq}`,
    user,
    `${dev}_secret`,
    seq,
    action,
    opType,
    type,
    item,
    at,
    at,
  ]);
};
const accounts = async (n, fill, version = '20.4.0', seen = today - D) => {
  for (let i = 0; i < n; i++) {
    user++;
    for (const [dev, v] of [
      ['a', '20.4.0'],
      ['b', version],
    ])
      await db.query('INSERT INTO sync_devices VALUES ($1,$2,$3,$4)', [
        `${dev}_secret`,
        user,
        seen,
        v,
      ]);
    await fill();
  }
};
// 12 accounts: a only makes the copy, with its time. What b did itself, and what a does later, doesn't count.
await accounts(12, async () => {
  await op('a', ADD, 0);
  await op('a', '[Task Shared] scheduleTaskWithTime', 1);
  await op('b', '[TimeTracking] Sync time spent', 50);
  await op('b', SETTLE, 55);
  await op('a', '[Task Shared] updateTask', 90);
  await op('a', '[Planner] Plan Task for Day', 95, undefined, 'PLANNER');
});
// 10: a only makes the copy, hours before b.
await accounts(10, async () => {
  await op('a', ADD, 0);
  await op('b', SETTLE, 9000);
});
// 11: a finishes the copy, then plans it. Planned counts. Its subtask is settled, too, and isn't a copy of its own.
await accounts(11, async () => {
  await op('a', ADD, 0);
  await op('a', '[Task Shared] updateTask', 20);
  await op('a', '[Planner] Plan Task for Day', 30, undefined, 'PLANNER');
  await op('b', SETTLE, 60);
  await op('b', SETTLE, 60, 'rpt_x_2026-12-26_sub_0');
});
// 10: a tracks time. 10: a changes it. 10: a gives it a time by hand. 3: a deletes it.
await accounts(10, async () => {
  await op('a', ADD, 0);
  await op('a', '[TimeTracking] Sync time spent', 30);
  await op('b', SETTLE, 60);
});
await accounts(10, async () => {
  await op('a', ADD, 0);
  await op('a', '[Task Shared] updateTask', 30);
  await op('b', SETTLE, 60);
});
await accounts(10, async () => {
  await op('a', ADD, 0);
  await op('a', '[Task Shared] scheduleTaskWithTime', 30);
  await op('b', SETTLE, 60);
});
await accounts(3, async () => {
  await op('a', ADD, 0);
  await op('a', '[Task Shared] deleteTask', 30);
  await op('b', SETTLE, 60);
});
// Left out: an old app, and a day with an import. An ordinary task is no copy.
const plain = async () => {
  await op('a', ADD, 0);
  await op('b', SETTLE, 60);
};
await accounts(10, plain, '19.3.1');
await accounts(10, async () => {
  await plain();
  await op('a', '[SP_ALL] Load(import) all data', 70, null, 'ALL', 'BACKUP_IMPORT');
});
await accounts(10, async () => {
  await op('a', ADD, 0, 't1');
  await op('b', SETTLE, 60, 't1');
});

const run = async (file) => {
  const sql = readFileSync(new URL(file, import.meta.url), 'utf8').replace(
    /^\s*--.*$/gm,
    '',
  );
  const [, query] = sql.split(/SET statement_timeout = '60s';/);
  const { rows } = await db.query(query);
  if (/secret/.test(JSON.stringify(rows))) console.log('WRONG: an id was printed');
  return {
    query,
    got: rows.map(({ utc, nr, ...r }) =>
      Object.values(r)
        .map((v) => v ?? '')
        .join(' | '),
    ),
  };
};
const check = (name, got, want) => {
  const isRight = JSON.stringify(got) === JSON.stringify(want);
  console.log(
    isRight
      ? `${name}: all ${want.length} lines as expected`
      : `${name}: WRONG\n${got.join('\n')}`,
  );
  if (!isRight) process.exitCode = 1;
};
const copies = await run('./copies.sql');
check('copies.sql', copies.got, [
  'copies of repeating tasks that were settled | 66 | 66',
  'before that, the other device had only made it, within the same minute | 12 | 12',
  'before that, the other device had only made it, earlier | 10 | 10',
  'before that, the other device had planned it | 21 | 21',
  'before that, the other device had tracked time on it | 10 | 10',
  'before that, the other device had changed it: finished, note, title | 10 | 10',
  'before that, the other device had archived or deleted it | under 10 | ',
]);
const plan = (await db.query('EXPLAIN ' + copies.query)).rows.map((r) => r['QUERY PLAN']);
console.log(plan.filter((l) => / operations /.test(l)).join('\n'));

// Accounts 1 to 40 used an assistant in the last 30 days, account 1 with two connections. 41 to 45 did so before.
// 12 have an app open now, 20 within the hour, 30 within the day. Account 40 has no device any more.
for (let u = 1; u <= 45; u++)
  await db.query('INSERT INTO capture_grants VALUES ($1,$2,$3)', [
    `g${u}`,
    u,
    Date.now() - (u > 40 ? 40 : 2) * D,
  ]);
await db.query('INSERT INTO capture_grants VALUES ($1,$2,$3)', ['g1b', 1, Date.now()]);
const minutes = (u) => (u <= 12 ? 1 : u <= 20 ? 30 : u <= 30 ? 300 : 3000);
for (let u = 1; u <= 45; u++)
  await db.query('UPDATE sync_devices SET last_seen_at = $1 WHERE user_id = $2', [
    Date.now() - minutes(u) * 60000,
    u,
  ]);
await db.query('DELETE FROM sync_devices WHERE user_id = 40');
check('assistant-apps.sql', (await run('./assistant-apps.sql')).got, [
  'accounts that used an assistant in 30 days | 40 | 100.0',
  'of those: an app is open now | 12 | 30.0',
  'of those: within the last hour | 20 | 50.0',
  'of those: within the last day | 30 | 75.0',
]);
