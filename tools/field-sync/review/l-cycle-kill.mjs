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
  const [da, db] = [newDisk(), newDisk()];
  const a = await boot(da, { name: 'A', hasMeaningful: () => false });
  let b = await boot(db, { name: 'B', hasMeaningful: () => false });
  const [pa, pb] = [providerOf(s, 1), providerOf(s, 1)];
  const [sa, sb] = [a.syncService(), b.syncService()];
  const t1 = add(a, 'Kitchen');
  const t2 = add(a, 'Move house');
  add(a, 'Other');
  await sa._exchange(pa);
  await sb._exchange(pb);
  a.dispatch(a.A.convertToSubTask({ taskId: t1, targetParentId: t2, afterTaskId: null }));
  b.dispatch(b.A.convertToSubTask({ taskId: t2, targetParentId: t1, afterTaskId: null }));
  await sa._exchange(pa);
  await sb._exchange(pb).catch((e) => out('B syncs:', short(e)));
  await sb._exchange(pb).then(() => out('B syncs again: in sync'));
  await wait(4600);
  // A sees the trouble and takes the task out again.
  await sa._exchange(pa).catch((e) => out('A syncs:', short(e)));
  a.dispatch(
    a.A.convertToMainTask({
      task: a.state().tasks.entities[t1],
      parentTagIds: [],
      isPlanForToday: false,
      today: a.today,
    }),
  );
  await sa._exchange(pa).then(
    () => out('A takes "Kitchen" out again and syncs: ok'),
    (e) => out('A syncs:', short(e)),
  );
  // B: a change, and the browser is killed before the state is saved (4 s)
  add(b, 'New on B');
  await b.engine.flush();
  await close(b, true);
  b = await boot(db, { name: 'B' }).then(
    (d) => (out('B starts:', titles(d).length), d),
    (e) => out('B DOES NOT START after a kill:', short(e)),
  );
});
