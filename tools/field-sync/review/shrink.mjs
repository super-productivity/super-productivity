import fs from 'node:fs';
import { out, run } from './lib.mjs';
import { replay } from './replay.mjs';
// node shrink.mjs <file with the log> <pattern that has to be in what differs>
const [, , file, pattern = '.', limit = '100'] = process.argv;
const re = new RegExp(pattern);
let lines = fs
  .readFileSync(file, 'utf8')
  .split('\n')
  .filter((l) => /^\s*[ABC] /.test(l) && !/\|/.test(l));
const t0 = Date.now();
let runs = 0;
const isBad = async (ls) => {
  runs++;
  try {
    const { found } = await replay(ls);
    return found.some((f) => re.test(f));
  } catch (e) {
    return false;
  }
};
const main = async () => {
  if (!(await isBad(lines))) {
    out('not reproduced', lines.length);
    const { found } = await replay(lines);
    out(found.slice(0, 10).join('\n'));
    return;
  }
  out('reproduced with', lines.length, 'lines');
  let size = Math.ceil(lines.length / 2);
  while (size >= 1 && Date.now() - t0 < Number(limit) * 1000) {
    let changed = false;
    for (let i = 0; i < lines.length && Date.now() - t0 < Number(limit) * 1000; ) {
      const less = [...lines.slice(0, i), ...lines.slice(i + size)];
      if (less.length < lines.length && (await isBad(less))) {
        lines = less;
        changed = true;
      } else i += size;
    }
    if (size === 1 && !changed) break;
    size = size === 1 ? 1 : Math.ceil(size / 2);
  }
  out(`${lines.length} lines after ${runs} runs:`);
  out(lines.map((l) => l.trim()).join('\n'));
  const { found } = await replay(lines);
  out(found.slice(0, 8).join('\n'));
};
const timer = setTimeout(
  () => {
    out('time is up', lines.map((l) => l.trim()).join('\n'));
    process.exit(3);
  },
  (Number(limit) + 40) * 1000,
);
try {
  await main();
} catch (e) {
  out(e?.stack ?? e);
}
clearTimeout(timer);
process.exit(0);
