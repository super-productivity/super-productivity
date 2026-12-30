// Plays pairs of changes in the running app, on both engines, with the entries and the judge
// of the simulation (src/app/op-log/testing/integration/sync-fuzz/pairs-*.ts). Needs the
// bench builds and the server, see README.md.
//   node tools/field-sync/pairs-in-app.mjs out.jsonl "sTimeToday:sSnooze< aCompress:mArchive>"
// FIRST="dAutoToday": these are done before, and both devices know of them.
// `<`: the first device sends first, `>`: the second one, nothing: both.
import { appendFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { createAccount, Device, launch, ROOT, serveApp } from './lib/bench.mjs';

process.env.TZ = 'Europe/Berlin';
const [out, list, engines = 'today,field'] = process.argv.slice(2);
const first = process.env.FIRST?.split(' ') ?? [];
const esbuild = createRequire(import.meta.url)('esbuild');
const bundle = async () => {
  const { outputFiles } = await esbuild.build({
    entryPoints: [join(ROOT, 'tools/field-sync/lib/pairs-page.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    keepNames: true,
    tsconfig: join(ROOT, 'tsconfig.base.json'),
    loader: { '.html': 'text', '.scss': 'empty', '.css': 'empty', '.svg': 'text' },
    plugins: [
      {
        name: 'services of the app',
        setup(b) {
          b.onResolve({ filter: /^@angular\/core\/testing$/ }, () => ({
            path: 'testing',
            namespace: 'stub',
          }));
          b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({
            contents: 'export const TestBed = { inject: (t) => globalThis.__inject(t) };',
          }));
        },
      },
    ],
  });
  return outputFiles[0].text;
};
const page = await bundle();
const say = (...x) =>
  process.env.VERBOSE && console.error(new Date().toISOString().slice(14, 23), ...x);
say('bundled', page.length);
const H = 3_600_000;
const midnight = new Date();
// Yesterday: the server cuts down times that lie in its future.
midnight.setDate(midnight.getDate() - 1);
midnight.setHours(0, 0, 0, 0);
const dayStart = midnight.getTime();
const browser = await launch();
const apps = {};
for (const e of new Set([...engines.split(','), 'today'])) apps[e] = await serveApp(e);

const open = async (engine, name, isIdeal = false) => {
  const d = await Device.open(browser, name, {
    app: apps[engine].url,
    start: dayStart + 8 * H,
    dayStart,
    isIdeal,
    timezoneId: 'Europe/Berlin',
  });
  await d.page.evaluate(page);
  say('open', engine, name);
  return d;
};
const at = (d, ms) => d.page.evaluate((t) => __setTime(t), dayStart + ms);
const act = (d, name, who) => d.page.evaluate(([n, w]) => pairs.act(n, w), [name, who]);
const see = (d) => d.page.evaluate(() => pairs.see());

/** Both on one device, in the order of time or the other way round. */
const alone = async (pair, isOtherWay = false) => {
  const d = await open('today', 'A', true);
  try {
    await act(d, 'world', 'a');
    for (const name of first) await act(d, name, 'a');
    await at(d, 12 * H);
    const did = [true, true];
    const go = async (i) => {
      if (pair[i]) did[i] = !!(await act(d, pair[i], 'ab'[i])).sent.length;
    };
    for (const i of isOtherWay ? [1, 0] : [0, 1]) await go(i);
    return { seen: await see(d), skipped: did.indexOf(false) };
  } finally {
    await d.close();
  }
};
/** What the app does by itself on every start: not what the pair is about. */
const isNoise = (what, pair) => {
  const isAbout = (re) => pair.some((x) => re.test(x ?? ''));
  return (
    /Tag TODAY\.created/.test(what) ||
    (/rpt_r2_|Repeat r2\.lastTask/.test(what) && !isAbout(/^r2/)) ||
    (/rpt_r1_|Repeat r1\.lastTask/.test(what) && !isAbout(/^r[^2]|^pDelete/)) ||
    (/Task r[OA]\b/.test(what) && !isAbout(/^rO|^rC|^rA|^pDelete/)) ||
    (/Task d\.dueDay/.test(what) && !isAbout(/^d[A-Z]/))
  );
};
let n = 0;
const together = async (engine, pair, sent, one, other) => {
  const account = await createAccount(`pair-${Date.now()}-${n++}`);
  const devices = [];
  try {
    const A = await open(engine, 'A');
    devices.push(A);
    await A.connect(account);
    await act(A, 'world', 'a');
    for (const name of first) await act(A, name, 'a');
    await A.sync();
    const B = await open(engine, 'B');
    devices.push(B);
    await B.connect(account);
    for (const d of [B, A, B]) await d.sync();
    const before = await see(B);
    for (const d of devices) d.events.length = 0;
    await at(A, 12 * H);
    await at(B, 12 * H + 300_000);
    const a = await act(A, pair[0], 'a');
    const b = pair[1] ? await act(B, pair[1], 'b') : undefined;
    for (const d of devices) await at(d, 12 * H + 600_000);
    const order = sent === 'first' ? [A, B] : [B, A];
    for (const d of [...order, ...order, ...order]) await d.sync();
    const F = await open(engine, 'F');
    devices.push(F);
    await F.connect(account);
    // The app tidies up when it starts. That has to reach the others as well.
    for (const d of [F, A, B, F, A, B, F]) await d.sync();
    const ends = [];
    for (const d of devices) ends.push(await see(d));
    const steps = [
      { who: 'first', name: pair[0], ...a, after: a.seen },
      ...(b ? [{ who: 'second', name: pair[1], ...b, after: b.seen }] : []),
    ];
    const typed = steps.flatMap((s) => s.typed);
    const findings = await F.page.evaluate(
      ([x]) => pairs.judge(...x),
      [
        [
          ends[2],
          before,
          steps,
          one.seen,
          other && other.skipped < 0 ? other.seen : undefined,
          one.skipped,
        ],
      ],
    );
    const split = [];
    for (const x of ends.slice(1))
      split.push(
        ...(await F.page.evaluate(([y]) => pairs.differ(...y), [[ends[0], x, typed]])),
      );
    return {
      findings: findings.filter(([, what]) => !isNoise(what, pair)),
      split: [...new Set(split)].filter((what) => !isNoise(what, pair)),
      events: devices.flatMap((d) => d.events.map((e) => `${d.name} ${e}`)),
      errors: devices.flatMap((d) => d.errors).slice(0, 5),
      values: Object.fromEntries(
        [
          ['before', before],
          ['A', a.seen],
          ['B', b?.seen],
          ['end', ends[2]],
        ].map(([k, f]) => [k, f && Object.fromEntries([...f.values, ...f.lists])]),
      ),
    };
  } finally {
    for (const d of devices) await d.close();
  }
};

writeFileSync(out, '', { flag: 'a' });
const jobs = list.match(/\S+/g).map((x) => {
  const [, first, second, order] = /^(\w+):(\w*)([<>]?)$/.exec(x);
  return { pair: [first, second], orders: { '<': ['first'], '>': ['second'] }[order] };
});
const work = async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) {
    const { pair, orders = ['first', 'second'] } = job;
    try {
      const one = await alone(pair);
      const other = pair[1] ? await alone(pair, true) : undefined;
      for (const e of engines.split(','))
        for (const sent of orders) {
          const r = await together(e, pair, sent, one, other);
          appendFileSync(out, `${JSON.stringify({ e, pair, sent, ...r })}\n`);
          const shown = [
            ...r.findings.map((f) => f.join('| ')),
            ...r.split.map((x) => `differ| ${x}`),
            ...r.events,
          ];
          console.log(
            `${pair.join(':')} ${sent} ${e}: ${shown.join(' ;; ').slice(0, 700) || 'right'}`,
          );
        }
    } catch (error) {
      console.log(`${pair.join(':')}: ${String(error?.stack ?? error).slice(0, 400)}`);
    }
  }
};
await Promise.all(Array.from({ length: Number(process.env.WORKERS ?? 2) }, work));
await browser.close();
for (const app of Object.values(apps)) app.close();
process.exit(0);
