import { out, boot, close, newDisk, Server, providerOf, run, wait } from './lib.mjs';
import { makeActions } from './actions.mjs';
import { rng, view, diff } from './fuzz-lib.mjs';
const seed = Number(process.argv[2] ?? 1);
const rounds = Number(process.argv[3] ?? 20);
const maxRestarts = Number(process.argv[4] ?? 4);
const only = process.argv[5]?.split(',').filter(Boolean);
const stopAt = Number(process.env.STOP ?? 2);
run(async () => {
  const R = rng(seed);
  const s = new Server();
  const names = ['A', 'B', 'C'];
  const disks = [newDisk(), newDisk(), newDisk()];
  const dev = [];
  for (const i of [0, 1, 2])
    dev.push(await boot(disks[i], { name: names[i], hasMeaningful: () => false }));
  const prov = names.map(() => providerOf(s, 1));
  const svc = dev.map((d) => d.syncService());
  const log = [];
  const sync = async (i) => {
    globalThis.indexedDB = disks[i].idb;
    await svc[i]._exchange(prov[i]);
    log.push(`  ${names[i]} syncs`);
  };
  for (const i of [0, 1, 2, 0, 1]) await sync(i);
  const actions = makeActions(R);
  const keys = Object.keys(actions).filter(
    (k) => (!only?.length || only.includes(k)) && k !== 'removeFromToday',
  );
  const weights = { addTask: 5, addSub: 5, done: 3, archive: 4, restore: 3 };
  const bag = keys.flatMap((k) => Array(weights[k] ?? 1).fill(k));
  let restarts = 0;
  let bad = 0;
  const seen = new Set();
  const doStep = async (i, name) => {
    globalThis.indexedDB = disks[i].idb;
    const text = await actions[name](dev[i]);
    if (!text) return false;
    await dev[i].handler.whenLocalOperationsSettled();
    log.push(`${names[i]} ${text}`);
    return true;
  };
  const restart = async (j, isKilled) => {
    await dev[j].engine.flush();
    await close(dev[j], isKilled);
    dev[j] = await boot(disks[j], { name: names[j] });
    await dev[j].engine.flush();
    svc[j] = dev[j].syncService();
    log.push(`${names[j]} ${isKilled ? 'killed' : 'closed'} and started`);
  };
  const compare = (x, y, what) => {
    const found = [];
    for (const d of diff(view(x), view(y))) {
      const key = `${x.name}${y.name}${d}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push(d);
    }
    if (found.length) {
      bad++;
      out(`--- after ${log.length} entries ${what}: ${x.name} | ${y.name}`);
      for (const f of found.slice(0, 14)) out('   ', f);
    }
    return !found.length;
  };
  let pings = 0;
  const ping = async () => {
    globalThis.indexedDB = disks[2].idb;
    const id = 'ping';
    const has = dev[2].state().note.entities[id];
    dev[2].dispatch(
      has
        ? dev[2].A.note.updateNote({
            note: { id, changes: { content: `ping ${++pings}` } },
          })
        : dev[2].A.note.addNote({
            note: {
              id,
              projectId: 'INBOX_PROJECT',
              isPinnedToToday: false,
              content: 'ping',
              created: 1,
              modified: 1,
            },
          }),
    );
    for (const i of [2, 0, 1, 2, 0, 1]) await sync(i);
  };
  for (let k = 0; k < 8; k++)
    await doStep(
      0,
      only?.length
        ? keys[0]
        : [
            'addProject',
            'addTag',
            'addTask',
            'addTask',
            'addSub',
            'addSub',
            'addTask',
            'addSub',
          ][k],
    );
  dev[0].dispatch(
    dev[0].A.counter.addSimpleCounter({
      simpleCounter: {
        id: 'habit1',
        title: 'Water',
        isEnabled: true,
        icon: 'water',
        type: 'ClickCounter',
        isOn: false,
        countOnDay: {},
      },
    }),
  );
  await sync(0);
  await sync(1);
  for (let r = 0; r < rounds && bad < stopAt; r++) {
    log.push(`-- round ${r}`);
    const n = [Math.floor(R() * 5), Math.floor(R() * 5)];
    for (const i of R() < 0.5 ? [0, 1] : [1, 0])
      for (let k = 0; k < n[i]; k++) {
        try {
          await doStep(i, bag[Math.floor(R() * bag.length)]);
        } catch (e) {
          out('ACTION FAILED', e?.stack?.split('\n').slice(0, 5).join('\n'));
          bad = 99;
        }
        if (restarts < maxRestarts && R() < maxRestarts / (rounds * 3)) {
          restarts++;
          await restart(i, R() < 0.5);
        }
      }
    // only one of them syncs now and then, so that the other falls behind
    const x = R();
    if (x < 0.25) {
      await sync(0);
      continue;
    }
    if (x < 0.5) {
      await sync(1);
      continue;
    }
    for (const i of R() < 0.5 ? [0, 1, 0] : [1, 0, 1]) await sync(i);
    await ping();
    if (!compare(dev[0], dev[1], 'both synced')) continue;
    compare(dev[0], dev[2], 'with C');
  }
  for (const i of [0, 1, 0, 1]) await sync(i);
  await ping();
  compare(dev[0], dev[1], 'end');
  const before = view(dev[0]);
  await restart(0, true);
  for (const d of diff(before, view(dev[0])).slice(0, 8)) {
    bad++;
    out('A before | after restart', d);
  }
  // a new device
  disks.push(newDisk());
  names.push('N');
  const fresh = await boot(disks[3], { name: 'N', hasMeaningful: () => false });
  dev.push(fresh);
  prov.push(providerOf(s, 1));
  svc.push(fresh.syncService());
  await sync(3);
  compare(dev[1], fresh, 'new device');
  await ping();
  await sync(3);
  compare(dev[1], fresh, 'new device after news');
  compare(dev[0], fresh, 'new device after news');
  for (const d of dev) {
    globalThis.indexedDB = d.disk && disks[names.indexOf(d.name)].idb;
    if (d.errors.length) out('errors', d.name, d.errors.slice(0, 3));
  }
  out(`seed ${seed}: ${log.length} entries, ${restarts} restarts, ${bad} bad`);
  if (process.env.SHOWLOG || bad)
    out(log.slice(-Number(process.env.SHOWLOG ?? 45)).join('\n'));
});
