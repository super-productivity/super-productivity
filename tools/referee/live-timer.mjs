// A timer runs on the computer in real time while the phone changes something every few
// seconds, both online: node tools/referee/live-timer.mjs <app> <seconds> <gap in seconds> [tries]
process.env.TZ = 'Europe/Berlin';
const { Device, launch, serveApp, createAccount } = await import('./lib/device.mjs');
const [dir, seconds, gap, tries = 2] = process.argv.slice(2);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await launch();
const app = await serveApp(dir);
const one = async (nr) => {
  const account = await createAccount(`live-${nr}-${Date.now()}`);
  const t0 = Date.now() - 2 * 86_400_000;
  const ids = {};
  const run = async (d, v, ...a) => {
    const r = await d.page.evaluate(([i, v, a]) => verbs.run(i, v, a), [ids, v, a]);
    if (r.made) ids[a[0]] ??= r.made;
    if (r.gone) console.log('could not', v, r.gone);
  };
  const time = (d) =>
    d.page.evaluate(
      (id) =>
        referee.state().then((s) => Math.round(s.tasks.entities[id].timeSpent / 1000)),
      ids.Slides,
    );
  const [one, two] = [
    await Device.make(b, 'A', { app: app.url }),
    await Device.make(b, 'B', { app: app.url }),
  ];
  await one.open(t0);
  await run(one, 'project', 'Work');
  await run(one, 'add', 'Slides', 'Work');
  await run(one, 'add', 'Report', 'Work');
  await one.connect(account, true);
  await one.sync();
  await two.open(t0 + 5000);
  await two.connect(account);
  await two.sync();
  await run(one, 'start', 'Slides');
  const from = Date.now();
  const shown = [];
  for (let i = 1; (Date.now() - from) / 1000 < seconds; i++) {
    await wait(gap * 1000);
    await run(two, 'notes', 'Report', `version ${i}`);
    await two.sync();
    await one.sync('download');
    shown.push(await time(one));
  }
  const real = Math.round((Date.now() - from) / 1000);
  await run(one, 'stop');
  await one.sync();
  await two.sync();
  await one.sync();
  const end = [await time(one), await time(two)];
  await one.close();
  await two.close();
  return `${real} s real, ${end[0]} s on the computer, ${end[1]} s on the phone; shown on the way: ${shown.join(' ')}`;
};
for (const r of await Promise.allSettled(
  Array.from({ length: Number(tries) }, (_, i) => one(i)),
))
  console.log(r.value ?? String(r.reason).slice(0, 300));
process.exit(0);
