// Another password with more than 1000 rows, and the connection breaks after the first 1000.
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
  const s = new Server();
  const [da, db] = [newDisk(), newDisk()];
  const a = await boot(da, { hasMeaningful: () => false });
  const b = await boot(db, { hasMeaningful: () => false });
  let isDown = false,
    n = 0;
  const pa = providerOf(s, 1, {
    before: (r) => {
      if (isDown && ++n === 2) throw new Error('Failed to fetch');
    },
  });
  const pb = providerOf(s, 1);
  const sa = a.syncService(),
    sb = b.syncService();
  for (let i = 0; i < 1500; i++) add(a, `base ${i}`);
  await sa._exchange(pa);
  await sb._exchange(pb);
  const n0 = s.log.length;
  // as FieldSyncSnapshotUploadService.deleteAndReuploadWithNewEncryption: server first, then the config
  isDown = true;
  try {
    await sa.replaceRemote(pa, 'password-2');
    pa.key = 'password-2';
    out('changed');
  } catch (e) {
    out('A: "Password change failed":', e.message, '| the app keeps the old password');
  }
  isDown = false;
  // The network is back, the timer syncs with what the config has: the old password.
  const r = await sa._exchange(pa).then(
    (r) => `ok, sent ${r.sent}, unsent ${a.engine.unsentCount}`,
    (e) => 'ERROR ' + e.message,
  );
  out('A: next automatic sync:', r);
  add(a, 'written on A afterwards');
  out(
    'A: and one more:',
    await sa._exchange(pa).then(
      (r) => `ok, sent ${r.sent}, unsent ${a.engine.unsentCount}`,
      (e) => 'ERROR ' + e.message,
    ),
  );
  for (const key of ['password-1', 'password-2']) {
    pb.key = key;
    out(
      `B with ${key}:`,
      await sb._exchange(pb).then(
        () => 'ok',
        (e) => `${e.name}: ${e.message}`,
      ),
    );
    const c = await boot(newDisk(), { hasMeaningful: () => false });
    out(
      `a new device with ${key}:`,
      await c
        .syncService()
        ._exchange(providerOf(s, 1, { more: { key } }))
        .then(
          () => 'ok',
          (e) => `${e.name}: ${e.message}`,
        ),
      titles(c).length,
      'tasks',
    );
  }
  out(s.log.slice(n0).join('\n'));
});
