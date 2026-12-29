// What no day contains: passwords, a backup, another account, an app closed while its own
// changes are done again. What is right was written down before any way played it.
//   node tools/referee/account.mjs <app> [scene,scene]
import { gunzipSync } from 'node:zlib';
process.env.TZ ??= 'Europe/Berlin';
const { Device, launch, serveApp, createAccount, SERVER } =
  await import('./lib/device.mjs');
const [dir, only = ''] = process.argv.slice(2);
// For p8: how much is new, and how soon the app is closed.
const { JOBS = 400, DELAY = 400 } = process.env;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const app = await serveApp(dir);
const browser = await launch();

class World {
  ids = {};
  devices = [];
  t = Date.now() - 3 * 86_400_000;
  notes = [];
  async run(d, verb, ...args) {
    this.t += 60_000;
    await d.setTime(this.t);
    const r = await d.page.evaluate(
      ([i, v, a]) => verbs.run(i, v, a),
      [this.ids, verb, args],
    );
    if (r.made && !this.ids[args[0]]) this.ids[args[0]] = r.made;
    if (r.gone) this.notes.push(`${d.name} can't ${verb} ${args[0]}`);
  }
  async device(name) {
    const d = await Device.make(browser, name, { app: app.url });
    await d.open((this.t += 60_000));
    this.devices.push(d);
    return d;
  }
  /** Syncs. A question for the password is closed, and noted. */
  async sync(d) {
    this.t += 60_000;
    await d.setTime(this.t);
    let isOver = false;
    const asked = (async () => {
      while (!isOver) {
        await wait(300);
        const box = d.page.locator(
          'dialog-enter-encryption-password, dialog-handle-decrypt-error',
        );
        if (await box.count().catch(() => 0)) {
          this.notes.push(`${d.name} is asked for the password`);
          await d.page.keyboard.press('Escape');
          await box
            .locator('button')
            .filter({ hasText: /cancel/i })
            .first()
            .click({ timeout: 1000 })
            .catch(() => undefined);
          await wait(500);
        }
      }
    })();
    const result = await d.sync().catch((e) => String(e.message).slice(0, 80));
    isOver = true;
    await asked;
    if (!/InSync|UpdateRemote|UpdateLocal/.test(result))
      this.notes.push(`${d.name} sync: ${result}`);
    return result;
  }
  enter = (d, password) =>
    d.page.evaluate(
      (p) => referee.get('syncConfig').updateEncryptionPassword(p),
      password,
    );
  change = (d, password) =>
    d.page
      .evaluate((p) => referee.get('password').changePassword(p), password)
      .then(() => 'done')
      .catch((e) => (this.notes.push(`${d.name} is told: failed`), 'failed', void e));
  /** Whoever is asked tries the two passwords, on both devices, until all is there. */
  async tryBoth(list, names) {
    const isAll = async () => {
      for (const d of list) {
        const seen = await this.tasks(d);
        if (names.some((n) => !(n in seen))) return false;
      }
      return true;
    };
    for (const p of ['referee-password', 'second-password']) {
      if (await isAll()) return;
      this.notes.push(`both enter the ${p.split('-')[0]}`);
      for (const d of list) await this.enter(d, p);
      for (const d of [...list, ...list]) await this.sync(d);
    }
  }
  /** What replaces the whole account doesn't get through any more. */
  block = (d) =>
    d.page.route('**/*', (r) => (isReplacing(r.request()) ? r.abort() : r.continue()));
  unblock = (d) => (d.page.isClosed() ? undefined : d.page.unroute('**/*'));
  /** Holds the big upload that `start` causes back while the others do something. */
  async whileReplacing(d, start, meanwhile) {
    let isHeld;
    const held = new Promise((r) => (isHeld = r));
    let go;
    const free = new Promise((r) => (go = r));
    await d.page.route('**/*', async (r) => {
      if (isReplacing(r.request())) {
        isHeld(true);
        await free;
      }
      await r.continue();
    });
    const running = start();
    if (!(await Promise.race([held, wait(15_000)])))
      this.notes.push('no big upload seen');
    await meanwhile();
    go();
    this.notes.push(`the big upload: ${await running}`);
    await d.page.unroute('**/*');
  }
  /** Both texts, or a word about it, after everybody has synced. */
  async bothOrTold(list, read) {
    const said = [];
    for (const d of [...list, ...list]) {
      await this.sync(d);
      await wait(1500);
      const now = await this.shown(d);
      if (/conflicting edits|discarded|was replaced/i.test(now)) said.push(d.name);
    }
    const texts = [];
    for (const d of list) texts.push(await read(d));
    this.notes.push(
      `texts: ${texts.join(' | ')}; told on: ${[...new Set(said)] || 'none'}`,
    );
    const isBoth = texts.every((t) => t.includes('computer') && t.includes('phone'));
    return [
      ['A', ...(texts[0] === texts[1] ? [] : ['the texts differ'])],
      ['B', ...(isBoth || said.length ? [] : ['one text is gone without a word'])],
    ];
  }
  /** A second device with a copy of everything that this one has stored. */
  async twin(d, name) {
    await d.page.evaluate(() => referee.get('flush').flushPendingWrites());
    const storageState = await d.context.storageState({ indexedDB: true });
    const c = new Device(name, { ...d.options });
    c.context = await browser.newContext({
      timezoneId: process.env.TZ,
      serviceWorkers: 'block',
      viewport: { width: 1280, height: 800 },
      storageState,
    });
    c.proxy = d.proxy;
    await c.open((this.t += 60_000));
    this.devices.push(c);
    return c;
  }
  archived = (d) =>
    d.page.evaluate(async () => {
      const { archiveYoung, archiveOld } = await referee
        .get('snapshot')
        .getStateSnapshotAsync();
      return [archiveYoung, archiveOld].flatMap((x) =>
        Object.values(x.task.entities).map((t) => t.title),
      );
    });
  /** What the app says to the person at the moment. */
  shown = (d) =>
    d.page.evaluate(() =>
      [...document.querySelectorAll('banner, snack-custom, .mat-mdc-snack-bar-container')]
        .map((x) => x.innerText.replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .join(' / '),
    );
  async tasks(d) {
    return d.page.evaluate(async () => {
      const s = await referee.state();
      return Object.fromEntries(
        s.tasks.ids.map((id) => {
          const t = s.tasks.entities[id];
          return [t.title, Math.round(t.timeSpent / 60_000)];
        }),
      );
    });
  }
  /** Is what is gone still in a copy that the app kept, and does the app say so? */
  async copies(list, names) {
    for (const d of list) {
      const found = await d.page.evaluate(async (wanted) => {
        const rows = [];
        for (const { name } of await indexedDB.databases()) {
          const db = await new Promise((yes, no) => {
            const r = indexedDB.open(name);
            r.onsuccess = () => yes(r.result);
            r.onerror = () => no(r.error);
          });
          if (db.objectStoreNames.contains('import_backup'))
            rows.push(
              ...(await new Promise((yes) => {
                const r = db
                  .transaction('import_backup')
                  .objectStore('import_backup')
                  .getAll();
                r.onsuccess = () => yes(r.result);
              })),
            );
          db.close();
        }
        const said = [
          ...document.querySelectorAll(
            'banner, snack-custom, .mat-mdc-snack-bar-container',
          ),
        ]
          .map((x) => x.innerText.replace(/\s+/g, ' ').trim())
          .filter(Boolean);
        return {
          copies: rows.filter((r) => r.state ?? r.data).length,
          has: wanted.filter((n) =>
            rows.some((r) => JSON.stringify(r).includes(`"${n}"`)),
          ),
          said: [...new Set(said)],
        };
      }, names);
      this.notes.push(
        `${d.name} keeps ${found.copies} copies, with [${found.has}], and shows "${found.said.join(' / ')}"`,
      );
    }
  }
  async two() {
    const account = await createAccount(
      `acc-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    );
    const a = await this.device('A');
    await this.run(a, 'project', 'Work');
    await this.run(a, 'add', 'Old', 'Work');
    await a.connect(account, true);
    await this.sync(a);
    const b = await this.device('B');
    await b.connect(account);
    await this.sync(b);
    return [a, b, account];
  }
}
/** Does this request replace everything the account has? */
const isReplacing = (request) => {
  if (request.method() !== 'POST') return false;
  if (request.url().includes('/api/sync/snapshot')) return true;
  let body = request.postDataBuffer();
  if (!body) return false;
  if (body[0] === 0x1f) body = gunzipSync(body);
  return body.includes('"replaces":{');
};
const all = (w, list, names) =>
  Promise.all(list.map((d) => w.tasks(d))).then((seen) =>
    seen.map((s, i) => [
      list[i].name,
      ...names.map((n) => (n in s ? '' : `${n} is gone`)).filter(Boolean),
    ]),
  );

const SCENES = {
  async p1(w) {
    w.right =
      'A password change fails without a network. Next day the other device works on. Nothing is lost.';
    const [a, b] = await w.two();
    // The small sync before it still gets through, the big upload doesn't.
    await a.page.route('**/*', (r) =>
      isReplacing(r.request()) ? r.abort() : r.continue(),
    );
    await w.change(a, 'second-password');
    await a.shut();
    for (const n of ['Tuesday 1', 'Tuesday 2']) await w.run(b, 'add', n, 'Work');
    await w.sync(b);
    await a.open((w.t += 60_000));
    await a.firstSync();
    await w.sync(a);
    await w.sync(b);
    await w.copies([a, b], ['Tuesday 1', 'Tuesday 2']);
    await w.tryBoth([a, b], ['Old', 'Tuesday 1', 'Tuesday 2']);
    return all(w, [a, b], ['Old', 'Tuesday 1', 'Tuesday 2']);
  },
  async p2(w) {
    w.right =
      'A password change gets through, but its answer is lost. With one of the two passwords both devices go on, and nothing is lost.';
    const [a, b] = await w.two();
    await a.page.route('**/*', async (r) => {
      if (!isReplacing(r.request())) return r.continue();
      const answer = await r.fetch();
      w.notes.push(`the server said ${answer.status()}`);
      return r.abort();
    });
    await w.change(a, 'second-password');
    await a.page.unroute('**/*');
    await w.run(a, 'add', 'After', 'Work');
    await w.sync(a);
    await w.sync(a);
    await w.run(b, 'add', 'Phone', 'Work');
    await w.tryBoth([a, b], ['Old', 'After', 'Phone']);
    await w.copies([a, b], ['After', 'Phone']);
    return all(w, [a, b], ['Old', 'After', 'Phone']);
  },
  async p3(w) {
    w.right =
      'The password is changed while the phone has unsent work. The phone gets the new one, and nothing is lost.';
    const [a, b] = await w.two();
    await w.run(b, 'add', 'Unsent', 'Work');
    await w.run(b, 'work', 'Old', 30);
    await w.change(a, 'second-password');
    await w.run(a, 'add', 'After', 'Work');
    await w.sync(a);
    await w.sync(b);
    await w.enter(b, 'second-password');
    await w.sync(b);
    await w.sync(a);
    await w.copies([a, b], ['Unsent']);
    const seen = await all(w, [a, b], ['Old', 'After', 'Unsent']);
    for (const [i, d] of [a, b].entries())
      if ((await w.tasks(d)).Old !== 30)
        seen[i].push(`Old has ${(await w.tasks(d)).Old} min, not 30`);
    return seen;
  },
  async p4(w) {
    w.right =
      'The phone sends 30 minutes and the answer is lost. Then the password is changed. 30 minutes, not 60.';
    const [a, b] = await w.two();
    await w.run(b, 'work', 'Old', 30);
    b.proxy.loseAnswer = (req) => req.method === 'POST';
    await w.sync(b);
    b.proxy.loseAnswer = undefined;
    await w.sync(a);
    await w.change(a, 'second-password');
    await w.enter(b, 'second-password');
    await w.sync(b);
    await w.sync(a);
    await w.sync(b);
    const seen = await all(w, [a, b], ['Old']);
    for (const [i, d] of [a, b].entries()) {
      const { Old } = await w.tasks(d);
      if (Old !== 30) seen[i].push(`Old has ${Old} min, not 30`);
    }
    return seen;
  },
  async p5(w) {
    w.right =
      'A backup is restored on the computer while the phone has unsent work. The phone keeps its work or is asked, both agree afterwards, and sync goes on.';
    const [a, b] = await w.two();
    await w.run(a, 'backup');
    await w.run(a, 'add', 'After the backup', 'Work');
    await w.sync(a);
    await w.sync(b);
    await w.run(b, 'add', 'Unsent', 'Work');
    await w.run(a, 'restoreBackup');
    await w.sync(a);
    await w.sync(b);
    await w.run(b, 'add', 'Later', 'Work');
    await w.sync(b);
    await w.sync(a);
    await w.copies([a, b], ['Unsent']);
    const [x, y] = [await w.tasks(a), await w.tasks(b)];
    const seen = await all(w, [a, b], ['Old', 'Later']);
    if (JSON.stringify(Object.keys(x).sort()) !== JSON.stringify(Object.keys(y).sort()))
      seen[0].push(`they differ: ${Object.keys(x)} | ${Object.keys(y)}`);
    // Without a question nothing may be gone.
    if (!b.events.some((e) => /dialog/.test(e)) && !('Unsent' in y))
      seen[1].push('Unsent is gone, and nobody was asked');
    w.notes.push(`left: ${Object.keys(x)}`);
    return seen;
  },
  async p6(w) {
    w.right =
      'The computer moves to another, empty account with all it has. The old account stays as it was, and a new device in the new one gets all.';
    const [a, b] = await w.two();
    const second = await createAccount(
      `second-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    );
    await w.run(a, 'add', 'Unsent', 'Work');
    await a.connect(second, true);
    await w.sync(a);
    const c = await w.device('C');
    await c.connect(second);
    await w.sync(c);
    await w.run(b, 'add', 'Phone', 'Work');
    await w.sync(b);
    const seen = await all(w, [a, c], ['Old', 'Unsent']);
    const onB = await w.tasks(b);
    seen.push([
      'B',
      ...['Old', 'Phone'].filter((n) => !(n in onB)).map((n) => `${n} is gone`),
    ]);
    return seen;
  },
  async p7(w) {
    w.right =
      'While the big upload of a new password runs, the phone sends a task. It is there on both, or the phone still has it.';
    const [a, b] = await w.two();
    let isHeld;
    const held = new Promise((r) => (isHeld = r));
    let go;
    const free = new Promise((r) => (go = r));
    await a.page.route('**/*', async (r) => {
      if (isReplacing(r.request())) {
        isHeld();
        await free;
      }
      await r.continue();
    });
    const changing = w.change(a, 'second-password');
    const got = await Promise.race([held.then(() => true), wait(15_000)]);
    if (!got) w.notes.push('no big upload seen');
    await w.run(b, 'add', 'Meanwhile', 'Work');
    await w.sync(b);
    go();
    await changing;
    await w.enter(b, 'second-password');
    await w.sync(b);
    await w.sync(a);
    await w.sync(b);
    await w.copies([a, b], ['Meanwhile']);
    return all(w, [a, b], ['Old', 'Meanwhile']);
  },
  async p8(w) {
    w.right =
      'The phone was off while hundreds of things changed. While it catches up, a task is added, and the app is closed when it is on the screen. It is there next time.';
    const [a, b] = await w.two();
    await b.shut();
    for (let i = 0; i < JOBS / 10; i++)
      await a.page.evaluate(
        async ([ids, n]) => {
          for (let k = 0; k < 10; k++)
            await verbs.run(ids, 'add', [`Job ${n}-${k}`, 'Work']);
        },
        [w.ids, i],
      );
    await w.sync(a);
    await b.open((w.t += 60_000));
    // Until something comes down, so that the redoing begins.
    const down = b.proxy.count.down;
    const syncing = b.firstSync().catch(() => undefined);
    const from = Date.now();
    while (b.proxy.count.down - down < 20_000 && Date.now() - from < 10_000)
      await wait(5);
    const added = await b.page.evaluate(
      async ([ids, DELAY]) => {
        const start = performance.now();
        referee
          .get('task')
          .add(
            'Ring Paul',
            false,
            { projectId: ids.Work, dueDay: undefined },
            true,
            true,
          );
        await new Promise((r) => setTimeout(r, Number(DELAY)));
        const s = await referee.state();
        return [
          s.tasks.ids.some((id) => s.tasks.entities[id].title === 'Ring Paul'),
          s.tasks.ids.length,
          Math.round(performance.now() - start),
        ];
      },
      [w.ids, DELAY],
    );
    w.notes.push(
      `shown ${added[0]}, ${added[1]} tasks then, closed after ${added[2]} ms`,
    );
    await b.shut();
    await syncing;
    await b.open((w.t += 60_000));
    await b.firstSync();
    await w.sync(b);
    await w.sync(a);
    return all(w, [a, b], ['Old', 'Ring Paul', `Job ${JOBS / 10 - 1}-9`]);
  },
  // ---- The faults of way B that were repaired in cc6791ab8b, in other forms.
  async v1a(w) {
    w.right =
      'As p1, but the phone, which joined later, changes the password. Nothing is lost.';
    const [a, b] = await w.two();
    await w.block(b);
    await w.change(b, 'second-password');
    await b.shut();
    for (const n of ['Tuesday 1', 'Tuesday 2']) await w.run(a, 'add', n, 'Work');
    await w.sync(a);
    await w.unblock(b);
    await b.open((w.t += 60_000));
    await b.firstSync();
    await w.sync(b);
    await w.sync(a);
    await w.tryBoth([a, b], ['Old', 'Tuesday 1', 'Tuesday 2']);
    return all(w, [a, b], ['Old', 'Tuesday 1', 'Tuesday 2']);
  },
  async v1b(w) {
    w.right =
      'As p1, but the app stays open, and somebody adds a task on it before the next sync. Nothing is lost.';
    const [a, b] = await w.two();
    await w.block(a);
    await w.change(a, 'second-password');
    await w.unblock(a);
    await w.run(b, 'add', 'Tuesday', 'Work');
    await w.sync(b);
    await w.run(a, 'add', 'Own', 'Work');
    await w.sync(a);
    await w.sync(b);
    await w.sync(a);
    await w.tryBoth([a, b], ['Old', 'Tuesday', 'Own']);
    return all(w, [a, b], ['Old', 'Tuesday', 'Own']);
  },
  async v1c(w) {
    w.right =
      'The password change fails, the other device works on, then the password is changed once more, and it works. Nothing is lost.';
    const [a, b] = await w.two();
    await w.block(a);
    await w.change(a, 'second-password');
    await w.unblock(a);
    await w.run(b, 'add', 'Tuesday', 'Work');
    await w.sync(b);
    w.notes.push(`the second time: ${await w.change(a, 'second-password')}`);
    await w.sync(a);
    await w.sync(b);
    await w.tryBoth([a, b], ['Old', 'Tuesday']);
    return all(w, [a, b], ['Old', 'Tuesday']);
  },
  async v2a(w) {
    w.right =
      'As p2, but the app is closed before the answer comes, and opened again. With one of the two passwords both go on, and nothing is lost.';
    const [a, b] = await w.two();
    let isTaken;
    const taken = new Promise((r) => (isTaken = r));
    await a.page.route('**/*', async (r) => {
      if (!isReplacing(r.request())) return r.continue();
      await r.fetch();
      isTaken(true);
    });
    const changing = w.change(a, 'second-password');
    if (!(await Promise.race([taken, wait(20_000)]))) w.notes.push('no big upload seen');
    await a.shut();
    await changing;
    await a.open((w.t += 60_000));
    await a.firstSync();
    await w.run(a, 'add', 'After', 'Work');
    await w.sync(a);
    await w.run(b, 'add', 'Phone', 'Work');
    await w.sync(b);
    await w.tryBoth([a, b], ['Old', 'After', 'Phone']);
    return all(w, [a, b], ['Old', 'After', 'Phone']);
  },
  async v2b(w) {
    w.right =
      'As p2, but the same change is tried once more at once. Both go on with the new password, and nothing is lost.';
    const [a, b] = await w.two();
    await w.run(b, 'add', 'Phone', 'Work');
    let nr = 0;
    await a.page.route('**/*', async (r) => {
      if (!isReplacing(r.request()) || nr++ > 2) return r.continue();
      await r.fetch();
      return r.abort();
    });
    await w.change(a, 'second-password');
    await a.page.unroute('**/*');
    w.notes.push(`the second time: ${await w.change(a, 'second-password')}`);
    await w.run(a, 'add', 'After', 'Work');
    await w.sync(a);
    await w.sync(b);
    await w.tryBoth([a, b], ['Old', 'After', 'Phone']);
    return all(w, [a, b], ['Old', 'After', 'Phone']);
  },
  async v3a(w) {
    w.right =
      'As p7, but the phone tracks 30 minutes and renames a task meanwhile. Both are there.';
    const [a, b] = await w.two();
    await w.whileReplacing(
      a,
      () => w.change(a, 'second-password'),
      async () => {
        await w.run(b, 'work', 'Old', 30);
        await w.run(b, 'add', 'Meanwhile', 'Work');
        await w.sync(b);
      },
    );
    await w.enter(b, 'second-password');
    for (const d of [b, a, b]) await w.sync(d);
    await w.tryBoth([a, b], ['Old', 'Meanwhile']);
    const seen = await all(w, [a, b], ['Old', 'Meanwhile']);
    for (const [i, d] of [a, b].entries()) {
      const { Old } = await w.tasks(d);
      if (Old !== 30) seen[i].push(`Old has ${Old} min, not 30`);
    }
    return seen;
  },
  async v3b(w) {
    w.right =
      'As p7, but the computer restores a backup instead. The task is there, or somebody was asked or is offered a copy.';
    const [a, b] = await w.two();
    await w.run(a, 'backup');
    await w.run(a, 'restoreBackup');
    await w.whileReplacing(
      a,
      () => w.sync(a),
      async () => {
        await w.run(b, 'add', 'Meanwhile', 'Work');
        await w.sync(b);
      },
    );
    for (const d of [b, a, b]) await w.sync(d);
    await w.copies([a, b], ['Meanwhile']);
    const seen = await all(w, [a, b], ['Old', 'Meanwhile']);
    if (w.devices.some((d) => d.events.some((e) => /dialog/.test(e))))
      for (const s of seen)
        s.splice(1, 9, ...s.slice(1).filter((x) => !/Meanwhile/.test(x)));
    return seen;
  },
  async v4a(w) {
    w.right =
      'As p4, but the phone counts three glasses and tracks nothing. Three, not six.';
    const [a, b] = await w.two();
    await w.run(a, 'habit', 'Water');
    await w.sync(a);
    await w.sync(b);
    await w.run(b, 'count', 'Water', 3);
    b.proxy.loseAnswer = (req) => req.method === 'POST';
    await w.sync(b);
    b.proxy.loseAnswer = undefined;
    await w.sync(a);
    await w.change(a, 'second-password');
    await w.enter(b, 'second-password');
    for (const d of [b, a, b]) await w.sync(d);
    const seen = [];
    for (const d of [a, b]) {
      const n = await d.page.evaluate(async (id) => {
        const c = (await referee.state()).simpleCounter.entities[id];
        return c ? Object.values(c.countOnDay).reduce((x, y) => x + y, 0) : 'none';
      }, w.ids.Water);
      seen.push([d.name, ...(n === 3 ? [] : [`${n} glasses, not 3`])]);
    }
    return seen;
  },
  async v4b(w) {
    w.right =
      'As p4, but the phone itself changes the password after the lost answer. 30 minutes, not 60.';
    const [a, b] = await w.two();
    await w.run(b, 'work', 'Old', 30);
    let nr = 0;
    b.proxy.loseAnswer = (req) => req.method === 'POST' && nr++ < 3;
    await w.sync(b);
    b.proxy.loseAnswer = undefined;
    await w.sync(a);
    w.notes.push(`the change: ${await w.change(b, 'second-password')}`);
    await w.enter(a, 'second-password');
    for (const d of [a, b, a]) await w.sync(d);
    const seen = await all(w, [a, b], ['Old']);
    for (const [i, d] of [a, b].entries()) {
      const { Old } = await w.tasks(d);
      if (Old !== 30) seen[i].push(`Old has ${Old} min, not 30`);
    }
    return seen;
  },

  // ---- The second attack on way B, after its repairs. The numbers are the reader's.
  async w06(w) {
    w.right =
      'A phone was used for a week without sync and has three tasks. It signs in to the account. The tasks of both are on both.';
    const [a, , account] = await w.two();
    const c = await w.device('C');
    await w.run(c, 'project', 'Private');
    for (const n of ['Mum', 'Dentist', 'Tyres']) await w.run(c, 'add', n, 'Private');
    await c.connect(account);
    for (const d of [c, a, c]) await w.sync(d);
    await w.copies([c], ['Mum', 'Dentist', 'Tyres']);
    return all(w, [a, c], ['Old', 'Mum', 'Dentist', 'Tyres']);
  },
  async w08(w) {
    w.right =
      'Both add a line to the same notes. Both lines are there, or somebody is told that a text was replaced, or a copy is kept.';
    const [a, b] = await w.two();
    await w.run(a, 'notes', 'Old', 'first line');
    for (const d of [a, b]) await w.sync(d);
    await w.run(a, 'notes', 'Old', 'first line, from the computer');
    await w.run(b, 'notes', 'Old', 'first line, from the phone');
    await w.sync(a);
    await w.sync(b);
    await wait(1500);
    const told = [];
    for (const d of [a, b]) {
      if (d === a) await w.sync(a);
      const said = await w.shown(d);
      w.notes.push(`${d.name} shows "${said}"`);
      if (/Old/.test(said)) told.push(d.name);
    }
    const texts = [];
    for (const d of [a, b])
      texts.push(
        await d.page.evaluate(
          async (id) => (await referee.state()).tasks.entities[id].notes,
          w.ids.Old,
        ),
      );
    w.notes.push(`notes: ${texts.join(' | ')}`);
    const isBoth = texts.every((t) => t.includes('computer') && t.includes('phone'));
    return [
      ['A', ...(texts[0] === texts[1] ? [] : ['the notes differ'])],
      ['B', ...(isBoth || told.length ? [] : ['one text is gone without a word'])],
    ];
  },
  async w13(w) {
    w.right =
      "Somebody deletes the account's sync data on the server. All three devices keep their tasks and what wasn't sent, and agree.";
    const [a, b, account] = await w.two();
    const c = await w.device('C');
    await c.connect(account);
    await w.sync(c);
    await w.run(c, 'add', 'Unsent', 'Work');
    const answer = await fetch(`${SERVER}/api/sync/data`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${account.token}` },
    });
    w.notes.push(`deleted: ${answer.status}`);
    for (const d of [b, c, a, b, c]) await w.sync(d);
    await w.run(a, 'add', 'Afterwards', 'Work');
    for (const d of [a, b, c, a]) await w.sync(d);
    await w.copies([c], ['Unsent']);
    return all(w, [a, b, c], ['Old', 'Unsent', 'Afterwards']);
  },
  async w14(w) {
    w.right =
      'The computer renames a task, the phone renames it later without a network. Then the computer changes the password. The later name counts.';
    const [a, b] = await w.two();
    await w.run(a, 'rename', 'Old', 'Name from nine');
    await w.sync(a);
    await w.run(b, 'rename', 'Old', 'Name from ten');
    await w.change(a, 'second-password');
    await w.enter(b, 'second-password');
    for (const d of [b, a, b]) await w.sync(d);
    await w.copies([a, b], ['Name from ten']);
    return all(w, [a, b], ['Name from ten']);
  },
  async w15(w) {
    w.right =
      'A new phone without an archive decides that its own data counts. Then the old computer syncs, and a third device joins. All have the same tasks and the same archive.';
    const [a, , account] = await w.two();
    for (const n of ['Archived 1', 'Archived 2']) {
      await w.run(a, 'add', n, 'Work');
      await w.run(a, 'putAway', n);
    }
    await w.sync(a);
    const c = await w.device('C');
    c.wantsOwn = true;
    await w.run(c, 'project', 'Private');
    await w.run(c, 'add', 'Mum', 'Private');
    await c.connect(account);
    await w.sync(c);
    c.wantsOwn = false;
    // The first try of this scene took the server's data instead, and so played nothing.
    if (!('Mum' in (await w.tasks(c))))
      throw new Error('the phone did not get its choice');
    await w.sync(a);
    const d4 = await w.device('D');
    await d4.connect(account);
    for (const d of [d4, a, c, d4]) await w.sync(d);
    const seen = [];
    for (const d of [c, a, d4])
      seen.push([
        d.name,
        Object.keys(await w.tasks(d))
          .sort()
          .join(),
        (await w.archived(d)).sort().join(),
      ]);
    w.notes.push(
      seen.map((x) => `${x[0]}: ${x[1]} / archive ${x[2] || 'empty'}`).join('; '),
    );
    const [first] = seen;
    return seen.map(([name, tasks, archive]) => [
      name,
      ...(tasks === first[1] ? [] : ['other tasks than the phone']),
      ...(archive === first[2] ? [] : ['another archive than the phone']),
    ]);
  },
  async w17(w) {
    w.right =
      'Finished tasks are put away while much that is new comes in, at eight different moments. Each of them is in the archive, and in no list.';
    const [a, b] = await w.two();
    const names = Array.from({ length: 8 }, (_, i) => `Finished ${i}`);
    for (const n of names) await w.run(a, 'add', n, 'Work');
    for (const n of names) await w.run(a, 'done', n);
    await w.sync(a);
    await w.sync(b);
    const seen = [];
    for (const [i, n] of names.entries()) {
      await b.page.evaluate(
        async ([ids, k]) => {
          for (let j = 0; j < 60; j++)
            await verbs.run(ids, 'add', [`Job ${k}-${j}`, 'Work']);
        },
        [w.ids, i],
      );
      await w.sync(b);
      const down = a.proxy.count.down;
      const from = Date.now();
      const syncing = w.sync(a);
      while (a.proxy.count.down - down < 3000 && Date.now() - from < 5000) await wait(2);
      await wait([0, 10, 25, 50, 80, 120, 200, 350][i]);
      await a.page.evaluate(([ids, x]) => verbs.run(ids, 'putAway', [x]), [w.ids, n]);
      await syncing;
      // Nothing new from others: only what is here is sent.
      await w.sync(a);
      const isThere = (await w.archived(a)).includes(n);
      const isListed = n in (await w.tasks(a));
      if (!isThere || isListed)
        seen.push(
          `${n}: archive ${isThere ? 'yes' : 'no'}, list ${isListed ? 'yes' : 'no'}`,
        );
    }
    await w.sync(b);
    const onB = await w.archived(b);
    return [
      ['A', ...seen],
      [
        'B',
        ...names.filter((n) => !onB.includes(n)).map((n) => `${n} is not in the archive`),
      ],
    ];
  },

  // ---- The attack on field sync after its repairs. The numbers are the reader's.
  async y03(w) {
    w.right =
      'Both write in the same project note. Both texts are there, or somebody is told that one was replaced.';
    const [a, b] = await w.two();
    await w.run(a, 'note', 'Plan', 'Work', 'first line');
    for (const d of [a, b]) await w.sync(d);
    await w.run(a, 'editNote', 'Plan', 'first line, from the computer');
    await w.run(b, 'editNote', 'Plan', 'first line, from the phone');
    await w.sync(b);
    return w.bothOrTold([a, b], (d) =>
      d.page.evaluate(
        async (id) => (await referee.state()).note.entities[id].content,
        w.ids.Plan,
      ),
    );
  },
  async y04(w) {
    w.right =
      "The phone writes in a task's notes without a network. The computer syncs, then writes in the same notes without a network. The phone syncs first. Both texts are there, or somebody is told that one was replaced.";
    const [a, b] = await w.two();
    await w.run(a, 'notes', 'Old', 'first line');
    for (const d of [a, b]) await w.sync(d);
    await w.run(b, 'notes', 'Old', 'first line, from the phone');
    await w.sync(a);
    await w.run(a, 'notes', 'Old', 'first line, from the computer');
    await w.sync(b);
    return w.bothOrTold([a, b], (d) =>
      d.page.evaluate(
        async (id) => (await referee.state()).tasks.entities[id].notes,
        w.ids.Old,
      ),
    );
  },
  async y06(w) {
    w.right =
      'Both devices get a version with a new setting that is on. Then something new comes from the other device. The setting is still on, on both.';
    if (!process.env.OLDER) throw new Error('OLDER: the folder of the version before');
    const account = await createAccount(
      `upd-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    );
    const own = {};
    const device = async (name) => {
      own[name] = await serveApp(process.env.OLDER);
      const d = await Device.make(browser, name, { app: own[name].url });
      await d.open((w.t += 60_000));
      w.devices.push(d);
      return d;
    };
    const setting = (d) =>
      d.page.evaluate(
        async () => (await referee.state()).globalConfig.keyboard.taskIndent ?? 'missing',
      );
    const a = await device('A');
    await w.run(a, 'project', 'Work');
    await w.run(a, 'add', 'Old', 'Work');
    await a.connect(account, true);
    await w.sync(a);
    const b = await device('B');
    await b.connect(account);
    await w.sync(b);
    if ((await setting(a)) !== 'missing')
      throw new Error('the older version has the setting');
    for (const d of [a, b]) {
      await d.shut();
      own[d.name].use(dir);
      await d.open((w.t += 60_000));
      await d.firstSync();
    }
    w.notes.push(`after the update: ${await setting(a)}, ${await setting(b)}`);
    await w.run(b, 'add', 'News', 'Work');
    for (const d of [b, a]) await w.sync(d);
    await w.run(a, 'add', 'More news', 'Work');
    for (const d of [a, b]) await w.sync(d);
    const now = [await setting(a), await setting(b)];
    w.notes.push(`after news: ${now}`);
    return [a, b].map((d, i) => [
      d.name,
      ...(now[i] === 'missing' ? ['the setting is gone'] : []),
    ]);
  },
  async y12(w) {
    w.right =
      'The whole app is copied to a second computer, as when a phone is moved to a new one. Both go on, with 30 and 60 minutes on the same task. It has 90.';
    const [a, b] = await w.two();
    const c = await w.twin(a, 'C');
    if (!('Old' in (await w.tasks(c)))) throw new Error('the copy did not work');
    await w.run(a, 'work', 'Old', 30);
    await w.run(c, 'work', 'Old', 60);
    for (const d of [a, c, a, c, b]) await w.sync(d);
    const seen = [];
    for (const d of [a, b, c]) {
      const { Old } = await w.tasks(d);
      seen.push([d.name, ...(Old === 90 ? [] : [`Old has ${Old} min, not 90`])]);
    }
    return seen;
  },
  async y13(w) {
    w.right =
      "A daily task. The computer is used for three days, the laptop isn't. On the fourth the laptop makes today's copy without a network, it is done and put away, and then it syncs. The copy stays away.";
    const midnight = new Date();
    midnight.setHours(0, 0, 0, 0);
    midnight.setDate(midnight.getDate() - 9);
    const at = (day, hour) => {
      const d = new Date(midnight);
      d.setDate(d.getDate() + day);
      return d.getTime() + hour * 3_600_000;
    };
    w.t = at(0, 20);
    const account = await createAccount(
      `day-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    );
    const a = await w.device('A');
    await w.run(a, 'project', 'Work');
    await w.run(a, 'add', 'Call', 'Work');
    await w.run(a, 'repeat', 'daily', 'Call');
    await w.run(a, 'done', 'Call');
    await a.connect(account, true);
    await w.sync(a);
    const b = await w.device('B');
    await b.connect(account);
    await w.sync(b);
    await b.shut();
    for (const day of [1, 2, 3]) {
      w.t = at(day, 8);
      await a.setTime(w.t);
      await a.page.evaluate(() => verbs.tick());
      await wait(4000);
      await w.sync(a);
    }
    await a.shut();
    w.t = at(4, 7.5);
    b.proxy.isDown = true;
    await b.open(w.t);
    await wait(12_000);
    const look = () =>
      b.page.evaluate(async (id) => {
        const copy = `rpt_${id}_${verbs.day(0)}`;
        const s = await referee.state();
        return { isListed: !!s.tasks.entities[copy], copy };
      }, w.ids.daily);
    w.notes.push(`before: ${JSON.stringify(await look())}`);
    await w.run(b, 'putAway', 'daily@0');
    if ((await look()).isListed) throw new Error("today's copy could not be put away");
    b.proxy.isDown = false;
    await w.sync(b);
    const seen = [];
    for (let i = 1; i < 4; i++) {
      await wait(2500);
      const { isListed } = await look();
      if (isListed) seen.push(`it is in the list again, look ${i}`);
      if (i === 2) await w.sync(b);
    }
    const isArchived = await b.page.evaluate(async (id) => {
      const { archiveYoung, archiveOld } = await referee
        .get('snapshot')
        .getStateSnapshotAsync();
      const copy = `rpt_${id}_${verbs.day(0)}`;
      return [archiveYoung, archiveOld].some((x) => !!x.task.entities[copy]);
    }, w.ids.daily);
    if (!isArchived) seen.push('it is not in the archive');
    return [['B', ...seen]];
  },
  async y14(w) {
    w.right =
      'The phone deletes all tasks by mistake, and that reaches the computer. "Restore from history" brings them back, on both.';
    const [a, b] = await w.two();
    const names = ['One', 'Two', 'Three'];
    for (const n of names) await w.run(a, 'add', n, 'Work');
    for (const d of [a, b]) await w.sync(d);
    for (const n of names) await w.run(b, 'remove', n);
    for (const d of [b, a]) await w.sync(d);
    const points = await a.page
      .evaluate(() => referee.get('restore').getRestorePoints())
      .catch((e) => (w.notes.push(String(e.message).slice(0, 160)), []));
    w.notes.push(`${points.length} points in the history`);
    for (const p of points.slice(0, 6)) {
      const said = await a.page
        .evaluate((seq) => referee.get('restore').restoreToPoint(seq), p.serverSeq)
        .then(() => 'restored')
        .catch((e) => String(e.message).slice(0, 120));
      const has = await w.tasks(a);
      w.notes.push(`${p.type ?? ''} ${p.serverSeq}: ${said}, ${Object.keys(has).join()}`);
      if (names.every((n) => n in has)) break;
    }
    for (const d of [a, b, a]) await w.sync(d);
    return all(w, [a, b], names);
  },
  async y15(w) {
    w.right =
      'A new phone joins a large account, and the network is gone after the first big part. What it shows by then is in its project, or it shows nothing yet. With a network again, all is there.';
    const [a, , account] = await w.two();
    for (let i = 0; i < 13; i++)
      await a.page.evaluate(
        async ([ids, n]) => {
          for (let k = 0; k < 100; k++)
            await verbs.run(ids, 'add', [`Job ${n}-${k}`, 'Work']);
        },
        [w.ids, i],
      );
    await w.run(a, 'editProject', 'Work', { title: 'Office' });
    await w.sync(a);
    const c = await w.device('C');
    let isCut = false;
    await c.page.route('**/api/**', async (r) => {
      if (isCut) return r.abort();
      const answer = await r.fetch();
      const body = await answer.body();
      if (r.request().url().includes('sync') && body.length > 20_000) isCut = true;
      return r.fulfill({ response: answer, body });
    });
    await c.connect(account);
    await w.sync(c);
    await wait(1500);
    const look = () =>
      c.page.evaluate(async (id) => {
        const s = await referee.state();
        const jobs = Object.values(s.tasks.entities).filter((t) => /^Job /.test(t.title));
        return [
          jobs.length,
          jobs.filter((t) => t.projectId !== id || !s.projects.entities[id]).length,
        ];
      }, w.ids.Work);
    const [shown, astray] = await look();
    w.notes.push(`cut ${isCut}: ${shown} tasks shown, ${astray} not in their project`);
    if (!isCut) throw new Error('nothing was cut off');
    await c.page.unroute('**/api/**');
    for (const d of [c, a, c]) await w.sync(d);
    const [later, stillAstray] = await look();
    w.notes.push(`later ${later}, ${stillAstray} not in their project`);
    return [
      [
        'C',
        ...(astray ? [`${astray} of ${shown} tasks are shown in the wrong place`] : []),
        ...(later === 1300 && !stillAstray ? [] : ['not all is there in the end']),
      ],
    ];
  },
  async y18(w) {
    w.right =
      "Somebody deletes the account's data on the server. The phone, with an unsent task, asks, and the network is gone after the first answer. The computer syncs, then the phone. Nothing is lost.";
    const [a, b, account] = await w.two();
    await w.run(b, 'add', 'Unsent', 'Work');
    const answer = await fetch(`${SERVER}/api/sync/data`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${account.token}` },
    });
    w.notes.push(`deleted: ${answer.status}`);
    if (!answer.ok) throw new Error('the server did not delete');
    let nr = 0;
    await b.page.route('**/api/**', (r) => (nr++ ? r.abort() : r.continue()));
    await w.sync(b);
    w.notes.push(`the phone asked ${nr} times`);
    await b.page.unroute('**/api/**');
    for (const d of [a, b, a, b]) await w.sync(d);
    await w.copies([b], ['Unsent']);
    return all(w, [a, b], ['Old', 'Unsent']);
  },
};

const wanted = Object.entries(SCENES).filter(
  ([k]) => !only || only.split(',').includes(k),
);
const one = async ([id, play]) => {
  const w = new World();
  let line;
  try {
    const seen = await play(w);
    const bad = seen.filter((x) => x.length > 1);
    line = bad.length ? `WRONG ${bad.map((x) => x.join(': ')).join('; ')}` : 'right';
  } catch (e) {
    line = `CRASHED ${String(e.message).slice(0, 300)}`;
  }
  const events = w.devices.flatMap((d) =>
    d.events.map((e) => `${d.name} ${e.slice(0, 110)}`),
  );
  console.log(
    `${id} ${line}\n   ${w.right ?? ''}\n   ${[...w.notes, ...events].join(' | ')}`,
  );
  for (const d of w.devices) await d.close().catch(() => undefined);
};
const queue = [...wanted];
await Promise.all(
  [0, 1].map(async () => {
    while (queue.length) await one(queue.shift());
  }),
);
process.exit(0);
