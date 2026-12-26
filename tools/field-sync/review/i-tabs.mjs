import {
  out,
  boot,
  close,
  newDisk,
  Server,
  providerOf,
  run,
  add,
  titles,
  wait,
} from './lib.mjs';
run(async () => {
  const s = new Server();
  const [da, db] = [newDisk(), newDisk()];
  // Device A, first tab
  const t1 = await boot(da, { name: 'A1', hasMeaningful: () => false });
  const b = await boot(db, { name: 'B', hasMeaningful: () => false });
  const [p1, p2, pb] = [providerOf(s, 1), providerOf(s, 1), providerOf(s, 1)];
  const [s1, sb] = [t1.syncService(), b.syncService()];
  add(t1, 'Old task');
  await s1._exchange(p1);
  await sb._exchange(pb);
  t1.engine._saveState();
  await wait(100);
  // Second tab on the same disk: "App is already open", but its engine runs.
  globalThis.indexedDB = da.idb;
  const t2 = await boot(da, { name: 'A2' });
  const s2 = t2.syncService();
  out('second tab starts with', titles(t2));
  // One change from B reaches both tabs.
  add(b, 'From B');
  await sb._exchange(pb);
  globalThis.indexedDB = da.idb;
  await s1._exchange(p1);
  await s2._exchange(p2);
  // The network is gone; the person works on in the first tab.
  for (const x of ['Work 1', 'Work 2', 'Work 3']) {
    add(t1, x);
    await wait(20);
  }
  await wait(50);
  out('versions: tab 1', t1.rows.version, 'tab 2', t2.rows.version);
  out('first tab shows', titles(t1));
  await close(t1); // first tab closed as the message asks for
  await wait(50);
  await close(t2); // second one reloaded: `pagehide`
  await wait(50);
  let a = await boot(da, { name: 'A3' });
  out(
    'after the reload A shows',
    titles(a),
    'rows',
    [...a.rows.store.rows.keys()].filter((k) => k.startsWith('task:')).length,
  );
  await a.syncService()._exchange(p1);
  await sb._exchange(pb);
  out('after the next sync A shows', titles(a));
  out('                     B shows', titles(b));
  add(b, 'Later from B');
  await sb._exchange(pb);
  globalThis.indexedDB = da.idb;
  await a.syncService()._exchange(p1);
  out('after news A shows', titles(a));
});
