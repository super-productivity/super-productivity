// One order of the requests that leaves the two devices different for good.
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
const N = 2500;
const rid = () =>
  Array.from(
    { length: 21 },
    () =>
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-'[
        Math.floor(Math.random() * 64)
      ],
  ).join('');
run(async () => {
  const s = new Server();
  const [da, db] = [newDisk(), newDisk()];
  const a = await boot(da, { hasMeaningful: () => false });
  let b = await boot(db, { hasMeaningful: () => false });
  const gate = {};
  const pa = providerOf(s, 1, { before: (r) => gate.a?.(r), after: () => gate.a2?.() }),
    pb = providerOf(s, 1, { before: (r) => gate.b?.(r) });
  const sa = a.syncService();
  for (let i = 0; i < N; i++) add(a, `base ${i}`, { id: rid() });
  await sa._exchange(pa);
  await b.syncService()._exchange(pb);
  for (let i = 0; i < 20; i++) add(b, `unwanted ${i}`, { id: rid() });
  await b.syncService()._exchange(pb);
  b.engine._saveState();
  await b.engine.flush();
  b = await boot(db, { hasMeaningful: () => false });
  await b.engine.flush();
  const sb = b.syncService();
  // A's 2nd request waits until B has pushed once; B's 2nd push waits until A is through.
  let aDone, bPushed;
  const aIsDone = new Promise((r) => (aDone = r)),
    bHasPushed = new Promise((r) => (bPushed = r));
  let na = 0,
    nb = 0;
  gate.a = async () => {
    if (++na === 2) await bHasPushed;
  };
  gate.b = async (r) => {
    if (r.rows.length && ++nb === 2) {
      bPushed();
      await aIsDone;
    }
  };
  let running;
  s.onLanded = (user, client) => {
    if (client === 'client-' + a.rows.store.clock.device) running ??= sb._exchange(pb);
  };
  const n0 = s.log.length;
  await sa.forceUploadLocalState(pa);
  aDone();
  await running;
  gate.a = gate.b = undefined;
  s.onLanded = () => undefined;
  for (let i = 0; i < 3; i++) {
    await sb._exchange(pb);
    await sa._exchange(pa);
  }
  const [ta, tb] = [titles(a), titles(b)];
  const [sta, stb] = [new Set(ta), new Set(tb)];
  out(s.log.slice(n0).join('\n'));
  out(
    `A ${ta.length} B ${tb.length} tasks | unwanted on A ${ta.filter((t) => /unw/.test(t)).length} on B ${tb.filter((t) => /unw/.test(t)).length}`,
    '| only on A',
    ta.filter((t) => !stb.has(t)),
    'only on B',
    tb.filter((t) => !sta.has(t)),
    '| rows server',
    s.account(1).rows.size,
    'A',
    a.rows.store.rows.size,
    'B',
    b.rows.store.rows.size,
  );
  const b2 = await boot(db, { hasMeaningful: () => false });
  await b2.syncService()._exchange(pb);
  out('B after a restart and another sync:', titles(b2).length, 'A', titles(a).length);
});
