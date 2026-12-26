import {
  out,
  boot,
  close,
  newDisk,
  Server,
  providerOf,
  run,
  add,
  titles,
  wait,
} from './lib.mjs';
const short = (e) => `${e?.name}: ${e?.message}`.slice(0, 120);
run(async () => {
  const s = new Server();
  const [da, db, dc] = [newDisk(), newDisk(), newDisk()];
  let a = await boot(da, { name: 'A', hasMeaningful: () => false });
  let b = await boot(db, { name: 'B', hasMeaningful: () => false });
  const [pa, pb, pc] = [providerOf(s, 1), providerOf(s, 1), providerOf(s, 1)];
  let [sa, sb] = [a.syncService(), b.syncService()];
  const t1 = add(a, 'Kitchen');
  const t2 = add(a, 'Move house');
  for (let i = 0; i < 30; i++) add(a, 'Other ' + i);
  await sa._exchange(pa);
  await sb._exchange(pb);
  // both offline
  const after = null;
  a.dispatch(
    a.A.convertToSubTask({ taskId: t1, targetParentId: t2, afterTaskId: after }),
  );
  b.dispatch(
    b.A.convertToSubTask({ taskId: t2, targetParentId: t1, afterTaskId: after }),
  );
  out('A before:', titles(a).length, 'tasks; B before:', titles(b).length, 'tasks');
  await sa._exchange(pa).then(
    () => out('A syncs: ok'),
    (e) => out('A syncs:', short(e)),
  );
  await sb._exchange(pb).then(
    () => out('B syncs: ok'),
    (e) => out('B syncs:', short(e)),
  );
  await sa._exchange(pa).then(
    () => out('A syncs: ok'),
    (e) => out('A syncs:', short(e)),
  );
  out('A shows', titles(a).length, 'tasks; B shows', titles(b).length, 'tasks');
  add(a, 'Written afterwards on A');
  await sa._exchange(pa).then(
    () => out('A syncs: ok'),
    (e) => out('A syncs:', short(e)),
  );
  await sb._exchange(pb).then(
    () => out('B syncs: ok'),
    (e) => out('B syncs:', short(e)),
  );
  await sb._exchange(pb).then(
    () => out('B syncs: ok'),
    (e) => out('B syncs:', short(e)),
  );
  out('B has the new task on the screen:', titles(b).includes('Written afterwards on A'));
  await wait(4500);
  await close(a);
  await close(b);
  for (const [n, disk] of [
    ['A', da],
    ['B', db],
  ])
    await boot(disk, { name: n }).then(
      (d) => out(`${n} started again:`, titles(d).length, 'tasks'),
      (e) => out(`${n} DOES NOT START:`, short(e)),
    );
  const c = await boot(dc, { name: 'C', hasMeaningful: () => false });
  await c
    .syncService()
    ._exchange(pc)
    .then(
      () => out('new device: ok'),
      (e) => out('new device:', short(e)),
    );
  out('new device shows', titles(c).length, 'tasks');
});
