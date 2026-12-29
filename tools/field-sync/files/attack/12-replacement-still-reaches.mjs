// The other direction: what the replacing device has seen and left out has to go everywhere.
import { bulk, dev, main, out, titles } from './lib.mjs';
await main(async () => {
  const folder = new Map();
  const a = await dev('A', { folder });
  const b = await dev('B', { folder, isMeaningful: false });
  bulk(a, 'old', 90); // big enough for a base
  await a.sync();
  await b.sync();
  b.add('sent by B');
  await b.sync();
  // A device with other data takes the account over.
  const c = await dev('C', { folder });
  c.add('of C');
  await c.useThisDevice();
  b.add('unsent by B');
  for (let i = 0; i < 3; i++) for (const d of [b, c, a]) await d.sync();
  for (const d of [a, b, c])
    out(`  ${d.name ?? '?'}: ${titles(d.app).join(', ').slice(0, 120)}`);
  const left = [a, b, c].flatMap((d) =>
    titles(d.app).filter((t) => /^old|^sent by B/.test(t)),
  );
  const kept = [a, b, c].every(
    (d) => titles(d.app).includes('unsent by B') && titles(d.app).includes('of C'),
  );
  out(`CAME BACK: ${left.length}; what nobody had seen is everywhere: ${kept}`);
});
