// Turns played days (clash-play.ts) into rows for a test database: every day becomes an account of its own.
// usage: node clash-load.mjs days.jsonl <copies> <kinds, e.g. travel,work> | psql ...
// The tables have to exist, with the indexes of packages/super-sync-server/prisma/schema.prisma.
import { readFileSync } from 'node:fs';

const [file, copies = '1', kinds = ''] = process.argv.slice(2);
const DAY = 86400000;
const today = Math.floor(Date.now() / DAY) * DAY;
const days = readFileSync(file, 'utf8')
  .trim()
  .split('\n')
  .map((l) => JSON.parse(l))
  .filter((d) => d.rows && (!kinds || kinds.split(',').includes(d.p)));
const ops = [];
const devices = [];
let user = 0;
for (let copy = 0; copy < Number(copies); copy++)
  for (const day of days) {
    user++;
    // Seconds are counted from the simulated midnight; the newest day is always yesterday.
    const last = Math.floor(day.rows.at(-1)[6] / 86400);
    const start = today - (1 + last + (copy % 5)) * DAY;
    const name = (dev) => `${dev.slice(-1)}_${user}`;
    // The setup of the evening before, in short: only the last number of each device counts.
    const known = {};
    for (const [dev, clock] of day.base)
      known[dev] = Math.max(known[dev] ?? 0, clock[dev]);
    for (const [dev] of day.rows) known[dev] ??= 0;
    let seq = 0;
    const add = (dev, action, op, type, ids, made, arrived, clock) => {
      seq++;
      const own = Object.fromEntries(Object.entries(clock).map(([d, n]) => [name(d), n]));
      const list = ids.length > 1 ? `{${ids.map((i) => `"${i}"`).join(',')}}` : '{}';
      const cells = [
        `o${user}_${seq}`,
        user,
        name(dev),
        seq,
        action,
        op,
        type,
        ids[0],
        list,
        '"locked"',
        500,
        JSON.stringify(own),
        4,
        start + made * 1000,
        start + arrived * 1000,
      ];
      ops.push(cells.map((c) => String(c).replace(/\\/g, '\\\\')).join('\t'));
    };
    for (const [dev, n] of Object.entries(known))
      add(dev, '[Task Shared] updateTask', 'UPD', 'TASK', ['s0'], -14400, -14400, {
        [dev]: n,
      });
    for (const row of day.rows) add(...row);
    for (const dev of Object.keys(known))
      devices.push([name(dev), user, today - DAY / 2, '20.4.0'].join('\t'));
  }
console.log(
  'COPY operations (id, user_id, client_id, server_seq, action_type, op_type, entity_type, entity_id, entity_ids, payload, payload_bytes, vector_clock, schema_version, client_timestamp, received_at) FROM STDIN;',
);
console.log(ops.join('\n') + '\n\\.');
console.log(
  'COPY sync_devices (client_id, user_id, last_seen_at, app_version) FROM STDIN;',
);
console.log(devices.join('\n') + '\n\\.\nANALYZE;');
