// Plays the referee's days in the running app on one way and says which came out wrong.
//   node tools/referee/play.mjs <out.jsonl> --app=<folder with index.html> --way=A
//     [--days=d01,d02 | --kind=person|assistant] [--parallel=3] [--fault=lost|closed|skip]
//     [--clock=B:20] [--alone=<folder>] [--verbose]
// A day is wrong if a device shows something else than what was written down before
// (`right` in days.mjs), if two devices differ, or if it crashes. `--fault=skip` leaves out
// one step of each day: a check that can fail has to turn these red.
import { appendFileSync } from 'node:fs';
import { existsSync } from 'node:fs';
import { launch, readJsonLines, serveApp } from './lib/device.mjs';
import { play } from './lib/player.mjs';
import { judge } from './lib/judge.mjs';
import { DAYS } from './days.mjs';

process.env.TZ ??= 'Europe/Berlin';
const args = process.argv.slice(2);
const option = (name, fallback) =>
  args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const out = args.find((a) => !a.startsWith('--'));
const held = new URL('./days-held.mjs', import.meta.url);
const all = [...DAYS, ...(existsSync(held) ? (await import(held.href)).DAYS : [])];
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
const queue = all.filter(
  (d) =>
    (!wanted.length || wanted.includes(d.id)) &&
    (!kind || d.kind === kind) &&
    !isDone.has(d.id),
);
const app = await serveApp(option('app'));
const alone = option('alone') ? await serveApp(option('alone')) : app;
const browser = await launch();

const run = async (d) => {
  const from = Date.now();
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
    const o = {
      fault: fault.startsWith('skip') ? `skip:${acts[nr % acts.length]}` : fault,
      clock: { [skewed]: Number(minutes) },
    };
    const [ideal, result] = await Promise.all([
      play(browser, alone, d, { isAlone: true }),
      play(browser, app, d, o),
    ]);
    Object.assign(row, judge(d, ideal.seen.A, result.seen), {
      couldnt: result.couldnt,
      couldntAlone: ideal.couldnt,
      planted: result.log,
      hits: result.hits,
      events: result.events.slice(0, 20),
      errors: [...new Set(result.errors)].slice(0, 12),
    });
    if (args.includes('--keep'))
      Object.assign(row, { ideal: ideal.seen.A, seen: result.seen });
  } catch (e) {
    row.error = String(e?.stack ?? e).slice(0, 900);
  }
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
