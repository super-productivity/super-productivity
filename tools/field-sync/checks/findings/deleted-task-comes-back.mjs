// Found by days.mjs (seed 600056). A task has one subtask. A deletes the task and syncs. B, which
// has not synced since, deletes only the subtask some time later. Then both sync.
//   node tools/field-sync/checks/findings/deleted-task-comes-back.mjs
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
process.env.DEVICE = join(
  dirname(fileURLToPath(import.meta.url)),
  '../.built/device.mjs',
);
// The time between the two can be set.
const RealDate = Date;
let shift = 0;
globalThis.Date = class Date extends RealDate {
  constructor(...a) {
    if (a.length) super(...a);
    else super(RealDate.now() + shift);
  }
  static now() {
    return RealDate.now() + shift;
  }
};
const { boot, newDisk, Server, providerOf, run, add, addSub, out } =
  await import('../../review/lib.mjs');
const MINUTE = 60_000;

const play = async (name, { gap, first = 'A', subs = 1, isSynced = false }) => {
  shift = 0;
  const server = new Server();
  const disks = { A: newDisk(), B: newDisk() };
  const dev = {};
  for (const n of ['A', 'B'])
    dev[n] = await boot(disks[n], { name: `${name}${n}`, hasMeaningful: () => false });
  const sync = async (n) => {
    globalThis.indexedDB = disks[n].idb;
    await dev[n].handler.whenLocalOperationsSettled();
    await (dev[n].svc ??= dev[n].syncService())._exchange(
      (dev[n].prov ??= providerOf(server, 1)),
    );
  };
  await sync('A');
  globalThis.indexedDB = disks.A.idb;
  const trip = add(dev.A, 'Trip');
  const pack = addSub(dev.A, trip, 'Pack');
  for (let i = 1; i < subs; i++) addSub(dev.A, trip, `Other ${i}`);
  await sync('A');
  await sync('B');
  const remove = (n, id) => {
    globalThis.indexedDB = disks[n].idb;
    const { entities } = dev[n].state().tasks;
    if (!entities[id]) return out(`   ${n} has no such task any more`);
    const task = { ...entities[id] };
    task.subTasks = task.subTaskIds.map((s) => entities[s]);
    dev[n].dispatch(dev[n].A.deleteTask({ task }));
  };
  const steps = { A: () => remove('A', trip), B: () => remove('B', pack) };
  shift += MINUTE;
  steps[first]();
  await sync(first);
  if (isSynced) await sync('B');
  shift += gap;
  steps[first === 'A' ? 'B' : 'A']();
  for (const n of ['B', 'A', 'B', 'A']) await sync(n);
  const shows = ['A', 'B'].map(
    (n) =>
      Object.values(dev[n].state().tasks.entities)
        .map((t) => t.title)
        .join(', ') || 'nothing',
  );
  const isBack = shows.some((s) => s.includes('Trip'));
  out(`${isBack ? 'RED  ' : 'GREEN'} ${name}: A shows ${shows[0]}; B shows ${shows[1]}`);
  return isBack;
};
run(async () => {
  await play('B deletes 1 second later', { gap: 1000 });
  await play('B deletes 5 minutes later', { gap: 5 * MINUTE });
  await play('B deletes 3 days later, never synced between', { gap: 4320 * MINUTE });
  await play('B had synced before', { gap: 5 * MINUTE, isSynced: true });
  await play('B deletes first, A 5 minutes later', { gap: 5 * MINUTE, first: 'B' });
  await play('the task has two subtasks', { gap: 5 * MINUTE, subs: 2 });
});
