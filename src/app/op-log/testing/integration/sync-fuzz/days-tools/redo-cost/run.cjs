// From the repository root: node src/app/op-log/testing/integration/sync-fuzz/days-tools/redo-cost/run.cjs
const http = require('http');
const path = require('path');
const esbuild = require('esbuild');
const { chromium } = require('playwright');
const med = (xs) => xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
(async () => {
  const built = await esbuild.build({
    entryPoints: [path.join(__dirname, 'page.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    logLevel: 'error',
    mainFields: ['es2020', 'browser', 'module', 'main'],
    tsconfig: 'tsconfig.base.json',
    define: { ngDevMode: 'false' },
    loader: { '.html': 'text', '.scss': 'empty', '.css': 'empty', '.svg': 'text' },
  });
  const server = http
    .createServer((q, s) => {
      const isJs = q.url === '/page.js';
      s.setHeader('content-type', isJs ? 'text/javascript' : 'text/html');
      s.end(isJs ? built.outputFiles[0].contents : '<script src="/page.js"></script>');
    })
    .listen(0);
  const browser = await chromium.launch({ executablePath: process.env.BROWSER_BIN });
  for (const [live, old, mine, news] of [
    [1000, 5000, 1, 1],
    [1000, 5000, 20, 100],
    [10000, 20000, 1, 1],
    [10000, 20000, 20, 100],
    [10000, 20000, 500, 100],
    [10000, 20000, 500, 500],
  ])
    for (const slow of [1, 4]) {
      const runs = [];
      for (let i = 0; i < 3; i++) {
        const context = await browser.newContext();
        const page = await context.newPage();
        await page.goto(`http://localhost:${server.address().port}/`);
        const cdp = await context.newCDPSession(page);
        await cdp.send('Emulation.setCPUThrottlingRate', { rate: slow });
        runs.push(await page.evaluate((a) => window.cost(...a), [live, old, mine, news]));
        await context.close();
      }
      const r = Object.fromEntries(
        Object.keys(runs[0]).map((k) => [k, med(runs.map((x) => x[k]))]),
      );
      console.log(JSON.stringify({ size: [live, old, mine, news], slow, ...r }));
    }
  await browser.close();
  server.close();
})();
