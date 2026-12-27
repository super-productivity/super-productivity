// What no day contains: passwords, a backup, another account, an app closed while its own
// changes are done again. What is right was written down before any way played it.
//   node tools/referee/account.mjs <app> [scene,scene]
import { gunzipSync } from 'node:zlib';
process.env.TZ ??= 'Europe/Berlin';
const { Device, launch, serveApp, createAccount } = await import('./lib/device.mjs');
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
