// The real server and a small model of it get the same random requests, and every answer has
// to be the same: what landed, the news in their order, the cursor, whether it starts from the
// beginning. The model is written from the protocol's description, not from the server's code.
//   node tools/field-sync/checks/server.mjs [first seed] [last seed] [steps per seed]
// SUPERSYNC_URL is the server, started with tools/field-sync/server.sh. FAULTS plants some.
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const URL_ = process.env.SUPERSYNC_URL ?? 'http://localhost:1901';
const FAULTS = process.env.FAULTS ?? '';
const [from = 1, to = 12, STEPS = 60] = process.argv.slice(2).map(Number);
const HERE = dirname(fileURLToPath(import.meta.url));
const sql = (text) =>
  execFileSync(join(HERE, '../server.sh'), ['sql', text], { encoding: 'utf8' }).trim();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const rng = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const PAGE_ROWS = 1000;
const PAGE_BYTES = 4 * 1024 * 1024;
const OVERHEAD = 120;
let tokens = 0;

/** One account, as the protocol describes it. */
class Model {
  head = 0;
  life = undefined;
  rows = new Map();
  marks = new Map();
  parts = undefined;
  quota = Infinity;
  bytesOf = (blob) => Math.floor((blob.length * 3) / 4) + OVERHEAD;
  used = () => [...this.rows.values()].reduce((n, r) => n + this.bytesOf(r.blob), 0);
  copy() {
    const { head, life, quota } = this;
    return {
      head,
      life,
      quota,
      rows: new Map(this.rows),
      marks: new Map(this.marks),
      parts: undefined,
    };
  }
  ask({ life, since, mark, rows, replaces }) {
    this.life ??= `life ${++tokens}`;
    const start = this.head;
    const [version, token] = mark?.split(':') ?? [];
    const isKnown =
      life === this.life &&
      since <= start &&
      (!mark || this.marks.get(Number(version)) === token);
    let landed = null;
    let isReplaced = false;
    if (replaces && replaces.life !== this.life) {
      if (this.parts?.life !== replaces.life)
        this.parts = { life: replaces.life, rows: new Map() };
      rows.forEach(([id, , blob], i) =>
        this.parts.rows.set(id, { place: replaces.from + i, blob }),
      );
      const all = [...this.parts.rows].sort((a, b) => a[1].place - b[1].place);
      if (all.reduce((n, [, r]) => n + this.bytesOf(r.blob), 0) > this.quota)
        return { status: 413 };
      if (!replaces.isLast)
        return {
          life: this.life,
          isFromStart: false,
          landed: [],
          news: [],
          cursor: since,
          mark: mark ?? '',
          more: false,
        };
      if (all.length !== replaces.from + rows.length) return { status: 409 };
      this.rows.clear();
      this.marks.clear();
      this.life = replaces.life;
      this.parts = undefined;
      landed = all.map(([id, { blob }]) => {
        this.rows.set(id, { version: ++this.head, blob });
        return this.head;
      });
      isReplaced = true;
    } else if (rows.length && isKnown && !replaces) {
      if (rows.every(([id, base]) => (this.rows.get(id)?.version ?? 0) === base)) {
        const added = rows.reduce((n, [, , blob]) => n + this.bytesOf(blob), 0);
        const freed = rows.reduce((n, [id]) => {
          const old = this.rows.get(id);
          return n + (old ? this.bytesOf(old.blob) : 0);
        }, 0);
        if (added > freed && this.used() + added - freed > this.quota)
          return { status: 413 };
        landed = rows.map(([id, , blob]) => {
          this.rows.set(id, { version: ++this.head, blob });
          return this.head;
        });
      }
    }
    const first = isKnown ? since : 0;
    const found = isReplaced
      ? []
      : [...this.rows]
          .filter(([, r]) => r.version > first && r.version <= start)
          .sort((a, b) => a[1].version - b[1].version);
    const news = [];
    for (let size = 0; news.length < found.length && news.length < PAGE_ROWS; ) {
      const [id, { version: v, blob }] = found[news.length];
      if (news.length && size + blob.length > PAGE_BYTES) break;
      size += blob.length;
      news.push([id, v, blob]);
    }
    const more = news.length < found.length;
    let last = Math.max(0, ...this.marks.keys());
    if (landed) this.marks.set((last = this.head), `mark ${++tokens}`);
    return {
      life: this.life,
      isFromStart: !isKnown,
      landed,
      news,
      cursor: more ? news.at(-1)[1] : this.head,
      mark: this.marks.size ? `${last}:${this.marks.get(last)}` : '',
      more,
    };
  }
}

const post = async (path, token, body, method = 'POST') => {
  const res = await fetch(`${URL_}${path}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const json = await res.json().catch(() => ({}));
  return res.ok ? json : { status: res.status };
};

const play = async (seed) => {
  const R = rng(seed * 104729);
  const pick = (list) => list[Math.floor(R() * list.length)];
  const found = [];
  const log = [];
  const isBig = seed % 6 === 0;
  const isTight = seed % 6 === 3;
  // Some years of tasks: more entries than fit into one answer.
  const isMany = seed % 6 === 1;
  /** Texts of the size that a row has. The content is only compared. */
  const blobOf = () => {
    const size = isBig ? 3000 + Math.floor(R() * 9000) : 60 + Math.floor(R() * 200);
    const seedText = Math.floor(R() * 1e12).toString(36);
    return Buffer.from(seedText.repeat(Math.ceil(size / seedText.length)))
      .toString('base64')
      .replace(/=+$/, '')
      .slice(0, size - (size % 4))
      .padEnd(60, 'A');
  };
  const accounts = [];
  for (const n of [1, 2]) {
    const user = await post('/api/test/create-user', '', {
      email: `server-check-${seed}-${n}-${Date.now()}@bench.local`,
      password: 'TestPassword123!',
    });
    const model = new Model();
    if (isTight) {
      model.quota = 9000;
      sql(`update users set storage_quota_bytes=9000 where id=${user.userId}`);
    }
    const clients = [1, 2, 3].map((c) => ({
      name: `${n}_${c}`,
      user,
      model,
      real: { since: 0 },
      shadow: { since: 0 },
      seen: new Map(),
      heard: 0,
      expected: 0,
    }));
    for (const c of clients) {
      const socket = new WebSocket(
        `${URL_.replace('http', 'ws')}/api/sync/ws?token=${user.token}&clientId=client-${c.name}-${seed}`,
      );
      c.socket = socket;
      socket.onmessage = ({ data }) => {
        const { type, latestSeq } = JSON.parse(data);
        if (type === 'new_ops') c.heard = Math.max(c.heard, latestSeq);
      };
      await new Promise((r) => ((socket.onopen = r), (socket.onerror = r)));
    }
    accounts.push({ user, model, clients });
  }
  /** Names that server and model gave to the same thing. */
  const names = new Map();
  const same = (a, b) => {
    if (!a || !b) return a === b || (!a && !b);
    if (names.has(b)) return names.get(b) === a;
    names.set(b, a);
    return true;
  };
  const check = (where, real, model, askedAt) => {
    const wrong = (what, a, b) =>
      found.push(
        `seed ${seed}, step ${log.length}, ${where}: ${what} is ${JSON.stringify(a)?.slice(0, 120)}, should be ${JSON.stringify(b)?.slice(0, 120)}`,
      );
    if (real.status || model.status) {
      if (real.status !== model.status) wrong('status', real.status, model.status);
      return !real.status === !model.status;
    }
    for (const key of ['isFromStart', 'landed', 'news', 'cursor', 'more'])
      if (JSON.stringify(real[key]) !== JSON.stringify(model[key]))
        wrong(
          key,
          key === 'news' ? real[key].map((r) => r.slice(0, 2)) : real[key],
          key === 'news' ? model[key].map((r) => r.slice(0, 2)) : model[key],
        );
    if (!same(real.life, model.life)) wrong('life', real.life, model.life);
    const [a, b] = [real.mark.split(':'), model.mark.split(':')];
    if (a[0] !== b[0] || !same(a[1], b[1])) wrong('mark', real.mark, model.mark);
    if (Math.abs(real.time - (askedAt + Date.now()) / 2) > 3000)
      wrong('time', real.time, Date.now());
    return true;
  };
  const ask = async (c, rows, more = {}, isLost = false) => {
    const askedAt = Date.now();
    const body = (cursor, extra) => ({ ...cursor, rows, ...extra });
    const answer = await post('/api/field-sync', c.user.token, {
      clientId: `client-${c.name}-${seed}`,
      ...body(c.real, more.real ?? more),
      ...(FAULTS ? { faults: FAULTS } : {}),
    });
    const expected = c.model.ask(body(c.shadow, more.shadow ?? more));
    log.push(
      `${c.name} sends ${rows.length}${more.replaces ? ' as a part' : ''}${isLost ? ', answer lost' : ''}`,
    );
    if (!check(log.at(-1), answer, expected, askedAt)) return undefined;
    if (expected.landed?.length)
      for (const other of accounts.flatMap((x) => x.clients))
        if (other !== c && other.model === c.model)
          other.expected = expected.landed.at(-1);
    if (isLost || expected.status) return expected;
    if (more.replaces && !more.replaces.isLast) return expected;
    c.real = {
      life: answer.life,
      since: answer.cursor,
      ...(answer.mark ? { mark: answer.mark } : {}),
    };
    c.shadow = {
      life: expected.life,
      since: expected.cursor,
      ...(expected.mark ? { mark: expected.mark } : {}),
    };
    if (expected.isFromStart) c.seen.clear();
    for (const [id, version] of expected.news) c.seen.set(id, version);
    if (expected.landed && !more.replaces)
      rows.forEach(([id], i) => c.seen.set(id, expected.landed[i]));
    return expected;
  };
  /** Some names are as long as the ones that calendars and issue trackers give. */
  const nameOf = (n) => `task:${n}${n % 9 === 0 ? `-${'x'.repeat(380)}` : ''}`;
  const idOf = () => nameOf(Math.floor(R() * (isMany ? 4000 : isBig ? 900 : 40)));
  const some = (c, n) =>
    [...new Set(Array.from({ length: n }, idOf))].map((id) => [
      id,
      c.seen.get(id) ?? 0,
      blobOf(),
    ]);
  /** Asks until nothing is left, as the app does. */
  const askAll = async (c, rows) => {
    let answer = await ask(c, rows);
    while (answer?.more) answer = await ask(c, []);
  };
  if (isMany || isBig) {
    // One device writes more than fits into one answer, while another one is away. That one
    // comes back with a change of its own, and then a device without anything joins.
    const [writer, away, joins] = accounts[0].clients;
    await ask(writer, some(writer, 3));
    await askAll(away, []);
    const count = isMany ? 1500 : 700;
    for (let first = 0; first < count; first += 350) {
      const ids = Array.from({ length: 350 }, (_, k) => nameOf(first + k));
      await ask(
        writer,
        ids.map((id) => [id, writer.seen.get(id) ?? 0, blobOf()]),
      );
    }
    await askAll(away, [['task:own', 0, blobOf()]]);
    await askAll(joins, []);
  }
  let backup;
  for (let i = 0; i < STEPS && found.length < 5; i++) {
    const { user, model, clients } = pick(accounts);
    const c = pick(clients);
    const x = R();
    const isLost = R() < 0.12;
    if (x < 0.25) await ask(c, [], {}, isLost);
    else if (x < 0.75)
      await ask(
        c,
        some(c, 1 + Math.floor(R() * (isMany ? 950 : isBig ? 200 : 6))),
        {},
        isLost,
      );
    else if (x < 0.8) {
      // Based on something that it never saw, or only the last of several rows is old.
      const rows = some(c, 3);
      rows.at(-1)[1] += pick([-1, 1]);
      rows.at(-1)[1] = Math.max(0, rows.at(-1)[1]);
      await ask(c, rows);
    } else if (x < 0.83) {
      // It comes back without its notes, or with some about another account's life.
      Object.assign(c, { real: { since: 0 }, shadow: { since: 0 } });
      await ask(c, [], {});
    } else if (x < 0.93) {
      const life = `replacement-${seed}-${i}-${'x'.repeat(8)}`;
      const n = 1 + Math.floor(R() * 3);
      const size = 1 + Math.floor(R() * 12);
      const parts = Array.from({ length: n }, (_, p) =>
        Array.from({ length: size }, (_u, k) => [`task:${p * size + k}`, 0, blobOf()]),
      );
      const stop = R() < 0.3 ? Math.floor(R() * n) : n;
      for (let p = 0; p < stop; p++) {
        const replaces = { life, from: p * size, isLast: p === n - 1 };
        names.set(life, life);
        const lost = isLost && p === n - 1;
        await ask(c, parts[p], { replaces }, lost);
        if (lost) await ask(c, parts[p], { replaces });
        if (R() < 0.4) await ask(pick(clients.filter((y) => y !== c)), []);
        if (R() < 0.1) await ask(pick(clients.filter((y) => y !== c)), some(c, 2));
      }
    } else if (x < 0.95) {
      log.push(`${c.name} deletes all data`);
      const { status } = await post('/api/sync/data', user.token, undefined, 'DELETE');
      if (status) found.push(`seed ${seed}: deleting all data gives ${status}`);
      Object.assign(model, { head: 0, life: undefined, parts: undefined });
      model.rows.clear();
      model.marks.clear();
    } else if (x < 0.97 || !backup) {
      if (!model.life) continue;
      log.push(`a copy of account ${c.name[0]}`);
      if (backup) sql(backup.tables.map((t) => `drop table ${t.copy}`).join(';'));
      const tables = ['field_accounts', 'field_rows', 'field_marks'].map((t) => ({
        t,
        copy: `check_${t}_${user.userId}_${i}`,
      }));
      sql(
        tables
          .map(
            ({ t, copy }) =>
              `create table ${copy} as select * from ${t} where user_id=${user.userId}`,
          )
          .join(';'),
      );
      backup = { user, model, tables, was: model.copy() };
    } else {
      // The server goes back to that copy: it gives out the same versions a second time.
      log.push('the copy is put back');
      sql(
        `begin;delete from field_next_rows where user_id=${backup.user.userId};${backup.tables
          .map(
            ({ t, copy }) =>
              `delete from ${t} where user_id=${backup.user.userId}; insert into ${t} select * from ${copy}`,
          )
          .join(';')};commit`,
      );
      Object.assign(backup.model, {
        ...backup.was,
        rows: new Map(backup.was.rows),
        marks: new Map(backup.was.marks),
      });
    }
  }
  // The server puts what comes in quick succession into one message.
  await wait(600);
  for (const c of accounts.flatMap((x) => x.clients)) {
    if (c.heard < c.expected)
      found.push(`seed ${seed}: ${c.name} was told about ${c.heard}, not ${c.expected}`);
    c.socket.close();
  }
  if (backup) sql(backup.tables.map(({ copy }) => `drop table ${copy}`).join(';'));
  return { found, log };
};

const t0 = Date.now();
const seeds = Array.from({ length: to - from + 1 }, (_, i) => from + i);
const bad = [];
let steps = 0;
await Promise.all(
  Array.from({ length: 4 }, async () => {
    for (let s; (s = seeds.shift()); ) {
      const r = await play(s).catch((e) => ({
        found: [`seed ${s}: ${e.stack}`],
        log: [],
      }));
      steps += r.log.length;
      bad.push(...r.found.slice(0, 2));
    }
  }),
);
console.log(bad.slice(0, 12).join('\n'));
console.log(
  `${bad.length ? 'RED' : 'GREEN'} server: ${steps} steps, ${Math.round((Date.now() - t0) / 1000)} s`,
);
process.exit(bad.length ? 1 : 0);
