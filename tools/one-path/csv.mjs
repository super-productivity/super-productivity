// Writes the raw results as CSV beside the report.
//   node tools/one-path/csv.mjs <folder with the results> <connector-own-changes.csv of the lead session>
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
const [dir, ownFile] = process.argv.slice(2);
const DOCS = new URL('../../docs/plans/2026-12-26-sync-three-questions/', import.meta.url)
  .pathname;
const rows = (name) =>
  existsSync(path.join(dir, `${name}.jsonl`))
    ? readFileSync(path.join(dir, `${name}.jsonl`), 'utf8')
        .trim()
        .split('\n')
        .map((l) => JSON.parse(l))
    : [];
const cell = (v) => {
  const s = String(v ?? '');
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const write = (name, head, list) => {
  const lines = [head, ...list].map((r) => r.map(cell).join(','));
  writeFileSync(path.join(DOCS, `q1-one-path-${name}.csv`), `${lines.join('\n')}\n`);
  console.log(name, list.length);
};
const isOrder = (d) => {
  if (/^\w+: planner /.test(d)) return true;
  const m = /\.(?:taskIds|subTaskIds): (\[.*\]) \| (\[.*\])$/.exec(d);
  return !!m && JSON.parse(m[1]).sort().join() === JSON.parse(m[2]).sort().join();
};
const what = (list) =>
  [
    ...new Set(
      list.map((d) =>
        isToday(d)
          ? 'order of Today'
          : (/^\w+: (\w+) \S*?\.?([\w-]*)(?:\.\d[\d-]*)?: /.exec(d)?.slice(1).join(' ') ??
            d),
      ),
    ),
  ].join('; ');
/** Which tasks are in Today comes from their day. The stored list only has the order. */
const isToday = (d) => /^\w+: tag TODAY\.taskIds: /.test(d);
const real = (r) => r.same.filter((d) => !isOrder(d) && !isToday(d));
const order = (r) => [
  ...r.same.filter((d) => isOrder(d) || isToday(d)),
  ...(r.listOrder ?? []),
];

const scenarios = [];
for (const [file, phone] of [
  ['closed-phone', 'up to date'],
  ['closed-computer', 'up to date'],
  ['closed-old-phone', 'v20.4.0'],
  ['closed-old-computer', 'v20.4.0'],
  ['closed-master', 'master'],
]) {
  const all = rows(file);
  for (const r of all.filter((x) => x.who === 'closed')) {
    const c = all.find((x) => x.who === 'device' && x.scenario === r.scenario);
    scenarios.push([
      r.scenario,
      phone,
      r.order,
      r.forgotten.length,
      r.drifted.length,
      what(real(r)),
      c && what(real(c)),
      what(order(r)),
      c && what(order(c)),
      r.behind,
      r.mine.own,
      r.mine.lost.join('; '),
      c?.mine.lost.join('; '),
    ]);
  }
}
write(
  'scenarios',
  [
    'scenario',
    'version on the phone',
    'opens first',
    'earlier changes missing in an answer',
    'told something else than on the devices',
    'differing between devices',
    'the same with an ordinary second device',
    'only in order',
    'the same with an ordinary second device',
    'answers that said something is missing',
    'own changes of the person',
    'not kept',
    'not kept with an ordinary second device',
  ],
  scenarios,
);

const control = new Map(rows('days-device').map((r) => [r.seed, r]));
const days = rows('days').sort((a, b) => a.seed - b.seed);
write(
  'days',
  [
    'day',
    'days closed',
    'opens first',
    'changes by the assistant',
    'changes by the person',
    'earlier changes missing in an answer',
    'told something else than on the devices',
    'differing between devices',
    'the same with an ordinary second device',
    'only in order',
    'the same with an ordinary second device',
    'not kept of the person',
    'not kept with an ordinary second device',
  ],
  days.map((r) => {
    const c = control.get(r.seed);
    return [
      r.seed,
      r.days,
      r.day.isPhoneFirst ? 'phone' : 'computer',
      r.day.helper.length,
      r.day.person.length,
      r.forgotten.length,
      r.drifted.length,
      what(real(r)),
      c && what(real(c)),
      what(order(r)),
      c && what(order(c)),
      r.mine.lost.join('; '),
      c?.mine.lost.join('; '),
    ];
  }),
);
write(
  'mornings',
  [
    'shape',
    'network',
    'the assistant',
    'the person',
    'lost',
    'same field',
    'the assistant heard it',
  ],
  [...rows('mornings'), ...rows('mornings-copy')].map((r) => [
    r.shape,
    r.hasNetwork ? 'yes' : 'no',
    r.helper,
    r.person,
    r.lost.map((l) => l.split(':')[0]).join('; '),
    r.isSameField ? 'yes' : '',
    r.lost.length && r.shape !== 'device' ? (r.isHeard ? 'yes' : 'no') : '',
  ]),
);

const changes = ['new', '1', 'master'].flatMap((v) => rows(`changes-end-${v}`));
write(
  'changes',
  [
    'what',
    'version on the phone',
    'answer at once',
    'answer 2.5 s later',
    'after another change',
    'after an up-to-date device was open',
    'logins that a handed key opens',
  ],
  changes
    .filter((r) => r.phone)
    .map((r) => [
      r.what,
      r.phone,
      r.atOnce,
      r.later,
      r.afterMore,
      r.withComputer,
      r.loginsOpened.join('; '),
    ]),
);
const tries = [
  ...rows('fresh').map((r) => ['browser', r]),
  ...rows('fresh-desktop').map((r) => ['desktop app', r]),
];
write(
  'fresh',
  ['app', 'closed after ms', 'tries', 'the next answer had it'],
  [...new Set(tries.map(([app, r]) => `${app}|${r.wait}`))].map((k) => {
    const mine = tries.filter(([app, r]) => `${app}|${r.wait}` === k);
    return [...k.split('|'), mine.length, mine.filter(([, r]) => r.has).length];
  }),
);
for (const [from, to, head] of [
  [
    'keys.csv',
    'keys',
    'written by,kind of change,texts,opened by a key that was handed over,with a login in it,',
  ],
  ['bench.csv', 'speed', ''],
])
  if (existsSync(path.join(dir, from))) {
    const lines = readFileSync(path.join(dir, from), 'utf8')
      .trim()
      .split('\n')
      .filter((l) => !/^\d+ keys/.test(l));
    writeFileSync(
      path.join(DOCS, `q1-one-path-${to}.csv`),
      `${[head, ...lines].filter(Boolean).join('\n')}\n`,
    );
  }

// The 39 comparisons of the lead session: what did the person's own offline change cost?
if (ownFile) {
  const parse = (l) =>
    [...l.matchAll(/("([^"]*)"|[^,]*)(,|$)/g)].map((m) => m[2] ?? m[1]).slice(0, 5);
  const list = readFileSync(ownFile, 'utf8').trim().split('\n').slice(1).map(parse);
  const n = (s) => (s ? s.split('; ').length : 0);
  write(
    'own-changes',
    [
      'played',
      'opens first',
      'own changes',
      'not kept here',
      'not kept with an ordinary second device',
      'not kept with the copy (lead session)',
      'not kept with an ordinary second device (lead session)',
    ],
    list.map(([name, first, own, copy, device]) => {
      const seed = /^day (\d+)$/.exec(name)?.[1];
      const pick = (who) =>
        seed
          ? (who === 'closed' ? days : [...control.values()]).find(
              (r) => r.seed === +seed,
            )
          : rows(`closed-${first}`).find((r) => r.scenario === name && r.who === who);
      const [a, b] = [pick('closed'), pick('device')];
      return [
        name,
        first,
        own,
        a?.mine.lost.join('; '),
        b?.mine.lost.join('; '),
        copy,
        device,
      ];
    }),
  );
  const sum = [0, 0, 0, 0];
  const cases = [0, 0, 0, 0];
  for (const l of readFileSync(path.join(DOCS, 'q1-one-path-own-changes.csv'), 'utf8')
    .trim()
    .split('\n')
    .slice(1)) {
    const c = [...l.matchAll(/("([^"]*)"|[^,]*)(,|$)/g)].map((m) => m[2] ?? m[1]);
    [3, 4, 5, 6].forEach((k, i) => {
      sum[i] += n(c[k]);
      cases[i] += n(c[k]) > 0;
    });
  }
  console.log('not kept: here, device, copy, device (lead)', sum, 'in cases', cases);
}
