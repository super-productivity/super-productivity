// How long the app takes to start, beside today's: the same account, started in turns, so that
// a slow moment of the computer hits all of them.
//   node tools/field-sync/bench-start.mjs <out.jsonl> 1000 [--rounds=12]
import { appendFileSync } from 'node:fs';
import { createAccount, Device, launch, percentile, serveApp } from './lib/bench.mjs';

const args = process.argv.slice(2);
const [out, size] = args.filter((a) => !a.startsWith('--'));
const n = Number(size);
const rounds = Number(args.find((a) => a.startsWith('--rounds='))?.slice(9) ?? 12);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await launch();
const kinds = [
  ['today', 'today'],
  ['field sync', 'field'],
  ['field sync and diary', 'field', true],
];
const apps = [];
for (const [name, engine, keepsNotebook] of kinds) {
  const app = await serveApp(engine);
  const device = await Device.open(browser, 'A', { app: app.url, keepsNotebook });
  await device.page.evaluate(([l, o]) => bench.fill(l, o), [n, 2 * n]);
  await device.connect(await createAccount(`start-${engine}-${n}-${Date.now()}`));
  await device.sync();
  apps.push({ name, device });
}
// Until the data is there, and until the first task can be seen.
const start = async ({ page, ...device }, isAfterChange, i) => {
  if (isAfterChange) {
    await page.evaluate(
      ([id, t]) => bench.rename(id, t),
      [`filled-${20 + i}`.padEnd(21, 'x'), `start ${i}`],
    );
    await wait(300);
  }
  await page.reload();
  await page.waitForFunction(() => !!globalThis.bench?.loadedAt, undefined, {
    polling: 20,
  });
  const loaded = await page.evaluate(() => bench.loadedAt);
  await page.locator('magic-side-nav').first().waitFor();
  const shown = await page.evaluate(() => performance.now());
  await page.evaluate((o) => bench.init(o), { name: 'A', isIdeal: false, dayStart: 0 });
  return { loaded, shown, device };
};
for (const [what, isAfterChange] of [
  ['start', false],
  ['start right after a change', true],
]) {
  const times = Object.fromEntries(apps.map(({ name }) => [name, []]));
  for (let i = 0; i < rounds + 1; i++) {
    // Each one is first as often as the others.
    for (let k = 0; k < apps.length; k++) {
      const { name, device } = apps[(i + k) % apps.length];
      await wait(isAfterChange ? 5000 : 1500);
      const { loaded } = await start(device, isAfterChange, i);
      // The first round warms up.
      if (i) times[name].push(loaded);
    }
  }
  for (const [name, list] of Object.entries(times)) {
    const row = {
      n,
      archived: 2 * n,
      what,
      name,
      median: Math.round(percentile(list, 50)),
      lowest: Math.round(Math.min(...list)),
      highest: Math.round(Math.max(...list)),
      all: list.map(Math.round),
    };
    appendFileSync(out, `${JSON.stringify(row)}\n`);
    console.log(
      `${n} tasks, ${what}, ${name}: ${row.median} ms (${row.lowest} to ${row.highest})`,
    );
  }
}
process.exit(0);
