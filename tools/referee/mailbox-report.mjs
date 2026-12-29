// The days with the assistant's program: node tools/referee/mailbox-report.mjs <file.jsonl> [scenes]
// Not counted: a new task for which nobody asked for a day has none with the program, while
// the app's own interface puts it into today.
import { readJsonLines } from './lib/device.mjs';
const { DAYS } = await import(process.argv[3] ?? './days.mjs');
const held = process.argv[3]
  ? []
  : (await import('./days-held.mjs').catch(() => ({ DAYS: [] }))).DAYS;
const days = new Map([...DAYS, ...held].map((d) => [d.id, d]));
let [n, wrong, differ] = [0, 0, 0];
for (const r of new Map(readJsonLines(process.argv[2]).map((x) => [x.id, x])).values()) {
  const calls = days
    .get(r.id)
    .steps.flatMap(([, , v, ...a]) => (v === 'batch' ? a[0] : [[v, ...a]]));
  const undated = new Set(
    calls
      .filter(
        ([v, m, p, b]) => v === 'api' && m === 'POST' && p === '/tasks' && !b.dueDay,
      )
      .map((c) => `task ${c[4]}`),
  );
  const bad = (r.wrong ?? []).filter(
    ([, key, f, x, y]) =>
      !(f === 'due' && undated.has(key) && x === '' && /^day \d+$/.test(y)),
  );
  const isBad = !!r.error || bad.length || r.split.length;
  n++;
  wrong += isBad ? 1 : 0;
  differ += r.split?.length ? 1 : 0;
  console.log(`${r.id} ${isBad ? 'WRONG' : 'right'} ${r.line.slice(0, 110)}`);
  if (r.error) console.log(`   ${r.error.slice(0, 300)}`);
  const by = {};
  for (const [d, ...x] of bad) (by[JSON.stringify(x)] ??= []).push(d);
  for (const [k, v] of Object.entries(by).slice(0, 6))
    console.log(`   ${v.join('+')} ${k.slice(0, 200)}`);
  if (r.split?.length)
    console.log(
      `   differ in ${r.split.length}: ${JSON.stringify(r.split[0]).slice(0, 150)}`,
    );
  for (const x of r.couldnt ?? []) console.log(`   couldn't: ${x.slice(0, 200)}`);
  const told = (r.told ?? []).flatMap((t) => [
    ...(t.status === 'waiting' ? ['waiting'] : []),
    ...(t.problems ?? []).map((p) => `at once: ${p.problem}`),
    ...(t.earlier ?? []).flatMap((e) => [
      `later: ${e.status}`,
      ...(e.problems ?? []).map((p) => `later: ${p.problem}`),
    ]),
    ...(t.error ? [`error: ${t.error}`] : []),
  ]);
  if (told.length)
    console.log(`   told: ${[...new Set(told)].join(' / ').slice(0, 420)}`);
  for (const x of (r.wrongBeliefs ?? []).slice(0, 4))
    console.log(`   believes: ${JSON.stringify(x).slice(0, 160)}`);
  for (const x of (r.events ?? []).slice(0, 2)) console.log(`   event: ${x}`);
}
console.log(`== ${wrong} of ${n} wrong, differ ${differ}`);
