// An account of more than one page (1,000 rows) is replaced by another device's data ("use this device's
// data"), and the device that gets it is interrupted after each page. Played in the running app (real
// browser, encryption, IndexedDB, server with Postgres). How to start it: README.md beside this file.
//   node replaced.mjs [part of a scene's name] [out.jsonl]      BENCH_DIR=.tmp/bench-other for another build
//   LIVE=30 OLD=5 for a small account, DIARY=1 also asks the own test's diary
import { appendFileSync } from 'node:fs';
const LIB = `${process.env.FIELD}/tools/field-sync/lib/bench.mjs`;
const { createAccount, Device, launch, serveApp } = await import(LIB);
// DIARY=1: with the diary of the self-test on each device, compared at the end as the maintainer would do it.
const withDiary = !!process.env.DIARY;
const { judge } = await import(LIB.replace('lib/bench.mjs', 'own-test/judge.mjs'));

const only = process.argv[2] ?? '';
const out = process.argv[3];
const LIVE = Number(process.env.LIVE ?? 1700);
const OLD = Number(process.env.OLD ?? 500);
const app = await serveApp('field');
const browser = await launch();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const INBOX = 'INBOX_PROJECT';
const act = (d, a) => d.page.evaluate((x) => bench.act({ t: 1, act: x }), a);
const acts = (d, list) =>
  d.page.evaluate(async (all) => {
    for (const a of all) await bench.act({ t: 1, act: a });
  }, list);
const add = (d, id, title = id) => act(d, { k: 'add', id, title, projectId: INBOX });
const update = (d, id, changes) =>
  d.page.evaluate(
    async (a) => {
      await bench._player.harness.dispatch(a);
      await bench.flush();
    },
    {
      type: '[Task Shared] updateTask',
      task: { id, changes },
      meta: { isPersistent: true, entityType: 'TASK', entityId: id, opType: 'UPD' },
    },
  );
const data = (d) =>
  d.page.evaluate(async () => {
    await bench.flush();
    const kept = bench.backup;
    await bench._player.harness.backup();
    const text = bench.backup;
    bench.backup = kept;
    return JSON.parse(text).data;
  });
/** Safety copies that the app has made, by reason. */
const copies = (d) =>
  d.page.evaluate(async () => {
    const found = [];
    for (const { name } of await indexedDB.databases()) {
      const db = await new Promise((ok, no) => {
        const r = indexedDB.open(name);
        r.onsuccess = () => ok(r.result);
        r.onerror = () => no(r.error);
      });
      for (const store of db.objectStoreNames) {
        if (!/import_backup/i.test(store)) continue;
        const rows = await new Promise((ok, no) => {
          const r = db.transaction(store).objectStore(store).getAll();
          r.onsuccess = () => ok(r.result);
          r.onerror = () => no(r.error);
        });
        for (const x of rows) {
          const text = JSON.stringify(x);
          const names = [
            ...new Set(
              text.match(/"(typed-\w+|discard-0|discard-20|before-0|after-0)"/g) ?? [],
            ),
          ]
            .sort()
            .map((n) => n.slice(1, -1));
          found.push({
            at: x.savedAt ?? x.id ?? null,
            keys: Object.keys(x).slice(0, 6).join(),
            has: names.join(),
          });
        }
      }
      db.close();
    }
    return found;
  });
const fid = (i) => `filled-${i}`.padEnd(21, 'x');

/** What a device shows, in the few groups that matter here. */
const groups = async (d) => {
  const { task, archiveYoung, archiveOld, project } = await data(d);
  const live = task.entities;
  const old = { ...archiveOld.task.entities, ...archiveYoung.task.entities };
  const count = (from, test) => Object.keys(from).filter(test).length;
  const inInbox = new Set([
    ...project.entities[INBOX].taskIds,
    ...(project.entities[INBOX].backlogTaskIds ?? []),
  ]);
  return {
    kept: count(live, (id) => id.startsWith('filled-')),
    archived: count(old, (id) => id.startsWith('filled-')),
    discarded: count(live, (id) => id.startsWith('discard-')),
    discardedArchived: count(old, (id) => id.startsWith('discard-')),
    unsentBefore: count(live, (id) => id.startsWith('before-')),
    unsentAfter: count(live, (id) => id.startsWith('after-')),
    typedNew: Object.keys(live)
      .filter((id) => id.startsWith('typed-'))
      .sort()
      .join(),
    title: {
      bySync: live[fid(1)]?.title, // changed by B, synced before the replacement; A never saw it
      before: live[fid(2)]?.title, // changed by B, not sent, before the replacement
      after: live[fid(3)]?.title, // changed by B, not sent, after the replacement
      typed: live[fid(4)]?.title, // changed while the news come in
      mine: live[fid(5)]?.title, // changed by A before the replacement
    },
    minutes: Math.round(
      Object.values(live[fid(6)]?.timeSpentOnDay ?? {}).reduce((a, b) => a + b, 0) /
        60000,
    ),
    sample: ['discard-0', 'discard-20']
      .map((id) => live[id] ?? old[id])
      .map((t) => t && { title: t.title, projectId: t.projectId, created: t.created }),
    nameless: Object.values(live).filter((t) => !t.title).length,
    typedCount: count(live, (id) => id.startsWith('typed-')),
    notInAProject: Object.values(live).filter((t) => !t.parentId && !inInbox.has(t.id))
      .length,
  };
};
const checks = (d) => d.page.evaluate(async () => (await fieldSync.check()).slice(0, 5));

const FIELD = '**/api/field-sync*';
/** Calls `onAsk(n)` before the n-th question goes out. It may return 'abort' or 'hold'. */
const watch = async (d, onAsk) => {
  const seen = { asked: 0, pages: [] };
  await d.page.route(FIELD, async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const n = ++seen.asked;
    const what = await onAsk(n);
    if (what === 'abort') return route.abort('connectionfailed');
    if (what === 'hold') return;
    const answer = await route.fetch();
    const text = await answer.text();
    try {
      const { news, landed, more } = JSON.parse(text);
      seen.pages.push(
        `${news.length} news${landed ? `, ${landed.length} landed` : ''}${more ? ', more' : ''}`,
      );
    } catch {
      seen.pages.push(`HTTP ${answer.status()}`);
    }
    // Between the answer and the page: that is where decrypting and merging begins.
    await route.fulfill({ response: answer, body: text });
  });
  return seen;
};
/** What a person does while the sync runs: a new task, another title, or a timer that counts on. */
const typeOn = async (d, tag, kind = 'both') => {
  if (kind !== 'title') await add(d, `typed-${tag}`);
  if (kind !== 'new') await update(d, fid(4), { title: `typed ${tag}` });
};
/** A running timer: the app dispatches this once a second, nothing else. One minute each, to see it well. */
const startTimer = (d, everyMs) =>
  d.page.evaluate(
    ([id, ms]) => {
      globalThis.__ticks = 0;
      globalThis.__timer = setInterval(async () => {
        const root = await bench._player.state();
        const task = root.tasks.entities[id];
        if (!task) return;
        await bench._player.harness.dispatch({
          type: '[TimeTracking] Add time spent',
          task,
          date: bench._player.dayStr(0),
          duration: 60_000,
          isFromTrackingReminder: false,
        });
        globalThis.__ticks++;
      }, ms);
    },
    [fid(6), everyMs],
  );
const stopTimer = (d) =>
  d.page.evaluate(() => (clearInterval(globalThis.__timer), globalThis.__ticks));

/** A replaces the account while B has everything it had before, and something unsent. */
const prepare = async ([a, b], account) => {
  await a.page.evaluate(([l, o]) => bench.fill(l, o), [LIVE, OLD]);
  await a.connect(account);
  await a.sync();
  await b.connect(account);
  await b.sync();
  const all = await groups(b);
  if (all.kept !== LIVE || all.archived !== OLD)
    throw new Error(`B has not got everything: ${JSON.stringify(all)}`);
  // B goes on for a while, A does not hear of it.
  await acts(
    b,
    Array.from({ length: 60 }, (_, i) => ({
      k: 'add',
      id: `discard-${i}`,
      title: `discard ${i}`,
      projectId: INBOX,
    })),
  );
  await acts(
    b,
    [0, 1, 2, 3, 4].map((i) => ({ k: 'archiveOne', id: `discard-${i}` })),
  );
  await update(b, fid(1), { title: 'by B, synced' });
  await b.sync();
  // Not sent, from before the replacement.
  await acts(
    b,
    [0, 1, 2].map((i) => ({
      k: 'add',
      id: `before-${i}`,
      title: `before ${i}`,
      projectId: INBOX,
    })),
  );
  await update(b, fid(2), { title: 'by B, unsent before' });
  await wait(1500);
  await update(a, fid(5), { title: 'by A' });
};
const unsentAfter = async (b) => {
  await wait(1500);
  await acts(
    b,
    [0, 1, 2].map((i) => ({
      k: 'add',
      id: `after-${i}`,
      title: `after ${i}`,
      projectId: INBOX,
    })),
  );
  await update(b, fid(3), { title: 'by B, unsent after' });
};

/** B stops when its n-th question is about to go out: page n-1 is on disk by then. */
const stopAt = (n, how) => async (b) => {
  let reached;
  const isThere = new Promise((r) => (reached = r));
  let isOver = false;
  const seen = await watch(b, async (k) => {
    // A cut lasts until the sync has given up: the app tries again by itself.
    if (isOver || (how === 'closed' ? k !== n : k < n)) return undefined;
    reached();
    return how === 'closed' ? 'hold' : 'abort';
  });
  const going = b.sync().catch((e) => String(e).slice(0, 120));
  await Promise.race([isThere, going]);
  if (how === 'closed') isOver = true;
  const midway = how === 'closed' ? undefined : await going;
  isOver = true;
  if (how === 'closed') {
    await b.page.unroute(FIELD);
    await b.restart();
  } else await b.page.unroute(FIELD);
  return { pages: seen.pages, midway, shows: await groups(b), copies: await copies(b) };
};
const timerRuns = (everyMs) => async (b) => {
  await startTimer(b, everyMs);
  const seen = await watch(b, () => undefined);
  await b.sync();
  await b.page.unroute(FIELD);
  const ticks = await stopTimer(b);
  return {
    pages: seen.pages,
    typed: `${ticks} minutes`,
    shows: await groups(b),
    copies: await copies(b),
  };
};
const typedAt = (n, kind) => async (b) => {
  let typed = 0;
  const seen = await watch(b, async (k) => {
    if (n === 'every' || k === n) {
      typed++;
      await typeOn(b, k, kind);
    }
  });
  await b.sync();
  await b.page.unroute(FIELD);
  return { pages: seen.pages, typed, shows: await groups(b), copies: await copies(b) };
};

/** A person who never stops: a new task or a new title every 60 ms while the news come in. */
const typesOn = (stopped) => async (b) => {
  await b.page.evaluate(
    ([inbox, id]) => {
      globalThis.__typed = 0;
      let isBusy = false;
      globalThis.__typing = setInterval(async () => {
        if (isBusy) return;
        isBusy = true;
        const n = ++globalThis.__typed;
        await bench.act({
          t: 1,
          act: { k: 'add', id: `typed-x${n}`, title: `typed x${n}`, projectId: inbox },
        });
        isBusy = false;
      }, 60);
    },
    [INBOX, fid(4)],
  );
  const seen = await watch(b, () => undefined);
  await b.sync();
  await b.page.unroute(FIELD);
  if (stopped) await wait(300);
  const typed = await b.page.evaluate(
    () => (clearInterval(globalThis.__typing), globalThis.__typed),
  );
  await wait(200);
  return { pages: seen.pages, typed, shows: await groups(b), copies: await copies(b) };
};

const SCENES = {
  'control, nothing interrupted': async (b) => {
    const seen = await watch(b, () => undefined);
    await b.sync();
    await b.page.unroute(FIELD);
    return { pages: seen.pages, copies: await copies(b) };
  },
  'closed after page 1': stopAt(2, 'closed'),
  'closed after page 2': stopAt(3, 'closed'),
  'closed after the last page': stopAt(4, 'closed'),
  'connection cut after page 1': stopAt(2, 'cut'),
  'connection cut after page 2': stopAt(3, 'cut'),
  'typed before page 1 arrives': typedAt(1),
  'typed before page 2 arrives': typedAt(2),
  'typed before the last page arrives': typedAt(3),
  'typed after the last page': typedAt(4),
  'only a title after the last page': typedAt(4, 'title'),
  'only a new task after the last page': typedAt(4, 'new'),
  'types all the time': typesOn(true),
  'a timer runs, a tick every 50 ms': timerRuns(50),
  'a timer runs, a tick every second': timerRuns(1000),
};
/** In a small account the news are one page, and the second question sends what was unsent. */
const SMALL = {
  'small, nothing interrupted': SCENES['control, nothing interrupted'],
  'small, typed before the page arrives': typedAt(1),
  'small, typed after the page': typedAt(2),
  'small, types all the time': typesOn(true),
  'small, a timer runs, a tick every 50 ms': timerRuns(50),
};
if (LIVE < 900) {
  for (const name in SCENES) delete SCENES[name];
  Object.assign(SCENES, SMALL);
}

for (const [name, play] of Object.entries(SCENES)) {
  if (!name.includes(only)) continue;
  const devices = [];
  const from = Date.now();
  const line = {
    name,
    live: LIVE,
    old: OLD,
    build: process.env.BENCH_DIR ?? '.tmp/bench',
  };
  try {
    const account = await createAccount(
      `replaced-${name.replace(/\W+/g, '')}-${Date.now()}`,
    );
    for (const n of ['A', 'B', 'C'])
      devices.push(
        await Device.open(browser, n, {
          app: app.url,
          dayStart: new Date().setHours(0, 0, 0, 0),
          keepsNotebook: withDiary,
        }),
      );
    const [a, b, c] = devices;
    await prepare([a, b], account);
    // The person at A: "use this device's data".
    await a.page.evaluate(() => bench.useMine());
    await unsentAfter(b);
    line.first = await play(b);
    for (const d of [b, a, b, a]) await d.sync();
    await c.connect(account);
    await c.sync();
    line.end = {};
    for (const d of devices) line.end[d.name] = await groups(d);
    line.copies = await copies(b);
    if (withDiary) {
      const diaries = [];
      for (const d of devices)
        diaries.push(await d.page.evaluate((n) => bench.ownDiary(n), d.name));
      const { problems, hints } = judge(diaries);
      const kinds = {};
      for (const p of problems)
        (kinds[`${p.device}: ${p.text}`] ??= []).push(`${p.key} ${p.fact}`);
      line.diary = {
        problems: problems.length,
        kinds: Object.fromEntries(
          Object.entries(kinds).map(([k, v]) => [
            k,
            `${v.length}: ${v.slice(0, 3).join(', ')}`,
          ]),
        ),
        hints: hints.slice(0, 5),
      };
    }
    line.check = {};
    for (const d of devices) line.check[d.name] = await checks(d);
    line.events = devices.flatMap((d) => d.events.map((e) => `${d.name} ${e}`));
    line.errors = devices
      .flatMap((d) => d.errors.filter((e) => !/404/.test(e)).map((e) => `${d.name} ${e}`))
      .slice(0, 8);
  } catch (e) {
    line.error = String(e?.stack ?? e).slice(0, 700);
  } finally {
    for (const d of devices) await d.close().catch(() => undefined);
  }
  line.seconds = Math.round((Date.now() - from) / 1000);
  if (out) appendFileSync(out, `${JSON.stringify(line)}\n`);
  console.log(`\n### ${name} (${line.seconds} s)`);
  if (line.error) console.log('ERROR', line.error);
  else {
    console.log('first sync:', JSON.stringify(line.first));
    for (const [n, g] of Object.entries(line.end)) console.log(n, JSON.stringify(g));
    console.log('safety copies on B', JSON.stringify(line.copies));
    if (line.diary) console.log('diary', JSON.stringify(line.diary, null, 1));
    console.log(
      'check',
      JSON.stringify(line.check),
      'events',
      JSON.stringify(line.events),
      'errors',
      JSON.stringify(line.errors),
    );
  }
}
await browser.close();
app.close();
process.exit(0);
