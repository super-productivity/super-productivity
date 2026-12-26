// How both engines do with many tasks: start, a new device, one change, one tracked second,
// storage, memory, and how soon another device shows a change.
//   node tools/field-sync/bench-scale.mjs <out.jsonl> 300,1000,10000 [--engines=today,field]
import { appendFileSync } from 'node:fs';
import {
  createAccount,
  Device,
  launch,
  percentile,
  serveApp,
  storedOf,
} from './lib/bench.mjs';

const args = process.argv.slice(2);
const [out, sizes] = args.filter((a) => !a.startsWith('--'));
const engines = (
  args.find((a) => a.startsWith('--engines='))?.slice(10) ?? 'today,field'
).split(',');
const both = (values) =>
  [percentile(values, 50), percentile(values, 95)].map((n) => Math.round(n * 10) / 10);
const browser = await launch();
const idOf = (i) => `filled-${i + 20}`.padEnd(21, 'x');
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const memoryOf = async (device) => {
  await wait(1500);
  return device.page.evaluate(() => {
    for (let i = 0; i < 3; i++) globalThis.gc?.();
    return Math.round(performance.memory.usedJSHeapSize / 1e5) / 10;
  });
};

const measure = async (engine, n) => {
  const app = await serveApp(engine);
  const row = { engine, n, archived: 2 * n };
  const devices = [];
  const open = async (name, isRealtime) => {
    const device = await Device.open(browser, name, { app: app.url, isRealtime });
    devices.push(device);
    return device;
  };
  try {
    const account = await createAccount(`scale-${engine}-${n}-${Date.now()}`);
    const a = await open('A', false);
    await a.page.evaluate(([l, o]) => bench.fill(l, o), [n, 2 * n]);
    await a.connect(account);
    a.proxy.reset();
    let from = performance.now();
    await a.sync();
    row.firstUploadMs = Math.round(performance.now() - from);
    row.firstUpload = { ...a.proxy.count };
    row.stored = storedOf(account.userId);

    // As in everyday use, and a few moments after a change.
    const start = async (n) => {
      const times = [];
      for (let i = 0; i < n; i++) {
        await wait(5500);
        if (n < 7) await a.page.evaluate((x) => bench.rename(x, `start ${x}`), idOf(i));
        if (n < 7) await wait(300);
        await a.page.reload();
        await a.ready();
        times.push(await a.page.evaluate(() => bench.loadedAt));
      }
      return both(times);
    };
    row.startMs = await start(7);
    row.startAfterChangeMs = await start(5);
    row.memoryMb = await memoryOf(a);
    row.storageMb = await a.page.evaluate(
      async () => Math.round((await navigator.storage.estimate()).usage / 1e5) / 10,
    );
    for (const [kind, count] of [
      ['title', 60],
      ['tick', 60],
      ['add', 30],
    ]) {
      const { busy, saved } = await a.page.evaluate(
        ([k, c]) => bench.measureActs(k, c),
        [kind, count],
      );
      row[kind] = { busy: both(busy.slice(5)), saved: both(saved.slice(5)) };
    }
    a.proxy.reset();
    from = performance.now();
    await a.sync();
    row.sync150ChangesMs = Math.round(performance.now() - from);
    from = performance.now();
    await a.sync();
    row.idleSyncMs = Math.round(performance.now() - from);

    const b = await open('B', false);
    b.proxy.reset();
    from = performance.now();
    await b.connect(account);
    await b.sync();
    row.newDeviceMs = Math.round(performance.now() - from);
    row.newDevice = { ...b.proxy.count };
    row.counts = [
      await a.page.evaluate(() => bench.counts()),
      await b.page.evaluate(() => bench.counts()),
    ];
    row.newDeviceMemoryMb = await memoryOf(b);

    // Now as in the real app: with the WebSocket, and nothing held back.
    for (const device of [a, b]) {
      await device.page.evaluate(() => {
        for (const k of ['AUTO_SYNC', 'IMMEDIATE_UPLOAD', 'WS_DOWNLOAD'])
          globalThis[`__SP_E2E_BLOCK_${k}`] = false;
      });
      await device.sync();
    }
    await wait(3000);
    const seen = [];
    for (let i = 0; i < 12; i++) {
      const id = idOf(i);
      const title = `live ${i}`;
      const shown = b.page.evaluate(
        ([x, t]) =>
          Promise.race([
            bench.waitForTitle(x, t),
            new Promise((r) => setTimeout(r, 30000, Infinity)),
          ]),
        [id, title],
      );
      const at = await a.page.evaluate(
        ([x, t]) => (bench.rename(x, t), Date.now()),
        [id, title],
      );
      seen.push((await shown) - at);
      await wait(1500);
    }
    row.changeToOtherMs = both(seen);
    row.errors = devices.flatMap((d) => [...d.errors, ...d.events]).slice(0, 8);
  } catch (e) {
    row.error = String(e?.stack ?? e).slice(0, 800);
  } finally {
    for (const device of devices) await device.close();
    app.close();
  }
  appendFileSync(out, `${JSON.stringify(row)}\n`);
  console.log(JSON.stringify(row));
};
for (const n of sizes.split(',').map(Number))
  for (const engine of engines) await measure(engine, n);
await browser.close();
process.exit(0);
