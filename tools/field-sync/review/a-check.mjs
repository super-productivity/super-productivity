// Finding A: `fieldSync.check()` as the README asks for it, then an archived task with a subtask is restored.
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
  for (const withCheck of [false, true]) {
    out('\n=== check() called:', withCheck);
    const s = new Server();
    const [da, db] = [newDisk(), newDisk()];
    const a = await boot(da, { hasMeaningful: () => false });
    const b = await boot(db, { hasMeaningful: () => false });
    const [pa, pb] = [providerOf(s, 1), providerOf(s, 1)];
    const [sa, sb] = [a.syncService(), b.syncService()];
    const p = add(a, 'Parent');
    const sub = addSub(a, p, 'Sub 1', { isDone: true, doneOn: Date.now() });
    await sa._exchange(pa);
    a.dispatch(
      a.A.updateTask({ task: { id: p, changes: { isDone: true, doneOn: Date.now() } } }),
    );
    await a.moveToArchive([p]);
    await sa._exchange(pa);
    await sb._exchange(pb);
    out('A archive', archived(a), 'B archive', archived(b));
    if (withCheck) out('check() on A ->', await a.engine.check());
    await wait(50);
    out('ids "on disk only":', [...a.rows._onDisk]);
    // Restore it on A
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
    await wait(1500);
    out(
      'A shows',
      titles(a),
      '| changes still waiting to be noted:',
      a.engine._changes.length,
      '| loads in 1.5 s:',
      loads,
    );
    const done = await Promise.race([
      sa._exchange(pa).then(() => 'synced'),
      wait(3000).then(() => 'NOT finished after 3 s'),
    ]);
    out('sync of A:', done);
    await Promise.race([sb._exchange(pb), wait(3000)]);
    out('B shows', titles(b));
    // Restart of A
    const a2 = await boot(da, { hasMeaningful: () => false });
    await Promise.race([a2.engine.flush(), wait(2000)]);
    out('A after a restart shows', titles(a2), 'archive', archived(a2));
    a.engine._changes.length = 0;
  }
});
