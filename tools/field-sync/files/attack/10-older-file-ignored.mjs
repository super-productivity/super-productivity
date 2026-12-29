// One shared folder. A once chose "use this device's data". The server is restored from a copy made
// before that. B, which has not synced since then, works for a week and syncs. Then A syncs.
import { dev, main, out, isLost } from './lib.mjs';
await main(async () => {
  const folder = new Map();
  const a = await dev('A', { folder });
  const b = await dev('B', { folder, isMeaningful: false });
  a.add('common');
  await a.sync();
  await b.sync();
  await a.sync();
  const copy = new Map(folder);
  await a.useThisDevice();
  folder.clear();
  for (const [n, t] of copy) folder.set(n, t);
  b.asked = 0;
  for (let i = 1; i <= 5; i++) {
    b.add(`day ${i}`);
    await b.sync();
  }
  out(`  B has sent everything: ${b.app.engine.unsentCount === 0}`);
  for (let i = 0; i < 3; i++) {
    await a.sync();
    await b.sync();
  }
  a.show();
  b.show();
  out(
    `LOST ${[1, 2, 3, 4, 5].filter((i) => isLost(`day ${i}`, a, b)).length} of 5 days of B, which was asked ${b.asked} times`,
  );
});
