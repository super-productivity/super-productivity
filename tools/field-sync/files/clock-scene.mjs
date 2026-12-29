// One device's clock is ahead. It renames a task; the other one, which has not seen that yet,
// renames it a moment later. The later name has to stay.
//   BENCH_DIR=… node tools/field-sync/files/clock-scene.mjs <today|field> <minutes ahead> [<times>]
import { launch, serveApp } from '../lib/bench.mjs';
const [way, minutes, times = '5'] = process.argv.slice(2);
const WEBDAV = process.env.WEBDAV_URL ?? 'http://localhost:2345';
const app = await serveApp(way);
const browser = await launch();
let right = 0;
const seen = [];
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const open = async (offset, folder) => {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const page = await context.newPage();
  await page.addInitScript((off) => {
    const Real = Date;
    globalThis.Date = class extends Real {
      constructor(...a) {
        if (a.length) super(...a);
        else super(Real.now() + off);
      }
      static now() {
        return Real.now() + off;
      }
    };
    globalThis.__SP_E2E_BLOCK_AUTO_SYNC = true;
    for (const k of [
      'SUP_ONBOARDING_PRESET_DONE',
      'SUP_ONBOARDING_HINTS_DONE',
      'SUP_IS_SHOW_TOUR',
      'SUP_EXAMPLE_TASKS_CREATED',
    ])
      localStorage.setItem(k, 'true');
  }, offset);
  page.on('dialog', (d) => d.accept().catch(() => undefined));
  await page.goto(app.url);
  await page.waitForFunction(() => !!globalThis.bench);
  await wait(1500);
  await page.evaluate(
    ([baseUrl, f]) => bench.connectFolder({ baseUrl, folder: f }),
    [`${WEBDAV}/`, folder],
  );
  const sync = async () => {
    for (let i = 0; i < 8; i++) {
      if ((await page.evaluate(() => bench.sync('full'))) !== 'HANDLED_ERROR') return;
      await wait(400);
    }
  };
  const act = (fn, arg) =>
    page.evaluate(fn, arg).then(() => page.evaluate(() => bench.flush()));
  return { page, sync, act, close: () => context.close() };
};
for (let n = 0; n < Number(times); n++) {
  const folder = `/clock-${way}-${minutes}-${Date.now()}`;
  const a = await open(0, folder);
  const b = await open(Number(minutes) * 60_000, folder);
  await a.act(() => bench.addTask('start'));
  await a.sync();
  await b.sync();
  // Something is sent from the wrong clock first, as on any day.
  await b.act(() => bench.addTask('of B'));
  await b.sync();
  await a.sync();
  await b.act(() => bench.change('start', { title: 'earlier, by the wrong clock' }));
  await wait(1200);
  await a.act(() => bench.change('start', { title: 'later, by the right clock' }));
  for (const d of [b, a, b, a]) await d.sync();
  const names = await Promise.all(
    [a, b].map((d) =>
      d.page.evaluate(() =>
        bench
          .titles()
          .filter((t) => / clock$/.test(t))
          .join(),
      ),
    ),
  );
  seen.push(names.join(' / '));
  if (names.every((x) => /^later/.test(x))) right++;
  await a.close();
  await b.close();
}
console.log(
  `${process.env.BENCH_DIR} ${way}, ${minutes} minutes ahead: the later name stayed ${right} of ${times} times. ${[...new Set(seen)].join('; ')}`,
);
process.exit(0);
