import { out, boot, newDisk, Server, providerOf, run, add } from './lib.mjs';
run(async () => {
  const s = new Server();
  const [da, db, dc] = [newDisk(), newDisk(), newDisk()];
  const a = await boot(da, { name: 'A', hasMeaningful: () => false });
  const b = await boot(db, { name: 'B', hasMeaningful: () => false });
  const [pa, pb] = [providerOf(s, 1), providerOf(s, 1)];
  const [sa, sb] = [a.syncService(), b.syncService()];
  a.dispatch(
    a.A.counter.addSimpleCounter({
      simpleCounter: {
        id: 'water',
        title: 'Water',
        isEnabled: true,
        icon: 'water',
        type: 'ClickCounter',
        isOn: false,
        isTrackStreaks: true,
        streakMinValue: 8,
        countOnDay: {},
      },
    }),
  );
  const val = (d) => d.state().simpleCounter.entities.water?.countOnDay[d.today] ?? 0;
  const sync = async () => {
    await sa._exchange(pa);
    await sb._exchange(pb);
    await sa._exchange(pa);
  };
  // Habits page (habit-tracker.component.ts:188): setCounterForDate(id, date, current + 1)
  const tapPage = (d) =>
    d.dispatch(
      d.A.counter.setSimpleCounterCounterForDate({
        id: 'water',
        date: d.today,
        newVal: val(d) + 1,
      }),
    );
  // Button in the header: increaseCounterToday
  const tapHeader = (d) => {
    const newVal = val(d) + 1;
    d.dispatch(
      d.A.counter.increaseSimpleCounterCounterToday({
        id: 'water',
        increaseBy: 1,
        today: d.today,
      }),
    );
    d.dispatch(
      d.A.counter.setSimpleCounterCounterToday({ id: 'water', newVal, today: d.today }),
    );
  };
  await sync();
  tapPage(a);
  tapPage(a);
  tapPage(a);
  await sync();
  out('3 glasses on A, both show', val(a), val(b));
  tapPage(a);
  tapPage(a);
  tapPage(b);
  out('offline: A taps 2 more on the habits page ->', val(a), '; B taps 1 ->', val(b));
  await sync();
  out('after sync:', val(a), val(b), '(6 were drunk)');
  tapHeader(a);
  tapHeader(a);
  tapHeader(b);
  await sync();
  out('the same with the header button (+3):', val(a), val(b));
  // One second apart, both online, B has not heard of it yet: same thing
});
