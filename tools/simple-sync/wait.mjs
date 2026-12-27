// How long a sync takes and how long the screen stands still, with a lot of tasks:
//   node tools/simple-sync/wait.mjs [--engines=simple,today] [--sizes=10000/20000] [--slow=1,4]
// `own` changes were made here and `news` by another device, neither knowing of the other.
import { createAccount, Device, launch, serveApp } from '../field-sync/lib/bench.mjs';

const option = (name, fallback) =>
  (process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback).split(
    ',',
  );
const browser = await launch();
const change = (d, count, from) =>
  d.page.evaluate(
    async ([n, start]) => {
      let ids;
      bench.services
        .store()
        .subscribe((s) => (ids = s.tasks.ids))
        .unsubscribe();
      for (let i = 0; i < n; i++) {
        const id = ids[(start + i * 7) % ids.length];
        bench.services.store().dispatch(
          bench.actions.updateTask({
            task: { id, changes: i % 2 ? { title: `new ${i}` } : { notes: `n ${i}` } },
          }),
        );
        if (i % 20 === 19) await bench.flush();
      }
      await bench.flush();
    },
    [count, from],
  );

for (const engine of option('engines', 'simple,today')) {
  const app = await serveApp(engine);
  for (const size of option('sizes', '10000/20000')) {
    const [live, archived] = size.split('/').map(Number);
    const account = await createAccount(`wait-${process.pid}-${engine}-${live}`);
    const a = await Device.open(browser, 'A', { app: app.url });
    await a.page.evaluate(([l, o]) => bench.fill(l, o), [live, archived]);
    await a.connect(account);
    await a.sync();
    const b = await Device.open(browser, 'B', { app: app.url });
    await b.connect(account);
    await b.sync();
    const cdp = await a.context.newCDPSession(a.page);
    for (const slow of option('slow', '1,4').map(Number))
      for (const [own, news] of [
        [1, 0],
        [0, 1],
        [1, 1],
        [20, 100],
        [500, 100],
      ]) {
        await a.sync();
        await b.sync();
        await change(b, news, 3);
        await b.sync();
        await change(a, own, 1000);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: slow });
        const result = await a.page.evaluate(async () => {
          let last = performance.now();
          const from = last;
          const gaps = [];
          let isOver = false;
          const look = () => {
            const now = performance.now();
            gaps.push(now - last);
            last = now;
            if (!isOver) setTimeout(look);
          };
          look();
          await bench.sync('full');
          const ms = performance.now() - from;
          isOver = true;
          gaps.sort((x, y) => y - x);
          return { ms, still: gaps[0], over100: gaps.filter((g) => g > 100).length };
        });
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
        const round = Object.fromEntries(
          Object.entries(result).map(([k, v]) => [k, Math.round(v)]),
        );
        console.log(
          JSON.stringify({ engine, live, archived, slow, own, news, ...round }),
        );
      }
    await a.close();
    await b.close();
  }
}
await browser.close();
process.exit(0);
