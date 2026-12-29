// Found by today's tests (supersync-simple-counter-delete-update-7330, 459 and 467). A deletes
// a habit. B doesn't know yet and taps it once, a few seconds later. Then both sync.
//   node tools/field-sync/checks/build.mjs && node tools/field-sync/checks/findings/tapped-habit.mjs
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
process.env.DEVICE = join(
  dirname(fileURLToPath(import.meta.url)),
  '../.built/device.mjs',
);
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
const { boot, newDisk, Server, providerOf, run, out } =
  await import('../../review/lib.mjs');

const play = async (name, { gap, order, onPage = false }) => {
  shift = 0;
  const server = new Server();
  const disks = { A: newDisk(), B: newDisk() };
  const dev = {};
  for (const n of ['A', 'B'])
    dev[n] = await boot(disks[n], { name: `${name}${n}`, hasMeaningful: () => false });
  const use = (n) => (globalThis.indexedDB = disks[n].idb);
  const today = dev.A.D.day(new Date());
  for (const n of ['A', 'B']) {
    use(n);
    dev[n].dispatch(
      dev[n].A.appState.setTodayString({ todayStr: today, startOfNextDayDiffMs: 0 }),
    );
  }
  const sync = async (n) => {
    use(n);
    await dev[n].handler.whenLocalOperationsSettled();
    await dev[n].engine.flush();
    await (dev[n].svc ??= dev[n].syncService())._exchange(
      (dev[n].prov ??= providerOf(server, 1)),
    );
  };
  const id = 'water';
  use('A');
  dev.A.dispatch(
    dev.A.A.counter.addSimpleCounter({
      simpleCounter: {
        id,
        title: 'Water',
        isEnabled: true,
        icon: null,
        type: 'ClickCounter',
        isOn: false,
        countOnDay: { [today]: 1 },
      },
    }),
  );
  await sync('A');
  await sync('B');
  shift += 120_000;
  use('A');
  dev.A.dispatch(dev.A.A.counter.deleteSimpleCounter({ id }));
  await dev.A.engine.flush();
  shift += gap;
  use('B');
  const { counter } = dev.B.A;
  if (onPage)
    dev.B.dispatch(
      counter.setSimpleCounterCounterForDate({
        id,
        date: today,
        newVal: 2,
        increaseBy: 1,
      }),
    );
  else {
    // What the button in the header sends.
    dev.B.dispatch(
      counter.increaseSimpleCounterCounterToday({ id, increaseBy: 1, today }),
    );
    dev.B.dispatch(
      counter.setSimpleCounterCounterToday({ id, newVal: 2, today, increaseBy: 1 }),
    );
  }
  await dev.B.engine.flush();
  for (const n of [...order, ...order]) await sync(n);
  const shown = ['A', 'B'].map(
    (n) => dev[n].state().simpleCounter.entities[id]?.countOnDay[today] ?? 'gone',
  );
  const isRight = shown.every((x) => x === 2);
  out(`${isRight ? 'GREEN' : 'RED  '} ${name}: A shows ${shown[0]}, B shows ${shown[1]}`);
};
run(async () => {
  for (const order of ['AB', 'BA']) {
    await play(`tapped 5 seconds later, ${order[0]} syncs first`, { gap: 5000, order });
    await play(`tapped 2 minutes later, ${order[0]} syncs first`, {
      gap: 120_000,
      order,
    });
    await play(`on the habits page 5 seconds later, ${order[0]} first`, {
      gap: 5000,
      order,
      onPage: true,
    });
  }
});
