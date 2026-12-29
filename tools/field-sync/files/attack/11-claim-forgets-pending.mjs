// "Use this device's data" while a change is not in the rows yet: `claimAll` takes the state before it.
import { dev, main, out, titles, wait } from './lib.mjs';
await main(async () => {
  const folder = new Map();
  const a = await dev('A', { folder });
  a.add('common');
  await a.sync();
  a.add('just typed');
  if (process.argv[2] === 'control') await wait(5);
  await a.useThisDevice();
  await a.sync();
  a.show(' on the screen');
  const b = await dev('B', { folder, isMeaningful: false });
  await b.sync();
  b.show();
  await a.restart();
  await a.app.engine.flush();
  await b.sync();
  a.show(' after a new start');
  out(`LOST: ${!titles(b.app).includes('just typed')}`);
});
