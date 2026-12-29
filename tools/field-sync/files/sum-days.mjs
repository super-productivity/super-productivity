// Which of the trial's days are wrong, by the trial's own rule: the order of lists, the start
// and end of work and a reminder that stays don't count.
//   node tools/field-sync/files/sum-days.mjs <days.jsonl> [<out.csv>]
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
const [file, csv] = process.argv.slice(2);
const counts = ([kind]) => !/^(order|session|list|task remind)/.test(kind);
const rows = new Map();
for (const line of readFileSync(file, 'utf8').trim().split('\n')) {
  const r = JSON.parse(line);
  rows.set([r.engine, r.defect, r.profile, r.seed].join(' '), r);
}
if (csv)
  writeFileSync(
    csv,
    'way,planted fault,profile,seed,wrong,differ,requests,up bytes,down bytes,sync median ms,what\n',
  );
const sums = {};
for (const r of rows.values()) {
  const of = (x) =>
    Object.values(x ?? {})
      .flat()
      .filter(counts);
  const [wrong, split] = [of(r.wrong), of(r.split)];
  const isWrong = !!r.error || wrong.length > 0 || split.length > 0;
  const sum = (sums[`${r.engine} ${r.defect}`] ??= { days: 0, wrong: [] });
  sum.days++;
  const what = r.error
    ? 'ERROR ' + r.error.slice(0, 120)
    : [...new Set([...wrong, ...split].map((x) => x.join(' ')))]
        .join(' | ')
        .slice(0, 300);
  if (isWrong) sum.wrong.push(`${r.profile} ${r.seed}: ${what.slice(0, 200)}`);
  if (csv)
    appendFileSync(
      csv,
      `${[r.engine, r.defect, r.profile, r.seed, isWrong ? 1 : 0, split.length ? 1 : 0, r.cost?.requests, r.cost?.up, r.cost?.down, Math.round(r.syncMs?.[0] ?? 0)].join(',')},"${what.replaceAll('"', "'").replaceAll('\n', ' ')}"\n`,
    );
}
for (const [way, { days, wrong }] of Object.entries(sums)) {
  console.log(`${way.trim()}: ${wrong.length} of ${days} wrong`);
  for (const w of wrong) console.log(`   ${w}`);
}
