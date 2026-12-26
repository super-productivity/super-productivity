import fs from 'node:fs';
import { out } from './lib.mjs';
import { replay, tree, useModule } from './replay.mjs';
// node show.mjs file [module]: lines, with "A show" to print
if (process.argv[3]) useModule(process.argv[3]);
const lines = fs.readFileSync(process.argv[2], 'utf8').split('\n');
const t = setTimeout(() => {
  out('TIME');
  process.exit(1);
}, 60000);
try {
  const r = await replay(lines, { verbose: !process.env.QUIET });
  out(
    r.found
      .slice(0, 10)
      .map((f) => '=> ' + f.slice(0, 300))
      .join('\n') || '=> same on all',
  );
  for (const n of ['A', 'B', 'C']) out(n, tree(r.dev[n]));
  if (process.env.ROWS)
    for (const [id, row] of r.dev[process.env.ROWS].rows.store.rows)
      if (/^task:/.test(id)) out(id, JSON.stringify(row));
} catch (e) {
  out(e?.stack ?? e);
}
process.exit(0);
