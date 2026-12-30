// Five of the six scenes of the third attack that go wrong only with field sync, in another player than the
// referee's. The sixth (y06, an update) needs an older version of the app and is only in the referee's.
// How to start it: README.md beside this file.
//   node attack3.mjs [part of a scene's name] [out.jsonl]      ENGINE=today for today's sync
import { appendFileSync } from 'node:fs';
const LIB = `${process.env.FIELD}/tools/field-sync/lib/bench.mjs`;
const { createAccount, Device, launch, serveApp } = await import(LIB);
const only = process.argv[2] ?? '',
  out = process.argv[3],
  ENGINE = process.env.ENGINE ?? 'field';
const app = await serveApp(ENGINE),
  browser = await launch();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const INBOX = 'INBOX_PROJECT';
process.env.TZ = 'Europe/Berlin';
const dayStart = new Date().setHours(0, 0, 0, 0);
const HOUR = 3600_000;
const open = (name) => Device.open(browser, name, { app: app.url, dayStart });
const acts = (d, ...list) =>
  d.page.evaluate(async (all) => {
    for (const a of all) await bench.act({ t: 1, act: a });
  }, list);
const data = (d) =>
  d.page.evaluate(async () => {
    await bench.flush();
    const kept = bench.backup;
    await bench._player.harness.backup();
    const text = bench.backup;
    bench.backup = kept;
    return JSON.parse(text).data;
  });
const dispatch = (d, action) =>
  d.page.evaluate(async (a) => {
    await bench._player.harness.dispatch(a);
    await bench.flush();
  }, action);
/** What the reminder's window sends for "snooze", and what the dialog sends for another bell. */
const bell = (d, remindAt, isSnooze) =>
  d.page.evaluate(
    async ([r, s]) => {
      const task = (await bench._player.state()).tasks.entities.t;
      await bench._player.harness.dispatch({
        type: '[Task Shared] reScheduleTaskWithTime',
        task,
        dueWithTime: task.dueWithTime,
        remindAt: r ?? task.dueWithTime - 600_000,
        isMoveToBacklog: false,
        ...(s ? { isIndirectDateChange: true } : {}),
        meta: {
          isPersistent: true,
          entityType: 'TASK',
          entityId: task.id,
          opType: 'UPD',
        },
      });
      await bench.flush();
    },
    [remindAt, isSnooze],
  );
const when = (ms) =>
  ms
    ? new Date(ms).toLocaleString('sv', { timeZone: 'Europe/Berlin' }).slice(5, 16)
    : null;
const plan = async (d) => {
  const t = (await data(d)).task.entities.t;
  return `day ${t.dueDay ?? '-'}, time ${when(t.dueWithTime) ?? '-'}, bell ${when(t.remindAt) ?? '-'}`;
};
const start = async (devices, account, ...first) => {
  const a = devices[0];
  await acts(a, { k: 'add', id: 't', title: 'Call Anna', projectId: INBOX }, ...first);
  await a.connect(account);
  await a.sync();
  const b = await open('B');
  devices.push(b);
  await b.connect(account);
  await b.sync();
  return [a, b];
};
const said = (d) =>
  d.page.evaluate(() =>
    [
      ...document.querySelectorAll(
        'snack-custom, mat-snack-bar-container, mat-dialog-container, banner',
      ),
    ].map((e) => e.innerText.replace(/\s+/g, ' ').slice(0, 160)),
  );
/** The phone moves the appointment to tomorrow, the computer doesn't know and touches today's bell later. */
const bellScene = (isSnooze) => async (devices, account) => {
  const now = Date.now(),
    at = isSnooze ? now - 60_000 : now + 2 * HOUR;
  const [a, b] = await start(devices, account, {
    k: 'schedule',
    id: 't',
    at: at - dayStart,
  });
  const line = { before: await plan(a) };
  await acts(b, { k: 'schedule', id: 't', at: 34 * HOUR });
  await wait(1500);
  await bell(a, isSnooze ? now + 10 * 60_000 : null, isSnooze);
  line.phone = await plan(b);
  line.computer = await plan(a);
  for (const d of [a, b, a, b]) await d.sync();
  line.end = { A: await plan(a), B: await plan(b) };
  line.isRight =
    [line.end.A, line.end.B].every((x) => x === line.phone || x === line.computer) &&
    line.end.A === line.end.B;
  return line;
};
const SCENES = {
  'x01 appointment moved, and today snoozed elsewhere': bellScene(true),
  'x01b appointment moved, and only the bell changed elsewhere': bellScene(false),
  'y04 notes of the same task, the phone syncs first': async (devices, account) => {
    const [a, b] = await start(devices, account, {
      k: 'set',
      id: 't',
      what: 'notes',
      value: 'first line',
    });
    await acts(b, {
      k: 'set',
      id: 't',
      what: 'notes',
      value: 'first line, from the phone',
    });
    await wait(1500);
    await a.sync();
    await acts(a, {
      k: 'set',
      id: 't',
      what: 'notes',
      value: 'first line, from the computer',
    });
    const line = { told: [] };
    for (const d of [a, b])
      await d.page.evaluate(() => {
        globalThis.__told = [];
        new MutationObserver((l) => {
          for (const m of l)
            for (const n of m.addedNodes) {
              const t = (n.innerText ?? '').replace(/\s+/g, ' ').trim();
              if (
                n.nodeType === 1 &&
                t &&
                (n.closest?.(
                  'snack-custom, mat-snack-bar-container, mat-dialog-container, banner',
                ) ||
                  n.querySelector?.('snack-custom, mat-dialog-container, banner'))
              )
                globalThis.__told.push(t.slice(0, 200));
            }
        }).observe(document.body, { childList: true, subtree: true });
      });
    for (const [n, d] of [
      ['B', b],
      ['A', a],
      ['B', b],
      ['A', a],
    ]) {
      await d.sync();
      await wait(1500);
      const s = await said(d);
      if (s.length) line.told.push(`${n}: ${s.join(' / ')}`);
    }
    line.seen = {
      A: await a.page.evaluate(() => globalThis.__told),
      B: await b.page.evaluate(() => globalThis.__told),
    };
    line.end = {
      A: (await data(a)).task.entities.t.notes,
      B: (await data(b)).task.entities.t.notes,
    };
    line.isRight =
      Object.values(line.end).every((x) => /phone/.test(x) && /computer/.test(x)) ||
      [...line.told, ...line.seen.A, ...line.seen.B].some((x) =>
        /conflict|discard|replaced/i.test(x),
      );
    return line;
  },
  'x11 the archive is compressed on both': async (devices, account) => {
    const [a, b] = await start(
      devices,
      account,
      { k: 'sub', id: 's', title: 'Look up the number', parentId: 't' },
      { k: 'start', id: 's', plans: false },
      { k: 'tick', id: 's', ms: 2 * HOUR },
      { k: 'done', id: 's', isDone: true },
      { k: 'done', id: 't', isDone: true },
      { k: 'archive', ids: ['t'] },
    );
    for (const d of [a, b]) await d.sync();
    const time = async (d) => {
      const x = await data(d);
      const all = [x.archiveYoung, x.archiveOld].flatMap((y) =>
        Object.values(y.task.entities),
      );
      return all
        .map(
          (t) =>
            `${t.title}${t.parentId ? ' (sub)' : ''}: ${Math.round(Object.values(t.timeSpentOnDay ?? {}).reduce((p, q) => p + q, 0) / 60_000)} min`,
        )
        .join(', ');
    };
    const line = { before: { A: await time(a), B: await time(b) } };
    const compress = (d) =>
      dispatch(d, {
        type: '[Archive] Compress Archive',
        timestamp: Date.now(),
        oneYearAgoTimestamp: Date.now() - 365 * 86400_000,
        meta: { isPersistent: true, entityType: 'ALL', opType: 'BATCH' },
      });
    await compress(a);
    if (process.env.ONLY_ONE !== 'yes') {
      await wait(2500);
      await compress(b);
    }
    await wait(2500);
    line.after = { A: await time(a), B: await time(b) };
    for (const d of [a, b, a, b]) await d.sync();
    await wait(1500);
    line.end = { A: await time(a), B: await time(b) };
    line.isRight = line.end.A === line.after.A && line.end.B === line.after.A;
    return line;
  },
  'y15 a new phone joins, the network goes after the first part': async (
    devices,
    account,
  ) => {
    const a = devices[0];
    await a.connect(account);
    await a.page.evaluate(async () => {
      const h = bench._player.harness,
        st = await bench._player.state();
      const inbox = Object.values(st.projects?.entities ?? {}).find(
        (p) => p.id === 'INBOX_PROJECT',
      );
      await h.dispatch({
        type: '[Project] Add Project',
        project: {
          ...inbox,
          id: 'pWork',
          title: 'Work',
          taskIds: [],
          backlogTaskIds: [],
          noteIds: [],
        },
        meta: {
          isPersistent: true,
          entityType: 'PROJECT',
          entityId: 'pWork',
          opType: 'CRT',
        },
      });
      for (let i = 0; i < 1300; i++)
        await bench.act({
          t: 1,
          act: {
            k: 'add',
            id: `job-${i}`,
            title: `Job ${i}`,
            projectId: 'pWork',
            bottom: true,
          },
        });
      await bench.flush();
    });
    await a.sync();
    await a.page.evaluate(async () => {
      await bench._player.harness.dispatch({
        type: '[Project] Update Project',
        project: { id: 'pWork', changes: { title: 'Office' } },
        meta: {
          isPersistent: true,
          entityType: 'PROJECT',
          entityId: 'pWork',
          opType: 'UPD',
        },
      });
      await bench.flush();
    });
    await a.sync();
    const real = (await data(a)).task;
    const b = await open('B');
    devices.push(b);
    let isCut = false;
    await b.page.route('**/api/**', async (r) => {
      if (isCut) return r.abort();
      const answer = await r.fetch();
      const body = await answer.body();
      if (r.request().url().includes('sync') && body.length > 20_000) isCut = true;
      return r.fulfill({ response: answer, body });
    });
    await b.connect(account);
    await b.sync().catch(() => undefined);
    await wait(1500);
    const look = async () => {
      const s = await b.page.evaluate(async () => {
        const x = await bench._player.state();
        const p = x.projects ?? x.project;
        const n = {};
        for (const t of Object.values(x.tasks.entities)) {
          const k = `${t.projectId} (${p.entities[t.projectId]?.title ?? 'no such project'})`;
          n[k] = (n[k] ?? 0) + 1;
        }
        return n;
      });
      const all = Object.entries(s).filter(([k]) => k);
      return {
        projects: s,
        astray: all
          .filter(([k]) => !k.startsWith('pWork (Office)'))
          .reduce((n, [, v]) => n + v, 0),
        shown: all.reduce((n, [, v]) => n + v, 0),
      };
    };
    const atA = {};
    for (const t of Object.values(real.entities))
      atA[t.projectId] = (atA[t.projectId] ?? 0) + 1;
    const line = { isCut, atA, first: await look() };
    await b.page.unroute('**/api/**');
    for (const d of [b, a, b]) await d.sync();
    line.later = await look();
    line.isRight = !line.first.astray && line.later.astray <= 1;
    return line;
  },
};
for (const [name, play] of Object.entries(SCENES)) {
  if (!only.split('|').some((p) => name.includes(p))) continue;
  const devices = [];
  const from = Date.now();
  let line = { name, engine: ENGINE };
  try {
    const account = await createAccount(
      `attack3-${name.replace(/\W+/g, '').slice(0, 20)}-${Date.now()}`,
    );
    devices.push(await open('A'));
    line = { ...line, ...(await play(devices, account)) };
    line.errors = devices
      .flatMap((d) =>
        d.errors
          .filter((e) => !/404|ERR_FAILED|Failed to load/.test(e))
          .map((e) => `${d.name} ${e.slice(0, 160)}`),
      )
      .slice(0, 3);
  } catch (e) {
    line.error = String(e?.stack ?? e).slice(0, 500);
  } finally {
    for (const d of devices) await d.close().catch(() => undefined);
  }
  line.seconds = Math.round((Date.now() - from) / 1000);
  if (out) appendFileSync(out, `${JSON.stringify(line)}\n`);
  console.log(`\n### ${name}\n${JSON.stringify(line, null, 1).slice(0, 1800)}`);
}
await browser.close();
process.exit(0);
