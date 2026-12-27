// What no scripted day has, in real browsers with the real server:
//   node tools/simple-sync/checks.mjs [--only=typing,killed] [--engine=simple|today]
// It needs the build and the server, see tools/simple-sync/README.md.
import { gunzipSync, gzipSync } from 'node:zlib';
import {
  createAccount,
  Device,
  launch,
  serveApp,
  sql,
} from '../field-sync/lib/bench.mjs';

const option = (name, fallback) =>
  process.argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? fallback;
const engine = option('engine', 'simple');
const only = option('only', '').split(',').filter(Boolean);
const app = await serveApp(engine);
const browser = await launch();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let n = 0;

/** Everything a person sees, and what still waits to be sent. */
const seen = (d) =>
  d.page.evaluate(async () => {
    const all = await bench.seen(1);
    return JSON.parse(JSON.stringify(all));
  });
const waiting = (d) =>
  d.page.evaluate(async () => (await bench.services.rows().getUnsynced()).length);
const root = (d, path) =>
  d.page.evaluate(
    (p) =>
      new Promise((resolve) => {
        bench.services
          .store()
          .subscribe((s) => resolve(p.split('.').reduce((x, k) => x?.[k], s)))
          .unsubscribe();
      }),
    path,
  );
const task = (d, id) => root(d, `tasks.entities.${id}`);
const add = (d, id, more = {}) =>
  d.page.evaluate(
    ([taskId, extra]) => {
      const base = bench.services.task().createNewTaskWithDefaults({ title: taskId });
      bench.services.store().dispatch(
        bench.actions.addTask({
          task: { ...base, id: taskId, projectId: 'INBOX_PROJECT', ...extra },
          workContextId: extra.projectId ?? 'INBOX_PROJECT',
          workContextType: 'PROJECT',
          isAddToBacklog: false,
          isAddToBottom: true,
        }),
      );
      return bench.flush();
    },
    [id, more],
  );
const set = (d, id, changes) =>
  d.page.evaluate(
    ([taskId, c]) => {
      bench.services
        .store()
        .dispatch(bench.actions.updateTask({ task: { id: taskId, changes: c } }));
      return bench.flush();
    },
    [id, changes],
  );
const withSubs = (d, id, name) =>
  d.page.evaluate(
    async ([taskId, call]) => {
      const t = await bench.services.task().getByIdWithSubTaskData$(taskId);
      const value = await new Promise((r) => t.subscribe(r).unsubscribe());
      if (call === 'archive') await bench.services.archive().moveToArchive([value]);
      else bench.services.store().dispatch(bench.actions.deleteTask({ task: value }));
      return bench.flush();
    },
    [id, name],
  );

const equal = async (a, b, say) => {
  const differences = await a.page.evaluate(
    ([x, y]) => bench.compare(x, y),
    [await seen(a), await seen(b)],
  );
  const real = differences.filter(([k]) => !/^(session)/.test(k));
  if (real.length) say(`devices differ: ${JSON.stringify(real).slice(0, 400)}`);
};

/** Two devices in one account that have the same tasks. */
const pair = async (names = ['A', 'B'], { isConnected = true } = {}) => {
  const account = await createAccount(`check-${process.pid}-${++n}`);
  const devices = [];
  for (const name of names) {
    const d = await Device.open(browser, name, { app: app.url });
    devices.push(d);
    if (!isConnected) continue;
    await d.connect(account);
    if (name === names[0]) for (const id of ['t1', 't2', 't3']) await add(d, id);
    await d.sync();
  }
  return { account, devices, a: devices[0], b: devices[1] };
};

const CHECKS = {
  async typing(say) {
    const { a, b } = await pair();
    for (let i = 0; i < 60; i++) await set(b, 't2', { notes: `from B ${i}` });
    for (let i = 0; i < 40; i++) await add(b, `b${i}`);
    await b.sync();
    await a.page.evaluate(() => bench.services.task().setCurrentId('t3'));
    // Types a title letter by letter, and tracks time, while the news come in.
    const typing = a.page.evaluate(async () => {
      let text = '';
      for (let i = 0; i < 120; i++) {
        text += String.fromCharCode(97 + (i % 26));
        bench.services
          .store()
          .dispatch(
            bench.actions.updateTask({ task: { id: 't1', changes: { title: text } } }),
          );
        await new Promise((r) => setTimeout(r, 4));
        let now;
        bench.services
          .store()
          .subscribe((s) => (now = s.tasks.entities.t1.title))
          .unsubscribe();
        if (now !== text) return `after ${i} letters the screen shows ${now}`;
      }
      return '';
    });
    await a.sync();
    const lost = await typing;
    if (lost) say(lost);
    if ((await root(a, 'tasks.currentTaskId')) !== 't3')
      say('t3 is not tracked any more');
    await a.sync();
    await b.sync();
    if ((await task(b, 't1')).title.length !== 120) say('B does not have the title');
    if (!(await task(a, 'b39'))) say('A does not have the news');
    await equal(a, b, say);
  },

  /** The page is gone at the n-th place of a sync that gets news and sends own changes. */
  async killed(say) {
    for (let at = 1; at < 12; at++) {
      const { a, b } = await pair();
      await set(b, 't1', { title: 'from B' });
      await add(b, 'b1');
      await b.sync();
      await set(a, 't2', { notes: 'from A' });
      await add(a, 'a1');
      await withSubs(a, 't3', 'archive');
      const place = await a.page.evaluate(
        (count) =>
          new Promise((resolve) => {
            let left = count;
            globalThis.simpleSyncAt = (where) =>
              --left > 0 ? undefined : (resolve(where), new Promise(() => undefined));
            bench.sync('full').then(
              () => resolve(''),
              () => resolve(''),
            );
          }),
        at,
      );
      if (!place) return void console.log(`   ${at - 1} places`);
      await a.page.reload();
      await a.ready();
      for (const [id, field, value] of [
        ['t2', 'notes', 'from A'],
        ['a1', 'title', 'a1'],
      ])
        if ((await task(a, id))?.[field] !== value) say(`${at} ${place}: ${id} lost`);
      await a.sync();
      await b.sync();
      await a.sync();
      for (const [d, id, field, value] of [
        [a, 't1', 'title', 'from B'],
        [b, 't2', 'notes', 'from A'],
        [b, 'a1', 'title', 'a1'],
        [a, 'b1', 'title', 'b1'],
      ])
        if ((await task(d, id))?.[field] !== value)
          say(`${at} ${place}: ${d.name} ${id} ${field} is not there`);
      if (await task(b, 't3')) say(`${at} ${place}: t3 is not in the archive of B`);
      await equal(a, b, (x) => say(`${at} ${place}: ${x}`));
      if (await waiting(a)) say(`${at} ${place}: something is left to send`);
      await a.close();
      await b.close();
    }
  },

  /** Both have tasks of their own before they meet. With a backup in between, somebody asks. */
  async meeting(say) {
    for (const choice of ['both', 'theirs', 'mine']) {
      const { account, a, b } = await pair(['A', 'B'], { isConnected: false });
      await add(a, 'onA');
      await add(b, 'onB');
      if (choice !== 'both')
        for (const k of ['backup', 'restore'])
          await a.page.evaluate((x) => bench.act({ t: 0, act: { k: x } }, false), k);
      await a.connect(account);
      await a.sync();
      await b.connect(account);
      if (choice === 'mine')
        b._answer = async (isOver) => {
          while (!isOver()) {
            await sleep(200);
            const open = b.page.locator('mat-dialog-container').last();
            if (!(await open.count())) continue;
            const buttons = await open.locator('button').allInnerTexts();
            if (option('show')) console.log('   ', buttons.join(' | '));
            await open
              .locator('input[type=radio]')
              .last()
              .check({ timeout: 1000, force: true })
              .catch(() => undefined);
            await open
              .locator('button')
              .filter({ hasText: /remove the account|replace|continue|yes|ok/i })
              .last()
              .click({ timeout: 1000, force: true })
              .catch(() => undefined);
          }
        };
      const said = await b.sync();
      await b.sync();
      await a.sync();
      const has = await Promise.all(
        [a, b].flatMap((d) => ['onA', 'onB'].map((id) => task(d, id))),
      );
      const what = has.map((t) => (t ? 1 : 0)).join('');
      const want = { both: '1111', mine: '0101', theirs: '1010' }[choice];
      if (what !== want) say(`${choice}: ${what}, not ${want} (${said}) ${b.events}`);
      if (!b.events.length && choice === 'theirs') say('nobody was asked');
      await equal(a, b, say);
    }
  },

  /** An account without anything, and a device with a lot. */
  async first(say) {
    const { account, a, b } = await pair(['A', 'B'], { isConnected: false });
    await add(a, 'old');
    await withSubs(a, 'old', 'archive');
    await add(a, 'live');
    await a.connect(account);
    await a.sync();
    await b.connect(account);
    await b.sync();
    if (!(await task(b, 'live'))) say('live is missing');
    await equal(a, b, say);
  },

  async backup(say) {
    const { a, b } = await pair();
    await a.page.evaluate(() => bench.act({ t: 0, act: { k: 'backup' } }, false));
    await set(a, 't1', { title: 'after the backup' });
    await a.sync();
    await b.sync();
    await set(b, 't2', { title: 'B did not send this' });
    await a.page.evaluate(() => bench.act({ t: 0, act: { k: 'restore' } }, false));
    await a.sync();
    await b.sync();
    if (!b.events.length) say('nobody asked B about its change');
    await set(b, 't3', { title: 'new after it' });
    await b.sync();
    await a.sync();
    if ((await task(b, 't1')).title !== 't1') say('B has not what was restored');
    if ((await task(a, 't3')).title !== 'new after it') say('A misses a new change');
    await equal(a, b, say);
  },

  /** One of three changes is refused, and never comes through. */
  async refused(say) {
    const { a, b } = await pair();
    await set(a, 't1', { title: 'bad' });
    await set(a, 't2', { title: 'good' });
    let isRefusing = true;
    let count = 0;
    // The server judges what it can see: here an operation without its entry.
    a.proxy.change = (url, sent) => {
      if (!url.startsWith('/api/sync/ops')) return sent;
      const body = JSON.parse(gunzipSync(sent));
      const bad = body.ops.find((op) => op.entityId === 't1');
      if (bad) count++;
      if (bad && isRefusing) bad.entityId = '';
      return gzipSync(JSON.stringify(body));
    };
    await a.sync();
    await a.sync();
    await b.sync();
    if ((await task(b, 't2')).title !== 'good') say('the good one did not arrive');
    if ((await task(a, 't1')).title !== 'bad') say('it is gone from A');
    isRefusing = false;
    await set(a, 't3', { title: 'later' });
    await a.sync();
    await b.sync();
    if ((await task(b, 't3')).title !== 'later') say('nothing goes any more');
    if (count !== 1) say(`it was sent ${count} times`);
    if ((await task(b, 't1')).title !== 't1') say('it arrived all the same');
    await a.restart();
    await a.sync();
    if ((await task(a, 't1')).title !== 'bad') say('it is gone from A after a restart');
  },

  async restored(say) {
    const { a, b } = await pair();
    await withSubs(a, 't1', 'archive');
    await a.sync();
    await b.sync();
    if (await task(b, 't1')) say('not archived on B');
    await b.page.evaluate(async () => {
      const archive = bench.services.archive();
      const t = await archive.getByIdFromEverywhere('t1');
      archive.restoreTask(t, []);
      return bench.flush();
    });
    await set(a, 't2', { title: 'meanwhile' });
    await a.sync();
    await b.sync();
    await a.sync();
    if (!(await task(a, 't1'))) say('A does not have it back');
    await equal(a, b, say);
  },

  /** Deleted, news come in, and only then undone. */
  async undone(say) {
    const { a, b } = await pair();
    await withSubs(a, 't1', 'delete');
    await add(b, 'b1');
    await withSubs(b, 't2', 'delete');
    await b.sync();
    await a.sync();
    await a.page.evaluate(() => {
      const last = bench.actions.lastDeleted();
      if (last) bench.services.store().dispatch(bench.actions.restoreDeletedTask(last));
      return bench.flush();
    });
    await a.sync();
    await b.sync();
    for (const d of [a, b]) {
      if (!(await task(d, 't1'))) say(`${d.name}: t1 is not back`);
      if (await task(d, 't2')) say(`${d.name}: t2 came back`);
    }
    await equal(a, b, say);
  },

  async project(say) {
    const { a, b } = await pair();
    const id = await a.page.evaluate(() =>
      bench.services.project().add({ title: 'P', id: 'P1' }),
    );
    await add(a, 'inP', { projectId: id });
    await a.sync();
    await b.sync();
    await add(b, 'newInP', { projectId: id });
    await set(b, 'inP', { title: 'changed on B' });
    await a.page.evaluate(async (projectId) => {
      let p;
      bench.services
        .store()
        .subscribe((s) => (p = s.projects.entities[projectId]))
        .unsubscribe();
      await bench.services.project().remove(p);
      return bench.flush();
    }, id);
    await a.sync();
    await b.sync();
    await a.sync();
    if (!(await task(a, 'newInP'))) say('what A had not seen is gone');
    await equal(a, b, say);
  },

  /** The second one only says that the app is open already. */
  async tabs(say) {
    const { a, b } = await pair();
    const second = await a.context.newPage();
    await second.goto(app.url);
    await sleep(3000);
    await set(a, 't1', { title: 'first tab' });
    await a.sync();
    await set(b, 't2', { title: 'from B' });
    await b.sync();
    await a.sync();
    await second.close();
    await b.sync();
    await a.restart();
    if ((await task(a, 't1')).title !== 'first tab') say('the title is gone');
    await equal(a, b, say);
  },

  async password(say) {
    const { account, a, b } = await pair();
    await set(b, 't2', { title: 'B did not send this' });
    await a.page.evaluate(() => bench.services.password().changePassword('another one'));
    await set(a, 't1', { title: 'with the new one' });
    await a.sync();
    await b.connect(account, 'another one');
    await b.sync();
    await a.sync();
    if ((await task(a, 't2')).title !== 'B did not send this') say('B lost its change');
    if ((await task(b, 't1')).title !== 'with the new one') say('B is behind');
    await equal(a, b, say);
  },

  /**
   * A device replaces the whole account, and that fails or its answer gets lost. Later
   * another device works on. What it did stays, and nobody is asked without a reason.
   */
  async replaced(say) {
    const big = (req) => req.url.startsWith('/api/sync/snapshot');
    for (const how of ['force', 'backup', 'moving', 'password', 'emptied'])
      for (const fault of ['fails', 'lost']) {
        const isNew = how === 'moving';
        const { account, a, b } = await pair(['A', 'B'], { isConnected: !isNew });
        const act = (k) =>
          a.page.evaluate((x) => bench.act({ t: 0, act: { k: x } }, false), k);
        const no = (x) => say(`${how}, ${fault}: ${x}`);
        if (isNew) await add(a, 't1');
        if (how === 'backup' || isNew) await act('backup');
        await set(a, 't1', { title: 'mine' });
        if (!isNew) await a.sync();
        if (how === 'backup' || isNew) await act('restore');
        else await set(a, 't2', { title: 'mine, not sent' });
        const right = how === 'backup' || isNew ? 't1' : 'mine';
        if (isNew) await a.connect(account);
        if (how === 'emptied')
          sql(
            `begin; delete from operations where user_id=${account.userId}; update user_sync_state set snapshot_data=null, last_snapshot_seq=null, latest_full_state_seq=null, latest_state_replacement_seq=null where user_id=${account.userId}; commit`,
          );
        if (fault === 'lost') a.proxy.loseAnswer = big;
        else
          a.proxy.answer = async (req) => {
            if (!big(req)) return undefined;
            req.socket.destroy();
            return new Promise(() => undefined);
          };
        if (how === 'force')
          await a.page
            .evaluate(() => bench.services.sync().forceUpload())
            .catch(() => undefined);
        else if (how === 'password')
          await a.page
            .evaluate(() => bench.services.password().changePassword('another one'))
            .catch(() => undefined);
        else await a.sync();
        a.proxy.loseAnswer = a.proxy.answer = undefined;
        a.events.length = 0;
        // The app is closed and opened again, as it would be the next day.
        await a.restart();
        if (how === 'emptied') {
          // What was there before has to go along with it.
          await set(a, 't3', { title: 'after it failed' });
          await a.sync();
          const c = await Device.open(browser, 'C', { app: app.url });
          await c.connect(account);
          await c.sync();
          for (const [id, title] of [
            ['t1', 'mine'],
            ['t2', 'mine, not sent'],
            ['t3', 'after it failed'],
          ])
            if ((await task(c, id))?.title !== title) no(`a new device misses ${title}`);
        }
        const isOther = how === 'password' && fault === 'lost';
        if (isNew || isOther)
          await b.connect(account, isOther ? 'another one' : undefined);
        await b.sync();
        await add(b, 'later');
        await b.sync();
        if (isOther) await a.connect(account, 'another one');
        for (const d of [a, b, a]) await d.sync();
        for (const d of [a, b]) {
          if (!(await task(d, 'later'))) no(`${d.name} does not have what came later`);
          const { title } = (await task(d, 't1')) ?? {};
          // Whoever was asked took what the account has.
          if (title !== right && !a.events.length) no(`${d.name} shows ${title}`);
        }
        const isAsked = a.events.some((e) => /dialog/.test(e));
        if (isAsked && (fault === 'lost' || how === 'password' || how === 'force'))
          no(`asked: ${a.events}`);
        await equal(a, b, no);
      }
  },

  /** The server lost everything, or was put back to an earlier hour. */
  async emptied(say) {
    for (const from of [0, 2]) {
      const { account, a, b } = await pair();
      const user = `where user_id=${account.userId}`;
      sql(
        `begin; delete from operations ${user} and server_seq>${from}; update user_sync_state set last_seq=${from}, snapshot_data=null, last_snapshot_seq=null, latest_full_state_seq=null, latest_state_replacement_seq=null ${user}; commit`,
      );
      await set(a, 't2', { title: 'after it' });
      await a.sync();
      await a.sync();
      await b.sync();
      const [onA, onB] = [await task(a, 't2'), await task(b, 't2')];
      if (from === 0 && onA?.title !== 'after it') say('A lost what was on the screen');
      if (from && !a.events.length) say('nobody was asked');
      if (onA?.title !== onB?.title) say(`${from}: ${onA?.title}, ${onB?.title}`);
      await equal(a, b, (x) => say(`${from}: ${x}`));
    }
  },

  /** Nothing is done twice, and nobody answers what the other one did. */
  async quiet(say) {
    const { account, a, b } = await pair();
    const rows = () =>
      Number(sql(`select count(*) from operations where user_id=${account.userId}`));
    await a.page.evaluate(() => (globalThis.__SP_E2E_BLOCK_AUTO_SYNC = false));
    await set(a, 't1', { isDone: true, doneOn: Date.now() });
    await withSubs(a, 't1', 'archive');
    await set(b, 't2', { title: 'x', dueDay: '2026-12-31' });
    for (const d of [a, b, a, b]) await d.sync();
    const before = rows();
    for (let i = 0; i < 4; i++) for (const d of [a, b]) await d.sync();
    await sleep(2500);
    for (const d of [a, b]) await d.sync();
    if (rows() !== before) say(`${rows() - before} changes without anybody doing them`);
    await equal(a, b, say);
  },
};

let failures = 0;
for (const [name, check] of Object.entries(CHECKS)) {
  if (only.length && !only.includes(name)) continue;
  const said = [];
  await Promise.race([
    check((x) => said.push(x)),
    sleep(240_000).then(() => said.push('takes too long')),
  ]).catch((e) => said.push(`stopped: ${String(e?.stack ?? e).slice(0, 700)}`));
  for (const context of browser.contexts()) await context.close();
  failures += said.length ? 1 : 0;
  console.log(said.length ? '✗' : '✓', name, ...said.map((x) => `\n   ${x}`));
}
await browser.close();
process.exit(failures ? 1 : 0);
