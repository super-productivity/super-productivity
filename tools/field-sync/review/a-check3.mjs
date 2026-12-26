import {
  out,
  boot,
  newDisk,
  Server,
  providerOf,
  run,
  add,
  addSub,
  titles,
  archived,
  wait,
  tasksOf,
} from './lib.mjs';
run(async () => {
  const s = new Server();
  const [da, db] = [newDisk(), newDisk()];
  const a = await boot(da, { hasMeaningful: () => false });
  const pa = providerOf(s, 1);
  const sa = a.syncService();
  const p = add(a, 'Parent');
  addSub(a, p, 'Sub 1', { isDone: true, doneOn: Date.now() });
  await sa._exchange(pa);
  a.dispatch(
    a.A.updateTask({ task: { id: p, changes: { isDone: true, doneOn: Date.now() } } }),
  );
  await a.moveToArchive([p]);
  await sa._exchange(pa);
  await a.engine.check();
  await wait(50);
  const arch = await a.taskArchive.load();
  const task = arch.entities[p];
  let loads = 0;
  const load = a.rows.load.bind(a.rows);
  a.rows.load = (ids) => (loads++, load(ids));
  a.dispatch(
    a.A.restoreTask({
      task,
      subTasks: task.subTaskIds.map((id) => arch.entities[id]),
      restoreToToday: { today: a.today, startOfNextDayDiffMs: 0 },
    }),
  );
  add(a, 'Written after the restore');
  const lf = a.engine._loadFor.bind(a.engine);
  let k = 0;
  a.engine._loadFor = (l) => {
    if (k++ < 12)
      out(
        k,
        'loading was',
        !!a.engine._loading,
        new Error().stack
          .split('\n')
          .slice(2, 7)
          .map((x) => x.trim().replace(/\(.*/, ''))
          .join(' < '),
      );
    return lf(l);
  };
  for (let i = 0; i < 1; i++) {
    const t = Date.now();
    await wait(500);
    out(
      'waited',
      Date.now() - t,
      'ms, loads',
      loads,
      'waiting',
      a.engine._changes.length,
      'heap MB',
      Math.round(process.memoryUsage().heapUsed / 1e6),
    );
  }
  // the app is closed (nothing more runs) and started again on the same disk
  a.engine._changes.length = 0;
  a.engine._known = undefined;
  await wait(100);
  const a2 = await boot(da, { hasMeaningful: () => false });
  await a2.engine.flush();
  out(
    'after a restart the app shows',
    titles(a2),
    '| archive',
    archived(a2),
    '| rows',
    [...a2.rows.store.rows.keys()].filter((x) => x.startsWith('task')),
  );
  out('unsent', a2.engine.unsentCount);
});
