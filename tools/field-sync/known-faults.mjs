// Faults that other sessions found in the running app, each played as a person would meet it.
// Every line has to be GREEN. With a build from before the repairs, all are RED.
//   node tools/field-sync/known-faults.mjs [part of a name]      (BENCH_DIR: another build)
import { gunzipSync } from 'node:zlib';
import { createAccount, Device, launch, serveApp } from './lib/bench.mjs';

// So that "20:00" is the same here and in the browsers.
process.env.TZ = 'Europe/Berlin';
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

/**
 * B adds tasks and archives some, which A never hears of. A chooses "use this device's data".
 * B has unsent work from before and after that, and syncs. An account of three pages.
 */
const replacedElsewhere = async (
  [a, b, c],
  { open = 1700, breakAt, isClosed, typeAt = [], againAt, isTyping },
) => {
  const known = (n) => `filled-${n}`.padEnd(21, 'x');
  await a.page.evaluate(([x, y]) => bench.fill(x, y), [open, open > 1000 ? 500 : 0]);
  await a.sync();
  await b.sync();
  for (let i = 0; i < 60; i++) await add(b, `gone ${i}`);
  for (let i = 0; i < 5; i++) await act(b, { k: 'archiveOne', id: `gone ${i}` });
  await b.sync();
  const mine = ['unsent 1', 'unsent 2', 'unsent 3'];
  for (const id of mine) await add(b, id);
  await update(b, known(3), { title: 'title 1' });
  await a.page.evaluate(() => bench.useMine());
  for (const id of ['unsent 4', 'unsent 5']) mine.push(id) && (await add(b, id));
  await update(b, known(4), { title: 'title 2' });
  // What is older than the replacement loses against it, field by field.
  if (!againAt) mine.push('title 2');
  let asked = 0;
  await b.page.route('**/api/**/field**', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const n = ++asked;
    if (process.env.SHOW) {
      const { rows, since, life } = JSON.parse(
        gunzipSync(route.request().postDataBuffer()),
      );
      console.log(`  ${n}: ${rows?.length} rows, since ${since}, ${life}`);
    }
    // It stays broken: the app asks once more by itself.
    if (n >= breakAt) return route.abort();
    if (n === againAt) await a.page.evaluate(() => bench.useMine());
    const answer = await route.fetch();
    if (typeAt.includes(n)) {
      await add(b, `typed ${n}`);
      await update(b, known(10 + n), { title: `typed title ${n}` });
      mine.push(`typed ${n}`, `typed title ${n}`);
    }
    await route.fulfill({ response: answer });
  });
  let isOver = false;
  const typing = (async () => {
    if (!isTyping) return;
    const cdp = await b.context.newCDPSession(b.page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
    // Two at a time, and nothing waits for them to be saved.
    for (let i = 0; !isOver && i < 120; i++) {
      mine.push(`fast ${i}`);
      await b.page.evaluate((n) => void bench.act({ t: 1, act: n }), {
        k: 'add',
        id: `fast ${i}`,
        title: `fast ${i}`,
        projectId: INBOX,
      });
      await wait(40);
    }
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  })();
  const result = await b.sync();
  isOver = true;
  await typing;
  if (process.env.SHOW) console.log('  ', result, b.events, b.errors.slice(-3));
  await b.page.unroute('**/api/**/field**');
  if (isClosed) await b.restart();
  for (const d of [b, a, b, a]) await d.sync();
  await c.sync();
  const wrong = [];
  for (const d of [a, b, c]) {
    const { task, archiveYoung, archiveOld } = await data(d);
    const list = Object.values(task.entities);
    const all = [archiveYoung, archiveOld]
      .flatMap((x) => Object.values(x.task.entities))
      .concat(list);
    const count = (what, n) => n && wrong.push(`${d.name}: ${n} ${what}`);
    count('are back', all.filter((t) => t.id.startsWith('gone')).length);
    count('have no title', all.filter((t) => !t.title).length);
    const titlesHere = new Set(list.map((t) => t.title));
    const lost = mine.filter((t) => !titlesHere.has(t));
    if (lost.length) wrong.push(`${d.name}: lost ${lost.join(', ')}`);
    const jumps = await d.page.evaluate(() => fieldSync.check());
    count(`differ from the rows, such as ${jumps[0]}`, jumps.length);
  }
  if (breakAt ? asked < breakAt : typeAt.some((n) => n > asked && n < 5))
    wrong.push(`only ${asked} requests`);
  return [!wrong.length, wrong.join('; ') || `right on all three, ${asked} requests`];
};

/** Plans a task for a time, or snoozes it. */
const plan = (d, task, more) =>
  dispatch(d, {
    type: '[Task Shared] reScheduleTaskWithTime',
    task,
    isMoveToBacklog: false,
    ...more,
    meta: {
      isPersistent: true,
      entityType: 'TASK',
      entityId: task.id,
      opType: 'UPD',
    },
  });

/** Planned for 20:00 in Berlin (A, C). In Tokyo (B), that is already the next day. */
const inTwoTimeZones = async ([a, b, c], change) => {
  const get = async (d) => (await data(d)).task.entities['call'];
  const dueWithTime = await a.page.evaluate(() => new Date().setHours(20, 0, 0, 0));
  await add(a, 'call');
  await plan(a, await get(a), { dueWithTime, remindAt: dueWithTime });
  await a.sync();
  await b.sync();
  const wanted = { dueWithTime, remindAt: dueWithTime, title: 'call', ...change };
  if (change.title) await update(b, 'call', change);
  else {
    const { dueWithTime: at, remindAt } = wanted;
    const isIndirectDateChange = at === dueWithTime;
    await plan(b, await get(b), { dueWithTime: at, remindAt, isIndirectDateChange });
  }
  for (const d of [b, a, c, b]) await d.sync();
  const wrong = [];
  for (const d of [a, b, c]) {
    const task = await get(d);
    for (const f in wanted)
      if (task[f] !== wanted[f]) wrong.push(`${d.name}: ${f} is ${task[f]}`);
  }
  return [!wrong.length, wrong.join('; ') || 'time and reminder on all three'];
};
const HOUR = 3_600_000;
const EVENING = (hours) => new Date().setHours(20 + hours, 0, 0, 0);

/** B has data of its own, takes that of the account, and is closed at a bad moment. */
const closedWhileTaking = async ([a, b], account, savesBefore) => {
  await a.page.evaluate(() => bench.fill(30, 200));
  await a.sync();
  await add(b, 'own');
  await add(b, 'own, archived');
  await act(b, { k: 'archiveOne', id: 'own, archived' });
  await b.page.evaluate((n) => {
    const db = fieldSync._archiveDb;
    const save = db.saveArchivesAtomic.bind(db);
    db.saveArchivesAtomic = async (...args) => {
      if (n-- > 0) return save(...args);
      globalThis.__isClosing = true;
      return new Promise(() => undefined);
    };
  }, savesBefore);
  b.sync().catch(() => undefined);
  await b.page
    .waitForFunction(() => globalThis.__isClosing, undefined, { timeout: 30_000 })
    .catch(() => undefined);
  await wait(500);
  await b.restart();
  await wait(1000);
  const isKnown = await b.sync().then(
    () => true,
    () => false,
  );
  if (!isKnown) await b.connect(account);
  for (const d of [b, a, b]) await d.sync();
  await b.restart();
  await wait(1000);
  const { archiveYoung, archiveOld } = await data(b);
  const ids = [archiveYoung, archiveOld].flatMap((x) => Object.keys(x.task.entities));
  const filled = ids.filter((id) => id.startsWith('filled')).length;
  return [
    isKnown && filled === 200 && ids.length === 200,
    `${filled} of 200 archived tasks, ${ids.length - filled} others${isKnown ? '' : ', and it had to sign in again'}`,
  ];
};

const archivedOn = async (d) => {
  const { archiveYoung, archiveOld } = await data(d);
  return [archiveYoung, archiveOld].flatMap((x) => Object.values(x.task.entities));
};
const compress = (d) =>
  dispatch(d, {
    type: '[Archive] Compress Archive',
    timestamp: Date.now(),
    oneYearAgoTimestamp: Date.now() - 365 * 24 * HOUR,
    meta: { isPersistent: true, entityType: 'ALL', opType: 'BATCH' },
  });

/** 50 archived tasks are only missing in the archive on B's disk. What does B make of that? */
const missingOnDisk = async ([a, b], then) => {
  await a.page.evaluate(() => bench.fill(30, 50));
  await add(a, 'trip');
  await act(a, { k: 'sub', id: 'pack', title: 'pack', parentId: 'trip' });
  await act(a, { k: 'archiveOne', id: 'trip' });
  await a.sync();
  await b.sync();
  await b.page.evaluate(async () => {
    const db = fieldSync._archiveDb;
    const [young, old] = [await db.loadArchiveYoung(), await db.loadArchiveOld()];
    const without = (x) => {
      const entities = Object.fromEntries(
        Object.entries(x.task.entities).filter(([id]) => !id.startsWith('filled')),
      );
      return { ...x, task: { ...x.task, ids: Object.keys(entities), entities } };
    };
    await db.saveArchivesAtomic(without(young), without(old));
  });
  const before = (await archivedOn(b)).length;
  await then(b);
  await wait(2000);
  for (const d of [b, a, b]) await d.sync();
  await wait(1000);
  const [x, y] = [(await archivedOn(a)).length, (await archivedOn(b)).length];
  return [before, x, y];
};
const WATER = {
  type: '[SimpleCounter] Add SimpleCounter',
  simpleCounter: {
    id: 'water',
    title: 'Water',
    isEnabled: true,
    icon: 'local_drink',
    type: 'ClickCounter',
    countOnDay: {},
    isOn: false,
  },
  meta: {
    isPersistent: true,
    entityType: 'SIMPLE_COUNTER',
    entityId: 'water',
    opType: 'CRT',
  },
};

const longQuestion = async ([a, b], serverReads, order) => {
  await add(a, 'title');
  await a.sync();
  await b.sync();
  const start = Date.now();
  const at = (d, hours) =>
    d.page.evaluate((t) => __setTime(t), start + hours * HOUR + 60_000);
  let isFirst = true;
  await b.page.evaluate((x) => (globalThis.__serverReads = x), serverReads);
  await b.page.route('**/api/**/field**', async (route) => {
    const response = await route.fetch();
    if (isFirst) await at(b, 4);
    isFirst = false;
    await route.fulfill({ response });
  });
  await b.sync();
  await b.page.unroute('**/api/**/field**');
  // With A first: an hour before B wakes. With B first: an hour after B has written.
  for (const n of order) {
    const d = n === 'A' ? a : b;
    if (n === 'A') await at(a, order[0] === 'A' ? 3 : 5);
    await update(d, 'title', { title: `by ${n}` });
  }
  await b.page.evaluate(() => delete globalThis.__serverReads);
  for (const d of [a, b]) await at(d, 6);
  for (const d of [a, b, a]) await d.sync();
  const shown = [...(await titles(a)), ...(await titles(b))];
  const last = `by ${order[1]}`;
  return [shown.join() === `${last},${last}`, `shows: ${shown.join()} (${last})`];
};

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
  /** A task in a section is deleted, and that is undone. */
  'undone deletion, section': async ([a, b]) => {
    await add(a, 'task');
    const section = (type, more, opType) =>
      dispatch(a, {
        type: `[Section] ${type}`,
        ...more,
        meta: { isPersistent: true, entityType: 'SECTION', entityId: 'sec', opType },
      });
    const contextId = INBOX;
    await section(
      'Add Section',
      {
        section: {
          id: 'sec',
          contextId,
          contextType: 'PROJECT',
          title: 'Section',
          taskIds: [],
        },
      },
      'CRT',
    );
    await section(
      'Add Task to Section',
      { sectionId: 'sec', taskId: 'task', afterTaskId: null, sourceSectionId: null },
      'MOV',
    );
    await a.sync();
    await b.sync();
    await act(a, { k: 'delete', id: 'task' });
    await a.page.getByRole('button', { name: /undo/i }).click();
    await wait(1500);
    for (const d of [a, b, a]) await d.sync();
    const [x, y] = [await data(a), await data(b)].map(
      ({ task, section: all }) =>
        `${task.ids.join() || 'no task'} in ${all.entities['sec'].taskIds.join() || 'no section'}`,
    );
    return [x === 'task in task' && x === y, `A: ${x}, B: ${y}`];
  },
  /** A archives a task whose subtask B plans at the same time. B takes it out again. */
  'planned while it was archived': async ([a, b]) => {
    await add(a, 'trip');
    await act(a, { k: 'sub', id: 'pack', title: 'pack', parentId: 'trip' });
    await a.sync();
    await b.sync();
    await act(a, { k: 'archiveOne', id: 'trip' });
    const dueWithTime = new Date().setHours(33, 0, 0, 0);
    const { pack } = (await data(b)).task.entities;
    await plan(b, pack, { dueWithTime, remindAt: dueWithTime });
    for (const d of [a, b, a, b]) await d.sync();
    await act(b, { k: 'unarchive', id: 'trip' });
    await wait(1500);
    for (const d of [b, a, b]) await d.sync();
    const of = async (d) => (await data(d)).task.entities['pack']?.dueWithTime;
    const [x, y] = [await of(a), await of(b)];
    return [x === dueWithTime && y === x, `A: ${x}, B: ${y} (${dueWithTime})`];
  },
  /** A deletes a habit. B doesn't know yet and taps it in the header a moment later. */
  'habit tapped after it was deleted': async ([a, b]) => {
    await dispatch(a, WATER);
    await a.sync();
    await b.sync();
    const meta = (more) => ({
      isPersistent: true,
      entityType: 'SIMPLE_COUNTER',
      entityId: 'water',
      ...more,
    });
    await dispatch(a, {
      type: '[SimpleCounter] Delete SimpleCounter',
      id: 'water',
      meta: meta({ opType: 'DEL' }),
    });
    await wait(1500);
    const today = await b.page.evaluate(() => bench._player.dayStr(0));
    await dispatch(b, {
      type: '[SimpleCounter] Increase SimpleCounter Counter Today',
      id: 'water',
      increaseBy: 1,
      today,
    });
    for (const d of [a, b, a]) await d.sync();
    const [x, y] = [await data(a), await data(b)].map(
      (all) => all.simpleCounter.entities['water']?.countOnDay[today] ?? 'gone',
    );
    return [x === 1 && y === 1, `the habit on A: ${x}, on B: ${y}`];
  },
  /** The account holds a habit and nothing else. B has a task of its own. */
  'only habits in the account': async ([a, b]) => {
    await dispatch(a, WATER);
    await a.sync();
    await add(b, 'own');
    await b.sync();
    const isAsked = b.events.some((e) => e.startsWith('dialog'));
    return [isAsked, isAsked ? 'B is asked which side to keep' : 'nobody is asked'];
  },
  /** An assistant or the local interface can do that, the app itself does not offer it. */
  'estimate typed for a task with subtasks': async ([a, b]) => {
    await add(a, 'trip');
    await act(a, { k: 'sub', id: 'pack', title: 'pack', parentId: 'trip' });
    await update(a, 'trip', { timeEstimate: HOUR });
    await wait(1000);
    await a.sync();
    await b.sync();
    const [x, y] = [await data(a), await data(b)].map(
      ({ task }) => task.entities['trip'].timeEstimate / 60_000,
    );
    return [x === y, `minutes on A: ${x}, on B: ${y}`];
  },
  /** A minute is tracked on A. Later B deletes the task, and A syncs only after that. */
  'tracked before the task was deleted': async ([a, b]) => {
    await add(a, 'tracked');
    await add(a, 'other');
    await a.sync();
    await b.sync();
    // The first one also plans the task for today, and that takes the time along.
    for (const ms of [1000, 60_000]) await act(a, { k: 'tick', id: 'tracked', ms });
    const later = (d, minutes) =>
      d.page.evaluate((t) => __setTime(t), Date.now() + minutes * 60_000);
    await later(b, 5);
    await act(b, { k: 'delete', id: 'tracked' });
    await b.sync();
    await later(a, 30);
    for (const d of [a, b, a]) await d.sync();
    const left = [...(await titles(a)), ...(await titles(b))];
    return [left.join() === 'other,other', `left: ${left.join()}`];
  },
  /** B's clock is two hours slow. After a start, B doesn't sync before it writes. */
  'slow clock: the later title wins': async ([a, b]) => {
    await add(a, 'title');
    await a.sync();
    await b.sync();
    await b.restart();
    await update(a, 'title', { title: 'earlier' });
    // The app doesn't correct a few seconds, and the clock here isn't set more exactly.
    await wait(6000);
    await update(b, 'title', { title: 'later' });
    for (const d of [a, b, a]) await d.sync();
    const shown = [...(await titles(a)), ...(await titles(b))];
    return [shown.join() === 'later,later', `shows: ${shown.join()}`];
  },
  /** B asks, and is only woken for the answer four hours later, like a phone. */
  'question on its way for hours: B writes last': (devices) =>
    longQuestion(devices, 'asked', ['A', 'B']),
  'question on its way for hours: A writes last': (devices) =>
    longQuestion(devices, 'answered', ['B', 'A']),
  /** A archives a task with time of its own. B drags another one onto it, not knowing. */
  'dragged onto a task that was archived': async ([a, b]) => {
    const today = await a.page.evaluate(() => bench._player.dayStr(0));
    for (const id of ['trip', 'pack']) await add(a, id);
    await update(a, 'trip', { timeSpentOnDay: { [today]: 98_000 } });
    await a.sync();
    await b.sync();
    await act(a, { k: 'archiveOne', id: 'trip' });
    await a.sync();
    await act(b, { k: 'nest', id: 'pack', parentId: 'trip' });
    await wait(1000);
    for (const d of [b, a, b]) await d.sync();
    const seen = [];
    for (const d of [a, b]) {
      const all = [
        ...(await archivedOn(d)),
        ...Object.values((await data(d)).task.entities),
      ];
      for (const id of ['trip', 'pack'])
        seen.push((all.find((t) => t.id === id)?.timeSpentOnDay[today] ?? 0) / 1000);
    }
    return [seen.join() === '98,0,98,0', `seconds, trip and pack, on A and B: ${seen}`];
  },
  /** A takes a task off today. B, not knowing, plans it for today, where it still is. */
  'planned for the day it already has': async ([a, b]) => {
    await act(a, { k: 'add', id: 'call', title: 'call', projectId: INBOX, due: 0 });
    await add(a, 'other');
    await a.sync();
    await b.sync();
    await act(a, { k: 'plan', id: 'call', day: 3 });
    await wait(1500);
    const today = await b.page.evaluate(() => bench._player.dayStr(0));
    const taskIds = ['other', 'call'];
    await dispatch(b, {
      type: '[Task Shared] planTasksForToday',
      taskIds,
      today,
      meta: { isPersistent: true, entityType: 'TASK', entityIds: taskIds, opType: 'UPD' },
    });
    for (const d of [a, b, a]) await d.sync();
    const [x, y] = [await data(a), await data(b)].map(
      (all) => all.task.entities.call.dueDay,
    );
    return [x === today && y === today, `A: ${x}, B: ${y} (${today})`];
  },
  'two time zones: snoozed': (devices) =>
    inTwoTimeZones(devices, { remindAt: EVENING(0) + HOUR / 6 }),
  'two time zones: an hour later': (devices) =>
    inTwoTimeZones(devices, { dueWithTime: EVENING(1), remindAt: EVENING(1) }),
  'two time zones: a day later': (devices) =>
    inTwoTimeZones(devices, { dueWithTime: EVENING(24), remindAt: EVENING(24) }),
  'two time zones: another title': (devices) =>
    inTwoTimeZones(devices, { title: 'call Anna' }),
  'closed while taking the data of an account, before the archive is written': (
    d,
    _,
    account,
  ) => closedWhileTaking(d, account, 0),
  'closed while taking the data of an account, after the first write': (d, _, account) =>
    closedWhileTaking(d, account, 1),
  /** A new device joins a large account, and is closed before its archive is written. */
  'closed while a large archive arrives': async ([a, b]) => {
    await a.page.evaluate(() => bench.fill(10_000, 20_000));
    for (let i = 0; i < 5; i++) await a.sync();
    await b.page.evaluate(() => {
      fieldSync._archiveDb.saveArchivesAtomic = () => {
        globalThis.__isClosing = true;
        return new Promise(() => undefined);
      };
    });
    b.sync().catch(() => undefined);
    await b.page.waitForFunction(() => globalThis.__isClosing, undefined, {
      timeout: 80_000,
    });
    await wait(500);
    // On a slower computer, the state is saved while the archive is still being filled.
    const cdp = await b.context.newCDPSession(b.page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 5 });
    await b.restart();
    let n = 0;
    for (let i = 0; i < 12 && n < 20_000; i++) {
      await wait(2500);
      n = (await archivedOn(b)).length;
    }
    await compress(b);
    await wait(3000);
    for (const d of [b, a, b]) await d.sync();
    const [x, y] = [(await archivedOn(a)).length, (await archivedOn(b)).length];
    return [
      n === 20_000 && x === n && y === n,
      `after the start B has ${n} of 20,000; compressed there: A ${x}, B ${y}`,
    ];
  },
  'missing on the disk, then compressed': async (devices) => {
    const [n, a, b] = await missingOnDisk(devices, compress);
    // Compressing takes the one subtask away, and nothing else.
    return [n === 2 && a === 51 && b === 51, `B had ${n}, then A ${a}, B ${b} (51)`];
  },
  'missing on the disk, then "use this device\'s data"': async (devices) => {
    const [n, a, b] = await missingOnDisk(devices, (d) =>
      d.page.evaluate(() => bench.useMine()),
    );
    return [n === 2 && a === 52 && b === 52, `B had ${n}, then A ${a}, B ${b} (52)`];
  },
  /** Both have data of their own and set up the same new account at the same moment. */
  'two devices set the first password at once': async ([a, b], other) => {
    for (const d of [a, b]) {
      await add(d, `from ${d.name}`);
      await act(d, { k: 'backup' });
      await act(d, { k: 'restore' });
      await d.connect(other, '');
    }
    await b.page.route('**/api/**/field**', async (route) => {
      const { replaces } = JSON.parse(gunzipSync(route.request().postDataBuffer()));
      if (replaces?.isLast) await a.page.evaluate(() => bench.setPassword('one'));
      await route.continue();
    });
    const refused = await b.page
      .evaluate(() => bench.setPassword('one'))
      .then(
        () => 'B replaced it',
        (e) => (/another device has written/i.test(e) ? 'B was refused' : String(e)),
      );
    await b.page.unroute('**/api/**/field**');
    // As a person does it: first the password of the account, then the question.
    void b.page.evaluate(() => bench.sync('full')).catch(() => undefined);
    const unlock = b.page.locator('dialog-enter-encryption-password');
    const question = b.page.locator('dialog-sync-conflict');
    await unlock
      .or(question)
      .waitFor({ timeout: 15_000 })
      .catch(() => undefined);
    if (await unlock.isVisible()) {
      await unlock.locator('input').first().fill('one');
      await unlock.getByRole('button', { name: /unlock/i }).click();
      await question.waitFor({ timeout: 15_000 }).catch(() => undefined);
    }
    const isAsked = await question.isVisible();
    if (isAsked) {
      await question.getByText("Use my account's tasks").click();
      await question.getByRole('button', { name: 'Continue' }).click();
    }
    await wait(4000);
    for (const d of [b, a, b]) await d.sync();
    const [x, y] = [(await titles(a)).join(), (await titles(b)).join()];
    return [
      isAsked && x === 'from A' && y === x,
      `${refused}, B is ${isAsked ? '' : 'not '}asked; A has ${x}, B has ${y}`,
    ];
  },
  /** 1,000 tasks with 12 KB of notes each, then all of it again as a replacement. */
  'long notes': async ([a, b]) => {
    await a.page.evaluate(() => bench.fill(1000, 0));
    await a.sync();
    await a.page.evaluate(async () => {
      for (let i = 0; i < 1000; i++)
        void bench._player.harness.dispatch({
          type: '[Task Shared] updateTask',
          task: {
            id: `filled-${i}`.padEnd(21, 'x'),
            changes: { notes: `${i} ünd `.repeat(3000).slice(0, 12_000) },
          },
          meta: { isPersistent: true, entityType: 'TASK', opType: 'UPD' },
        });
      await bench.flush();
    });
    const count = async (d) =>
      Object.values((await data(d)).task.entities).filter((t) => t.notes?.length > 11_000)
        .length;
    await a.sync();
    await b.sync();
    const first = await count(b);
    await a.page.evaluate(() => bench.useMine()).catch(() => undefined);
    await add(a, 'last');
    await a.sync();
    await b.sync();
    const isThere = (await titles(b)).includes('last');
    const left = await a.page.evaluate(() => fieldSync.unsentCount);
    return [
      first === 1000 && isThere && !left && (await count(b)) === 1000,
      `${first} of 1000 long notes, after the replacement ${await count(b)}, a new task: ${isThere}, unsent: ${left}`,
    ];
  },
  ...Object.fromEntries(
    [
      ['nothing in between', {}],
      ['the connection breaks after page 1', { breakAt: 2 }],
      ['the connection breaks after page 2', { breakAt: 3 }],
      ['the app is closed after page 1', { breakAt: 2, isClosed: true }],
      ['the app is closed after page 2', { breakAt: 3, isClosed: true }],
      ['typed before page 1', { typeAt: [1] }],
      ['typed during page 2', { typeAt: [2] }],
      ['typed during the last page', { typeAt: [3] }],
      ['typed after the last page', { typeAt: [4] }],
      ['typed all the time', { typeAt: [1, 2, 3, 4, 5] }],
      ['typed all the time, busy computer', { isTyping: true }],
      ['typed all the time, busy, small account', { isTyping: true, open: 30 }],
      ['replaced once more after page 1', { againAt: 2 }],
      ['replaced once more after the last page', { againAt: 4 }],
      ['typed after the last page, small account', { typeAt: [2], open: 30 }],
    ].map(([name, how]) => [
      `all data replaced elsewhere: ${name}`,
      (devices) => replacedElsewhere(devices, how),
    ]),
  ),
};

let isRed = false;
for (const [name, play] of Object.entries(SCENES)) {
  if (!name.includes(only)) continue;
  const devices = [];
  try {
    const id = `known-${name.replace(/\W+/g, '')}-${Date.now()}`;
    const [account, other] = [await createAccount(id), await createAccount(`${id}-2`)];
    for (const n of /^(all data|two time)/.test(name) ? ['A', 'B', 'C'] : ['A', 'B']) {
      const slow = name.startsWith('slow') && n === 'B' ? 2 * HOUR : 0;
      const d = await Device.open(browser, n, {
        app: app.url,
        dayStart: new Date().setHours(0, 0, 0, 0),
        start: Date.now() - slow,
        clockError: -slow,
        timezoneId:
          name.startsWith('two time') && n === 'B' ? 'Asia/Tokyo' : 'Europe/Berlin',
      });
      devices.push(d);
      const isLater =
        name.startsWith('two devices') || (n === 'A' && name.startsWith('note'));
      if (!isLater) await d.connect(account);
    }
    const [isRight, text] = await play(devices, other, account);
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
