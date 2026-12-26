// Days pass: node days.mjs seed days mode(seq|off) restarts
const RealDate = Date;
let offset = 0;
class FakeDate extends RealDate {
  constructor(...a) {
    if (a.length) super(...a);
    else super(RealDate.now() + offset);
  }
  static now() {
    return RealDate.now() + offset;
  }
}
globalThis.Date = FakeDate;
const { out, boot, close, bootPlain, newDisk, Server, providerOf, run } =
  await import('./lib.mjs');
const { makeActions } = await import('./actions.mjs');
const { rng, view, diff, alike } = await import('./fuzz-lib.mjs');
const [seed, days, mode, maxRestarts] = [
  Number(process.argv[2] ?? 1),
  Number(process.argv[3] ?? 12),
  process.argv[4] ?? 'seq',
  Number(process.argv[5] ?? 2),
];
const clone = (x) => structuredClone(x);
const isSeq = mode === 'seq';
const tee = (d, r) =>
  !r
    ? d
    : {
        ...d,
        dispatch: (a) => {
          d.dispatch(clone(a));
          r.dispatch(clone(a));
        },
        moveToArchive: async (ids) => {
          await d.moveToArchive(ids);
          await r.moveToArchive(ids);
        },
        taskArchive: {
          load: () => d.taskArchive.load(),
          updateTask: async (id, c) => {
            await d.taskArchive.updateTask(id, clone(c));
            await r.taskArchive.updateTask(id, clone(c));
          },
        },
        handler: {
          whenLocalOperationsSettled: async () => {
            await d.handler.whenLocalOperationsSettled();
            await r.handler.whenLocalOperationsSettled();
          },
        },
      };
run(async () => {
  const R = rng(seed);
  const s = new Server();
  const disks = [newDisk(), newDisk(), newDisk()];
  const names = ['A', 'B'];
  const dev = [];
  for (const i of [0, 1])
    dev.push(await boot(disks[i], { name: names[i], hasMeaningful: () => false }));
  const ref = isSeq ? await bootPlain(disks[2], { name: 'R' }) : undefined;
  const prov = [providerOf(s, 1), providerOf(s, 1)];
  const svc = [dev[0].syncService(), dev[1].syncService()];
  const sync = async (i) => {
    globalThis.indexedDB = disks[i].idb;
    await svc[i]._exchange(prov[i]);
  };
  await sync(0);
  await sync(1);
  await sync(0);
  const actions = makeActions(R);
  const log = [];
  const seen = new Set();
  let bad = 0;
  let restarts = 0;
  const setDay = (d) => {
    d.today = d.D.day(new Date());
    d.dispatch({
      ...d.A.appState.setTodayString({ todayStr: d.today, startOfNextDayDiffMs: 0 }),
    });
  };
  const doStep = async (i, name) => {
    globalThis.indexedDB = disks[i].idb;
    const t = tee(dev[i], ref);
    const text = await actions[name](t);
    if (!text) return;
    await dev[i].handler.whenLocalOperationsSettled();
    await ref?.handler.whenLocalOperationsSettled();
    log.push(`${names[i]} ${text}`);
  };
  const check = (what) => {
    const v = [view(dev[0]), view(dev[1]), ref && view(ref)];
    const found = [];
    for (const [n, x, y] of isSeq
      ? [
          ['A|R', v[0], v[2]],
          ['B|R', v[1], v[2]],
        ]
      : [['A|B', v[0], v[1]]])
      for (const f of diff(...alike(x, y))) {
        if (seen.has(n + f)) continue;
        seen.add(n + f);
        found.push(`${n} ${f}`);
      }
    if (found.length) {
      bad++;
      out(`--- ${what} (after "${log.at(-1)}")`);
      for (const f of found.slice(0, 10)) out('   ', f.slice(0, 260));
    }
  };
  const bag =
    'addTask,addTask,addSub,track,track,track,ttData,ttData,done,done,done,title,archive,restore,editArchived,counter,metric,toMain,planDay,addNote'.split(
      ',',
    );
  await doStep(0, 'addProject');
  for (let i = 0; i < 4; i++) await doStep(0, 'addTask');
  const c = {
    id: 'habit1',
    title: 'Water',
    isEnabled: true,
    icon: 'water',
    type: 'ClickCounter',
    isOn: false,
    countOnDay: {},
  };
  tee(dev[0], ref).dispatch(dev[0].A.counter.addSimpleCounter({ simpleCounter: c }));
  await sync(0);
  await sync(1);
  for (let day = 0; day < days && bad < 3; day++) {
    // Several stretches, each on one device; synced in between, or both offline until the evening.
    for (let k = 0; k < 4; k++) {
      const i = R() < 0.5 ? 0 : 1;
      for (let n = 0; n < 5; n++) {
        await doStep(i, bag[Math.floor(R() * bag.length)]);
        if (isSeq && R() < 0.5) {
          await sync(i);
          await sync(1 - i);
        }
      }
      if (isSeq) {
        await sync(i);
        await sync(1 - i);
      }
    }
    if (R() < 0.7) {
      const i = R() < 0.5 ? 0 : 1;
      await doStep(i, 'archive');
      if (!isSeq && R() < 0.4) await doStep(1 - i, 'archive');
    }
    const lateSync = R() < 0.4; // the last sync only happens on the next day
    if (!lateSync) {
      await sync(0);
      await sync(1);
      await sync(0);
      check(`evening of day ${day}`);
    }
    offset += 86400000 * (R() < 0.15 ? 10 : R() < 0.2 ? 3 : 1);
    log.push('--- next day ' + dev[0].D.day(new Date()));
    if (restarts < maxRestarts && R() < 0.4) {
      const j = R() < 0.5 ? 0 : 1;
      globalThis.indexedDB = disks[j].idb;
      await dev[j].engine.flush();
      await close(dev[j], R() < 0.5);
      dev[j] = await boot(disks[j], { name: names[j] });
      await dev[j].engine.flush();
      svc[j] = dev[j].syncService();
      restarts++;
      log.push(`${names[j]} restart`);
    }
    for (const d of [...dev, ref])
      if (d) {
        globalThis.indexedDB = disks[dev.indexOf(d) < 0 ? 2 : dev.indexOf(d)].idb;
        setDay(d);
      }
    await sync(0);
    await sync(1);
    await sync(0);
    check(`morning after day ${day}`);
  }
  const dc = newDisk();
  globalThis.indexedDB = dc.idb;
  const cDev = await boot(dc, { name: 'C', hasMeaningful: () => false });
  await cDev.syncService()._exchange(providerOf(s, 1));
  for (const f of diff(...alike(view(dev[0]), view(cDev)))) {
    if (seen.has('A|C' + f)) continue;
    bad++;
    out('A|C', f.slice(0, 260));
  }
  // Nothing is waiting any more: what is different now stays different.
  for (let k = 0; k < 2; k++) {
    await sync(0);
    await sync(1);
  }
  globalThis.indexedDB = dc.idb;
  await cDev.syncService()._exchange(providerOf(s, 1));
  const kinds = (f) =>
    /^\.task:\w+: /.test(f)
      ? 'task missing/extra in the list'
      : /^\.archived:\w+: /.test(f)
        ? 'task missing/extra in the archive'
        : /subTaskIds|timeSpent|timeEstimate/.test(f)
          ? 'parent only'
          : /taskIds|order/.test(f)
            ? 'order'
            : 'other';
  const count = (x, y) => {
    const o = {};
    for (const f of diff(...alike(x, y))) o[kinds(f)] = (o[kinds(f)] ?? 0) + 1;
    return JSON.stringify(o);
  };
  out(
    'FINAL A|B',
    count(view(dev[0]), view(dev[1])),
    'A|C',
    count(view(dev[0]), view(cDev)),
  );
  for (const d of [...dev, ref])
    if (d?.errors.length) out('errors', d.name, d.errors.slice(0, 3));
  out(
    `seed ${seed} ${mode}: ${log.length} steps, ${days} days, ${restarts} restarts, ${bad} bad; archive old has ${dev[0].disk.old?.task.ids.length ?? 0} tasks, young ${dev[0].disk.young?.task.ids.length ?? 0}`,
  );
  if (process.env.SHOWLOG) out(log.slice(-Number(process.env.SHOWLOG)).join('\n'));
});
