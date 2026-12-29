// What is lost of a running timer when the app is closed in the middle of a sync, in real
// time: node tools/referee/closed-timer.mjs <app of A> <app of C>
process.env.TZ = 'Europe/Berlin';
const { Device, launch, serveApp, createAccount } = await import('./lib/device.mjs');
const b = await launch();
const one = async (w, dir, i, wait) => {
  const app = await serveApp(dir);
  const acc = await createAccount(`cl-${w}-${i}-${Date.now()}`);
  const d = await Device.make(b, 'A', { app: app.url });
  const t0 = Date.now() - 2 * 86400000;
  await d.open(t0);
  const ids = {};
  const run = async (v, ...a) => {
    const r = await d.page.evaluate(([i, v, a]) => verbs.run(i, v, a), [ids, v, a]);
    if (r.made) ids[a[0]] ??= r.made;
    if (r.gone) console.log(r.gone);
  };
  const ms = () =>
    d.page.evaluate(
      (id) => referee.state().then((s) => s.tasks.entities[id].timeSpent),
      ids.Report,
    );
  await run('project', 'Work');
  await run('add', 'Report', 'Work');
  await d.connect(acc, true);
  await d.sync();
  await run('start', 'Report');
  await new Promise((r) => setTimeout(r, wait));
  const began = new Promise((r) => {
    d.proxy.onRequest = () => r();
  });
  const s = d.sync().catch(() => {});
  await Promise.race([began, s]);
  await new Promise((r) => setTimeout(r, i * 12));
  const before = await ms();
  await d.page.close();
  await s;
  d.proxy.onRequest = undefined;
  await d.open(t0 + wait + 5000);
  await d.firstSync();
  const after = await ms();
  const out = `${w} ${i}: ${Math.round(before / 1000)} s tracked, ${Math.round((before - after) / 100) / 10} s lost`;
  await d.close();
  return out;
};
const jobs = [];
for (let i = 0; i < 3; i++) {
  jobs.push(
    one('A', process.argv[2], i, 31000 + i * 6000),
    one(process.argv[4] ?? 'C', process.argv[3], i, 31000 + i * 6000),
  );
}
for (const r of await Promise.allSettled(jobs))
  console.log(r.value ?? String(r.reason).slice(0, 200));
await b.close();
process.exit(0);
