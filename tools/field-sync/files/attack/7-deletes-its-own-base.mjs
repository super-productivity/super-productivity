// The engine deletes the base that is in use. A wrote base X. B wrote Y, which reached A late (or was
// unreadable once), so A writes all it has again: that is X, letter by letter, and X is on the list
// of old bases. After seven days it is deleted, and nobody who knows it looks again.
import { dev, main, out, bulk, count, headOf, baseName, err, later } from './lib.mjs';
await main(async () => {
  const fa = new Map();
  const fb = new Map();
  const copy = (x, y, not) => {
    for (const n of [...y.keys()]) if (!x.has(n)) y.delete(n);
    for (const [n, t] of x) if (n !== not) y.set(n, t);
  };
  const a = await dev('A', { folder: fa });
  const b = await dev('B', { folder: fb, isMeaningful: false });
  bulk(a, 'work');
  await a.sync();
  const X = headOf(fa).base;
  copy(fa, fb);
  await b.sync();
  later(6 * 86_400_000);
  bulk(b, 'more');
  await b.sync();
  const Y = headOf(fb).base;
  copy(fb, fa, baseName(Y)); // the large file is still on its way
  out(`  X=${X.slice(0, 6)} Y=${Y.slice(0, 6)}; A: ${await err(a.sync())}`);
  later(11 * 60_000);
  out(`  A, 11 minutes later: ${await err(a.sync())}`);
  const h = headOf(fa);
  out(
    `  in use: ${h.base.slice(0, 6)}, old: ${Object.keys(h.old).map((n) => n.slice(0, 6))}`,
  );
  fa.set(baseName(Y), fb.get(baseName(Y))); // now it is there
  for (let i = 0; i < 3; i++) {
    copy(fa, fb);
    await b.sync();
    copy(fb, fa);
    await a.sync();
  }
  for (let d = 0; d < 9; d++) {
    later(86_400_000);
    a.add(`day ${d}`);
    await a.sync();
    copy(fa, fb);
    await b.sync();
    copy(fb, fa);
  }
  const now = headOf(fa);
  out(
    `  9 days later, in use: ${now.base.slice(0, 6)}, is it there: ${fa.has(baseName(now.base))}`,
  );
  const c = await dev('C', { folder: fa, isMeaningful: false });
  out(`  a new device: ${await err(c.sync())}`);
  later(3600_000);
  out(`  an hour later: ${await err(c.sync())}; it has ${count(c, 'work')} of 90 tasks`);
});
