// Counts the wrong ones of the 67 older days: node tools/referee/sum-old-days.mjs <folder with
// A-67.jsonl and C-67.jsonl>. Not counted: order, start and end of work, and a leftover reminder.
import { readFileSync } from 'node:fs';
const S = `${process.argv[2]}/`;
const counts = (k) => !/^(order|session|list|task remind)/.test(k);
for (const w of ['A', 'B', 'C']) {
  const rows = new Map(
    readFileSync(`${S}${w}-67.jsonl`, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
      .map((r) => [`${r.profile} ${r.seed} ${r.defect}`, r]),
  );
  for (const f of ['', 'lost', 'closed']) {
    const by = {};
    let hits = [];
    for (const r of rows.values()) {
      if (r.defect !== f) continue;
      const b = (by[r.profile] ??= { n: 0, wrong: [], secs: [], differ: [] });
      b.n++;
      hits.push(r.faults ?? 0);
      if (r.error) {
        b.wrong.push(`${r.seed}!`);
        continue;
      }
      const real = Object.values(r.wrong)
        .flat()
        .filter(([k]) => counts(k));
      const apart = Object.values(r.split)
        .flat()
        .filter(([k]) => counts(k));
      // Less than a minute of time on a day isn't seen by anybody.
      const small = ([k, t]) => {
        if (k !== 'task time') return false;
        const [a, c] = t
          .slice(t.indexOf(': ') + 2)
          .split(' | ')
          .map((x) => x.split(' ').map(Number));
        return a.every((x, i) => Math.abs(x - c[i]) < 60_000);
      };
      if (apart.length) b.differ.push(r.seed);
      if (real.some((x) => !small(x)) || apart.some((x) => !small(x)))
        b.wrong.push(r.seed);
      else if (real.length) b.secs.push(r.seed);
    }
    const all = Object.values(by);
    console.log(
      `## ${w} ${f || 'no fault'}: ${all.reduce((n, b) => n + b.wrong.length, 0)} of ${all.reduce((n, b) => n + b.n, 0)} wrong, only seconds ${all.reduce((n, b) => n + b.secs.length, 0)}, differ ${all.reduce((n, b) => n + b.differ.length, 0)}, hits ${Math.min(...hits)}-${Math.max(...hits)}`,
    );
    for (const [p, b] of Object.entries(by))
      console.log(
        `   ${p}: ${b.wrong.length} of ${b.n} [${b.wrong}] seconds [${b.secs}] differ [${b.differ}]`,
      );
  }
}
