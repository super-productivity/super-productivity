// Compares the diaries of all devices and says in plain words whether everything is there.
//   node tools/field-sync/own-test/compare.mjs <folder or files> [--no-titles]
// It reads only these files, writes nothing and sends nothing. --no-titles leaves out what
// your tasks are called, so that the result can be shown to somebody.
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { judge } from './judge.mjs';

const args = process.argv.slice(2);
const isNameless = args.includes('--no-titles');
const files = args
  .filter((a) => !a.startsWith('--') && existsSync(a))
  .flatMap((path) =>
    statSync(path).isDirectory()
      ? readdirSync(path)
          .filter((name) => /^diary.*\.json$/.test(name))
          .map((name) => join(path, name))
      : [path],
  );
if (!files.length) {
  console.error('There is no diary. Name the folder with the diary-….json files.');
  process.exit(2);
}
const result = judge(files.map((file) => JSON.parse(readFileSync(file, 'utf8'))));
const { devices, problems, hints } = result;
const day = (at) => (at ? new Date(at).toLocaleString() : 'never');
const plural = (n, one) =>
  `${n} ${n === 1 ? one : one.replace(/y$/, 'ie')}${n === 1 ? '' : 's'}`;
const nameOf = (p) =>
  isNameless ? p.entry.replace(/"[^]*"$/, `(${p.key.slice(-6)})`) : p.entry;

const newest = Math.max(...devices.map((d) => d.savedAt));
const DAY = 86_400_000;
console.log(`${plural(devices.length, 'device')}:`);
for (const d of devices) {
  console.log(
    `  ${d.name} (${d.system}, ${d.version}): diary since ${day(d.since)}, last sync ${day(d.receivedUpTo)}`,
  );
  if (newest - d.receivedUpTo > DAY)
    console.log(
      `    It has not synced for more than a day before the newest diary. What is newer than that is not compared on it.`,
    );
}
if (devices.length < 2)
  console.log(
    '\nOnly one device: this says nothing about sync. Save the diary on the others, too.',
  );

if (!problems.length) {
  console.log(
    `\nEverything is there. ${plural(result.compared, 'changed entry')} and ${plural(result.untouched, 'untouched entry')} were compared, over all devices.`,
  );
} else {
  const groups = new Map();
  for (const p of problems) {
    const id = `${p.key} ${p.text}`;
    const group = groups.get(id) ?? { ...p, devices: [] };
    group.devices.push(p.device);
    groups.set(id, group);
  }
  const list = [...groups.values()].sort((a, b) => a.at - b.at);
  const first = list.find((p) => p.at)?.at;
  console.log(
    `\nSomething is wrong with ${plural(new Set(problems.map((p) => p.key)).size, 'entry')}${first ? `, since ${day(first)}` : ''}:`,
  );
  for (const p of list.slice(0, 40))
    console.log(
      `  ${p.at ? day(p.at) : 'at some time'}  ${nameOf(p)}: ${p.text}. Seen on: ${p.devices.join(', ')}`,
    );
  if (list.length > 40) console.log(`  … and ${list.length - 40} more`);
  const early = devices.filter((d) =>
    devices.some((other) => other.receivedUpTo > d.savedAt + 60_000),
  );
  if (early.length)
    console.log(
      `\nThe diary of ${early.map((d) => d.name).join(' and ')} is older than the last sync of another device, so changes can be missing in it. First sync all devices, save the diary on all of them again, and compare once more.`,
    );
  console.log(
    '\nKeep these files. The normal app still has your data. See "Something looks wrong" in tools/field-sync/OWN-TEST.md.',
  );
}
if (hints.length) {
  console.log('\nGood to know:');
  for (const h of hints.slice(0, 15))
    console.log(`  ${day(h.at)}  ${h.device}${h.key ? `, ${nameOf(h)}` : ''}: ${h.text}`);
  if (hints.length > 15) console.log(`  … and ${hints.length - 15} more`);
}
process.exit(problems.length ? 1 : 0);
