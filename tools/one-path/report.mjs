// Short view of what the specs wrote: node tools/one-path/report.mjs closed|days|mornings <files...>
import { readFileSync } from 'node:fs';
const [kind, ...files] = process.argv.slice(2);
const rows = files.flatMap((f) =>
  readFileSync(f, 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l)),
);
const isOrder = (d) => {
  if (/^\w+: planner /.test(d)) return true;
  const m = /\.(?:taskIds|subTaskIds): (\[.*\]) \| (\[.*\])$/.exec(d);
  return !!m && JSON.parse(m[1]).sort().join() === JSON.parse(m[2]).sort().join();
};
if (kind === 'closed' || kind === 'days')
  for (const r of rows) {
    const real = r.same.filter((d) => !isOrder(d));
    const order = [...r.same.filter(isOrder), ...(r.listOrder ?? [])];
    const errors = r.errors.filter((e) => !/^close/.test(e));
    console.log(
      [
        r.scenario ?? `day ${r.seed}`,
        r.order ?? '',
        r.who,
        `real ${real.length}`,
        `order ${order.length}`,
        `forgotten ${r.forgotten.length}`,
        `drifted ${r.drifted.length}`,
        `own ${r.mine.own} lost ${r.mine.lost.join('; ') || '-'}`,
        `behind ${r.behind}`,
        errors.length ? `errors ${errors.join(' / ').slice(0, 200)}` : '',
        process.env.FULL
          ? JSON.stringify([real, r.forgotten.slice(0, 4), r.drifted.slice(0, 4)]).slice(
              0,
              900,
            )
          : '',
      ].join(' | '),
    );
  }
if (kind === 'mornings') {
  const by = {};
  for (const r of rows) {
    const s = (by[`${r.shape}, ${r.hasNetwork ? 'network' : 'no network'}`] ??= {
      n: 0,
      lost: 0,
      assistant: 0,
      person: 0,
      different: 0,
      heard: 0,
      what: [],
    });
    s.n++;
    s.lost += r.lost.length > 0;
    s.person += r.lost.some((l) => l.startsWith('person'));
    s.assistant += r.lost.some((l) => !l.startsWith('person'));
    s.different += r.isDifferent;
    s.heard += r.lost.length > 0 && !!r.isHeard;
    if (r.lost.length)
      s.what.push(
        `${r.helper}/${r.person}: ${r.lost.map((l) => l.split(':')[0]).join('+')}${r.isSameField ? ' (same field)' : ''}`,
      );
  }
  for (const [k, v] of Object.entries(by)) console.log(k, JSON.stringify(v));
}
