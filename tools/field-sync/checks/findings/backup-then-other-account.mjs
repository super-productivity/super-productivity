// From today's test supersync-account-switch-return.spec.ts:232. A device restores a backup, has
// not sent it, and is then signed in to another account that is in use. Is anybody asked, and
// where is the restored data afterwards?
//   node tools/field-sync/checks/findings/backup-then-other-account.mjs <build with the hook> [--first-time]
import { createAccount, Device, launch, serveApp } from '../../../referee/lib/device.mjs';
const app = await serveApp(process.argv[2]);
const browser = await launch();
const now = Date.now();
const [x, y] = [await createAccount(`fx-${now}`), await createAccount(`fy-${now}`)];
const dev = {};
const run = (n, verb, ...args) =>
  dev[n].page.evaluate(([v, a]) => verbs.run({}, v, a), [verb, args]);
const titles = (n) =>
  dev[n].page.evaluate(async () =>
    Object.values((await referee.state()).tasks.entities)
      .map((t) => t.title)
      .sort()
      .join(', '),
  );
for (const [n, account] of [
  ['A', x],
  ['B', y],
]) {
  dev[n] = await Device.make(browser, n, { app: app.url, clockError: 0 });
  await dev[n].open(now);
  await run(n, 'add', `Task of ${n}`, 'INBOX');
  await dev[n].connect(account, true);
  await dev[n].sync();
}
// B has been in A's account before, and then went (back) to its own. With `--first-time`, not.
if (!process.argv.includes('--first-time')) {
  await dev.B.connect(x);
  await dev.B.sync();
  await dev.B.connect(y);
  await dev.B.sync();
  console.log('B was in the account of A and is back:', await titles('B'));
}
await run('B', 'add', 'Only in the backup', 'INBOX');
await run('B', 'backup');
await run('B', 'add', 'After the backup', 'INBOX');
await dev.B.sync();
dev.B.proxy.isDown = true;
await run('B', 'restoreBackup');
await new Promise((r) => setTimeout(r, 1500));
console.log('B after the restore:', await titles('B'));
dev.B.proxy.isDown = false;
dev.B.events.length = 0;
await dev.B.connect(x);
for (let i = 0; i < 2; i++) await dev.B.sync();
await dev.A.sync();
console.log('B in the account of A:', await titles('B'));
console.log('A:', await titles('A'));
console.log('asked:', dev.B.events.join(' | ') || 'nobody was asked');
for (const d of Object.values(dev)) await d.close();
await browser.close();
process.exit(0);
