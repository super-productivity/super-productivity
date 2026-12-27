// Turns played days into one line per day: what the server would see, and which versions got the day wrong.
// usage: node clash-csv.mjs verdicts.jsonl released.jsonl > clash-days.csv
//        node clash-csv.mjs verdicts.jsonl released.jsonl wrong > clash-wrong.csv
// verdicts: clash-play.ts on this branch with archive-fix-12944.patch, all three engines.
// released: clash-play.ts with "today server" on app code without the habit and the archive fix.
import { readFileSync } from 'node:fs';

const HOUSE = ['TASK_REPEAT_CFG', 'TIME_TRACKING', 'SIMPLE_COUNTER', 'NOTE'];

/** The same signs as clashes.sql, for one played day: [tasks, repeats, missing]. */
export const signsOf = (day) => {
  const known = {};
  for (const [dev, clock] of day.base) known[dev] = Math.max(known[dev] ?? 0, clock[dev]);
  const numbers = {};
  for (const r of day.rows) (numbers[r[0]] ??= [known[r[0]] ?? 0]).push(r[7][r[0]]);
  let missing = 0;
  for (const ns of Object.values(numbers)) {
    ns.sort((a, b) => a - b);
    ns.forEach((n, i) => (missing += i ? Math.max(0, n - ns[i - 1] - 1) : 0));
  }
  const last = {};
  const batch = {};
  const seen = new Set();
  let tasks = 0;
  let repeats = 0;
  for (const [dev, action, , type, ids, , arrived] of day.rows) {
    if (last[dev] === undefined || arrived - last[dev] > 10)
      batch[dev] = (batch[dev] ?? 0) + 1;
    last[dev] = arrived;
    if (!action.endsWith('] LWW Update') || HOUSE.includes(type) || type === 'TAG')
      continue;
    const key = `${dev} ${batch[dev]} ${ids[0]}`;
    if (type !== 'TASK' || seen.has(key)) continue;
    seen.add(key);
    if (ids[0].startsWith('rpt_')) repeats++;
    else tasks++;
  }
  return [tasks, repeats, missing];
};

const read = (file) => {
  const all = {};
  for (const line of readFileSync(file, 'utf8').trim().split('\n')) {
    const d = JSON.parse(line);
    if (!d.error) (all[`${d.p},${d.seed}`] ??= {})[d.e] = d;
  }
  return all;
};
if (process.argv[1]?.endsWith('clash-csv.mjs')) {
  const [verdicts, released] = process.argv.slice(2, 4).map(read);
  const isWrong = process.argv[4] === 'wrong';
  console.log(
    isWrong
      ? 'kind,seed,version,what was wrong: got | should be (or another device)'
      : 'kind,seed,tasks settled,repeating settled,missing,released wrong,both fixes wrong,simpler wrong,new wrong',
  );
  for (const key of Object.keys(verdicts).sort()) {
    const v = verdicts[key];
    const r = released[key]?.['today server'];
    const list = [r, v['today server'], v['simple server'], v['new server+rules']];
    if (!list.every(Boolean)) continue;
    if (!isWrong)
      console.log(
        [key, ...signsOf(r), ...list.map((d) => Number(d.wrong.length > 0))].join(','),
      );
    else
      ['released', 'both fixes'].forEach((version, i) => {
        // At most 12 differences a day, each cut after 90 characters (clash-days.benchmark.ts).
        if (list[i].wrong.length)
          console.log(
            `${key},${version},"${list[i].wrong.join('; ').replaceAll('"', '""')}"`,
          );
      });
  }
}
