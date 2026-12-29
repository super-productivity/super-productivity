// How long the first start takes after an update that knows more fields: then the state is
// worked out anew, and every archived task is written again once.
//   node tools/field-sync/two-versions/first-start.mjs [open=10000] [archived=50000]
//     --builds=<prefix>, as for play.mjs
import http from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { createAccount, Device, launch, ROOT } from '../lib/bench.mjs';

const args = process.argv.slice(2);
const builds = args.find((a) => a.startsWith('--builds='))?.slice(9) ?? '.tmp/v';
const [open = 10_000, archived = 50_000] = args
  .filter((a) => !a.startsWith('--'))
  .map(Number);
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
let version = 'older';
const server = http.createServer((req, res) => {
  const dir = join(ROOT, `${builds}${version}`, 'fieldSyncBench/browser');
  const path = join(dir, new URL(req.url, 'http://x').pathname);
  const isFile = existsSync(path) && statSync(path).isFile();
  if (!isFile && extname(path)) return void res.writeHead(404).end();
  const file = isFile ? path : join(dir, 'index.html');
  res.writeHead(200, {
    'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
  });
  createReadStream(file).pipe(res);
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const app = `http://localhost:${server.address().port}`;
const browser = await launch();
const d = await Device.open(browser, 'A', { app });
d.page.setDefaultTimeout(600_000);
await d.context.addInitScript(() => {
  globalThis.__long = [];
  new PerformanceObserver((list) => {
    for (const e of list.getEntries())
      __long.push([Math.round(e.startTime), Math.round(e.duration)]);
  }).observe({ type: 'longtask', buffered: true });
});
await d.page.evaluate(([a, b]) => bench.fill(a, b), [open, archived]);
await d.connect(await createAccount(`first-start-${Date.now()}`));
for (let i = 0; i < 10; i++) {
  await d.sync();
  if (!(await d.page.evaluate(() => fieldSync.unsentCount))) break;
}
console.log(
  'filled and sent, left to send:',
  await d.page.evaluate(() => fieldSync.unsentCount),
);
const start = async (title) => {
  await new Promise((r) => setTimeout(r, 12_000));
  await d.restart();
  const row = await d.page.evaluate(async () => {
    const shown = bench.loadedAt;
    // Until everything that the start set off is done.
    while (fieldSync._rows.toArchive.size || !fieldSync._isReady)
      await new Promise((r) => setTimeout(r, 50));
    await bench.flush();
    const done = performance.now();
    await new Promise((r) => setTimeout(r, 3000));
    const busy = __long.filter(([at]) => at + 1 > shown);
    return {
      shownMs: Math.round(shown),
      allDoneMs: Math.round(done),
      longestPauseMs: Math.max(0, ...busy.map(([, ms]) => ms)),
      pausesAfterShownMs: busy.reduce((sum, [, ms]) => sum + ms, 0),
      counts: await bench.counts(),
    };
  });
  console.log(title.padEnd(34), JSON.stringify(row));
};
await start('same version');
await start('same version');
version = 'newer';
await start('first start after the update');
await start('second start after the update');
version = 'older';
await start('back to the older version');
await d.close();
await browser.close();
server.close();
process.exit(0);
