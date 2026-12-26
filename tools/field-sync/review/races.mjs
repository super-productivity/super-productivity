// Changes while a sync, a save, a projection or a start is running, and kills in between.
// node races.mjs seed rounds
import { out, boot, close, newDisk, Server, providerOf, run, wait } from './lib.mjs';
import { makeActions } from './actions.mjs';
import { rng, view, diff, alike } from './fuzz-lib.mjs';
const [seed, rounds, killRate] = [
  Number(process.argv[2] ?? 1),
  Number(process.argv[3] ?? 25),
  Number(process.argv[4] ?? 0.15),
];
run(async () => {
  const R = rng(seed);
  const s = new Server(Number(process.env.PAGE ?? 7)); // small pages: many awaits
  const N = ['A', 'B'];
  const disks = [newDisk(), newDisk()];
  const dev = [];
  const alive = [];
  const svc = [];
  const prov = [];
  const log = [];
  const nap = () => wait(R() < 0.5 ? 0 : Math.floor(R() * 4));
  const link = (i) => {
    const me = (alive[i] = { on: true });
    prov[i] = providerOf(s, 1, {
      before: async () => {
        await nap();
        if (!me.on) await new Promise(() => undefined);
      },
      after: async () => {
        await nap();
        if (!me.on) await new Promise(() => undefined);
        if (R() < 0.08) throw new Error('answer lost');
      },
    });
    svc[i] = dev[i].syncService();
  };
  const start = async (i, first) => {
    globalThis.indexedDB = disks[i].idb;
    dev[i] = await boot(disks[i], {
      name: N[i],
      ...(first ? { hasMeaningful: () => false } : {}),
    });
    link(i);
  };
  await start(0, true);
  await start(1, true);
  const ok = async (i) => {
    for (let k = 0; k < 12; k++)
      try {
        return await svc[i]._exchange(prov[i]);
      } catch (e) {
        if (!/answer lost/.test(e.message)) throw e;
      }
  };
  await ok(0);
  await ok(1);
  await ok(0);
  const actions = makeActions(R);
  const bag =
    'addTask,addTask,addTask,addSub,addSub,title,title,notes,done,done,archive,archive,restore,editArchived,track,ttData,tags,addTag,addNote,updateNote,counter,moveProject,addProject,toMain,toSub,moveInProject,deleteTask,undoDelete,planDay,deadline'.split(
      ',',
    );
  const dur = new Map(); // task id -> device, once it was safely on disk
  const gone = new Set();
  const c = {
    id: 'habit1',
    title: 'Water',
    isEnabled: true,
    icon: 'water',
    type: 'ClickCounter',
    isOn: false,
    countOnDay: {},
  };
  dev[0].dispatch(dev[0].A.counter.addSimpleCounter({ simpleCounter: c }));
  let kills = 0;
  let errors = 0;
  const act = async (i) => {
    const d = dev[i];
    const name = bag[Math.floor(R() * bag.length)];
    let text;
    try {
      text = await actions[name](d);
    } catch (e) {
      return void (errors++, log.push(`${N[i]} ACTION ${name} ${e.message}`));
    }
    if (text) log.push(`${N[i]} ${text}`);
    const m = /^add(?:Task|Sub) (\w+)/.exec(text ?? '');
    if (m)
      void d.engine.flush().then(
        () => dur.set(m[1], N[i]),
        () => undefined,
      );
    for (const x of (/^(?:delete|deleteTasks) (.*)/.exec(text ?? '')?.[1] ?? '').split(
      /[ ,]/,
    ))
      if (x) gone.add(x);
  };
  for (let r = 0; r < rounds; r++) {
    const i = R() < 0.5 ? 0 : 1;
    const other = 1 - i;
    globalThis.indexedDB = disks[i].idb;
    const jobs = [];
    if (R() < 0.8)
      jobs.push(
        svc[i]._exchange(prov[i]).then(
          () => log.push(`${N[i]} synced`),
          (e) => {
            log.push(`${N[i]} sync: ${e.message}`);
            if (!/answer lost/.test(e.message)) errors++;
          },
        ),
      );
    if (R() < 0.3)
      jobs.push(
        svc[other]._exchange(prov[other]).then(
          () => log.push(`${N[other]} synced`),
          (e) => {
            log.push(`${N[other]} sync: ${e.message}`);
            if (!/answer lost/.test(e.message)) errors++;
          },
        ),
      );
    const n = 1 + Math.floor(R() * 5);
    for (let k = 0; k < n; k++) {
      await nap();
      await act(R() < 0.8 ? i : other);
      if (R() < 0.15) dev[i].engine._saveState();
    }
    if (R() < killRate) {
      await nap();
      alive[i].on = false;
      const old = dev[i];
      const isKilled = R() < 0.7;
      await close(old, isKilled);
      log.push(`${N[i]} ${isKilled ? 'KILLED' : 'closed'}`);
      kills++;
      const begin = start(i);
      if (R() < 0.5) {
        await begin;
      } else {
        await begin;
      }
      // a change right after the start, before the rows are read
      if (R() < 0.6) await act(i);
      log.push(`${N[i]} started`);
    } else await Promise.race([Promise.all(jobs), wait(400)]);
  }
  for (let k = 0; k < 3; k++)
    for (const i of [0, 1]) {
      globalThis.indexedDB = disks[i].idb;
      await ok(i);
      await dev[i].handler.whenLocalOperationsSettled();
    }
  await ok(0);
  await ok(1);
  const dc = newDisk();
  globalThis.indexedDB = dc.idb;
  const C = await boot(dc, { name: 'C', hasMeaningful: () => false });
  await C.syncService()._exchange(providerOf(s, 1));
  let bad = 0;
  for (const [n, x, y] of [
    ['A|B', dev[0], dev[1]],
    ['A|C', dev[0], C],
  ])
    for (const f of diff(...alike(view(x), view(y)))) {
      if (/\.archived:\w+\.(remindAt|parentId|subTaskIds|timeEstimate)/.test(f)) continue;
      bad++;
      if (bad < 14) out(`${n} ${f.slice(0, 240)}`);
    }
  const here = (d) =>
    new Set([
      ...d.state().tasks.ids,
      ...(d.disk.young?.task.ids ?? []),
      ...(d.disk.old?.task.ids ?? []),
    ]);
  const [ha, hb] = [here(dev[0]), here(dev[1])];
  const rowsOf = (d, id) => d.rows.store.rows.get('task:' + id);
  for (const [id, by] of dur)
    if (!ha.has(id) || !hb.has(id)) {
      const isDel =
        [...gone].some((g) => g === id) ||
        !!rowsOf(dev[0], id)?.deleted?.[1] ||
        !!rowsOf(dev[1], id)?.deleted?.[1];
      const p = rowsOf(dev[0], id)?.parentId?.[1];
      if (isDel || (p && (rowsOf(dev[0], p)?.deleted?.[1] || gone.has(p)))) continue;
      bad++;
      out(
        `LOST ${id} added on ${by}: A ${ha.has(id)} B ${hb.has(id)} row ${JSON.stringify(rowsOf(dev[0], id))?.slice(0, 200)}`,
      );
    }
  for (const d of dev)
    if (d.errors.length) {
      bad++;
      out('errors', d.name, String(d.errors[0]).slice(0, 200));
    }
  out(
    `seed ${seed}: ${log.length} steps, ${kills} kills, ${dur.size} tasks added, ${errors} errors, ${bad} bad`,
  );
  if (process.env.SHOWLOG) out(log.join('\n'));
});
