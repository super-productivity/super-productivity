import {
  out,
  boot,
  close,
  bootPlain,
  newDisk,
  Server,
  providerOf,
  run,
  wait,
} from './lib.mjs';
import { makeActions } from './actions.mjs';
import { rng, view, diff, alike } from './fuzz-lib.mjs';
const seed = Number(process.argv[2] ?? 1);
const steps = Number(process.argv[3] ?? 150);
const maxRestarts = Number(process.argv[4] ?? 2);
const only = process.argv[5]?.split(',');
const stopAt = Number(process.env.STOP ?? 3);
const clone = (x) => structuredClone(x);
const tee = (d, r) => ({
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
});
run(async () => {
  const R = rng(seed);
  const s = new Server();
  const disks = [newDisk(), newDisk(), newDisk()];
  const names = ['A', 'B'];
  const dev = [];
  for (const i of [0, 1])
    dev.push(await boot(disks[i], { name: names[i], hasMeaningful: () => false }));
  const ref = await bootPlain(disks[2], { name: 'R' });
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
  const names2 = Object.keys(actions).filter((k) => !only || only.includes(k));
  const weights = { addTask: 5, addSub: 4, done: 3, archive: 3, restore: 2 };
  const bag = names2.flatMap((k) => Array(weights[k] ?? 1).fill(k));
  let restarts = 0;
  let bad = 0;
  const seen = new Set();
  const log = [];
  const doStep = async (i, name) => {
    globalThis.indexedDB = disks[i].idb;
    const t = tee(dev[i], ref);
    const text = await actions[name](t);
    if (!text) return false;
    await dev[i].handler.whenLocalOperationsSettled();
    await ref.handler.whenLocalOperationsSettled();
    log.push(`${names[i]} ${text}`);
    return true;
  };
  const check = (what) => {
    const [a, b, r] = [view(dev[0]), view(dev[1]), view(ref)];
    const found = [];
    for (const [n, x, y] of [
      ['A|R', a, r],
      ['B|R', b, r],
      ['A|B', a, b],
    ])
      for (const d of diff(...alike(x, y))) {
        const key =
          d
            .split(':')
            .slice(0, 1)[0]
            .replace(/[0-9]+_[0-9a-z]+/g, '#') + d.replace(/^[^:]*/, '').slice(0, 0);
        if (seen.has(n + d)) continue;
        seen.add(n + d);
        found.push(`${n} ${d}`);
      }
    if (found.length) {
      bad++;
      out(`--- step ${log.length} after "${log.at(-1)}" ${what}`);
      for (const f of found.slice(0, 12)) out('   ', f);
    }
  };
  for (let k = 0; k < 6; k++)
    await doStep(
      0,
      only ? names2[0] : k < 1 ? 'addProject' : k < 2 ? 'addTag' : 'addTask',
    );
  // a habit
  {
    const t = tee(dev[0], ref);
    const c = {
      id: 'habit1',
      title: 'Water',
      isEnabled: true,
      icon: 'water',
      type: 'ClickCounter',
      isOn: false,
      countOnDay: {},
    };
    t.dispatch(dev[0].A.counter.addSimpleCounter({ simpleCounter: c }));
    log.push('A addHabit');
  }
  await sync(0);
  await sync(1);
  check('');
  for (let k = 0; k < steps && bad < stopAt; k++) {
    const i = R() < 0.5 ? 0 : 1;
    const name = bag[Math.floor(R() * bag.length)];
    let ok;
    try {
      ok = await doStep(i, name);
    } catch (e) {
      out('ACTION FAILED', name, e?.stack?.split('\n').slice(0, 4).join('\n'));
      break;
    }
    if (!ok) continue;
    await sync(i);
    await sync(1 - i);
    check('');
    if (restarts < maxRestarts && R() < (maxRestarts * 1.5) / steps) {
      const j = R() < 0.5 ? 0 : 1;
      await dev[j].engine.flush();
      await close(dev[j], R() < 0.5);
      dev[j] = await boot(disks[j], { name: names[j] });
      await dev[j].engine.flush();
      svc[j] = dev[j].syncService();
      restarts++;
      log.push(`${names[j]} restart`);
      check('(restart before sync)');
      await sync(j);
      await sync(1 - j);
      check('(restart after sync)');
    }
  }
  for (const d of [...dev, ref])
    if (d.errors.length) out('errors', d.name, d.errors.slice(0, 3));
  out(`seed ${seed}: ${log.length} steps, ${restarts} restarts, ${bad} bad`);
  if (process.env.SHOWLOG) out(log.slice(-Number(process.env.SHOWLOG)).join('\n'));
});
