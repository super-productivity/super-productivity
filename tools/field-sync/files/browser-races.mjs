// Two devices in real browsers write at the same moment into a WebDAV folder, with today's
// file sync or with field sync. Then both sync three more times: what is missing?
//   BENCH_DIR=… node tools/field-sync/files/browser-races.mjs <out.jsonl> <today|todaySplit|field>
//     <rounds> [--late: the second upload lands a quarter of a second after the first is done]
// The first upload of the main file of each device waits for the other one, in the proxy.
import { appendFileSync } from 'node:fs';
import { Device, launch, serveApp } from '../lib/bench.mjs';

const args = process.argv.slice(2);
const [out, way, rounds] = args.filter((a) => !a.startsWith('--'));
const isLate = args.includes('--late');
const WEBDAV = process.env.WEBDAV_URL ?? 'http://localhost:2345';
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const app = await serveApp(way === 'field' ? 'field' : 'today');
const browser = await launch();
const folder = `/browser-races-${way}-${Date.now()}`;
const devices = [];
for (const name of ['A', 'B']) {
  const d = await Device.open(browser, name, { app: app.url, server: WEBDAV });
  await d.page.evaluate((o) => bench.connectFolder(o), {
    baseUrl: `${d.proxy.url}/`,
    folder,
    isSplit: way === 'todaySplit',
  });
  devices.push(d);
}
for (const d of [...devices, ...devices]) await d.sync();

const MAIN = /\/(sync-data|sync-ops|field-sync)\.json$/;
let gate;
for (const d of devices)
  await d.page.route(MAIN, async (route) => {
    if (route.request().method() !== 'PUT' || !gate || gate.passed.has(d.name))
      return route.continue();
    gate.passed.add(d.name);
    const mine = gate;
    if (mine.passed.size === 2) mine.open();
    const isSecond = mine.passed.size === 2;
    await Promise.race([mine.both, wait(1500)]);
    if (isLate && isSecond) await wait(250);
    await route.continue();
  });
const start = Date.now();
const made = [];
const row = {
  way,
  storage: WEBDAV,
  rounds: Number(rounds),
  late: isLate,
  atOnce: 0,
  missingRightAfter: 0,
  asked: 0,
};
for (let r = 1; r <= Number(rounds); r++) {
  for (const d of devices) {
    const title = `Round ${r} ${d.name}`;
    made.push(title);
    await d.page.evaluate((t) => bench.addTask(t), title);
    await d.page.evaluate(() => bench.flush());
  }
  gate = { passed: new Set() };
  gate.both = new Promise((r2) => (gate.open = r2));
  await Promise.all(devices.map((d) => d.sync()));
  if (gate.passed.size === 2) row.atOnce++;
  gate = undefined;
  // Once each: who still lacks something of this round?
  for (const d of devices) await d.sync();
  const now = await Promise.all(
    devices.map((d) => d.page.evaluate(() => bench.titles())),
  );
  if (now.some((titles) => made.slice(-2).some((t) => !titles.includes(t))))
    row.missingRightAfter++;
  for (const d of [...devices, ...devices]) await d.sync();
}
const last = await Promise.all(devices.map((d) => d.page.evaluate(() => bench.titles())));
row.missing = Object.fromEntries(
  devices.map((d, i) => [d.name, made.filter((t) => !last[i].includes(t))]),
);
row.lostEverywhere = made.filter((t) =>
  last.every((titles) => !titles.includes(t)),
).length;
const events = devices.flatMap((d) => d.events.map((e) => `${d.name} ${e}`));
row.asked = events.filter((e) => /dialog/.test(e)).length;
row.events = [...new Set(events)].slice(0, 6);
row.seconds = Math.round((Date.now() - start) / 1000);
appendFileSync(out, `${JSON.stringify(row)}\n`);
console.log(JSON.stringify(row));
process.exit(0);
