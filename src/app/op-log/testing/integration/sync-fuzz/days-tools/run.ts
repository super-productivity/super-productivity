/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
/* eslint-disable no-console -- a command line tool */
/**
 * Replays ordinary days through sync engines and prints how often something got lost.
 * Scratch benchmark, not for the app. From the repository root:
 *
 *   T=src/app/op-log/testing/integration/sync-fuzz/days-tools/run.ts
 *   node --experimental-strip-types $T light:20+6 work:20+6 --engines "today server,new server+rules"
 *
 * "20+6" means 20 days on which both devices touch the same thing without having seen
 * the other's change, and 6 days on which they do not. A few minutes for 50 days.
 *
 * Options: --mode poll (file providers, every minute; default live = SuperSync)
 *          --from 5000 (first seed), --seeds "work:2,12 light:3" (exactly these days)
 *          --archived 2000 (archived tasks at the start, default 60)
 *          --clock B:10 (the clock of device B is ten minutes ahead, B:-10 behind)
 * Engines: today server | today webdav | today webdav split | today dropbox
 *          new server | new file | new folder, each also with "+rules"
 *          A planted fault proves that the check can fail: new server+rules!wholeRow,
 *          !totalTime, !noOrder, and today server!dropOp. Earlier rules, to see what they break:
 *          !rawArchive, !ownFlag, !ownEstimate.
 * Days:    light, work, heavy, travel, and week: seven days in one go, with a phone that has
 *          no network for two to four of them. usual: the same without those days. restore: a light day on which
 *          the morning's backup is imported again. Three more are light days with something that happened
 *          the evening before (their share of all days is not known): ahead: the next copy of
 *          a repeating task was finished; evening: a task was planned on the offline phone and
 *          the desktop starts it before it knows; subtask: the offline phone deleted (even
 *          seeds) or added a subtask and the desktop archives the parent.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { makeDay } from '../days-script.ts';

const here = dirname(fileURLToPath(import.meta.url));
/** Share of days with such an overlap, counted over 6,000 generated days each. */
const OVERLAP: Record<string, Record<string, number>> = {
  live: {
    ahead: 1,
    evening: 1,
    subtask: 1,
    light: 0.077,
    work: 0.191,
    heavy: 0.294,
    travel: 0.946,
    week: 1,
    usual: 0.514,
    restore: 1,
  },
  poll: { light: 0.085, work: 0.241, heavy: 0.422, travel: 0.956 },
};

const args = process.argv.slice(2);
const option = (name: string, fallback: string): string => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? fallback : args.splice(at, 2)[1];
};
const engines = option('engines', 'today server')
  .split(',')
  .map((e) => e.trim());
const mode = option('mode', 'live') as 'live' | 'poll';
const from = Number(option('from', '1'));
const archived = Number(option('archived', '60'));
const exact = option('seeds', '');
const [skewed, minutes] = option('clock', 'B:0').split(':');

interface Job {
  p: string;
  mode: string;
  seed: number;
  s: 'x' | 'o';
  engines: string[];
}
const jobs: Job[] = [];
const add = (p: string, seed: number, s: 'x' | 'o'): number =>
  jobs.push({ p, mode, seed, s, engines });
const overlaps = (p: string, seed: number): boolean =>
  makeDay(seed, p, mode).crossings.length > 0;
if (exact) {
  for (const [p, seeds] of exact.split(' ').map((part) => part.split(':')))
    for (const seed of seeds.split(',').map(Number))
      add(p, seed, overlaps(p, seed) ? 'x' : 'o');
}
for (const arg of args) {
  const [p, counts] = arg.split(':');
  let [x, o] = counts.split('+').map(Number);
  for (let seed = from; (x > 0 || o > 0) && seed < from + 20_000; seed++) {
    if (overlaps(p, seed)) {
      if (x-- > 0) add(p, seed, 'x');
    } else if (o-- > 0) add(p, seed, 'o');
  }
}
if (!jobs.length) throw new Error('No days given, for example: light:20+6');

const watchedFrom = process.env.DAYS_WATCH_LOG
  ? readFileSync(process.env.DAYS_WATCH_LOG, 'utf8').length
  : 0;
const run = String(Date.now());
writeFileSync(
  join(here, '../days-jobs.ts'),
  `import type { Mode } from './days-script';
// Written by days-tools/run.ts.
export const RUN = '${run}';
export const ARCHIVED = ${archived};
export const CLOCK_ERROR: Record<string, number> = ${JSON.stringify({ [skewed]: Number(minutes) })};
export const DAYS: { p: string; mode: Mode; seed: number; s: string; engines: string[] }[] = ${JSON.stringify(jobs)};
`,
);
console.log(`${jobs.length} days, ${engines.length} engine(s)`);
/** With a test server that keeps running, a changed list of days is built in seconds. */
const watchLog = process.env.DAYS_WATCH_LOG;
const waitFor = async (log: string): Promise<{ stdout: string; stderr: string }> => {
  for (const start = Date.now(); Date.now() - start < 540_000; ) {
    await new Promise((r) => setTimeout(r, 500));
    const all = readFileSync(log, 'utf8').slice(watchedFrom);
    const failed = /error TS\d+|\[ERROR\]/.exec(all);
    if (failed) return { stdout: all.slice(failed.index - 200), stderr: '' };
    const done = new Set(
      [...all.matchAll(new RegExp(`ZZ_RUN=${run} ZZ_SHARD(\\d) .*?ZZ_END`, 'gs'))].map(
        (m) => m[1],
      ),
    );
    if (done.size === 4) return { stdout: all, stderr: '' };
  }
  return { stdout: 'No answer from the test server', stderr: '' };
};
const test = watchLog
  ? await waitFor(watchLog)
  : spawnSync(
      'npx',
      [
        'ng',
        'test',
        '--watch=false',
        '--browsers=Shard0,Shard1,Shard2,Shard3',
        '--include',
        'src/app/op-log/testing/integration/sync-fuzz/days-run.benchmark.ts',
      ],
      {
        encoding: 'utf8',
        maxBuffer: 1 << 30,
        env: { ...process.env, CI: '1', NG_CLI_ANALYTICS: 'false', TZ: 'Europe/Berlin' },
      },
    );
const text = `${test.stdout}\n${test.stderr}`;
type Diff = [string, string];
interface Row extends Omit<Job, 'engines'> {
  e: string;
  wrong?: Record<string, Diff[]>;
  split?: Record<string, Diff[]>;
  cost?: Record<string, number>;
  error?: string;
}
const rows = new Map<string, Row>();
for (const [, json] of text.matchAll(
  new RegExp(`ZZ_RUN=${run} ZZ_SHARD\\d ZZ_START(.*?)ZZ_END`, 'gs'),
)) {
  // A message with line breaks arrives with real ones.
  for (const r of JSON.parse(json.replace(/[\u0000-\u001f]+/g, ' ')) as Row[])
    rows.set(`${r.p} ${r.seed} ${r.e}`, r);
}
mkdirSync('.tmp', { recursive: true });
writeFileSync('.tmp/days.json', JSON.stringify([...rows.values()]));
if (rows.size !== jobs.length * engines.length) {
  writeFileSync('.tmp/days.log', text);
  console.log(
    `Only ${rows.size} of ${jobs.length * engines.length} results, see .tmp/days.log`,
  );
  // Nothing at all is a build error, most often a missing `npm run env`.
  if (!rows.size) process.exit(1);
  process.exitCode = 1;
}

/** Order and the start or end of a work session are listed apart, not as damage. */
const kinds = (r: Row): string[] => [
  // A day that crashed did not come out right either.
  ...(r.error ? ['crashed'] : []),
  ...new Set(
    [...Object.values(r.wrong ?? {}), ...Object.values(r.split ?? {})]
      .flat()
      .map(([kind]) => kind)
      .filter((k) => !/^(order|session|list sortedToday)/.test(k)),
  ),
];
/** 95% interval (Wilson). */
const interval = (bad: number, n: number): [number, number] => {
  const z = 1.96;
  const share = bad / n;
  const centre = share + (z * z) / (2 * n);
  const half = z * Math.sqrt((share * (1 - share)) / n + (z * z) / (4 * n * n));
  const whole = 1 + (z * z) / n;
  return [Math.max(0, (centre - half) / whole), (centre + half) / whole];
};
for (const p of new Set(jobs.map((j) => j.p))) {
  for (const e of engines) {
    const mine = [...rows.values()].filter((r) => r.p === p && r.e === e);
    const x = mine.filter((r) => r.s === 'x');
    const o = mine.filter((r) => r.s === 'o');
    const bad = x.filter((r) => kinds(r).length);
    const [low, high] = interval(bad.length, Math.max(1, x.length)).map(
      (v) => 100 * v * OVERLAP[mode][p],
    );
    const all = (100 * bad.length * OVERLAP[mode][p]) / Math.max(1, x.length);
    console.log(
      `${p.padEnd(7)}${e.padEnd(28)}damaged ${bad.length} of ${x.length} days with an overlap, ` +
        `${o.filter((r) => kinds(r).length).length} of ${o.length} others: ` +
        `${all.toFixed(1)}% of all days (${low.toFixed(1)}-${high.toFixed(1)})`,
    );
    for (const r of bad) console.log(`         day ${r.seed}: ${kinds(r).join(', ')}`);
    for (const r of mine)
      if (r.error) console.log(`         day ${r.seed} crashed: ${r.error}`);
  }
}
