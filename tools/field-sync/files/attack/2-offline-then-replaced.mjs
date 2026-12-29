// B is offline and "syncs" into its own Syncthing folder. A meanwhile chooses "use this device's data".
import { dev, main, out, isLost } from './lib.mjs';
const copy = (a, b) => {
  for (const [n, t] of a.folder) b.folder.set(n, t);
};
await main(async () => {
  const a = await dev('A', { folder: new Map() });
  const b = await dev('B', { folder: new Map(), isMeaningful: false });
  a.add('common');
  await a.sync();
  copy(a, b);
  await b.sync();
  copy(b, a);
  await a.sync();
  b.asked = 0;
  // B in the train for a week.
  for (let i = 1; i <= 3; i++) {
    b.add(`written offline ${i}`);
    await b.sync();
  }
  out(`  B thinks that ${b.app.engine.unsentCount} changes are unsent`);
  await a.useThisDevice(); // newer, so it wins
  copy(a, b); // B is online again
  for (let i = 0; i < 3; i++) {
    await b.sync();
    copy(b, a);
    await a.sync();
    copy(a, b);
  }
  a.show();
  b.show();
  const n = [1, 2, 3].filter((i) => isLost(`written offline ${i}`, a, b)).length;
  out(`LOST ${n} of 3 tasks written offline; B was asked ${b.asked} times`);
});
