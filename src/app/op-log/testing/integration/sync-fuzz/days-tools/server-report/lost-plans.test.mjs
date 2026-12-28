// Checks lost-plans.sql on made-up data. usage: node lost-plans.test.mjs
import { PGlite } from '@electric-sql/pglite';
import { readFileSync } from 'node:fs';
const db = new PGlite();
await db.exec(`
  CREATE TABLE operations (id text PRIMARY KEY, user_id integer NOT NULL, client_id text NOT NULL, server_seq integer NOT NULL,
    action_type text NOT NULL, op_type text NOT NULL, entity_type text NOT NULL, entity_id text, vector_clock jsonb NOT NULL,
    client_timestamp bigint NOT NULL, received_at bigint NOT NULL, UNIQUE (user_id, server_seq));
  CREATE INDEX operations_user_id_received_at_server_seq_idx ON operations (user_id, received_at, server_seq);
  CREATE TABLE sync_devices (client_id text, user_id integer, last_seen_at bigint NOT NULL, app_version text, PRIMARY KEY (user_id, client_id));
`);
const D = 86400000;
const today = Math.floor(Date.now() / D) * D;
const COPY = 'rpt_x_2026-12-26';
let seq = 0;
let user = 0;
let clocks = {};
const ADD = '[Task Shared] addTask';
const PLAN = '[Planner] Plan Task for Day';
const TIME = '[Task Shared] scheduleTaskWithTime';
const SNOOZE = '[Task Shared] reScheduleTaskWithTime';
const DISMISS = '[Task Shared] unscheduleTask';
/** `sees`: what the device knows of the other one's numbers from here on. */
const op = async (
  dev,
  action,
  second,
  { item = COPY, sees, skip = 0, opType = 'UPD', type } = {},
) => {
  const other = dev === 'a' ? 'b' : 'a';
  const mine = (clocks[dev] ??= { [dev]: 0 });
  if (sees) mine[other] = clocks[other]?.[other] ?? 0;
  mine[dev] += 1 + skip;
  const clock = Object.fromEntries(
    Object.entries(mine).map(([d, n]) => [`${d}_secret`, n]),
  );
  const at = today - 2 * D + 36000000 + second * 1000;
  await db.query('INSERT INTO operations VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [
    `o${++seq}`,
    user,
    `${dev}_secret`,
    seq,
    action,
    opType,
    type ?? (action === PLAN ? 'PLANNER' : 'TASK'),
    item,
    clock,
    at,
    at,
  ]);
};
const SETTLE = '[TASK] LWW Update';
const accounts = async (n, fill, version = '20.4.0') => {
  for (let i = 0; i < n; i++) {
    user++;
    clocks = {};
    for (const [dev, v] of [
      ['a', '20.4.0'],
      ['b', version],
    ])
      await db.query('INSERT INTO sync_devices VALUES ($1,$2,$3,$4)', [
        `${dev}_secret`,
        user,
        today - D,
        v,
      ]);
    await op('b', '[Task Shared] updateTask', -7200, { item: 't0' });
    await fill();
  }
};
/** b makes its own copy without having seen a's, gives that change up and settles with its own version. */
const settle = (second = 9000) => op('b', SETTLE, second, { sees: true, skip: 2 });
const lose = async () => {
  await op('a', ADD, 0);
  await op('a', PLAN, 60);
  await settle();
};
// 12 accounts move a copy to another day, and it comes back. Before the clash is settled, b sends something else and settles another copy.
await accounts(12, async () => {
  await op('a', ADD, 0);
  await op('a', PLAN, 60);
  await op('b', '[Task Shared] updateTask', 9000, { item: 't9' });
  await op('b', SETTLE, 9001, { item: 'rpt_y_2026-12-26', sees: true, skip: 2 });
  await op('b', SETTLE, 9001);
});
// Only a time gets lost: 10 set it by hand, 10 snoozed the reminder, 10 dismissed it.
for (const action of [TIME, SNOOZE, DISMISS])
  await accounts(10, async () => {
    await op('a', ADD, 0);
    await op('a', action, 60);
    await settle();
  });
// 10 lose a time and, with another copy on the same day, a new date: that day counts once, as moved.
await accounts(10, async () => {
  await op('a', ADD, 0, { item: 'rpt_y_2026-12-26' });
  await op('a', TIME, 60, { item: 'rpt_y_2026-12-26' });
  await op('a', ADD, 61);
  await op('a', '[Planner] Transfer Task', 90);
  await op('b', SETTLE, 9000, { item: 'rpt_y_2026-12-26', sees: true, skip: 2 });
  await op('b', SETTLE, 9001);
});
// Nothing lost: 10 only made it, with its time. 10 finished it. 10: b had seen a's copy before a planned it.
await accounts(10, async () => {
  await op('a', ADD, 0);
  await op('a', TIME, 1);
  await settle();
});
await accounts(10, async () => {
  await op('a', ADD, 0);
  await op('a', '[Task Shared] updateTask', 60);
  await settle();
});
await accounts(10, async () => {
  await op('a', ADD, 0);
  await op('b', '[Task Shared] updateTask', 30, { item: 't8', sees: true });
  await op('a', PLAN, 60);
  await settle();
});
// 10: somebody planned it again afterwards. 10: a planned it only after that. Ordinary tasks don't count.
await accounts(10, async () => {
  await lose();
  await op('a', PLAN, 9900);
});
await accounts(10, async () => {
  await op('a', ADD, 0);
  await settle();
  await op('a', PLAN, 9900);
});
await accounts(10, async () => {
  await op('a', ADD, 0, { item: 't1' });
  await op('a', PLAN, 60, { item: 't1' });
  await op('b', SETTLE, 9000, { item: 't1', sees: true, skip: 2 });
});
// Left out: an old app, and a day with an import.
await accounts(10, lose, '19.3.1');
await accounts(10, async () => {
  await lose();
  await op('a', '[SP_ALL] Load(import) all data', 9500, {
    item: null,
    type: 'ALL',
    opType: 'BACKUP_IMPORT',
  });
});

const sql = readFileSync(new URL('./lost-plans.sql', import.meta.url), 'utf8').replace(
  /^\s*--.*$/gm,
  '',
);
const [, query] = sql.split(/SET statement_timeout = '60s';/);
const { rows } = await db.query(query);
const print = (list) =>
  list.map(({ nr, ...r }) =>
    Object.values(r)
      .map((v) => v ?? '')
      .join(' | '),
  );
const got = print(rows);
const plan = (await db.query('EXPLAIN ' + query)).rows.map((r) => r['QUERY PLAN']);
await db.query('DELETE FROM operations WHERE action_type = $1', [SETTLE]);
got.push(...print((await db.query(query)).rows).slice(4));
const want = [
  'accounts | 132 | 132 | ',
  'of those: left out for an old app | 10 | 10 | ',
  'shared days left out for an import or repair | 10 | 10 | ',
  'shared days, counted | 112 | 112 | ',
  'DAYS ON WHICH A TASK MOVED TO ANOTHER DAY CAME BACK | 22 | 22 | 196.4',
  'such tasks | 22 | 22 | ',
  'days on which only a time got lost, maybe just a snoozed reminder | 30 | 30 | 267.9',
  // Without a settled clash, the lines are still there.
  'DAYS ON WHICH A TASK MOVED TO ANOTHER DAY CAME BACK | 0 | 0 | ',
  'such tasks | 0 | 0 | ',
  'days on which only a time got lost, maybe just a snoozed reminder | 0 | 0 | ',
];
const isRight = JSON.stringify(got) === JSON.stringify(want);
console.log(
  isRight ? `all ${want.length} lines as expected` : `WRONG\n${got.join('\n')}`,
);
if (/secret|rpt_/.test(JSON.stringify(rows))) console.log('WRONG: an id was printed');
console.log(plan.filter((l) => / operations /.test(l)).join('\n'));
if (!isRight) process.exitCode = 1;
