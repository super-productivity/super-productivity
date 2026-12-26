import { out, boot, newDisk, Server, providerOf, run, add } from './lib.mjs';
run(async () => {
  const s = new Server();
  const [da, db] = [newDisk(), newDisk()];
  let a = await boot(da, { name: 'A', hasMeaningful: () => false });
  const b = await boot(db, { name: 'B', hasMeaningful: () => false });
  const [pa, pb] = [providerOf(s, 1), providerOf(s, 1)];
  let sa = a.syncService();
  const sb = b.syncService();
  const day = (n) => a.D.day(new Date(Date.now() - n * 86400000));
  // As the settings dialog adds an "avoid" habit, five days ago, and the person never slips.
  const all = { 0: true, 1: true, 2: true, 3: true, 4: true, 5: true, 6: true };
  a.dispatch(
    a.A.counter.addSimpleCounter({
      simpleCounter: {
        id: 'smoke',
        title: 'No smoking',
        isEnabled: true,
        icon: 'smoke_free',
        type: 'ClickCounter',
        isOn: false,
        isTrackStreaks: true,
        streakDirection: 'avoid',
        streakMinValue: 1,
        streakMode: 'specific-days',
        streakWeekDays: all,
        countOnDay: { [day(5)]: 0 },
      },
    }),
  );
  const show = (d) => {
    const c = d.state().simpleCounter.entities.smoke;
    return c && `${JSON.stringify(c.countOnDay)} streak ${d.streak(c)}`;
  };
  out('A after adding:            ', show(a));
  await sa._exchange(pa);
  await sb._exchange(pb);
  out('B after sync:              ', show(b));
  add(b, 'Something');
  await sb._exchange(pb);
  await sa._exchange(pa);
  out('A after any news (a task):  ', show(a), '| the habit itself did not change');
  add(a, 'x');
  await a.engine.flush();
  a = await boot(da, { name: 'A' });
  await a.engine.flush();
  out('A after a restart:          ', show(a));

  // reset on two devices
  a.dispatch(
    a.A.counter.addSimpleCounter({
      simpleCounter: {
        id: 'water',
        title: 'Water',
        isEnabled: true,
        icon: 'water',
        type: 'ClickCounter',
        isOn: false,
        countOnDay: {},
      },
    }),
  );
  sa = a.syncService();
  const plus = (d, n = 1) => {
    for (let i = 0; i < n; i++) {
      d.dispatch(
        d.A.counter.increaseSimpleCounterCounterToday({
          id: 'water',
          increaseBy: 1,
          today: d.today,
        }),
      );
      d.dispatch(
        d.A.counter.setSimpleCounterCounterToday({
          id: 'water',
          newVal: d.state().simpleCounter.entities.water.countOnDay[d.today],
          today: d.today,
        }),
      );
    }
  };
  const w = (d) => JSON.stringify(d.state().simpleCounter.entities.water.countOnDay);
  plus(a, 5);
  await sa._exchange(pa);
  await sb._exchange(pb);
  out('Water on both', w(a), w(b));
  const reset = (d) =>
    d.dispatch(
      d.A.counter.setSimpleCounterCounterToday({
        id: 'water',
        newVal: 0,
        today: d.today,
      }),
    );
  reset(a);
  reset(b);
  out('reset on both, not synced:', w(a), w(b));
  await sa._exchange(pa);
  await sb._exchange(pb);
  await sa._exchange(pa);
  out('after sync:', w(a), w(b));
  plus(a, 2);
  await sa._exchange(pa);
  await sb._exchange(pb);
  out('A counts 2 up:', w(a), w(b));
});
