// "Use this device's data" with more than 1000 rows, while another device is open.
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
const count = (d, re) => titles(d).filter((t) => re.test(t)).length;
run(async () => {
  for (const mode of [
    'B syncs after every batch (WebSocket)',
    'B syncs after the first batch only, then after the end',
    'B syncs only at the end',
  ]) {
    out('\n===', mode);
    const s = new Server();
    const [da, db] = [newDisk(), newDisk()];
    const a = await boot(da, { hasMeaningful: () => false });
    const b = await boot(db, { hasMeaningful: () => false });
    const pa = providerOf(s, 1),
      pb = providerOf(s, 1);
    const sa = a.syncService(),
      sb = b.syncService();
    const base = [];
    for (let i = 0; i < 1500; i++) base.push(add(a, `base ${i}`));
    await sa._exchange(pa);
    await sb._exchange(pb);
    out('both have', titles(a).length, titles(b).length);
    // B (and the account) get things that A has not seen: these are what the person throws away on A
    for (let i = 0; i < 5; i++) add(b, `unwanted ${i}`);
    b.dispatch(
      b.A.updateTask({
        task: { id: base[3], changes: { title: 'renamed on B, unwanted' } },
      }),
    );
    await sb._exchange(pb);
    // A: "use this device's data"
    a.dispatch(
      a.A.updateTask({
        task: { id: base[4], changes: { title: 'base 4, as A wants it' } },
      }),
    );
    let n = 0;
    const busy = [];
    s.onLanded = async (user, client) => {
      if (client !== 'client-' + a.rows.store.clock.device) return;
      n++;
      if (
        mode.startsWith('B syncs after every') ||
        (mode.startsWith('B syncs after the first') && n === 1)
      ) {
        // the other device is told at once and syncs while A goes on with the next batch
        await sb._exchange(pb);
      }
    };
    await sa.forceUploadLocalState(pa);
    s.onLanded = () => undefined;
    for (let i = 0; i < 3; i++) {
      await sb._exchange(pb);
      await sa._exchange(pa);
    }
    await sb._exchange(pb);
    out('batches', n);
    for (const [name, d] of [
      ['A', a],
      ['B', b],
    ])
      out(
        name,
        'tasks',
        titles(d).length,
        '| base',
        count(d, /^base/),
        '| unwanted (thrown away on purpose)',
        count(d, /unwanted/),
      );
    const [ta, tb] = [titles(a), titles(b)];
    out(
      'only on A',
      ta.filter((t) => !tb.includes(t)).length,
      'only on B',
      tb.filter((t) => !ta.includes(t)).length,
    );
    out(s.log.slice(-14).join('\n'));
    const srv = s.account(1).rows.size;
    out(
      'rows on server',
      srv,
      'on A',
      a.rows.store.rows.size,
      'on B',
      b.rows.store.rows.size,
    );
  }
});
