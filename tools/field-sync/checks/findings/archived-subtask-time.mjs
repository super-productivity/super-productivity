// Found by days.mjs (seed 43). A task has 25 minutes of its own, then gets two subtasks and is
// archived. In the archive, somebody renames the second subtask and then enters time for it.
// The other device then shows 25 minutes less on a day that nobody touched.
//   node tools/field-sync/checks/findings/archived-subtask-time.mjs
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
process.env.DEVICE = join(
  dirname(fileURLToPath(import.meta.url)),
  '../.built/device.mjs',
);
const { boot, newDisk, Server, providerOf, run, add, addSub, out } =
  await import('../../review/lib.mjs');
run(async () => {
  const server = new Server();
  const disks = { A: newDisk(), B: newDisk() };
  const dev = {};
  for (const n of ['A', 'B'])
    dev[n] = await boot(disks[n], { name: n, hasMeaningful: () => false });
  const sync = async (n) => {
    globalThis.indexedDB = disks[n].idb;
    await dev[n].handler.whenLocalOperationsSettled();
    await (dev[n].svc ??= dev[n].syncService())._exchange(
      (dev[n].prov ??= providerOf(server, 1)),
    );
  };
  const { A } = dev;
  await sync('A');
  await sync('B');
  globalThis.indexedDB = disks.A.idb;
  const time = (id, minutes) =>
    A.dispatch(
      A.A.updateTask({
        task: { id, changes: { timeSpentOnDay: { [A.today]: minutes * 60_000 } } },
      }),
    );
  const trip = add(A, 'Trip');
  time(trip, 25);
  addSub(A, trip, 'Pack');
  const tickets = addSub(A, trip, 'Tickets');
  time(tickets, 19);
  await A.moveToArchive([trip]);
  await sync('A');
  await sync('B');
  const show = (n, when) => {
    const { entities } = dev[n].disk.young.task;
    const of = (t) => Object.values(entities).find((x) => x.title.startsWith(t));
    const minutes = (t) =>
      `${t} ${Math.round((of(t)?.timeSpentOnDay[A.today] ?? 0) / 60_000)}`;
    out(
      `${when}: ${n} shows today's minutes: ${['Trip', 'Pack', 'Tickets'].map(minutes).join(', ')}`,
    );
    return of('Trip').timeSpentOnDay[A.today];
  };
  show('B', 'Archived');
  globalThis.indexedDB = disks.A.idb;
  await A.taskArchive.updateTask(tickets, { title: 'Tickets for two' });
  await A.engine.flush();
  const yesterday = A.D.day(new Date(Date.now() - 86_400_000));
  const { timeSpentOnDay } = A.disk.young.task.entities[tickets];
  await A.taskArchive.updateTask(tickets, {
    timeSpentOnDay: { ...timeSpentOnDay, [yesterday]: 600_000 },
  });
  await A.engine.flush();
  await sync('A');
  await sync('B');
  const [a, b] = [show('A', 'Yesterday changed'), show('B', 'Yesterday changed')];
  out(a === b ? 'GREEN' : 'RED: they differ');
});
