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
  const a = await boot(da, { name: 'A', hasMeaningful: () => false });
  let b = await boot(db, { name: 'B', hasMeaningful: () => false });
  const [pa, pb] = [providerOf(s, 1), providerOf(s, 1)];
  const [sa, sb] = [a.syncService(), b.syncService()];
  const t1 = add(a, 'Kitchen');
  const t2 = add(a, 'Move house');
  for (let i = 0; i < 30; i++) add(a, 'Other ' + i);
  await sa._exchange(pa);
  await sb._exchange(pb);
  a.dispatch(a.A.convertToSubTask({ taskId: t1, targetParentId: t2, afterTaskId: null }));
  b.dispatch(b.A.convertToSubTask({ taskId: t2, targetParentId: t1, afterTaskId: null }));
  await sa._exchange(pa);
  await sb._exchange(pb).then(
    () => out('B syncs: ok'),
    (e) => out('B syncs:', short(e)),
  );
  await wait(4600);
  await close(b);
  for (let i = 1; i < 4; i++)
    b = await boot(db, { name: 'B' }).then(
      (d) => (out(`start ${i} of B:`, titles(d).length, 'tasks'), d),
      (e) => out(`start ${i} of B FAILS:`, short(e)),
    );
});
