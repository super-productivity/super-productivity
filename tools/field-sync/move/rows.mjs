// Do the rows say what a backup says? Without a browser, in a second:
//   node tools/field-sync/move/rows.mjs [backup.json …]     (none: the invented account)
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const { buildSync } = createRequire(join(ROOT, 'package.json'))('esbuild');
const load = (entry, name) => {
  const outfile = join(ROOT, `.tmp/move-tools/${name}.cjs`);
  buildSync({
    entryPoints: [join(ROOT, entry)],
    outfile,
    bundle: true,
    platform: 'node',
    format: 'cjs',
    logLevel: 'error',
    tsconfig: join(ROOT, 'tsconfig.base.json'),
    define: { __dirname: JSON.stringify(join(ROOT, 'e2e/field-sync/move')) },
  });
  return createRequire(import.meta.url)(outfile);
};
const { rowsOfState, lostInRows } = load(
  'src/app/field-sync/move/rows-of-state.ts',
  'rows',
);
const { Clock } = load('src/app/field-sync/core/kernel.ts', 'kernel');
const { makeAccount } = load('e2e/field-sync/move/account.ts', 'account');

const files = process.argv.slice(2);
const states = files.length
  ? files.map((f) => {
      const x = JSON.parse(readFileSync(f, 'utf8'));
      return [f, x.data ?? x];
    })
  : [
      ['small', makeAccount()],
      ['large', makeAccount(1000, 5000)],
      ['very large', makeAccount(10000, 20000)],
    ];
const day = new Date().toISOString().slice(0, 10);
for (const [name, state] of states) {
  const t = performance.now();
  const store = rowsOfState(state, new Clock('test', () => Date.now()));
  const made = performance.now();
  const lost = lostInRows(state, store, [day, 0]);
  console.log(
    `${name}: ${store.rows.size} rows in ${Math.round(made - t)} ms, checked in ` +
      `${Math.round(performance.now() - made)} ms, different: ${lost.length}`,
  );
  for (const line of lost.slice(0, 20)) console.log(`  ${line}`);
}
