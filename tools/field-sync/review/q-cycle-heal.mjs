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
const short = (e) => `${e?.name}: ${e?.message}`.slice(0, 90);
run(async () => {
  const s = new Server();
  const [da, db, dc] = [newDisk(), newDisk(), newDisk()];
  const a = await boot(da, { name: 'A', hasMeaningful: () => false });
  const b = await boot(db, { name: 'B', hasMeaningful: () => false });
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
  await sa._exchange(pa).catch((e) => out('A syncs:', short(e)));
  // Both devices keep working. Does their own work still reach the other one's disk and the server?
  add(a, 'Later on A');
  add(b, 'Later on B');
  for (const [n, x, y] of [
    ['A', sa, pa],
    ['B', sb, pb],
    ['A', sa, pa],
    ['B', sb, pb],
  ])
    await x._exchange(y).then(
      () => out(n, 'in sync'),
      (e) => out(n, 'syncs:', short(e)),
    );
  out('A shows', titles(a), '| B shows', titles(b));
  a.dispatch(
    a.A.convertToMainTask({
      task: a.state().tasks.entities[t1],
      parentTagIds: [],
      isPlanForToday: false,
      today: a.today,
    }),
  );
  for (const [n, x, y] of [
    ['A', sa, pa],
    ['B', sb, pb],
    ['A', sa, pa],
    ['B', sb, pb],
  ])
    await x._exchange(y).then(
      () => out(n, 'in sync'),
      (e) => out(n, 'syncs:', short(e)),
    );
  out('after A took "Kitchen" out again: A shows', titles(a), '| B shows', titles(b));
  const c = await boot(dc, { name: 'C', hasMeaningful: () => false });
  await c
    .syncService()
    ._exchange(providerOf(s, 1))
    .catch((e) => out('new device:', short(e)));
  out('new device', titles(c));
});
