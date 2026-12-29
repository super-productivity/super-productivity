// The sync folder is copied to a new server. A changes its address at once, B a day later.
import { dev, main, out, isLost } from './lib.mjs';
await main(async () => {
  const oldServer = new Map();
  const a = await dev('A', { folder: oldServer });
  const b = await dev('B', { folder: oldServer, isMeaningful: false });
  a.add('common');
  await a.sync();
  await b.sync();
  await a.sync();
  const newServer = new Map(oldServer);
  a.folder = newServer;
  a.isMoved = true;
  a.isMeaningful = true;
  await a.sync();
  b.asked = 0;
  // B works on, with the old address, and syncs.
  for (let i = 1; i <= 3; i++) {
    b.add(`work of the day ${i}`);
    await b.sync();
  }
  b.edit('common', 'common, renamed');
  await b.sync();
  b.folder = newServer;
  b.isMoved = true;
  b.isMeaningful = true;
  // the old server is switched off
  for (let i = 0; i < 3; i++) {
    await b.sync();
    await a.sync();
  }
  a.show();
  b.show();
  const n = [1, 2, 3].filter((i) => isLost(`work of the day ${i}`, a, b)).length;
  out(
    `LOST ${n} of 3 tasks and the rename: ${isLost('common, renamed', a, b)}; B was asked ${b.asked} times, copies kept: ${b.backups.length}`,
  );
});
