// Checks clashes.sql on made-up data. usage: node clashes.test.mjs
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
const db = new PGlite();
await db.exec(`
  CREATE TABLE operations (id text PRIMARY KEY, user_id integer NOT NULL, client_id text NOT NULL, server_seq integer NOT NULL,
    action_type text NOT NULL, op_type text NOT NULL, entity_type text NOT NULL, entity_id text, vector_clock jsonb NOT NULL,
    received_at bigint NOT NULL);
  CREATE INDEX operations_user_id_received_at_server_seq_idx ON operations (user_id, received_at, server_seq);
  CREATE TABLE sync_devices (client_id text, user_id integer, last_seen_at bigint NOT NULL, app_version text, PRIMARY KEY (user_id, client_id));
`);
const D = 86400000;
const today = Math.floor(Date.now() / D) * D;
let id = 0;
let seq = 0;
/** One uploaded change: device, its own number, item, action, days ago, seconds into the day. */
const op = (
  user,
  dev,
  n,
  item,
  action = '[Task Shared] updateTask',
  daysAgo = 2,
  second = 0,
  opType = 'UPD',
  type = 'TASK',
) =>
  db.query('INSERT INTO operations VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [
    `o${++id}`,
    user,
    `${dev}_secret`,
    ++seq,
    action,
    opType,
    type,
    item,
    { [`${dev}_secret`]: n },
    today - daysAgo * D + 36000000 + second * 1000,
  ]);
const LWW = '[TASK] LWW Update';
/** `n` accounts of the same kind, each with two devices. */
let user = 0;
const accounts = async (
  n,
  fill,
  devices = ['a', 'b'],
  versions = ['20.4.0', '20.0.0-x'],
) => {
  for (let i = 0; i < n; i++) {
    user++;
    for (const [k, dev] of devices.entries())
      await db.query('INSERT INTO sync_devices VALUES ($1,$2,$3,$4)', [
        `${dev}_secret`,
        user,
        today - D,
        versions[k],
      ]);
    await fill(user);
  }
};
// 12 accounts without a clash: two devices on the same day, and one of them alone on another day.
await accounts(12, async (u) => {
  await op(u, 'a', 1, 't1');
  await op(u, 'b', 1, 't2');
  await op(u, 'a', 2, 't1', undefined, 1);
});
// 11 accounts: device b comes back, 3 numbers are missing, and it settles t1 (twice in one return, counts once).
await accounts(11, async (u) => {
  await op(u, 'b', 1, 't9', undefined, 3);
  await op(u, 'a', 5, 't1', '[TimeTracking] Sync time spent');
  await op(u, 'b', 5, 't1', LWW, 2, 60);
  await op(u, 'b', 6, 't1', LWW, 2, 61);
});
// 10 accounts: a copy of a repeating task, and one number missing, but numbers arrive out of order.
await accounts(10, async (u) => {
  await op(u, 'b', 1, 't9', undefined, 3);
  await op(u, 'a', 1, 't1');
  await op(u, 'b', 4, 't3', undefined, 2, 60);
  await op(u, 'b', 2, 'rpt_x_2026-12-28', LWW, 2, 61);
});
// 10 accounts: numbers are missing because somebody imported a backup in between. Not covered.
await accounts(10, async (u) => {
  await op(u, 'b', 1, 't9', undefined, 3);
  await op(
    u,
    'a',
    1,
    'x',
    '[SP_ALL] Load(import) all data',
    2,
    0,
    'BACKUP_IMPORT',
    'ALL',
  );
  await op(u, 'b', 9, 't3', undefined, 2, 60);
});
// 3 accounts settle a board: a new kind, and too few accounts to print.
await accounts(3, async (u) => {
  await op(u, 'a', 1, 'b1', undefined, 2, 0, 'UPD', 'BOARD');
  await op(u, 'b', 1, 'b1', '[BOARD] LWW Update', 2, 60, 'UPD', 'BOARD');
});
// 10 + 1 accounts with a clash, but one device has an old app or never said which. Left out.
const old = async (u) => {
  await op(u, 'a', 1, 't1');
  await op(u, 'b', 1, 't1', LWW, 2, 60);
};
await accounts(10, old, undefined, ['20.4.0', '19.3.1']);
await accounts(1, old, undefined, ['20.4.0', null]);
// 20 accounts with one device, and changes older than 28 days: neither counts.
await accounts(20, (u) => op(u, 'a', 1, 't1'), ['a']);
await accounts(1, (u) => op(u, 'a', 1, 't1', undefined, 40));

const sql = readFileSync(new URL('./clashes.sql', import.meta.url), 'utf8').replace(
  /^\s*--.*$/gm,
  '',
);
const [, query] = sql.split(/SET statement_timeout = '60s';/);
const { rows } = await db.query(query);
const got = rows.map((r) =>
  [r.what, r.accounts, r.n, r.tasks, r.repeats, r.missing]
    .map((v) => v ?? '')
    .join(' | '),
);
const want = [
  'accounts | 58 | 58 |  |  | ',
  // 12 x 2, 11 x 2, 10 x 2, 10 x 2, 3, 11. The account with changes older than 28 days has none.
  'days with changes | 57 | 100 |  |  | ',
  'shared days, all | 57 | 57 |  |  | ',
  'left out for an old app | 11 | 11 |  |  | ',
  'left out for an import or repair | 10 | 10 |  |  | ',
  // Missing: 11 x 3 and 10 x 1. The board is a clash, but not covered.
  'shared days, counted | 36 | 36 | 11 | 10 | 43',
  'days t0 m0 | 15 | 15 | 0 | 0 | 0',
  'days t1 m1 | 11 | 11 | 11 | 0 | 33',
  'days the rest | 10 | 10 | 0 | 10 | 10',
  'clashes | 24 | 24 | 11 | 10 | 43',
  'clashes not covered | under 10 |  |  |  | ',
  'of those: over 100 missing | under 10 |  |  |  | ',
  'covered clashes with something new, too | under 10 |  |  |  | ',
  'clashes with missing numbers only | under 10 |  |  |  | ',
  'task settled, before that the other device: tracked time | 11 | 22 |  |  | ',
];
const missingLines = want.filter((w) => !got.includes(w));
const extra = got.filter((g) => !want.includes(g));
console.log(
  missingLines.length || extra.length
    ? `WRONG\nnot printed: ${missingLines.join('\n  ')}\nprinted instead: ${extra.join('\n  ')}`
    : `all ${want.length} lines as expected`,
);
if (/secret/.test(JSON.stringify(rows))) console.log('WRONG: an id was printed');
const plan = (await db.query('EXPLAIN ' + query)).rows.map((r) => r['QUERY PLAN']);
console.log(plan.filter((l) => / operations /.test(l)).join('\n'));
if (missingLines.length || extra.length) process.exitCode = 1;
