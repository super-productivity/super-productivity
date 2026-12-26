// Bundle page.ts first: npx esbuild page.ts --bundle --outfile=page.js, then: node run.cjs
const http = require('http');
const fs = require('fs');
const { chromium } = require('playwright');
const med = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
(async () => {
  const js = fs.readFileSync(__dirname + '/page.js');
  const server = http
    .createServer((q, s) => {
      if (q.url === '/page.js') {
        s.setHeader('content-type', 'text/javascript');
        s.end(js);
      } else {
        s.setHeader('content-type', 'text/html');
        s.end('<script src="/page.js"></script>');
      }
    })
    .listen(0);
  const url = `http://localhost:${server.address().port}/`;
  const browser = await chromium.launch({
    // Set BROWSER_BIN to use an installed Chromium instead of Playwright's own.
    executablePath: process.env.BROWSER_BIN,
    args: ['--enable-precise-memory-info', '--js-flags=--expose-gc'],
  });
  for (const [live, old] of [
    [300, 1000],
    [1000, 5000],
    [10000, 20000],
  ]) {
    const context = await browser.newContext();
    let page = await context.newPage();
    await page.goto(url);
    await page.evaluate(([a, b]) => window.fill(a, b), [live, old]);
    for (const slow of [1, 4])
      for (const kind of ['today', 'rows', 'both']) {
        const runs = [];
        for (let i = 0; i < 7; i++) {
          await page.close();
          page = await context.newPage();
          await page.goto(url);
          const cdp = await context.newCDPSession(page);
          await cdp.send('Emulation.setCPUThrottlingRate', { rate: slow });
          runs.push(await page.evaluate((k) => window.start(k), kind));
        }
        console.log(
          JSON.stringify({
            live,
            old,
            slow,
            kind,
            tasks: runs[0].tasks,
            readyMs: +med(runs.map((r) => r.ready)).toFixed(1),
            // Of that, only for reading and parsing the rows:
            readMs: +med(runs.map((r) => r.read)).toFixed(1),
            editMs: +med(runs.map((r) => r.edit)).toFixed(2),
            heapMB: +med(runs.map((r) => r.heap)).toFixed(1),
          }),
        );
      }
    await context.close();
  }
  await browser.close();
  server.close();
})();
