// Plays the referee's days in the running app on one way and says which came out wrong.
//   node tools/referee/play.mjs <out.jsonl> --app=<folder with index.html> --way=A
//     [--days=d01,d02 | --kind=person|assistant] [--parallel=3] [--fault=lost|closed|skip]
//     [--clock=B:20] [--alone=<folder>] [--ideals=<folder for the days on one device>]
//     [--mailbox: the assistant is P7's program, MAILBOX_ROOT is its checkout] [--phone]
//     [--mixed=B:<folder>: device B has another version of the app, --update=<folder>: and
//     gets this one at the end] [--mcp: the assistant is P1's MCP server, MCP_ROOT is its checkout] [--only=alone] [--verbose] [--keep]
// A day is wrong if a device shows something else than what was written down before
// (`right` in days.mjs), if two devices differ, or if it crashes. `--fault=skip` leaves out
// one step of each day: a check that can fail has to turn these red.
import { createHash } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { launch, readJsonLines, serveApp } from './lib/device.mjs';
import { play } from './lib/player.mjs';
import { judge } from './lib/judge.mjs';
// Other days than the referee's own, to look into something: --file=<path>
/**
 * The same day with one phone and no computer. Its app is closed whenever the assistant asks
 * for something, or without a network while a timer runs, until the person does the next thing.
 */
const onlyPhone = (d) => {
  const steps = [];
  let away = '';
  let isTimerOn = false;
  for (const [t, who, verb, ...rest] of d.steps) {
    if (/^M/.test(who)) {
      if (!away) steps.push([t, 'A', (away = isTimerOn ? 'offline' : 'close')]);
      steps.push([t, who, verb, ...rest]);
      continue;
    }
    if (['offline', 'online', 'close', 'open'].includes(verb)) {
      continue;
    }
    if (away) steps.push([t, 'A', away === 'close' ? 'open' : 'online']);
    away = '';
    if (verb === 'start') isTimerOn = true;
    if (verb === 'stop') isTimerOn = false;
    steps.push([t, 'A', verb, ...rest]);
  }
  return {
    ...d,
    steps,
    devices: ['A', ...(d.devices ?? []).filter((n) => /^M/.test(n))],
  };
};
const { DAYS } = await import(
  process.argv.find((a) => a.startsWith('--file='))?.slice(7) ?? './days.mjs'
);

process.env.TZ ??= 'Europe/Berlin';
const args = process.argv.slice(2);
const option = (name, fallback) =>
  args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const out = args.find((a) => !a.startsWith('--'));
// The days that are kept back lie beside this file, but not in the repository.
const all = [...DAYS];
if (!process.argv.some((a) => a.startsWith('--file=')))
  for (const name of ['./days-held.mjs', './days-held2.mjs']) {
    const held = new URL(name, import.meta.url);
    if (existsSync(held)) all.push(...(await import(held.href)).DAYS);
  }
const wanted = option('days', '').split(',').filter(Boolean);
const kind = option('kind', '');
const way = option('way', 'A');
const fault = option('fault', '');
const [skewed, minutes] = option('clock', ':0').split(':');
const mark = [way, fault, option('clock', ''), option('mark', '')].join('|');
const isDone = new Set(
  readJsonLines(out)
    .filter((r) => r.mark === mark && !r.error)
    .map((r) => r.id),
);
const queue = all
  .map(args.includes('--phone') ? onlyPhone : (d) => d)
  .filter(
    (d) =>
      (!wanted.length || wanted.includes(d.id)) &&
      (!kind || d.kind === kind) &&
      !isDone.has(d.id),
  );
const app = await serveApp(option('app'));
const alone = option('alone') ? await serveApp(option('alone')) : app;
// Devices with another version of the app in the same account: --mixed=B:<folder>
const mixed = args.filter((a) => a.startsWith('--mixed='));
const apps = {};
for (const m of mixed) {
  const [, name, dir] = /^--mixed=(\w+):(.*)$/.exec(m);
  apps[name] = dir;
}
const browser = await launch();

// The day on one device is the same for every way, so it is played once.
const read = (file) => readFileSync(new URL(file, import.meta.url), 'utf8');
const tool = ['verbs.js', 'lib/player.mjs', 'lib/view.mjs', 'lib/device.mjs']
  .map(read)
  .join();
const playAlone = async (d) => {
  const dir = option('ideals', '');
  const key = createHash('sha256')
    .update(JSON.stringify([d, tool, option('alone', option('app'))]))
    .digest('hex');
  const file = `${dir}/${d.id}-${key.slice(0, 12)}.json`;
  if (dir && existsSync(file)) return JSON.parse(readFileSync(file, 'utf8'));
  const result = await play(browser, alone, d, { isAlone: true });
  if (dir) {
    mkdirSync(dir, { recursive: true });
    writeFileSync(file, JSON.stringify(result));
  }
  return result;
};

const run = async (d) => {
  const from = Date.now();
  const own = {};
  const row = { mark, id: d.id, kind: d.kind, line: d.line };
  try {
    // Which step to leave out: one that does something, always the same one.
    const acts = d.steps.flatMap((s, i) =>
      [
        'offline',
        'online',
        'close',
        'open',
        'kill',
        'sync',
        'join',
        'start',
        'stop',
      ].includes(s[2])
        ? []
        : [i],
    );
    const nr = Number(
      /^skip:(\d+)$/.exec(fault)?.[1] ??
        [...d.id].reduce((n, c) => n * 7 + c.charCodeAt(0), 0),
    );
    // An address of its own for each day, because an update changes what is behind it.
    for (const [name, dir] of Object.entries(apps)) own[name] = await serveApp(dir);
    const o = {
      apps: own,
      update: option('update', ''),
      fault: fault.startsWith('skip') ? `skip:${acts[nr % acts.length]}` : fault,
      isMcp: args.includes('--mcp'),
      isMailbox: args.includes('--mailbox'),
      clock: { ...d.clock, [skewed]: Number(minutes) },
    };
    // `--only=alone`: is what was written down right for one device without sync?
    const isOnlyAlone = option('only', '') === 'alone';
    const [ideal, result] = await Promise.all([
      playAlone(d),
      isOnlyAlone ? undefined : play(browser, app, d, o),
    ]).then(([i, r]) => [i, r ?? i]);
    Object.assign(row, judge(d, ideal.seen.A, result.seen, result.made), {
      couldnt: result.couldnt,
      couldntAlone: ideal.couldnt,
      planted: result.log,
      hits: result.hits,
      calls: result.calls,
      told: result.told,
      wrongBeliefs: Object.entries(result.beliefs ?? {}).flatMap(([who, b]) =>
        Object.entries(b).flatMap(([key, x]) => {
          const y = result.seen.A[key];
          if (!y) return [[who, key, 'is only believed']];
          return ['title', 'isDone', 'notes']
            .filter((f) => x[f] !== y[f])
            .map((f) => [who, key, f, x[f], y[f]])
            .concat(
              x.isArchived !== (y.place === 'archive')
                ? [[who, key, 'archive', x.isArchived, y.place]]
                : [],
            );
        }),
      ),
      events: result.events.slice(0, 20),
      errors: [...new Set(result.errors)].slice(0, 12),
    });
    if (result.updated) {
      const { wrong, split } = judge(d, ideal.seen.A, result.updated, result.made);
      row.updated = { wrong, split };
    }
    if (args.includes('--keep'))
      Object.assign(row, { ideal: ideal.seen.A, seen: result.seen });
  } catch (e) {
    row.error = String(e?.stack ?? e).slice(0, 900);
  }
  for (const x of Object.values(own)) x.close();
  row.isWrong = !!row.error || !!row.wrong.length || !!row.split.length;
  row.seconds = Math.round((Date.now() - from) / 1000);
  appendFileSync(out, `${JSON.stringify(row)}\n`);
  console.log(
    `${d.id} ${row.error ? `ERROR ${row.error.slice(0, 200)}` : row.isWrong ? `WRONG ${row.wrong.length}, differ ${row.split.length}` : 'right'} (${row.seconds} s) ${d.line}`,
  );
  if (args.includes('--verbose') && !row.error)
    for (const [title, list] of Object.entries({
      wrong: row.wrong,
      split: row.split,
      couldnt: row.couldnt,
      alone: row.couldntAlone,
      events: row.events,
      planted: row.planted,
    }))
      for (const x of list.slice(0, 14))
        console.log(`     ${title}: ${typeof x === 'string' ? x : JSON.stringify(x)}`);
};
await Promise.all(
  Array.from({ length: Number(option('parallel', '3')) }, async () => {
    for (let d; (d = queue.shift()); ) await run(d);
  }),
);
await browser.close();
process.exit(0);
