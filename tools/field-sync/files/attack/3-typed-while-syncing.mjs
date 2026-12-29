// B syncs after A replaced everything. B has one unsent change, so there is a second question,
// and what is typed while that one is on its way is dropped.
import { dev, main, out, isLost, wait } from './lib.mjs';
await main(async () => {
  const folder = new Map();
  const a = await dev('A', { folder });
  const b = await dev('B', { folder, isMeaningful: false });
  a.add('common');
  await a.sync();
  await b.sync();
  await a.sync();
  b.add('unsent');
  await a.useThisDevice();
  let n = 0;
  b.onAsk = async () => {
    if (++n !== 2) return;
    b.add('typed while uploading');
    b.edit('common', 'renamed while uploading');
    await wait(20);
  };
  await b.sync();
  b.onAsk = undefined;
  out(`  questions: ${n}`);
  for (let i = 0; i < 3; i++) {
    await a.sync();
    await b.sync();
  }
  a.show();
  b.show();
  out(
    `LOST task: ${isLost('typed while uploading', a, b)}, rename: ${isLost('renamed while uploading', a, b)}`,
  );
});
