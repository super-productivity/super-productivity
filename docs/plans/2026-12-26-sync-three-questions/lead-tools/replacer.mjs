// The other side of replaced.mjs: the device that replaces the account is interrupted itself.
//   node replacer.mjs [part of a scene's name] [out.jsonl]
// 1. "Use this device's data" goes out in parts of 1,000 rows, and the app is closed after the first one.
// 2. A backup file is restored (Settings > Import), and the app is closed after the first 1,000 rows went out.
//    Another device syncs in between.
import { appendFileSync } from 'node:fs';
const LIB = `${process.env.FIELD}/tools/field-sync/lib/bench.mjs`;
const { createAccount, Device, launch, serveApp } = await import(LIB);
const only = process.argv[2] ?? '';
const out = process.argv[3];
const LIVE = Number(process.env.LIVE ?? 1700);
const OLD = Number(process.env.OLD ?? 500);
const app = await serveApp('field');
const browser = await launch();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const INBOX = 'INBOX_PROJECT';
const FIELD = '**/api/field-sync*';
const fid = (i) => `filled-${i}`.padEnd(21, 'x');
const acts = (d, list) =>
  d.page.evaluate(async (all) => {
    for (const a of all) await bench.act({ t: 1, act: a });
  }, list);
const tasks = (name, n) =>
  Array.from({ length: n }, (_, i) => ({
    k: 'add',
    id: `${name}-${i}`,
    title: `${name} ${i}`,
    projectId: INBOX,
  }));
const update = (d, id, changes) =>
  d.page.evaluate(
    async (a) => {
      await bench._player.harness.dispatch(a);
      await bench.flush();
    },
    {
      type: '[Task Shared] updateTask',
      task: { id, changes },
      meta: { isPersistent: true, entityType: 'TASK', entityId: id, opType: 'UPD' },
    },
  );
const data = (d) =>
  d.page.evaluate(async () => {
    await bench.flush();
    const kept = bench.backup;
    await bench._player.harness.backup();
    const text = bench.backup;
    bench.backup = kept;
    return JSON.parse(text).data;
  });
const groups = async (d) => {
  const { task, archiveYoung, archiveOld } = await data(d);
  const live = task.entities;
  const old = { ...archiveOld.task.entities, ...archiveYoung.task.entities };
  const count = (from, name) =>
    Object.keys(from).filter((id) => id.startsWith(`${name}-`)).length;
  return {
    kept: count(live, 'filled'),
    archived: count(old, 'filled'),
    ...Object.fromEntries(
      ['late', 'other', 'before'].map((n) => [n, `${count(live, n)}+${count(old, n)}`]),
    ),
    title: live[fid(1)]?.title,
    titleless: Object.values(live).filter((t) => !t.title).length,
  };
};
const checks = (d) => d.page.evaluate(async () => (await fieldSync.check()).slice(0, 5));
/** The app is closed when its n-th question is about to go out. */
const closeAt = async (d, n, run) => {
  let asked = 0;
  let reached;
  const isThere = new Promise((r) => (reached = r));
  await d.page.route(FIELD, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    if (++asked === n) {
      reached(true);
      return;
    }
    if (asked < n) return route.continue();
  });
  run().catch(() => undefined);
  const wasReached = await Promise.race([isThere, wait(60_000)]);
  await d.page.unroute(FIELD);
  await d.restart();
  return `${asked} questions, ${wasReached ? 'closed at the last' : 'never got there'}`;
};

const SCENES = {
  /** B has 60 tasks in the account that A has never seen; the person at A wants A's data. */
  '"use this device\'s data", not interrupted': async ([a, b]) => {
    await a.page.evaluate(() => bench.useMine());
    await b.sync();
    return {};
  },
  '"use this device\'s data", A closed after its first 1,000 rows': async ([a, b]) => {
    const how = await closeAt(a, 2, () => a.page.evaluate(() => bench.useMine()));
    const between = await b.sync().then(() => groups(b));
    return { how, betweenAtB: between };
  },
  'backup restored on A, not interrupted': async ([a, b]) => {
    await a.page.evaluate(() => bench._player.harness.restore());
    await a.sync();
    await b.sync();
    return {};
  },
  'backup restored on A, A closed after its first 1,000 rows': async ([a, b]) => {
    await a.page.evaluate(() => bench._player.harness.restore());
    const how = await closeAt(a, 2, () => a.sync());
    const between = await b.sync().then(() => groups(b));
    return { how, betweenAtB: between };
  },
};

for (const [name, play] of Object.entries(SCENES)) {
  if (!name.includes(only)) continue;
  const devices = [];
  const from = Date.now();
  const line = {
    name,
    live: LIVE,
    old: OLD,
    build: process.env.BENCH_DIR ?? '.tmp/bench',
  };
  try {
    const account = await createAccount(
      `replacer-${name.replace(/\W+/g, '')}-${Date.now()}`,
    );
    for (const n of ['A', 'B', 'C'])
      devices.push(
        await Device.open(browser, n, {
          app: app.url,
          dayStart: new Date().setHours(0, 0, 0, 0),
        }),
      );
    const [a, b, c] = devices;
    await a.page.evaluate(([l, o]) => bench.fill(l, o), [LIVE, OLD]);
    await a.connect(account);
    await a.sync();
    await b.connect(account);
    await b.sync();
    // The backup file is from here. What comes after it is in the account, and both know it.
    await a.page.evaluate(() => bench._player.harness.backup());
    await acts(a, tasks('late', 20));
    await acts(
      a,
      [0, 1, 2].map((i) => ({ k: 'archiveOne', id: `late-${i}` })),
    );
    await update(a, fid(1), { title: 'changed after the backup' });
    await a.sync();
    await b.sync();
    // In the account, but A does not know it yet.
    await acts(b, tasks('other', 60));
    await b.sync();
    // Not sent.
    await acts(b, tasks('before', 3));
    await wait(1200);
    line.first = await play([a, b]);
    for (const d of [a, b, a, b]) await d.sync();
    await c.connect(account);
    await c.sync();
    line.end = {};
    for (const d of devices) line.end[d.name] = await groups(d);
    line.check = {};
    for (const d of devices) line.check[d.name] = await checks(d);
    line.events = devices.flatMap((d) => d.events.map((e) => `${d.name} ${e}`));
  } catch (e) {
    line.error = String(e?.stack ?? e).slice(0, 700);
  } finally {
    for (const d of devices) await d.close().catch(() => undefined);
  }
  line.seconds = Math.round((Date.now() - from) / 1000);
  if (out) appendFileSync(out, `${JSON.stringify(line)}\n`);
  console.log(`\n### ${name} (${line.seconds} s)`);
  if (line.error) console.log('ERROR', line.error);
  else {
    console.log('first:', JSON.stringify(line.first));
    for (const [n, g] of Object.entries(line.end)) console.log(n, JSON.stringify(g));
    console.log(
      'check',
      JSON.stringify(line.check),
      'events',
      JSON.stringify(line.events),
    );
  }
}
await browser.close();
app.close();
process.exit(0);
