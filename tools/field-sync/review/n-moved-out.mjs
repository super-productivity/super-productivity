import {
  out,
  boot,
  close,
  newDisk,
  Server,
  providerOf,
  run,
  add,
  addSub,
  titles,
  wait,
} from './lib.mjs';
run(async () => {
  const s = new Server();
  const [da, db, dc] = [newDisk(), newDisk(), newDisk()];
  let a = await boot(da, { name: 'A', hasMeaningful: () => false });
  const b = await boot(db, { name: 'B', hasMeaningful: () => false });
  const [pa, pb] = [providerOf(s, 1), providerOf(s, 1)];
  let sa = a.syncService();
  const sb = b.syncService();
  const p = add(a, 'Trip');
  const x = addSub(a, p, 'Pack');
  const y = addSub(a, p, 'Tickets');
  for (const [id, ms] of [
    [x, 600000],
    [y, 1800000],
  ])
    a.dispatch(
      a.A.updateTask({ task: { id, changes: { timeSpentOnDay: { [a.today]: ms } } } }),
    );
  await sa._exchange(pa);
  await sb._exchange(pb);
  // B takes "Tickets" out; A does not know it and archives "Trip" with both.
  b.dispatch(
    b.A.convertToMainTask({
      task: b.state().tasks.entities[y],
      parentTagIds: [],
      isPlanForToday: false,
      today: b.today,
    }),
  );
  await a.moveToArchive([p]);
  for (const [q, r] of [
    [sa, pa],
    [sb, pb],
    [sa, pa],
    [sb, pb],
  ])
    await q._exchange(r);
  const show = (d) => {
    const e = d.disk.young.task.entities;
    const t = e[p];
    return `list ${titles(d)} | archive ${Object.values(e).map((t) => t.title)} | Trip: subtasks ${t.subTaskIds.map((i) => e[i]?.title ?? 'MISSING ' + i)}, ${t.timeSpent / 60000} min`;
  };
  out('A', show(a));
  out('B', show(b));
  add(b, 'news');
  await sb._exchange(pb);
  await sa._exchange(pa);
  await a.engine.flush();
  await wait(4200);
  await close(a);
  a = await boot(da, { name: 'A' });
  await a.engine.flush();
  out('A after news and a restart', show(a));
});
