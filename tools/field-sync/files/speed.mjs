// How fast and how small field sync is over a WebDAV folder, beside today's file sync.
//   BENCH_DIR=… node tools/field-sync/files/speed.mjs <out.jsonl> <open tasks> <archived tasks>
//     [--ways=today,todaySplit,field] [--changes=20] [--encrypt]
// Two devices in real browsers on a connection of 20 Mbit/s down, 5 up and 40 ms. A change is
// made on one, it syncs, the other one syncs: as with the app's own timer, only without the
// waiting, which is the same for all.
import { appendFileSync } from 'node:fs';
import { Device, launch, percentile, serveApp } from '../lib/bench.mjs';

const args = process.argv.slice(2);
const [out, live, archived] = args.filter((a) => !a.startsWith('--'));
const option = (name, fallback) =>
  args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const WEBDAV = process.env.WEBDAV_URL ?? 'http://localhost:2345';
const CHANGES = Number(option('changes', '20'));
const browser = await launch();
const idOf = (i) => `filled-${i + 20}`.padEnd(21, 'x');
const both = (v) => [percentile(v, 50), percentile(v, 95)].map(Math.round);

const measure = async (way) => {
  const app = await serveApp(way === 'field' ? 'field' : 'today');
  const row = {
    way,
    live: Number(live),
    archived: Number(archived),
    encrypted: args.includes('--encrypt'),
  };
  const devices = [];
  const open = async (name) => {
    const device = await Device.open(browser, name, { app: app.url, server: WEBDAV });
    devices.push(device);
    device.page.setDefaultTimeout(300_000);
    const session = await device.context.newCDPSession(device.page);
    await session.send('Network.enable');
    device.slow = () =>
      session.send('Network.emulateNetworkConditions', {
        offline: false,
        latency: 40,
        downloadThroughput: 20e6 / 8,
        uploadThroughput: 5e6 / 8,
      });
    return device;
  };
  const connect = (d, folder) =>
    d.page.evaluate((o) => bench.connectFolder(o), {
      baseUrl: `${d.proxy.url}/`,
      folder,
      isSplit: way === 'todaySplit',
      ...(row.encrypted ? { encryptKey: 'bench-password' } : {}),
    });
  const timed = async (fn) => {
    const from = performance.now();
    const said = await fn();
    if (said === 'HANDLED_ERROR' || said === 'TIMEOUT')
      row.trouble = (row.trouble ?? 0) + 1;
    return performance.now() - from;
  };
  const total = (proxy) => ({
    requests: proxy.count.requests,
    up: proxy.count.up,
    down: proxy.count.down,
  });
  try {
    const folder = `/speed-${way}-${live}-${Date.now()}`;
    const [a, b] = [await open('A'), await open('B')];
    await a.page.evaluate(([l, o]) => bench.fill(l, o), [Number(live), Number(archived)]);
    await connect(a, folder);
    await a.slow();
    await b.slow();
    row.firstUploadMs = Math.round(await timed(() => a.sync()));
    row.firstUpload = total(a.proxy);
    await connect(b, folder);
    row.newDeviceMs = Math.round(await timed(() => b.sync()));
    row.newDevice = total(b.proxy);
    await a.sync();
    await b.sync();
    row.counts = [
      await a.page.evaluate(() => bench.counts()),
      await b.page.evaluate(() => bench.counts()),
    ];
    // Looking for news when there is none.
    a.proxy.reset();
    const idle = [];
    for (let i = 0; i < 5; i++) idle.push(await timed(() => a.sync()));
    row.idleMs = both(idle);
    row.idle = Object.fromEntries(
      Object.entries(total(a.proxy)).map(([k, n]) => [k, Math.round(n / 5)]),
    );
    // One change after the other.
    a.proxy.reset();
    b.proxy.reset();
    const [there, busy, looks] = [[], [], []];
    const sum = { requests: 0, up: 0, down: 0 };
    for (let i = 0; i < CHANGES; i++) {
      const [x, y] = i % 2 ? [b, a] : [a, b];
      await x.page.evaluate(([id, t]) => bench.rename(id, t), [idOf(i), `changed ${i}`]);
      await x.page.evaluate(() => bench.flush());
      const send = await timed(() => x.sync());
      const get = await timed(() => y.sync());
      await y.page.evaluate(
        ([id, t]) => bench.waitForTitle(id, t),
        [idOf(i), `changed ${i}`],
      );
      there.push(send + get);
      busy.push(send);
      for (const d of [a, b])
        for (const [k, n] of Object.entries(total(d.proxy))) sum[k] += n;
      // What it costs to look in vain now: the file that is read may have grown.
      a.proxy.reset();
      await a.sync();
      looks.push(total(a.proxy));
      a.proxy.reset();
      b.proxy.reset();
    }
    row.changeToOtherMs = both(there);
    row.sendMs = both(busy);
    row.perChange = Object.fromEntries(
      Object.entries(sum).map(([k, n]) => [k, Math.round(n / CHANGES)]),
    );
    const mean = (k) => looks.reduce((n, l) => n + l[k], 0) / looks.length;
    row.idle = Object.fromEntries(Object.keys(sum).map((k) => [k, Math.round(mean(k))]));
    row.lastLook = looks.at(-1);
    // 40 changes, and two devices that look every minute for eight hours, as they do now.
    const day = (k) => 40 * row.perChange[k] + (960 - 80) * row.idle[k];
    row.dayMb = {
      up: Math.round(day('up') / 1e4) / 100,
      down: Math.round(day('down') / 1e4) / 100,
      requests: day('requests'),
    };
    row.events = devices.flatMap((d) => d.events).slice(0, 5);
  } catch (e) {
    row.error = String(e?.stack ?? e).slice(0, 600);
  } finally {
    for (const d of devices) await d.close();
    app.close();
  }
  appendFileSync(out, `${JSON.stringify(row)}\n`);
  console.log(JSON.stringify(row));
};
for (const way of option('ways', 'today,todaySplit,field').split(',')) await measure(way);
process.exit(0);
