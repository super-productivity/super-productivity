/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
/* eslint-disable no-console -- a command line tool */
/**
 * Real HTTP, real Postgres, encrypted and packed rows, several devices of an account at the same time.
 *   run.ts faults <accounts> <seconds>   lost answers, killed connections, a database crash, a restored backup
 *   run.ts load <accounts> <seconds>     as fast as it goes
 */
import http from 'node:http';
import { gzipSync, gunzipSync } from 'node:zlib';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { Clock, LocalStore } from '../../../../../../field-sync/core/kernel';
import type { Row } from '../../../../../../field-sync/core/kernel';

const [, , mode, accountsArg, secondsArg] = process.argv;
const ACCOUNTS = Number(accountsArg),
  SECONDS = Number(secondsArg);
const P = process.env['TOOLS']!;
const sql = (q: string): Promise<string> =>
  new Promise<string>((ok, no) =>
    execFile(`${P}/pg.sh`, ['sql', q], (e, out) => (e ? no(e) : ok(out.trim()))),
  );
const sleep = (ms: number): Promise<unknown> => new Promise((ok) => setTimeout(ok, ms));
const agent = new http.Agent({ keepAlive: true, maxSockets: 200 });
const key = randomBytes(32);
const seal = (row: Row): string => {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  return Buffer.concat([
    iv,
    c.update(gzipSync(JSON.stringify(row))),
    c.final(),
    c.getAuthTag(),
  ]).toString('base64');
};
const open = (b: string): Row => {
  const x = Buffer.from(b, 'base64');
  const d = createDecipheriv('aes-256-gcm', key, x.subarray(0, 12));
  d.setAuthTag(x.subarray(-16));
  return JSON.parse(
    gunzipSync(Buffer.concat([d.update(x.subarray(12, -16)), d.final()])).toString(),
  );
};

const lat: number[] = [];
const count = { requests: 0, failed: 0, dropped: 0, stale: 0, rows: 0 };
const post = (user: number, body: unknown): Promise<any> =>
  new Promise<any>((ok, no) => {
    const t = performance.now();
    const q = http.request(
      { agent, port: 54330, host: '127.0.0.1', path: `/${user}`, method: 'POST' },
      (s) => {
        const parts: Buffer[] = [];
        s.on('data', (d) => parts.push(d));
        s.on('end', () => {
          lat.push(performance.now() - t);
          count.requests++;
          if (s.statusCode !== 200) {
            count.failed++;
            no(new Error(parts.toString()));
          } else ok(JSON.parse(Buffer.concat(parts).toString()));
        });
      },
    );
    q.on('error', (e) => {
      count.failed++;
      no(e);
    });
    q.end(JSON.stringify(body));
  });

let isFaulty = mode === 'faults';
class Device {
  store: LocalStore;
  mine = new Map<string, string>();
  user: number;
  name: string;
  constructor(user: number, name: string) {
    this.user = user;
    this.name = name;
    this.store = new LocalStore(new Clock(name, () => Date.now()));
  }
  write(): void {
    const id = `task:${Math.floor(Math.random() ** 2 * 60)}`;
    const cell = ['title', 'done', 'due', 'notes', `time/2026-12-26/${this.name}`][
      Math.floor(Math.random() * 5)
    ];
    this.store.write(id, {
      [cell]:
        cell === 'notes'
          ? 'text '.repeat(20 + Math.random() * 60)
          : Math.random().toString(36),
    });
    this.mine.set(`${id} ${cell}`, this.store.rows.get(id)![cell][0]);
  }
  async sync(): Promise<void> {
    for (let turn = 0; ; turn++) {
      if (turn > 200) throw new Error('never gets through');
      const s = this.store;
      const sent = [...s.dirty]
        .slice(0, 500)
        .map((id) => ({ id, version: s.base.get(id) ?? 0, row: s.rows.get(id)! }));
      const res = await post(this.user, {
        since: s.cursor ?? 0,
        life: s.life,
        ids: sent.map((r) => r.id),
        bases: sent.map((r) => r.version),
        blobs: sent.map((r) => seal(r.row)),
      });
      // The answer gets lost on the way: the server has it, the device does not know.
      if (isFaulty && Math.random() < 0.1) {
        count.dropped++;
        throw new Error('lost');
      }
      if (res.life !== s.life) s.join(res.life);
      if (sent.length && !res.landed) count.stale++;
      s.merge(
        res.news.map(([id, version, blob]: [string, number, string]) => ({
          id,
          version,
          row: open(blob),
        })),
        res.cursor,
        true,
      );
      if (res.landed) {
        s.pushed(sent, res.landed);
        count.rows += sent.length;
      }
      if (!res.more && !s.dirty.size) return;
    }
  }
}
const dump = (rows: Iterable<[string, Row]>): string =>
  JSON.stringify(
    [...rows]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([id, r]) => [
        id,
        Object.keys(r)
          .sort()
          .map((c) => [c, r[c]]),
      ]),
  );

await sql(`DROP TABLE IF EXISTS entry, account, entry_backup, account_backup;
 CREATE TABLE account (user_id int PRIMARY KEY, head bigint NOT NULL DEFAULT 0, life text NOT NULL) WITH (fillfactor = 50);
 CREATE TABLE entry (user_id int NOT NULL, id text NOT NULL, version bigint NOT NULL,
   blob bytea NOT NULL, PRIMARY KEY (user_id, id)) WITH (fillfactor = 85);
 CREATE UNIQUE INDEX entry_version ON entry (user_id, version);
 INSERT INTO account SELECT g, 0, 'first' FROM generate_series(1, ${ACCOUNTS}) g;`);
const accounts = Array.from({ length: ACCOUNTS }, (_, u) =>
  ['A', 'B', 'C'].map((n) => new Device(u + 1, n)),
);
const end = Date.now() + SECONDS * 1000;
const events: string[] = [];
const live = accounts.flat().map(async (d) => {
  while (Date.now() < end) {
    for (let i = 0; i < 1 + Math.random() * 4; i++) d.write();
    try {
      await d.sync();
    } catch (e) {
      if ((e as Error).message === 'never gets through') throw e;
      await sleep(20 + Math.random() * 100);
    }
    if (mode === 'faults') await sleep(Math.random() * 60);
  }
});
if (mode === 'faults') {
  await sleep(SECONDS * 200);
  await sql(
    'CREATE TABLE entry_backup AS TABLE entry; CREATE TABLE account_backup AS TABLE account',
  );
  events.push('backup taken');
  for (let i = 0; i < 5; i++) {
    await sleep(SECONDS * 60);
    await sql(
      `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE pid <> pg_backend_pid() AND backend_type = 'client backend'`,
    );
    events.push('all connections killed');
  }
  await new Promise((ok) => execFile(`${P}/pg.sh`, ['crash'], ok));
  events.push('database crashed and came back');
  await sleep(SECONDS * 50);
  await sql(
    `BEGIN; LOCK account, entry; DELETE FROM entry; INSERT INTO entry SELECT * FROM entry_backup;
     UPDATE account a SET head = b.head, life = 'second' FROM account_backup b WHERE a.user_id = b.user_id; COMMIT`,
  );
  events.push('old backup restored');
}
await Promise.all(live);
isFaulty = false;
for (let i = 0; i < 2; i++)
  await Promise.all(
    accounts.map(async (devices) => {
      for (const d of devices) await d.sync();
    }),
  );

let differ = 0,
  lost = 0,
  cells = 0;
for (const devices of accounts.slice(0, mode === 'load' ? 200 : ACCOUNTS)) {
  const fresh = new Device(devices[0].user, 'F');
  await fresh.sync();
  const all = [...devices, fresh].map((d) => dump(d.store.rows));
  if (new Set(all).size > 1) differ++;
  for (const d of devices)
    for (const [k, stamp] of d.mine) {
      const [id, cell] = k.split(' ');
      cells++;
      if (!((fresh.store.rows.get(id)?.[cell]?.[0] ?? '') >= stamp)) lost++;
    }
}
lat.sort((a, b) => a - b);
console.log(
  JSON.stringify({
    mode,
    accounts: ACCOUNTS,
    devices: ACCOUNTS * 3,
    seconds: SECONDS,
    ...count,
    perSecond: Math.round(count.requests / SECONDS),
    p50: +lat[lat.length >> 1].toFixed(1),
    p95: +lat[Math.floor(lat.length * 0.95)].toFixed(1),
    p99: +lat[Math.floor(lat.length * 0.99)].toFixed(1),
    checkedWrites: cells,
    accountsThatDiffer: differ,
    lostWrites: lost,
    events,
  }),
);
process.exit(0);
