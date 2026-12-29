// Found by days.mjs (seed 500066). B is in an account, writes a note for the daily summary and
// syncs. Then B signs in to another account, which is in use and has never had such a note.
//   node tools/field-sync/checks/findings/note-of-the-old-account.mjs
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
process.env.DEVICE = join(
  dirname(fileURLToPath(import.meta.url)),
  '../.built/device.mjs',
);
const { boot, newDisk, Server, providerOf, run, add, out } =
  await import('../../review/lib.mjs');
run(async () => {
  const server = new Server();
  const disks = { B: newDisk(), C: newDisk() };
  const dev = {};
  for (const n of ['B', 'C'])
    dev[n] = await boot(disks[n], { name: n, hasMeaningful: () => false });
  const account = { B: providerOf(server, 1), C: providerOf(server, 2) };
  const sync = async (n) => {
    globalThis.indexedDB = disks[n].idb;
    await dev[n].handler.whenLocalOperationsSettled();
    await (dev[n].svc ??= dev[n].syncService())._exchange(account[n]);
  };
  for (const n of ['B', 'C']) {
    await sync(n);
    globalThis.indexedDB = disks[n].idb;
    add(dev[n], `Task of the account of ${n}`);
    await sync(n);
  }
  globalThis.indexedDB = disks.B.idb;
  dev.B.dispatch(
    dev.B.A.config.updateGlobalConfigSection({
      sectionKey: 'dailySummaryNote',
      sectionCfg: { txt: 'Call the bank' },
    }),
  );
  await sync('B');
  account.B = Object.assign(providerOf(server, 2), { isOther: true });
  await sync('B').catch((e) => out(`B is asked: ${e.name}`));
  account.B.isOther = false;
  await sync('B');
  await sync('C');
  const show = (n) => {
    const s = dev[n].state();
    const note = (s.globalConfig ?? s.config)?.dailySummaryNote?.txt;
    out(
      `${n}: ${Object.values(s.tasks.entities).map((t) => t.title)}; note: ${note ?? 'none'}`,
    );
    return note;
  };
  out(show('B') === show('C') ? 'GREEN' : 'RED: B still has the note of the old account');
});
