// Prints a results file in short: node tools/referee/report.mjs <file.jsonl> [--all]
import { readJsonLines } from './lib/device.mjs';
const rows = new Map(readJsonLines(process.argv[2]).map((r) => [`${r.mark} ${r.id}`, r]));
const isAll = process.argv.includes('--all');
const marks = [...new Set([...rows.values()].map((r) => r.mark))];
for (const mark of marks) {
  const list = [...rows.values()].filter((r) => r.mark === mark);
  for (const r of list) {
    if (!r.isWrong && !isAll) continue;
    console.log(`${r.id} ${r.isWrong ? 'WRONG' : 'right'} ${r.line}`);
    if (r.error) {
      console.log(`   ${r.error}`);
      continue;
    }
    const by = {};
    for (const [device, ...x] of r.wrong) (by[JSON.stringify(x)] ??= []).push(device);
    for (const [k, v] of Object.entries(by).slice(0, 9))
      console.log(`   ${v.join('+')} ${k.slice(0, 230)}`);
    if (r.split.length)
      console.log(
        `   differ in ${r.split.length}: ${JSON.stringify(r.split[0]).slice(0, 160)}`,
      );
    for (const x of r.couldnt ?? []) console.log(`   couldn't: ${x}`);
    for (const x of r.planted ?? []) console.log(`   ${x}`);
    for (const x of (r.events ?? []).slice(0, 4)) console.log(`   event: ${x}`);
  }
  for (const kind of ['person', 'assistant']) {
    const some = list.filter((r) => r.kind === kind);
    if (some.length)
      console.log(
        `== ${mark} ${kind}: ${some.filter((r) => r.isWrong).length} of ${some.length} wrong, devices differ on ${some.filter((r) => r.split?.length).length}, crashed ${some.filter((r) => r.error).length}, hits ${some.reduce((n, r) => n + (r.hits ?? 0), 0)}`,
      );
  }
}
