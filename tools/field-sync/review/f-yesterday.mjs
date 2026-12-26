import { out, boot, newDisk, Server, providerOf, run, add } from './lib.mjs';
run(async () => {
  const s = new Server();
  const [da, db] = [newDisk(), newDisk()];
  const a = await boot(da, { name: 'A', hasMeaningful: () => false });
  let b = await boot(db, { name: 'B', hasMeaningful: () => false });
  const [pa, pb] = [providerOf(s, 1), providerOf(s, 1)];
  const sa = a.syncService();
  let sb = b.syncService();
  const day = (n) => a.D.day(new Date(Date.now() - n * 86400000));
  const y = day(1);
  const P = 'INBOX_PROJECT';
  const show = (d) =>
    `store ${JSON.stringify(d.state().timeTracking.project[P]?.[y])}, archive ${JSON.stringify(d.disk.young?.timeTracking.project[P]?.[y])}`;
  const upd = (d, updates) =>
    d.dispatch(d.A.ttUpdate({ ctx: { id: P, type: 'PROJECT' }, date: y, updates }));
  upd(a, { b: 1, bt: 600000 });
  await sa._exchange(pa);
  await sb._exchange(pb);
  out('A', show(a));
  out('B', show(b));
  upd(b, { s: 1798282706650 });
  out('B right after typing a start for yesterday:', show(b));
  await b.engine.flush();
  out('B row', JSON.stringify(b.rows.store.rows.get(`tt:project:${P}:${y}`)));
  await sb._exchange(pb);
  out('B after its sync:', show(b));
  await sa._exchange(pa);
  out('A after its sync:', show(a));
  add(a, 'x');
  await sa._exchange(pa);
  await sb._exchange(pb);
  out('B after news:', show(b));
});
