// A line per day, right or wrong for each way: node tools/referee/day-table.mjs <A.jsonl,A2.jsonl> <B…> <C…>
// The days that are kept back only have their number.
import { readJsonLines } from './lib/device.mjs';
const ways = process.argv.slice(2).map((files) => {
  const rows = new Map();
  for (const f of files.split(',')) for (const r of readJsonLines(f)) rows.set(r.id, r);
  return rows;
});
const say = (r) =>
  !r
    ? '–'
    : r.error
      ? 'crashed'
      : r.isWrong
        ? r.split.length
          ? '**wrong**, differ'
          : '**wrong**'
        : 'right';
const rank = (id) => 'pahn'.indexOf(id[0]) * 100 + Number(id.slice(1));
console.log('| Day | A | B | C |\n| --- | --- | --- | --- |');
for (const id of [...ways[0].keys()].sort((x, y) => rank(x) - rank(y))) {
  const { line } = ways[0].get(id);
  console.log(
    `| ${id}${/^[hn]/.test(id) ? ', kept back' : ` ${line}`} | ${ways.map((w) => say(w.get(id))).join(' | ')} |`,
  );
}
