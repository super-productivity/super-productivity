// Plays scripted days in the running app, in two or three real browsers that sync through
// the real server, and compares what every device shows at the end with the same day done
// on one device without any sync.
//   node tools/field-sync/bench-days.mjs <out.jsonl> light:1-10 work:10+5 [--engines=today,field]
//     [--diary=<folder>: with the diary of the self-test, which then has to agree]
//     [--fault=lost|closed|restored] [--parallel=2] [--clock=B:20 (minutes)] [--defect=wholeRow]
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { judge } from './own-test/judge.mjs';
import {
  createAccount,
  Device,
  launch,
  percentile,
  readJsonLines,
  serveApp,
  serverCpu,
  sql,
  storedOf,
} from './lib/bench.mjs';

process.env.TZ ??= 'Europe/Berlin';
const DAY = 86_400_000;
const args = process.argv.slice(2);
const option = (name, fallback) =>
  args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const [out, ...profiles] = args.filter((a) => !a.startsWith('--'));
const engines = option('engines', 'today,field').split(',');
const [skewed, minutes] = option('clock', 'B:0').split(':');
const defect = option('defect', '');
const fault = option('fault', '');
const diaryDir = option('diary', '');
// Or ordinary days would be counted as days with a fault.
if (!['', 'lost', 'closed', 'restored'].includes(fault))
  throw new Error(`No such fault: ${fault}`);

/** The account as it is now, and the way back: what a restored database would hold. */
const copyAccount = (userId) => {
  const tables = [
    'operations',
    'user_sync_state',
    'field_accounts',
    'field_rows',
    'field_marks',
  ];
  for (const t of tables)
    sql(`create table copy_${t}_${userId} as select * from ${t} where user_id=${userId}`);
  return () => {
    for (const t of tables)
      sql(
        `begin; delete from ${t} where user_id=${userId}; insert into ${t} select * from copy_${t}_${userId}; commit; drop table copy_${t}_${userId}`,
      );
  };
};
const randomOf = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/**
 * `today` and `field` sync through SuperSync. With `Files` at the end, the same apps use a
 * folder on the WebDAV server at WEBDAV_URL (admin:admin).
 */
const WEBDAV = process.env.WEBDAV_URL ?? 'http://localhost:2345';
const isFiles = (engine) => /Files$/.test(engine);
const isField = (engine) => engine.startsWith('field');
const isIdealToday = engines.some((e) => e.startsWith('today'));
const apps = { ideal: await serveApp(isIdealToday ? 'today' : 'field') };
for (const engine of engines) apps[engine] = await serveApp(engine.replace('Files', ''));
const browser = await launch();

const play = async (script, engine) => {
  const isIdeal = engine === 'ideal';
  const last = script.events[script.events.length - 1].t;
  const nDays = 1 + Math.floor(last / DAY);
  // In the past, because the server of today does not take what comes from the future.
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  midnight.setDate(midnight.getDate() - nDays - 1);
  const dayStart = midnight.getTime();
  const evening = dayStart - DAY / 2;
  const names = isIdeal ? ['A'] : [...new Set(script.events.map((e) => e.d))].sort();
  const devices = new Map();
  const accountName = `${engine}-${script.profile}-${script.seed}-${Date.now()}`;
  const account =
    !isIdeal &&
    (isFiles(engine)
      ? { folder: `/${accountName}`, isEncrypted: args.includes('--encrypt') }
      : await createAccount(accountName));
  const errorOf = (name) => (!isIdeal && name === skewed ? Number(minutes) * 60_000 : 0);
  const open = async (name, start) => {
    const device = await Device.open(browser, name, {
      app: apps[isIdeal ? 'ideal' : engine].url,
      ...(isFiles(engine) ? { server: WEBDAV } : {}),
      start: start + errorOf(name),
      clockError: errorOf(name),
      dayStart,
      isIdeal,
      defect: isField(engine) ? defect : '',
      keepsNotebook: isField(engine) && !!diaryDir,
    });
    devices.set(name, device);
    return device;
  };
  const setTime = (device, t) =>
    device.page.evaluate(
      (time) => __setTime(time),
      Math.round(dayStart + t) + errorOf(device.name),
    );

  try {
    // The evening before.
    const first = await open('A', evening);
    await first.page.evaluate(() => bench.setUp());
    if (!isIdeal) {
      await first.connect(account);
      await first.sync();
      for (const name of names.filter((n) => n !== 'A')) {
        const device = await open(name, evening + 600_000);
        await device.connect(account);
        await device.sync();
      }
      for (const name of names) await devices.get(name).sync();
    }
    const before = !isIdeal && !isFiles(engine) && storedOf(account.userId);
    for (const { proxy } of devices.values()) proxy.reset();
    for (const device of devices.values())
      device.errors.length = device.events.length = 0;

    // The day.
    const cpu = serverCpu();
    const acts = [];
    const syncs = [];
    let backup;
    const random = randomOf(script.seed);
    let faults = 0;
    const isHit = () => random() < 0.15;
    if (!isIdeal && fault === 'lost')
      for (const { proxy } of devices.values())
        proxy.loseAnswer = (req) =>
          /^(POST|PUT)$/.test(req.method) && isHit() && ++faults > 0;
    let restore;
    for (const [i, event] of script.events.entries()) {
      if (!isIdeal && fault === 'restored') {
        if (i === Math.floor(script.events.length * 0.5))
          restore = copyAccount(account.userId);
        if (i === Math.floor(script.events.length * 0.75)) {
          restore();
          faults++;
        }
      }
      if (event.idle || (isIdeal && !event.act && !event.day)) continue;
      const device = devices.get(isIdeal ? 'A' : event.d);
      await setTime(device, event.t);
      if (event.restart && !isIdeal) await device.restart();
      if (event.act?.k === 'restore' && backup)
        await device.page.evaluate((text) => (bench.backup = text), backup);
      const ms = await device.page.evaluate(
        ([e, isTurning]) => bench.act(e, isTurning),
        [event, !!event.day || (!!event.restart && !isIdeal)],
      );
      if (event.act) acts.push(ms);
      if (event.act?.k === 'backup')
        backup = await device.page.evaluate(() => bench.backup);
      if (event.sync && !isIdeal) {
        const from = performance.now();
        // The referee's: the tab is closed while a sync request is under way, 15% of the
        // syncs. The original says it has `--fault=closed`, but nothing did it.
        if (fault === 'closed' && isHit()) {
          let hasBegun = false;
          const underWay = new Promise((r) => {
            device.proxy.onRequest = () => ((hasBegun = true), r());
          });
          const carried = await device.page.evaluate(() => [
            bench.carried(),
            bench.backup,
          ]);
          const running = device
            .sync({ change: 'upload', push: 'download' }[event.sync] ?? 'full')
            .catch(() => undefined);
          await Promise.race([underWay, running]);
          device.proxy.onRequest = undefined;
          if (hasBegun) {
            faults++;
            await new Promise((r) => setTimeout(r, random() * 60));
            await device.page.reload();
            await running;
            await device.ready(carried[0]);
            if (carried[1])
              await device.page.evaluate((text) => (bench.backup = text), carried[1]);
            // As at every start of the app.
            await device.sync();
          } else await running;
          continue;
        }
        await device.sync({ change: 'upload', push: 'download' }[event.sync] ?? 'full');
        syncs.push(performance.now() - from);
      }
    }
    const serverMs = cpu === undefined ? undefined : serverCpu() - cpu;
    const cost = { requests: 0, up: 0, down: 0, status: {} };
    for (const { proxy } of devices.values()) {
      for (const k of ['requests', 'up', 'down']) cost[k] += proxy.count[k];
      for (const s in proxy.count.status)
        cost.status[s] = (cost.status[s] ?? 0) + proxy.count.status[s];
    }
    const after = !isIdeal && !isFiles(engine) && storedOf(account.userId);

    // What everybody ends up with, a new device included.
    if (!isIdeal) {
      for (const { proxy } of devices.values()) proxy.loseAnswer = undefined;
      for (const device of devices.values()) await setTime(device, last + 60_000);
      for (const name of [...names, ...names]) await devices.get(name).sync();
      const fresh = await open('F', dayStart + last + 120_000);
      await fresh.connect(account);
      await fresh.sync();
      for (const name of names) await devices.get(name).sync();
      // Not only what is shown now: also after the next start.
      await first.restart();
    }
    // The referee's: is a wrong clock really wrong?
    const clocks = {};
    for (const [name, { page }] of devices)
      clocks[name] = await page.evaluate(() => Date.now());
    const diaries = [];
    if (diaryDir && isField(engine)) {
      mkdirSync(diaryDir, { recursive: true });
      for (const [name, { page }] of devices) {
        const diary = await page.evaluate((n) => bench.ownDiary(n), name);
        diaries.push(diary);
        const kind = defect || fault || 'right';
        writeFileSync(
          `${diaryDir}/${script.profile}-${script.seed}-${kind}-${name}.json`,
          JSON.stringify(diary),
        );
      }
    }
    const final = {};
    for (const [name, { page }] of devices)
      final[name] = await page.evaluate((n) => bench.seen(n), nDays);
    const { skipped, ambiguous } = await first.page.evaluate(() => bench.carried());
    return {
      diary: diaries.length ? judge(diaries) : undefined,
      final,
      cost,
      serverMs,
      faults,
      ahead: Math.round((clocks.B - clocks.A) / 60_000),
      acts,
      syncs,
      ambiguous,
      skipped,
      grown: after && {
        rows: after.rows - before.rows,
        bytes: after.bytes - before.bytes,
      },
      events: [...devices.values()].flatMap((d) => d.events.map((e) => `${d.name} ${e}`)),
      errors: [...devices.values()].flatMap((d) => d.errors.map((e) => `${d.name} ${e}`)),
      jumps: isField(engine)
        ? (
            await Promise.all(
              [...devices.values()].map(({ page }) =>
                page.evaluate(() => fieldSync.check()),
              ),
            )
          ).flat()
        : [],
    };
  } finally {
    for (const device of devices.values()) await device.close();
  }
};

const compareIn = async (page, a, b, ignored, isIdeal) =>
  page.evaluate(
    ([x, y, i, isI]) => bench.compare(x, y, i, isI),
    [a, b, ignored, isIdeal],
  );

const judgePage = await Device.open(browser, 'judge', { app: apps.ideal.url });
const run = async ({ profile, seed }) => {
  const script = await judgePage.page.evaluate(
    ([s, p]) => bench.makeDay(s, p, 'live'),
    [seed, profile],
  );
  // A run that was stopped goes on where it was.
  const missing = engines.filter(
    (engine) =>
      !isDone.has(
        `${profile} ${seed} ${engine} ${defect || fault || (Number(minutes) ? `clock ${skewed}:${minutes}` : '')}`,
      ),
  );
  if (!missing.length) return;
  const ideal = await play(script, 'ideal');
  await Promise.all(
    missing.map(async (engine) => {
      const from = performance.now();
      const row = {
        profile,
        seed,
        engine,
        defect: defect || fault || (Number(minutes) ? `clock ${skewed}:${minutes}` : ''),
        crossings: script.crossings.length,
      };
      try {
        const result = await play(script, engine);
        const names = Object.keys(result.final);
        const ignored = [...ideal.ambiguous, ...(script.kept ?? [])];
        row.wrong = {};
        row.split = {};
        for (const name of names) {
          const diff = await compareIn(
            judgePage.page,
            result.final[name],
            ideal.final.A,
            ignored,
            true,
          );
          if (diff.length) row.wrong[name] = diff.slice(0, 20);
          const apart = await compareIn(
            judgePage.page,
            result.final[name],
            result.final[names[0]],
          );
          if (apart.length) row.split[name] = apart.slice(0, 20);
        }
        Object.assign(row, {
          acts: script.userActs,
          cost: result.cost,
          faults: result.faults,
          diary: result.diary && {
            problems: result.diary.problems.slice(0, 40),
            hints: result.diary.hints.length,
            compared: result.diary.compared,
          },
          ahead: result.ahead,
          serverMs: result.serverMs,
          grown: result.grown,
          actMs: [percentile(result.acts, 50), percentile(result.acts, 95)],
          syncMs: [percentile(result.syncs, 50), percentile(result.syncs, 95)],
          syncs: result.syncs.length,
          events: result.events.slice(0, 20),
          errors: result.errors.slice(0, 12),
          jumps: result.jumps.slice(0, 20),
        });
      } catch (e) {
        row.error = String(e?.stack ?? e).slice(0, 900);
      }
      appendFileSync(out, `${JSON.stringify(row)}\n`);
      const wrong = row.error ? 'ERROR' : Object.values(row.wrong).flat().length;
      console.log(
        `${profile} ${seed} ${engine}: wrong ${wrong}, split ${Object.values(row.split ?? {}).flat().length}, ${Math.round((performance.now() - from) / 1000)} s`,
      );
    }),
  );
};
// `light:1-10` are these seeds. `light:10+5` are ten days on which both devices touch the
// same thing without having seen the other's change, and five days on which they do not.
const queue = [];
for (const part of profiles) {
  const [profile, range] = part.split(':');
  if (range.includes('+')) {
    const seeds = await judgePage.page.evaluate(
      ([p, [x, o]]) => {
        const found = [];
        for (let seed = 1; (x > 0 || o > 0) && seed < 20_000; seed++)
          if (bench.makeDay(seed, p, 'live').crossings.length ? x-- > 0 : o-- > 0)
            found.push(seed);
        return found;
      },
      [profile, range.split('+').map(Number)],
    );
    queue.push(...seeds.map((seed) => ({ profile, seed })));
  } else {
    for (const one of range.split(',')) {
      const [from, to = from] = one.split('-').map(Number);
      for (let seed = from; seed <= to; seed++) queue.push({ profile, seed });
    }
  }
}
const isDone = new Set(
  readJsonLines(out)
    .filter((r) => !r.error)
    .map((r) => `${r.profile} ${r.seed} ${r.engine} ${r.defect}`),
);
await Promise.all(
  Array.from({ length: Number(option('parallel', '1')) }, async () => {
    for (let job; (job = queue.shift()); )
      await run(job).catch((e) =>
        console.log(`${job.profile} ${job.seed}: ${String(e?.stack ?? e).slice(0, 600)}`),
      );
  }),
);
await browser.close();
process.exit(0);
