// Random days without a browser: the app's real reducers and engine on two or three devices,
// everything a person can do in random order, bad networks, an app that is closed or killed,
// a wrong clock, days that pass, a new password, a server that goes back to an older copy.
//   node tools/field-sync/checks/build.mjs [checkout]
//   node tools/field-sync/checks/days.mjs 1 100 [--seconds=55] [--parts] [--show]
// `FAULTS=<name>` plants a fault, see ../faults. Four things must always hold:
//   1. If only one device did something, afterwards everybody shows exactly what it showed.
//   2. Whatever was done where, all devices, a restarted one and a new one show the same.
//   3. In every field is what a person wrote last (truth.mjs), and nothing is gone that nobody
//      deleted, or in the list and in the archive, or in no list.
//   4. What the screen shows is what the rows say (`fieldSync.check()`), and no sync fails.
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const option = (name, fallback) =>
  args.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const [from = 1, to = 40] = args.filter((a) => !a.startsWith('--')).map(Number);
const file = join(
  HERE,
  '.built',
  args.includes('--parts') ? 'device-parts.mjs' : 'device.mjs',
);
process.env.DEVICE = file;
process.env.TZ ??= 'Europe/Berlin';

// A clock that can be moved on, and that can be wrong on one device.
const RealDate = Date;
let shift = 0;
let skew = 0;
const now = () => RealDate.now() + shift + skew;
globalThis.Date = class Date extends RealDate {
  constructor(...a) {
    if (a.length) super(...a);
    else super(now());
  }
  static now() {
    return now();
  }
};
const { boot, close, newDisk, Server, providerOf, out } =
  await import('../review/lib.mjs');
const { makeActions } = await import('../review/actions.mjs');
const { rng, view: reviewView, diff, alike } = await import('../review/fuzz-lib.mjs');
const { makeMoreActions } = await import('./more-actions.mjs');
const { facts, Truth } = await import('./truth.mjs');
const extra = await import(`${file}?A`);
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const HOUR = 3_600_000;
let unhandled = [];
process.removeAllListeners('unhandledRejection');
process.on('unhandledRejection', (e) =>
  unhandled.push(String(e?.stack ?? e).slice(0, 300)),
);

const WEIGHTS = {
  addTask: 4,
  addSub: 4,
  done: 4,
  archive: 3,
  restore: 3,
  toSub: 2,
  toMain: 2,
  moveSub: 2,
  tick: 2,
};

/** The review's view, and since when a habit is avoided: the first day with a number, also 0. */
const view = (d) => {
  const v = reviewView(d);
  for (const h of Object.values(d.state().simpleCounter.entities))
    if (h?.streakDirection === 'avoid')
      v[`habit:${h.id}`] = {
        ...v[`habit:${h.id}`],
        since: Object.keys(h.countOnDay).sort()[0],
      };
  // A time says its day.
  for (const key in v)
    if (key.startsWith('task:') && v[key].dueWithTime)
      v[key] = { ...v[key], dueDay: undefined };
  return v;
};
/** Cards stand for tasks that are there: one that is gone is not shown, but stays listed. */
/** The app shows when work began and ended in minutes, and rounds it itself now and then. */
const inMinutes = (tt, isLeftOut) =>
  isLeftOut
    ? undefined
    : Object.fromEntries(
        Object.entries(tt).map(([k, x]) => [
          k,
          {
            ...x,
            s: x.s && Math.round(x.s / 60_000),
            e: x.e && Math.round(x.e / 60_000),
          },
        ]),
      );
const stopwatches = (d) =>
  Object.values(d.state().simpleCounter.entities)
    .filter((h) => h?.isOn)
    .map((h) => h.id)
    .sort();
let isClockWrong = false;
/**
 * Known and open: a subtask was planned while another device archived its task. Taken back out
 * of the archive, it has no plan on the device that does it, and has one on the others.
 */
const unplanned = new Set();
const cardsOf = (v) => ({
  // An archived task has no reminder any more; what is left of one shows nowhere.
  ...Object.fromEntries(
    Object.entries(v).map(([k, x]) =>
      k.startsWith('archived:') ? [k, { ...x, remindAt: undefined }] : [k, x],
    ),
  ),
  ...Object.fromEntries(
    [...unplanned]
      .filter((k) => v[k])
      .map((k) => [
        k,
        { ...v[k], dueDay: undefined, dueWithTime: undefined, remindAt: undefined },
      ]),
  ),
  // With a clock that is a day off, so is the start of work: known, and not counted.
  tt: inMinutes(
    // The times of a project that is deleted stay on the other devices. No page shows them.
    Object.fromEntries(
      Object.entries(v.tt).filter(
        ([k]) => !k.startsWith('project:') || v[`project:${k.split(':')[1]}`],
      ),
    ),
    isClockWrong,
  ),
  // One entry per board and column, so that a difference says which.
  boards: v.boards.map((b) => b.id),
  ...Object.fromEntries(
    v.boards.flatMap((b) => [
      [`board:${b.id}`, { ...b, panels: b.panels.map((p) => p.id) }],
      ...b.panels.map((p) => [
        `panel:${p.id}`,
        { ...p, taskIds: p.taskIds.filter((id) => v[`task:${id}`]) },
      ]),
    ]),
  ),
});
/**
 * Known and open: a task whose row names a parent that the screen doesn't show, because that
 * one is a subtask itself or was archived without it. When the parent is free again, others
 * show it there and the device that freed it only does after the next news. So where these
 * tasks are isn't compared, only that they are there and what is in them.
 */
const limbo = new Set();
const besides = (v) => {
  if (!limbo.size) return v;
  const out = {};
  const ids = (list) => list?.filter((id) => !limbo.has(id));
  for (const [key, x] of Object.entries(v)) {
    if (/^(task|archived):/.test(key)) {
      const { title, notes, isDone, priority } = x;
      if (limbo.has(x.id)) out[key] = { title, notes, isDone, priority };
      else if (x.subTaskIds?.some((id) => limbo.has(id)))
        out[key] = { title, notes, isDone, subTaskIds: ids(x.subTaskIds) };
      // The time of the task itself is shown on its first subtask, whichever that is.
      else if (limbo.has(x.parentId))
        out[key] = { ...x, timeSpent: 0, timeSpentOnDay: 0, timeEstimate: 0 };
      else out[key] = x;
    } else if (/^(project|tag|section):/.test(key))
      out[key] = {
        ...x,
        taskIds: ids(x.taskIds),
        backlogTaskIds: ids(x.backlogTaskIds),
        ...(x.order ? { order: ids(x.order) } : {}),
      };
    else out[key] = x;
  }
  return out;
};
/** The filter of a column says which cards it has, its list only in which order. */
const sameCards = ([a, b]) => {
  for (const key in a) {
    if (!key.startsWith('panel:') || !b[key]) continue;
    const both = a[key].taskIds.filter((id) => b[key].taskIds.includes(id));
    a[key].taskIds = both;
    b[key].taskIds = b[key].taskIds.filter((id) => both.includes(id));
  }
  return [a, b];
};
const apart = (a, b) =>
  diff(...sameCards(alike(cardsOf(besides(a)), cardsOf(besides(b))))).filter(
    (l) => !l.startsWith('.planner') || ![...limbo].some((id) => l.includes(id)),
  );
const DERIVED = /^(list (tag:TODAY|plan)\b|panel\.view )/;
const isRealDifference = (line) => {
  if (DERIVED.test(line)) return false;
  if (
    limbo.size &&
    /^(list|task)/.test(line) &&
    [...limbo].some((id) => line.includes(id))
  )
    return false;
  if (isClockWrong && line.startsWith('tt ')) return false;
  if (
    /^task\.(remind|at|day)/.test(line) &&
    [...unplanned].some((id) => line.includes(id))
  )
    return false;
  // An entry without anything in it.
  if (/^tt (vanishes|appears)/.test(line)) return false;
  if (!line.startsWith('session')) return true;
  const [a, b] = line
    .slice(line.indexOf('): ') + 3)
    .split(' | ')
    .map((x) => {
      try {
        return JSON.stringify(inMinutes({ x: JSON.parse(x) }));
      } catch {
        return x;
      }
    });
  const isNothing = (x) => x === 'nothing' || x === '{"x":{}}';
  return !isClockWrong && a !== b && !(isNothing(a) && isNothing(b));
};

/** Kinds of action that meet often in the faults that were found by reading. */
const FAMILIES = {
  moves:
    'addSub addSub putAway putAway restore restore toSub toMain moveSub delete done undoDelete finishDay editArchived title moveProject deleteTask track'
      .replace('delete ', '')
      .split(' '),
  counts:
    'tick track spent roundUp counter tapHabit addHabit metric ttData putAway deleteTask addSub toSub editArchived'.split(
      ' ',
    ),
};

const play = async (seed) => {
  const draw = rng(seed * 6133);
  // Another device can repeat what the last one drew, or draw the opposite of it: then both
  // do the same to the same thing, or each does to the other's what the other does to its own.
  let drawn_ = [];
  let echo;
  const R = () => {
    if (echo?.numbers.length) {
      const r = echo.numbers.shift();
      return echo.isOpposite ? 1 - r - 1e-9 : r;
    }
    const r = draw();
    drawn_.push(r);
    return r;
  };
  const pick = (a) => a[Math.floor(R() * a.length)];
  const chance = (p) => R() < p;
  // Every day begins at a time of its own, the same whenever it is played.
  shift = Date.UTC(2026, 11, 29, seed % 24) - RealDate.now();
  skew = 0;
  unhandled = [];
  const server = new Server(chance(0.3) ? 7 : 1000);
  const names = seed % 3 === 0 ? ['A', 'B', 'C'] : ['A', 'B'];
  const wrongClock =
    seed % 4 === 0 ? { [pick(names)]: pick([-26, -1, 1, 26]) * HOUR } : {};
  isClockWrong = seed % 4 === 0;
  limbo.clear();
  unplanned.clear();
  const log = [];
  const found = [];
  const report = (kind, lines) => {
    for (const l of lines.slice(0, 6)) found.push(`${kind}: ${l}`);
    if (lines.length) log.push(`!! ${kind}: ${lines[0].slice(0, 160)}`);
  };
  const dev = {};
  let truth = new Truth(names, isClockWrong);
  let key = 'password-1';
  let step = 0;
  let fault;
  const use = (n) => {
    globalThis.indexedDB = dev[n].disk_.idb;
    skew = wrongClock[n] ?? 0;
  };
  const provider = (o) =>
    providerOf(
      {
        exchange(user, wire) {
          const was = skew;
          skew = 0;
          try {
            return server.exchange(o.user ?? user, wire);
          } finally {
            skew = was;
          }
        },
        onLanded: () => undefined,
      },
      1,
      {
        before: async () => {
          await o.during?.();
          if (o.fault === 'no request') throw new Error('offline');
        },
        after: async () => {
          if (o.fault === 'lost answer') {
            o.fault = undefined;
            throw new Error('offline');
          }
        },
      },
    );
  const wake = async (n, disk, isFresh) => {
    globalThis.indexedDB = disk.idb;
    skew = wrongClock[n] ?? 0;
    const d = await boot(disk, { name: n, hasMeaningful: () => !isFresh });
    const old = dev[n];
    dev[n] = Object.assign(d, {
      disk_: disk,
      net: old?.net ?? {},
      banners: old?.banners ?? 0,
    });
    d.prov = provider(d.net);
    d.prov.getEncryptKey = () => Promise.resolve(d.key ?? key);
    d.svc = d.syncService({ _banners: { open: () => d.banners++ } });
    await d.engine._rowsReady;
    setDay(n);
    return d;
  };
  const dayOf = (d) => d.D.day(new RealDate(RealDate.now() + shift));
  const setDay = (n) => {
    const d = dev[n];
    d.today = dayOf(d);
    d.dispatch(
      d.A.appState.setTodayString({ todayStr: d.today, startOfNextDayDiffMs: 0 }),
    );
  };
  const settle = async (n) => {
    await dev[n].handler.whenLocalOperationsSettled();
    await dev[n].engine.flush();
  };
  /** True if it went through. A sync without a planted network fault has to. */
  const sync = async (n, mishap) => {
    use(n);
    const d = dev[n];
    d.net.fault = mishap;
    // Four seconds after a change the engine saves the whole state, whatever is going on.
    if (chance(0.3)) setTimeout(() => d.engine._saveState(), Math.floor(R() * 12));
    try {
      await d.svc._exchange(d.prov);
      if (!mishap || d.net.fault === mishap) truth.synced(n);
      log.push(`  ${n} syncs`);
      return true;
    } catch (e) {
      log.push(`  ${n} syncs, ${mishap ?? 'FAILED'}`);
      // The server has it, only the answer is gone.
      if (mishap === 'lost answer') for (const x of truth.known[n]) truth.pool.add(x);
      if (!mishap)
        report('a sync fails', [`${n}: ${String(e?.stack ?? e).slice(0, 220)}`]);
      return false;
    } finally {
      d.net.fault = undefined;
    }
  };
  const restart = async (n, isKilled) => {
    use(n);
    const d = dev[n];
    // The app saves a running timer now and then, and when it is closed. What was tracked
    // since is lost with the power; the sync has a check of its own for that.
    for (const [id, date] of d.ticking ?? [])
      if (d.state().tasks.entities[id])
        d.dispatch(d.A.ttSync({ taskId: id, date, duration: 3000 }));
    d.ticking?.clear();
    await settle(n);
    const before = view(d);
    await close(d, isKilled);
    await wake(n, d.disk_);
    await settle(n);
    log.push(`${n} is ${isKilled ? 'killed' : 'closed'} and started`);
    report(
      'a restart changes',
      apart(before, view(dev[n])).map((x) => `${n} ${x}`),
    );
  };
  const actions = { ...makeActions(R), ...makeMoreActions(R, extra) };
  // Several days of tracking for one item of a random list would hide the rest.
  delete actions.removeFromToday;
  // A day with a bit of everything hardly ever does the same thing on two devices. So most
  // days have a few kinds of action only, drawn from all, or a family of them.
  const kinds = Object.keys(actions);
  const theme = pick(['all', 'few', 'few', 'few', 'moves', 'moves', 'moves', 'counts']);
  const drawn = {
    all: kinds,
    few: [...Array(9)].map(() => pick(kinds)).concat('addTask', 'title'),
    ...FAMILIES,
  }[theme];
  log.push(`theme: ${theme === 'few' ? drawn : theme}`);
  // Two or three tasks and many short rounds, so that the devices meet on the same ones.
  const isSmall = chance(0.6);
  if (isSmall)
    for (const k of ['addTask', 'addNote', 'addProject']) actions[k].isRare = true;
  const bag = drawn
    .filter((k) => !isSmall || !actions[k].isRare)
    .flatMap((k) => Array(WEIGHTS[k] ?? 1).fill(k));
  const act = async (n, name, isEcho) => {
    const minutes = isEcho ? 3 : 2 + Math.floor(R() * 4);
    // A few minutes pass. Around midnight everybody turns to the new day.
    shift += minutes * 60_000;
    for (const m of names)
      if (dayOf(dev[m]) !== dev[m].today) {
        use(m);
        setDay(m);
      }
    use(n);
    const d = dev[n];
    const was = facts(view(d));
    let text;
    for (let i = 0; i < 8 && !text; i++) text = await actions[name ?? pick(bag)](d);
    if (!text) return undefined;
    noteLimbo(n);
    if (/^tick/.test(text)) (d.ticking ??= new Map()).set(text.slice(5), d.today);
    await settle(n);
    // The rows of the archive are fetched for it.
    if (/^restore/.test(text))
      for (const t of Object.values(d.state().tasks.entities)) {
        const row = d.rows.store.rows.get(`task:${t.id}`);
        if ((row?.at?.[1] && !t.dueWithTime) || (row?.day?.[1] && !t.dueDay))
          unplanned.add(`task:${t.id}`);
      }
    step++;
    // Taking back a deletion forgets the section on this device; the others keep it. Open.
    const undone = /^delete\+undo (\S+)/.exec(text)?.[1];
    if (
      undone &&
      Object.keys(was.get(`task:${undone}`) ?? {}).some((f) => /^section/.test(f))
    )
      limbo.add(undone);
    truth.step(n, text, was, facts(view(d)), step);
    log.push(`${step} ${n} ${text}`);
    // One device's stamp has to be later than another's from the step before.
    await wait(2);
    return text;
  };
  const noteLimbo = (n) => {
    const { entities } = dev[n].state().tasks;
    for (const [id, row] of dev[n].rows.store.rows) {
      const parent = id.startsWith('task:') && row['parentId']?.[1];
      const t = parent && entities[id.slice(5)];
      if (!t || t.parentId === parent) continue;
      for (const x of [t.id, parent]) {
        limbo.add(x);
        truth.moved.add(`task:${x}`);
      }
    }
  };
  const all = async () => {
    for (const n of [...names, ...names, ...names]) {
      await sync(n);
      noteLimbo(n);
    }
  };
  const equal = async (what, than) => {
    const first = than ?? view(dev[names[0]]);
    for (const n of names)
      // The app works out from the dates what is on a day; its lists only say in which order.
      report(
        `${what}, ${n} differs`,
        apart(view(dev[n]), first).map((x) => x.slice(0, 260)),
      );
  };
  /** Every task is in exactly one place where somebody would find it. */
  const findable = (n) => {
    const s = dev[n].state();
    const lost = [];
    const listed = new Map();
    for (const p of Object.values(s.projects.entities))
      for (const id of [...p.taskIds, ...p.backlogTaskIds])
        listed.set(id, [...(listed.get(id) ?? []), p.id]);
    for (const t of Object.values(s.tasks.entities)) {
      if (t.parentId) {
        if (!s.tasks.entities[t.parentId]?.subTaskIds.includes(t.id))
          lost.push(`${n} ${t.id} says it is under ${t.parentId}, which doesn't show it`);
      } else if (listed.get(t.id)?.join() !== t.projectId)
        lost.push(
          `${n} ${t.id} of ${t.projectId} is listed in [${listed.get(t.id) ?? ''}]`,
        );
      for (const part of [dev[n].disk.young, dev[n].disk.old])
        if (part?.task.entities[t.id])
          lost.push(`${n} ${t.id} is in the list and in the archive`);
    }
    for (const id of listed.keys())
      if (!s.tasks.entities[id])
        lost.push(`${n} a project lists ${id}, which isn't there`);
    return lost;
  };
  const checkAll = async (what) => {
    for (const n of names) {
      use(n);
      report('findable', findable(n));
      report(`written last, on ${n}`, truth.check(facts(view(dev[n]))));
      report(
        'the screen and the rows',
        (await dev[n].engine.check())
          .filter(isRealDifference)
          .filter((x) => {
            const project = /tt:project:([^:]+):/.exec(x)?.[1];
            return !project || dev[n].state().projects.entities[project];
          })
          .map((x) => `${n} ${x}`),
      );
      if (dev[n].errors.length)
        report(
          'an error',
          dev[n].errors.map((e) => `${n} ${String(e?.stack ?? e).slice(0, 200)}`),
        );
    }
    await equal(what);
    report('an error', unhandled);
    unhandled = [];
  };

  /**
   * Somebody restores a backup while the others have no network and go on. Afterwards
   * everybody has what was in the backup, and what the others began meanwhile.
   */
  const restore = async () => {
    await all();
    const n = pick(names);
    use(n);
    const copy_ = structuredClone({
      ...dev[n].engine._known,
      archiveYoung: dev[n].disk.young ?? dev[n].engine._known.archiveYoung,
      archiveOld: dev[n].disk.old ?? dev[n].engine._known.archiveOld,
    });
    const saved = view(dev[n]);
    log.push(`-- ${n} makes a backup, and restores it later`);
    for (let i = 3; i > 0; i--) await act(pick(names));
    await all();
    const begun = [];
    const others = names.filter((m) => m !== n);
    for (const m of others) {
      const before = new Set(Object.keys(view(dev[m])));
      await act(m, 'addTask');
      await act(m, pick(['title', 'addTask', 'addNote']));
      for (const key of Object.keys(view(dev[m])))
        if (/^(task|note):/.test(key) && !before.has(key))
          begun.push([key, view(dev[m])[key]]);
    }
    if (chance(0.5)) await act(n);
    use(n);
    const d = dev[n];
    [d.disk.young, d.disk.old] = structuredClone([copy_.archiveYoung, copy_.archiveOld]);
    d.dispatch(d.A.loadAllData({ appDataComplete: structuredClone(copy_) }));
    setDay(n);
    d.ticking?.clear();
    await settle(n);
    step++;
    log.push(`${step} ${n} restores the backup`);
    report(
      'the backup is there',
      apart(view(d), saved).map((x) => `${n} ${x}`),
    );
    if (chance(0.5)) {
      use(n);
      await d.svc.forceUploadLocalState(d.prov);
      log.push(`${n} replaces the account with it`);
    }
    for (const m of [n, ...others, n, ...others]) await sync(m);
    for (const m of names) {
      const v = view(dev[m]);
      report(
        'begun while a backup was restored',
        begun
          .filter(
            ([key, x]) => (v[key]?.title ?? v[key]?.content) !== (x.title ?? x.content),
          )
          .map(([key]) => `${m} doesn't have ${key}`),
      );
      const rest = Object.fromEntries(
        Object.entries(v).filter(([key]) =>
          /^(task|archived|note|tag|habit|repeat):/.test(key),
        ),
      );
      report(
        'after a backup was restored',
        Object.keys(saved)
          .filter(
            (key) => /^(task|archived|note|tag|habit|repeat):/.test(key) && !rest[key],
          )
          .map((key) => `${m} lacks ${key} of the backup`),
      );
    }
    for (const m of names)
      report(
        'after a backup was restored',
        apart(view(dev[m]), view(dev[n])).map((x) => `${m} ${x}`),
      );
    // Known and open: when work began on a day that the backup doesn't have comes back with the
    // next change, from before. So the times of work aren't compared any more.
    isClockWrong = true;
    // From here on, this is what everybody begins with.
    truth = new Truth(names, isClockWrong);
    truth.start(facts(view(dev[n])), step);
    limbo.clear();
    for (const m of names) noteLimbo(m);
    copy = undefined;
  };

  for (const n of names) await wake(n, newDisk(), true);
  await all();
  truth.start(facts(view(dev.A)), 0);
  const first = isSmall
    ? [
        'addProject',
        'addTag',
        'addTask',
        'addTask',
        'addSub',
        ...drawn.filter((k) => /^add[A-Z]/.test(k) && !/Task|Sub$/.test(k)),
        'metric',
      ]
    : 'addProject addTag addTask addTask addSub addSub addTask addHabit addSection addBoard addFolder repeat addProvider metric addNote'.split(
        ' ',
      );
  for (const name of [...first.slice(0, 5), ...new Set(first.slice(5))])
    await act('A', name);
  await all();
  let copy;
  const rounds = isSmall ? 22 : 9;
  const restoreIn = seed % 3 === 1 ? 2 + Math.floor(R() * 4) : -1;
  for (let r = 0; r < rounds && !found.length; r++) {
    // ---- between the rounds
    const x = R();
    if (x < (isSmall ? 0.05 : 0.15)) {
      shift += pick([3, 20, 30, 24 * 16]) * HOUR;
      for (const n of names) {
        use(n);
        setDay(n);
      }
      log.push('time passes');
      for (const n of names) await sync(n);
    } else if (x > 0.15 && x < (isSmall ? 0.17 : 0.22)) {
      const n = pick(names);
      await sync(n);
      use(n);
      for (const m of names) if (m !== n && chance(0.5)) await act(m);
      use(n);
      const isCut = chance(0.4);
      dev[n].net.fault = isCut ? pick(['no request', 'lost answer']) : undefined;
      let isDone = true;
      await dev[n].svc
        .replaceRemote(dev[n].prov, `password-${r + 2}`)
        .catch(() => (isDone = false));
      dev[n].net.fault = undefined;
      log.push(`${n} changes the password${isDone ? '' : ', which breaks off'}`);
      if (isDone) key = `password-${r + 2}`;
      else {
        // As the app: the person tries again, until it says that it worked.
        await dev[n].svc.replaceRemote(dev[n].prov, `password-${r + 2}`);
        key = `password-${r + 2}`;
      }
    } else if (x > 0.22 && x < (isSmall ? 0.25 : 0.3)) {
      const a = server.account(1);
      if (!copy) {
        log.push('the server makes a copy');
        copy = { ...a, rows: new Map(a.rows), marks: new Map(a.marks), key };
      } else if (copy.key === key) {
        log.push('the server goes back to its copy');
        Object.assign(a, {
          ...copy,
          rows: new Map(copy.rows),
          marks: new Map(copy.marks),
          next: undefined,
        });
        for (const n of names) for (const k of truth.known[n]) truth.pool.add(k);
      }
    }
    if (r === restoreIn) {
      await restore();
      if (found.length) break;
    }
    // ---- one round
    const isAlone = chance(0.45);
    log.push(`-- ${isAlone ? 'one device' : 'several at once'}`);
    if (isAlone) {
      await all();
      const n = pick(names);
      for (let i = 1 + Math.floor(R() * 5); i > 0; i--) await act(n);
      if (chance(0.3)) await restart(n, chance(0.5));
      use(n);
      await settle(n);
      // A stopwatch runs on its own device only, and nobody else's news stop it.
      for (const m of names) {
        const h = pick(Object.values(dev[m].state().simpleCounter.entities));
        if (!h || h.isOn || !chance(0.3)) continue;
        use(m);
        dev[m].dispatch(dev[m].A.counter.toggleSimpleCounterCounter({ id: h.id }));
        await settle(m);
      }
      use(n);
      const running = names.map((m) => [m, stopwatches(dev[m])]);
      const shown = view(dev[n]);
      const current = names.map((m) => [m, dev[m].state().tasks.currentTaskId]);
      await sync(n, chance(0.2) ? pick(['no request', 'lost answer']) : undefined);
      await all();
      await equal(`only ${n} did something`, shown);
      for (const [m, ids] of running) {
        const { entities } = dev[m].state().simpleCounter;
        const now = stopwatches(dev[m]);
        const expected = ids.filter((id) => entities[id]);
        if (String(now) !== String(expected))
          report('the stopwatch', [`${m}: ${expected} ran, now ${now}`]);
      }
      for (const [m, id] of current) {
        const s = dev[m].state().tasks;
        const t = id && s.entities[id];
        const expected = t ? (t.subTaskIds[0] ?? id) : null;
        if (id && s.currentTaskId !== id && s.currentTaskId !== expected)
          report('the timer', [`${m} tracked ${id}, now ${s.currentTaskId}`]);
        if (id && !t && s.currentTaskId === id)
          report('the timer', [`${m} still tracks ${id}, which is gone`]);
      }
    } else {
      if (isSmall || chance(0.6)) await all();
      // The same kind of thing on all of them, or something else on each.
      const kind = chance(0.4) ? pick(bag) : undefined;
      if (isSmall && chance(0.7)) {
        const isEcho = kind && chance(0.6);
        const isOpposite = chance(0.6);
        let numbers;
        for (const n of names) {
          drawn_ = [];
          if (numbers) echo = { numbers: [...numbers], isOpposite };
          await act(n, kind, isEcho);
          if (isEcho) numbers ??= drawn_;
          echo = undefined;
        }
      } else
        for (let i = 3 + Math.floor(R() * (isSmall ? 3 : 8)); i > 0; i--) {
          const n = pick(names);
          const y = R();
          if (y < 0.12)
            await sync(n, chance(0.4) ? pick(['no request', 'lost answer']) : undefined);
          else if (y < 0.2) await restart(n, chance(0.5));
          else if (y < 0.27) {
            // Something is done while the question is on its way.
            use(n);
            let isOver = false;
            dev[n].net.during = async () => {
              if (isOver) return;
              isOver = true;
              await act(
                n,
                pick(['title', 'addTask', 'tick', 'done', 'notes', 'counter']),
              );
            };
            await sync(n);
            dev[n].net.during = undefined;
          } else if (y < 0.32) {
            // The power fails while the question is on its way. A timer may be running.
            if (chance(0.6)) await act(n, 'tick');
            use(n);
            const d = dev[n];
            const before = view(d);
            await new Promise((die) => {
              d.net.during = async () => {
                d.net.during = undefined;
                await close(d, true);
                die();
                await new Promise(() => undefined);
              };
              void d.svc._exchange(d.prov);
            });
            d.ticking?.clear();
            await wake(n, d.disk_);
            await settle(n);
            log.push(`${n} is killed during a sync`);
            report(
              'killed during a sync',
              apart(before, view(dev[n])).map((l) => `${n} ${l}`),
            );
          } else await act(n);
        }
    }
    if (chance(0.3)) {
      use(names[0]);
      dev[names[0]].engine._saveState();
    }
    await all();
    if (!found.length)
      await checkAll(
        isAlone ? 'after one device did something' : 'after several did something',
      );
  }
  // ---- everybody starts once more, and a new device joins
  if (!found.length) {
    for (const n of names) await restart(n, chance(0.5));
    await all();
    names.push('N');
    wrongClock.N = 0;
    truth.known.N = new Set();
    await wake('N', newDisk(), true);
    if (chance(0.6)) {
      // The app is closed in the middle of its first sync, after some of the answers.
      const { pageSize } = server;
      server.pageSize = 7;
      const d = dev.N;
      let left = 1 + Math.floor(R() * 5);
      let isKilled = false;
      let die;
      const death = new Promise((resolve) => (die = resolve));
      d.net.during = async () => {
        if (left--) return;
        d.net.during = undefined;
        isKilled = true;
        await close(d, true);
        die();
        // An app that is gone does nothing more: an error would let it tidy up.
        await new Promise(() => undefined);
      };
      use('N');
      await Promise.race([d.svc._exchange(d.prov), death]);
      d.net.during = undefined;
      if (isKilled) {
        await wake('N', d.disk_, true);
        log.push('N is killed during its first sync');
      }
      server.pageSize = pageSize;
    }
    await all();
    await act('N', 'addTask');
    await all();
    await checkAll('with a new device');
  }
  // ---- how it ends: somebody signs in who has tasks already, or moves to another account
  if (!found.length && !chance(0.25)) {
    await all();
    limbo.clear();
    for (const n of names) noteLimbo(n);
    const account = view(dev.A);
    const alike_ = (what, n, than) =>
      report(
        what,
        apart(view(dev[n]), than).map((x) => `${n} ${x}`),
      );
    /** The sync of a device that should be asked first. */
    const isAsked = async (n) => {
      use(n);
      try {
        await dev[n].svc._exchange(dev[n].prov, dev[n].how);
        return false;
      } catch (e) {
        if (e?.name !== 'LocalDataConflictError') throw e;
        return true;
      }
    };
    const others = [...names];
    const newcomer = async (n, user) => {
      names.push(n);
      truth.known[n] = new Set();
      await wake(n, newDisk(), false);
      dev[n].net.user = user;
      for (const k of ['addProject', 'addTask', 'addTask', 'addSub', 'tapHabit', 'done'])
        await act(n, k);
      if (chance(0.5)) await act(n);
    };
    const ending = pick(['takes', 'keeps', 'moves', 'moves with unsent']);
    log.push(`-- the end: ${ending}`);
    // Known and open: habits alone don't count as "in use". With few rows per answer, the
    // habits of the other account can come before anybody is asked.
    server.pageSize = 1000;
    if (ending === 'takes' || ending === 'keeps') {
      await newcomer('X');
      const own = view(dev.X);
      const [stays, goes] = ending === 'takes' ? [account, own] : [own, account];
      if (!(await isAsked('X')))
        report('nobody was asked', [
          'X has tasks of its own and met an account that is in use',
        ]);
      alike_('only being asked changes', 'X', own);
      use('X');
      if (ending === 'takes') await dev.X.svc.forceDownloadRemoteState(dev.X.prov);
      else await dev.X.svc.forceUploadLocalState(dev.X.prov);
      await all();
      for (const n of names) alike_(`X ${ending}`, n, ending === 'takes' ? account : own);
    } else {
      await newcomer('Z', 2);
      await isAsked('Z');
      const second = view(dev.Z);
      if (ending === 'moves with unsent') await act('B', 'addTask');
      const before = view(dev.B);
      dev.B.net.user = 2;
      dev.B.prov.isOther = true;
      const wasAsked = await isAsked('B');
      if (ending === 'moves with unsent') {
        if (!wasAsked)
          report('nobody was asked', ['B had something unsent and met another account']);
        alike_('only being asked changes', 'B', before);
      } else {
        dev.B.prov.isOther = false;
        await sync('B');
        await sync('Z');
        alike_('B moved to another account', 'B', second);
        alike_('B moved to another account', 'Z', second);
        for (const n of others) if (n !== 'B') await sync(n);
        alike_('B moved to another account', 'A', account);
        await act('B', 'addTask');
        for (const n of ['B', 'Z', 'A']) await sync(n);
        alike_('B works in the other account', 'Z', view(dev.B));
        alike_('B works in the other account', 'A', account);
      }
    }
    for (const n of names) await restart(n, chance(0.5));
  }
  for (const n of names) {
    globalThis.indexedDB = dev[n].disk_.idb;
    clearTimeout(dev[n].engine._saveStateTimer);
    dev[n].engine._saveStateSoon = () => undefined;
  }
  return { found, log, steps: step };
};

const t0 = RealDate.now();
const limit = Number(option('seconds', '55')) * 1000;
const stopAt = Number(option('stop', '3'));
let runs = 0;
let steps = 0;
let bad = 0;
for (let seed = from; seed <= to && RealDate.now() - t0 < limit && bad < stopAt; seed++) {
  let r;
  const guard = new Promise((_, no) =>
    setTimeout(() => no(new Error('stuck')), 60_000).unref(),
  );
  try {
    r = await Promise.race([play(seed), guard]);
  } catch (e) {
    r = { found: [`stopped: ${String(e?.stack ?? e).slice(0, 500)}`], log: [], steps: 0 };
  }
  runs++;
  steps += r.steps;
  if (!r.found.length) continue;
  bad++;
  out(`seed ${seed}\n   ${[...new Set(r.found)].slice(0, 5).join('\n   ')}`);
  // Some things depend on the moment and don't come back with the same seed.
  const kept = join(
    HERE,
    '.built',
    `red-${seed}${process.env.FAULTS ? `-${process.env.FAULTS}` : ''}.txt`,
  );
  writeFileSync(kept, [...r.found, ...r.log].join('\n'));
  if (args.includes('--show')) out(r.log.join('\n'));
}
out(
  `${bad ? 'RED' : 'GREEN'} days: ${runs} runs, ${steps} steps, ${bad} wrong, ${Math.round((RealDate.now() - t0) / 1000)} s`,
);
process.exit(bad ? 1 : 0);
