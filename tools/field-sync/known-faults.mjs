// Faults that other sessions found in the running app, each played as a person would meet it.
// Every line has to be GREEN. With a build from before the repairs, all are RED.
//   node tools/field-sync/known-faults.mjs [part of a name]      (BENCH_DIR: another build)
import { createAccount, Device, launch, serveApp } from './lib/bench.mjs';

const only = process.argv[2] ?? '';
const app = await serveApp('field');
const browser = await launch();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const INBOX = 'INBOX_PROJECT';
const act = (d, a) => d.page.evaluate((x) => bench.act({ t: 1, act: x }), a);
const add = (d, id, title = id) => act(d, { k: 'add', id, title, projectId: INBOX });
const dispatch = (d, action) =>
  d.page.evaluate(async (a) => {
    await bench._player.harness.dispatch(a);
    await bench.flush();
  }, action);
const update = (d, id, changes) =>
  dispatch(d, {
    type: '[Task Shared] updateTask',
    task: { id, changes },
    meta: { isPersistent: true, entityType: 'TASK', entityId: id, opType: 'UPD' },
  });
/** Everything the device has, with the archive. */
const data = (d) =>
  d.page.evaluate(async () => {
    await bench.flush();
    const kept = bench.backup;
    await bench._player.harness.backup();
    const text = bench.backup;
    bench.backup = kept;
    return JSON.parse(text).data;
  });
const titles = async (d) =>
  Object.values((await data(d)).task.entities).map((t) => t.title);

const SCENES = {
  /** In the archive, a subtask gets a new title and later some time on another day. */
  'time of an archived subtask': async ([a, b]) => {
    await add(a, 'trip');
    const today = await a.page.evaluate(() => bench._player.dayStr(0));
    const yesterday = await a.page.evaluate(() => bench._player.dayStr(-1));
    await update(a, 'trip', { timeSpentOnDay: { [today]: 1_500_000 } });
    for (const id of ['pack', 'tickets'])
      await act(a, { k: 'sub', id, title: id, parentId: 'trip' });
    await update(a, 'tickets', { timeSpentOnDay: { [today]: 1_140_000 } });
    await act(a, { k: 'archiveOne', id: 'trip' });
    await a.sync();
    await b.sync();
    await update(a, 'tickets', { title: 'tickets for two' });
    await update(a, 'tickets', {
      timeSpentOnDay: { [today]: 1_140_000, [yesterday]: 600_000 },
    });
    await a.sync();
    await b.sync();
    const { entities } = (await data(b)).archiveYoung.task;
    const minutes = ['trip', 'tickets'].map((id) =>
      Math.round((entities[id].timeSpentOnDay[today] ?? 0) / 60_000),
    );
    return [minutes.join() === '44,19', `trip and tickets: ${minutes} (44,19)`];
  },
  /** One deletes a task, the other one without knowing it only its last subtask. */
  'deleted task comes back': async ([a, b]) => {
    await add(a, 'trip');
    await act(a, { k: 'sub', id: 'pack', title: 'pack', parentId: 'trip' });
    await a.sync();
    await b.sync();
    await act(a, { k: 'delete', id: 'trip' });
    await a.sync();
    await wait(1200);
    await act(b, { k: 'delete', id: 'pack' });
    for (const d of [b, a, b]) await d.sync();
    const left = [...(await titles(a)), ...(await titles(b))];
    return [!left.includes('trip'), `left: ${left.join() || 'nothing'}`];
  },
  /** Typed while the first sync after "another device replaced all data" is still going on. */
  'typed while all data is replaced': async ([a, b]) => {
    await add(a, 'old');
    await a.sync();
    await b.sync();
    await a.page.evaluate(() => bench.useMine());
    await add(b, 'unsent');
    let asked = 0;
    await b.page.route('**/api/**', async (route) => {
      const isSync = route.request().method() === 'POST';
      const answer = await route.fetch();
      if (isSync && ++asked <= 4) await add(b, `typed ${asked}`).catch(() => undefined);
      await route.fulfill({ response: answer });
    });
    await b.sync();
    await b.page.unroute('**/api/**');
    await b.sync();
    const shown = await titles(b);
    const gone = [1, 2, 3, 4]
      .slice(0, Math.min(asked, 4))
      .filter((n) => !shown.includes(`typed ${n}`));
    return [
      asked > 1 && !gone.length,
      `${asked} requests, gone: ${gone.join() || 'none'}`,
    ];
  },
  /**
   * "Use this device's data" right after a change, while the rows of an archived task that
   * was changed before are still being read. The app closes before it has sent anything.
   */
  'last change before "use this device\'s data"': async ([a]) => {
    await add(a, 'one', 'before');
    await add(a, 'archived');
    await act(a, { k: 'archiveOne', id: 'archived' });
    await a.sync();
    await a.restart();
    await a.page.evaluate(async () => {
      const change = (id, title) =>
        bench._player.harness.dispatch({
          type: '[Task Shared] updateTask',
          task: { id, changes: { title } },
          meta: { isPersistent: true, entityType: 'TASK', entityId: id, opType: 'UPD' },
        });
      void change('archived', 'archived, changed');
      void change('one', 'after');
      await fieldSync.claimAll();
      await bench.flush();
    });
    await a.restart();
    const shown = await titles(a);
    return [shown.includes('after'), `shows: ${shown.join()}`];
  },
  /** A note that only the old account has. */
  'note of the old account': async ([a, b], other) => {
    await dispatch(b, {
      type: '[Global Config] Update Global Config Section',
      sectionKey: 'dailySummaryNote',
      sectionCfg: { txt: 'Call the bank' },
      meta: {
        isPersistent: true,
        entityType: 'GLOBAL_CONFIG',
        entityId: 'dailySummaryNote',
        opType: 'UPD',
      },
    });
    await b.sync();
    await a.connect(other);
    await add(a, 'other');
    await a.sync();
    await b.connect(other);
    await b.sync();
    await b.sync();
    const { globalConfig, task } = await data(b);
    const has = Object.values(task.entities).some((t) => t.title === 'other');
    const note = globalConfig.dailySummaryNote?.txt;
    return [has && !note, `in the new account: ${has}, note: ${note ?? 'none'}`];
  },
  /**
   * A daily task with a subtask. In the morning, somebody renames the subtask of today's
   * copy on B. A opens later, knows nothing of it, and makes the same copy by itself.
   */
  'subtasks of a repeating task': async ([a, b]) => {
    await add(a, 'daily');
    for (const id of ['step', 'step 2', 'step 3'])
      await act(a, { k: 'sub', id, title: id, parentId: 'daily' });
    const day = (n) => a.page.evaluate((x) => bench._player.dayStr(x), n);
    await dispatch(a, {
      type: '[TaskRepeatCfg][Task] Add TaskRepeatCfg to Task',
      taskId: 'daily',
      taskRepeatCfg: {
        id: 'cfg',
        title: 'daily',
        projectId: INBOX,
        tagIds: [],
        order: 0,
        startDate: await day(0),
        lastTaskCreationDay: await day(0),
        repeatEvery: 1,
        repeatCycle: 'DAILY',
        quickSetting: 'DAILY',
        shouldInheritSubtasks: true,
        disableAutoUpdateSubtasks: false,
        subTaskTemplates: ['step', 'step 2', 'step 3'].map((title) => ({
          title,
          notes: '',
          timeEstimate: 0,
        })),
      },
      meta: {
        isPersistent: true,
        entityType: 'TASK_REPEAT_CFG',
        entityId: 'cfg',
        opType: 'CRT',
      },
    });
    await a.sync();
    await b.sync();
    const tomorrow = new Date().setHours(33, 0, 0, 0);
    /** The copy that the app makes by itself in the morning. */
    const copyOn = async (d) =>
      Object.values((await data(d)).task.entities).find(
        (t) => t.repeatCfgId === 'cfg' && t.id !== 'daily' && t.subTaskIds.length === 3,
      );
    const wake = async (d, at) => {
      await d.page.evaluate((t) => __setTime(t), at);
      await d.restart();
      for (let i = 0; i < 60 && !(await copyOn(d)); i++) await wait(500);
      await wait(1500);
    };
    await wake(b, tomorrow);
    const copy = await copyOn(b);
    await update(b, copy.subTaskIds[0], { title: 'step, better' });
    await wait(1000);
    await wake(a, tomorrow + 3_600_000);
    for (const d of [b, a, b]) await d.sync();
    const of = async (d) =>
      (await data(d)).taskRepeatCfg.entities['cfg'].subTaskTemplates.map((t) => t.title);
    const shown = [(await of(a)).join(' | '), (await of(b)).join(' | ')];
    return [
      shown.every((t) => t === 'step, better | step 2 | step 3'),
      `the repeating task has: ${shown[0]}${shown[0] === shown[1] ? '' : `, and on B ${shown[1]}`}`,
    ];
  },
};

let isRed = false;
for (const [name, play] of Object.entries(SCENES)) {
  if (!name.includes(only)) continue;
  const devices = [];
  try {
    const id = `known-${name.replace(/\W+/g, '')}-${Date.now()}`;
    const [account, other] = [await createAccount(id), await createAccount(`${id}-2`)];
    for (const n of ['A', 'B']) {
      const d = await Device.open(browser, n, {
        app: app.url,
        dayStart: new Date().setHours(0, 0, 0, 0),
        start: Date.now(),
      });
      devices.push(d);
      if (n === 'B' || !name.startsWith('note')) await d.connect(account);
    }
    const [isRight, text] = await play(devices, other);
    isRed ||= !isRight;
    console.log(`${isRight ? 'GREEN' : 'RED  '} ${name}: ${text}`);
  } catch (e) {
    isRed = true;
    console.log(`ERROR ${name}: ${String(e?.stack ?? e).slice(0, 500)}`);
  } finally {
    for (const d of devices) await d.close();
  }
}
await browser.close();
process.exit(isRed ? 1 : 0);
