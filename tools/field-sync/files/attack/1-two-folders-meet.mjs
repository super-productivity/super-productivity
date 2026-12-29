// Two devices that each have been in use are pointed at a folder that Syncthing has not filled yet.
// One of them once imported a backup. When Syncthing connects, the newer small file wins.
import { dev, main, out, isLost } from './lib.mjs';
await main(async () => {
  const laptop = await dev('laptop', { folder: new Map() });
  const desktop = await dev('desktop', { folder: new Map() });
  laptop.add('exported from desktop');
  await laptop.app.engine.flush();
  laptop.import(laptop); // moved in with a backup, months ago
  laptop.add('laptop task');
  for (let i = 1; i <= 5; i++) desktop.add(`desktop work ${i}`);
  await desktop.sync(); // both see an empty folder, and each begins an account
  await laptop.sync();
  desktop.show(' before');
  laptop.show(' before');
  // Syncthing: the laptop's file is newer; the base files (none here) would be on both sides.
  const old = desktop.folder.get('field-sync.json');
  for (const [n, t] of laptop.folder) desktop.folder.set(n, t);
  desktop.folder.set('field-sync.sync-conflict-1.json', old);
  for (const [n, t] of desktop.folder) laptop.folder.set(n, t);
  for (let i = 0; i < 3; i++) {
    await desktop.sync();
    for (const [n, t] of desktop.folder) laptop.folder.set(n, t);
    await laptop.sync();
    for (const [n, t] of laptop.folder) desktop.folder.set(n, t);
  }
  desktop.show(' after');
  laptop.show(' after');
  const lost = [1, 2, 3, 4, 5].filter((i) =>
    isLost(`desktop work ${i}`, desktop, laptop),
  );
  out(
    `LOST ${lost.length} of 5 tasks of the desktop; it was asked ${desktop.asked} times; copies kept: ${desktop.backups.length}`,
  );
});
