// The large file is damaged or deleted (a clean-up, a disk). The only device that is left knows it
// already and never looks again. It says for weeks that all is well; then it is replaced.
import { dev, main, out, bulk, count, headOf, baseName, err, later } from './lib.mjs';
await main(async () => {
  const folder = new Map();
  const a = await dev('A', { folder });
  bulk(a, 'work');
  await a.sync();
  folder.delete(baseName(headOf(folder).base));
  let ok = 0;
  for (let day = 0; day < 30; day++) {
    later(86_400_000);
    a.add(`day ${day}`);
    if ((await err(a.sync())) === 'ok') ok++;
    if (day % 10 === 9) await a.restart();
  }
  out(
    `  ${ok} of 30 daily syncs of A say that all went well; base there: ${folder.has(baseName(headOf(folder).base))}`,
  );
  // A is replaced by a new computer.
  const b = await dev('B', { folder, isMeaningful: false });
  const r1 = await err(b.sync());
  later(20 * 60_000);
  const r2 = await err(b.sync());
  out(`  B: ${r1} | 20 minutes later: ${r2}`);
  out(
    `LOST on the new device: ${90 - count(b, 'work')} of 90 tasks, ${30 - count(b, 'day')} of 30 days of changes`,
  );
});
