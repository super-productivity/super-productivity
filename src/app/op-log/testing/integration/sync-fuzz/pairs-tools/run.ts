/* eslint-disable no-console -- a command line tool */
/**
 * Two people, or one person with two devices, change the same thing at the same time: runs
 * every pair of actions through the engines and prints what got lost. Scratch test, not for
 * the app. From the repository root:
 *
 *   T=src/app/op-log/testing/integration/sync-fuzz/pairs-tools/run.ts
 *   node --experimental-strip-types $T --solo --engines "new server+rules"
 *   node --experimental-strip-types $T --part 1/4 --engines "new server+rules,today server"
 *   node --experimental-strip-types $T --only "title:delete done:archive" --engines …
 *
 * `--mix 1-40`: forty rows of random actions over several days instead of pairs.
 * `--only "mix:1586 mix:2375"`: exactly these rows.
 * `--solo`: every action alone. `@first` after an engine: only that device sends first.
 * `--missing`: only pairs with an action of `pairs-acts-more.ts`.
 * `!oneDue` and the like after an engine: a rule is switched off, see field-sync/core/defect.ts.
 * PAIRS_WATCH_LOG: the log of a test server that keeps running, saves the start each time.
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
/** As many as in pairs-run.benchmark.ts. */
const SHARDS = 8;
const flag = (name: string): boolean => args.includes(`--${name}`);
const option = (name: string, fallback: string): string => {
  const at = args.indexOf(`--${name}`);
  return at < 0 ? fallback : args[at + 1];
};
const actsIn = (file: string, list: string): { name: string; on: string[] }[] => {
  const source = readFileSync(join(here, file), 'utf8');
  return [
    ...source
      .slice(source.indexOf(`export const ${list}`))
      .matchAll(/^ {2}(\w+): \{\s*on: \[([^\]]*)\]/gm),
  ].map(([, name, on]) => ({ name, on: on.match(/\w+/g) ?? [] }));
};
const old = actsIn('../pairs-acts.ts', 'ACTS');
const more = actsIn('../pairs-acts-more.ts', 'MORE_ACTS');
const acts = [...old, ...more];
const all: [string, string][] = [];
for (const x of acts)
  for (const y of acts)
    if (
      x.on.some((o) => y.on.includes(o)) ||
      x.on.includes('all') ||
      y.on.includes('all')
    )
      all.push([x.name, y.name]);

let pairs = all;
if (flag('solo')) pairs = acts.map((x) => [x.name, '']);
const only = option('only', '');
if (only) pairs = (only.match(/\S+/g) ?? []).map((p) => p.split(':') as [string, string]);
const mix = option('mix', '');
if (mix) {
  const [from, to] = mix.split('-').map(Number);
  pairs = Array.from({ length: to - from + 1 }, (_, i) => ['mix', String(from + i)]);
}
const on = option('on', '');
if (on)
  pairs = pairs.filter((p) =>
    p.every((name) => !name || acts.find((x) => x.name === name)!.on.includes(on)),
  );
if (flag('missing')) pairs = pairs.filter((p) => more.some((x) => p.includes(x.name)));
const [part, parts] = option('part', '1/1').split('/').map(Number);
pairs = pairs.filter((_, i) => i % parts === part - 1);
if (flag('count')) {
  console.log(`${acts.length} actions, ${all.length} pairs, ${pairs.length} chosen`);
  process.exit(0);
}
const engines = option('engines', 'new server+rules').split(',');
const run = String(Date.now());
const log = process.env.PAIRS_WATCH_LOG;
const from = log ? readFileSync(log, 'utf8').length : 0;
const days = join(here, '../days-jobs.ts');
writeFileSync(
  days,
  readFileSync(days, 'utf8').replace(/(export const DAYS: .*?\[\] = )[^]*;/, '$1[];'),
);
writeFileSync(
  join(here, '../pairs-jobs.ts'),
  `// Written by pairs-tools/run.ts.
export const PAIR_RUN = '${run}';
export const PAIRS: [first: string, second: string][] = ${JSON.stringify(pairs)};
export const PAIR_ENGINES: string[] = ${JSON.stringify(engines)};
`,
);
console.log(`${pairs.length} pairs, ${engines.length} engine(s)`);
let text = '';
for (;;) {
  if (log) {
    await new Promise((r) => setTimeout(r, 500));
    text = readFileSync(log, 'utf8').slice(from);
  } else {
    const test = spawnSync(
      'npx',
      [
        'ng',
        'test',
        '--watch=false',
        `--browsers=${Array.from({ length: SHARDS }, (_, i) => `Shard${i}`).join()}`,
        '--include',
        'src/app/op-log/testing/integration/sync-fuzz/pairs-run.benchmark.ts',
      ],
      {
        encoding: 'utf8',
        maxBuffer: 1 << 30,
        env: { ...process.env, CI: '1', NG_CLI_ANALYTICS: 'false', TZ: 'Europe/Berlin' },
      },
    );
    text = `${test.stdout}\n${test.stderr}`;
  }
  if (/error TS\d+|\[ERROR\]/.test(text)) {
    console.log(text.slice(text.search(/error TS\d+|\[ERROR\]/)).slice(0, 1500));
    process.exit(1);
  }
  const done = new Set(
    [...text.matchAll(new RegExp(`ZZ_RUN=${run} ZZ_SHARD(\\d) .*?ZZ_END`, 'gs'))].map(
      (m) => m[1],
    ),
  );
  if (done.size === SHARDS) break;
  if (!log) {
    console.log(`No result:\n${text.slice(-1500)}`);
    process.exit(1);
  }
}
interface Row {
  e: string;
  pair: [string, string];
  sent: string;
  findings: [string, string][];
  split: string[];
  events: string[];
  isValid: boolean;
  problems: string[];
  isIdle?: boolean;
  error?: string;
  ms: number;
}
const rows = new Map<string, Row>();
const fields = new Set<string>();
for (const [, extra, json] of text.matchAll(
  new RegExp(`ZZ_RUN=${run} ZZ_SHARD\\d ZZ_FIELDS(.*?) ZZ_START(.*?)ZZ_END`, 'gs'),
)) {
  for (const f of JSON.parse(extra) as string[]) fields.add(f);
  for (const r of JSON.parse(json.replace(/[\u0000-\u001f]+/g, ' ')) as Row[])
    rows.set(`${r.pair} ${r.sent} ${r.e}`, r);
}
mkdirSync('.tmp', { recursive: true });
const file = option('out', '.tmp/pairs.json');
writeFileSync(file, JSON.stringify([...rows.values()]));
if (fields.size)
  console.log(`fields the app's types do not have: ${[...fields].join(', ')}`);
for (const r of rows.values()) if (r.error) console.log(`${r.pair}: ${r.error}`);
for (const e of engines) {
  const mine = [...rows.values()].filter((r) => r.e === e);
  const judged = mine.filter((r) => !r.isIdle);
  const counts: Record<string, number> = {};
  const add = (what: string): void => void (counts[what] = (counts[what] ?? 0) + 1);
  for (const r of judged) {
    const kinds = new Set(r.findings.map(([kind]) => kind));
    for (const kind of kinds) add(kind);
    const split = r.split.filter((x) => !x.startsWith('order: '));
    const stops = r.events.filter((x) => !/^. dev-error/.test(x));
    if (r.split.length) add(split.length ? 'devices differ' : 'only the order differs');
    if (!r.isValid) add('fails the app’s check');
    if (stops.length) add('sync asks or stops');
    const isBad =
      split.length ||
      !r.isValid ||
      stops.length ||
      [...kinds].some(
        (k) =>
          !/^(order|later change gone|gone with what it was in|time on another task|work session)$/.test(
            k,
          ),
      );
    if (isBad) add('BAD');
  }
  const ms = mine.reduce((n, r) => n + r.ms, 0) / Math.max(1, mine.length);
  const found = Object.entries(counts)
    .sort((x, y) => y[1] - x[1])
    .map(([k, n]) => `${k} ${n}`)
    .join(', ');
  console.log(
    `${e}: ${judged.length} runs (${mine.length - judged.length} not possible), ` +
      `${Math.round(ms)} ms each: ${found}`,
  );
}
