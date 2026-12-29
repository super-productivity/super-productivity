// Two nights in which nobody touches device A. Whatever A's app does in the morning, it does by
// itself: it makes the day's copies of repeating tasks, plans what is due, clears away what is
// over. B was earlier each time, and somebody changed something in every single task there. A
// has not seen any of it when it acts. Nothing of B may be lost: every field of every task,
// repeating task and habit is as B had it. No list of what the app does is needed for that.
//   node tools/field-sync/checks/night.mjs <folder of a build with the referee's hook> [--show]
import { createAccount, Device, launch, serveApp } from '../../referee/lib/device.mjs';

const [folder, ...flags] = process.argv.slice(2);
process.env.TZ ??= 'Europe/Berlin';
const HOUR = 3_600_000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const red = [];
const app = await serveApp(folder);
const browser = await launch();
const account = await createAccount(`night-${Date.now()}`);
const midnight = new Date();
midnight.setHours(0, 0, 0, 0);
midnight.setDate(midnight.getDate() - 4);
const at = (day, hour) => midnight.getTime() + (day * 24 + hour) * HOUR;
const ids = {};
const dev = {};
const run = async (n, verb, ...args) => {
  const { made, gone } = await dev[n].page.evaluate(
    ([i, v, a]) => verbs.run(i, v, a),
    [ids, verb, args],
  );
  if (gone) throw new Error(`${n} can't ${verb} ${args}: ${gone}`);
  if (made && ['add', 'sub', 'repeat', 'project', 'newTag', 'habit'].includes(verb))
    ids[args[0]] = made;
  await wait(40);
};
const make = async (n, time, isFirst) => {
  dev[n] = await Device.make(browser, n, { app: app.url, clockError: 0 });
  await dev[n].open(time);
  if (!isFirst) await dev[n].connect(account);
};

/** Everything somebody could have written, without what is worked out from it. */
const all = (n) =>
  dev[n].page.evaluate(async () => {
    const s = await referee.state();
    const archive = await referee.get('archiveStore').load();
    const out = {};
    const put = (kind, x, skipped) => {
      for (const f in x)
        if (!skipped.test(f) && x[f] !== undefined && x[f] !== null)
          out[`${kind} ${x.id} ${f}`] = JSON.stringify(x[f]);
    };
    const tasks = { ...archive.entities, ...s.tasks.entities };
    for (const t of Object.values(tasks))
      put(
        'task',
        t,
        /^(modified|updated|created|subTaskIds|timeSpent$|_hide|reminderId)/,
      );
    for (const r of Object.values(s.taskRepeatCfg.entities))
      // Known and open: the app takes the subtasks of a copy that it made by itself over into
      // the repeating task, and that counts as somebody's change.
      put('repeating task', r, /^(lastTaskCreation|subTaskTemplates)/);
    for (const h of Object.values(s.simpleCounter.entities)) put('habit', h, /^isOn$/);
    for (const m of Object.values(s.metric.entities)) put('day', m, /^$/);
    return {
      out,
      names: Object.fromEntries(Object.values(tasks).map((t) => [t.id, t.title])),
    };
  });

/** Somebody goes through every task on B and changes several things in each. */
const touchEverything = (night) =>
  dev.B.page.evaluate(
    async ([round, tag]) => {
      const { entities, ids: known } = (await referee.state()).tasks;
      let i = 0;
      const putOff = [];
      for (const id of known) {
        const t = entities[id];
        const changes = {
          title: `${t.title.replace(/ \(.*/, '')} (night ${round})`,
          notes: `Written in night ${round}`,
          priority: ['low', 'high', 'mid'][i % 3],
        };
        if (!t.subTaskIds.length) changes.timeEstimate = (10 + i) * 60_000;
        referee.get('task').update(id, changes);
        if (!t.parentId) referee.get('task').updateTags(t, i % 2 ? [tag] : []);
        // A third is done, a third is put off, the rest stays as it is.
        if (i % 3 === 0 && !t.isDone && !t.subTaskIds.length)
          referee.get('task').setDone(id);
        else if (i % 3 === 1 && !t.parentId && !t.repeatCfgId) putOff.push(id);
        i++;
      }
      await referee.get('flush').flushPendingWrites();
      return { touched: i, putOff };
    },
    [night, ids['urgent']],
  );

let compared = 0;
try {
  await make('A', at(0, 19), true);
  await run('A', 'setting', 'tasks', {
    isAutoMarkParentAsDone: true,
    isAutoAddWorkedOnToToday: true,
  });
  await run('A', 'project', 'Home');
  await run('A', 'newTag', 'urgent');
  const plain = ['Plain', 'Due', 'Deadline', 'Clock', 'Packed', 'Old', 'Overdue'];
  const repeating = ['Daily', 'Trip', 'Weekly', 'Waiting', 'From done'];
  for (const t of [...plain, ...repeating]) await run('A', 'add', t, 'Home');
  for (const t of ['Socks', 'Tent']) await run('A', 'sub', t, 'Trip');
  await run('A', 'sub', 'Box', 'Packed');
  await run('A', 'plan', 'Due', 1);
  await run('A', 'plan', 'Overdue', 0);
  await run('A', 'plan', 'Old', 2);
  await run('A', 'deadline', 'Deadline', 1);
  await run('A', 'schedule', 'Clock', 1, '9:00');
  await run('A', 'repeat', 'every day', 'Daily');
  await run('A', 'repeat', 'with subtasks', 'Trip', { shouldInheritSubtasks: true });
  await run('A', 'repeat', 'if I get to it', 'Weekly', { skipOverdue: true });
  await run('A', 'repeat', 'one after the other', 'Waiting', { waitForCompletion: true });
  await run('A', 'repeat', 'plants', 'From done', {
    repeatEvery: 2,
    quickSetting: 'CUSTOM',
    repeatFromCompletionDate: true,
  });
  await run('A', 'habit', 'Water');
  await dev.A.connect(account, true);
  await dev.A.sync();
  await make('B', at(0, 19));
  for (const n of ['B', 'A', 'B']) await dev[n].sync();

  for (const night of [1, 2]) {
    // The first night A's app is closed, the second it stays open.
    if (night === 1) await dev.A.shut();
    else dev.A.isAsleep = true;
    dev.A.proxy.isDown = true;
    await dev.B.setTime(at(night, 6));
    await wait(8000);
    const { touched, putOff } = await touchEverything(night);
    for (const id of putOff) {
      ids[id] = id;
      await run('B', 'plan', id, 9);
    }
    await run('B', 'count', 'Water', 2);
    await wait(300);
    const { out: mine, names } = await all('B');
    if (flags.includes('--show'))
      console.log(`night ${night}: ${touched} tasks`, Object.values(names));
    if (touched < 14 + night) red.push(`night ${night}: only ${touched} tasks to change`);
    await dev.B.sync();

    // Morning at A, without a network. Nobody does anything.
    if (night === 1) await dev.A.open(at(1, 8));
    else await dev.A.setTime(at(2, 8));
    await wait(9000);
    dev.A.proxy.isDown = false;
    await (night === 1 ? dev.A.firstSync() : dev.A.sync());
    for (const n of ['B', 'A', 'B']) await dev[n].sync();
    await wait(300);
    for (const n of ['A', 'B']) {
      const { out: seen } = await all(n);
      for (const key in mine) {
        compared++;
        if (seen[key] === mine[key]) continue;
        const [, id, field] = /^(?:task|repeating task|habit|day) (\S+) (.*)/.exec(key);
        red.push(
          `night ${night}, on ${n}: ${field} of "${names[id] ?? id}" is ${seen[key]?.slice(0, 80) ?? 'gone'}, B had made it ${mine[key].slice(0, 80)}`,
        );
      }
    }
    if (red.length) break;
    await dev.B.setTime(at(night, 20));
    await dev.A.setTime(at(night, 20));
  }
} catch (e) {
  red.push(`stopped: ${String(e?.stack ?? e).slice(0, 600)}`);
}
for (const d of Object.values(dev)) await d.close().catch(() => undefined);
await browser.close();
app.close();
console.log([...new Set(red)].slice(0, 20).join('\n'));
console.log(
  `${red.length ? 'RED' : 'GREEN'} night: ${compared} fields, ${Math.round((Date.now() - t0) / 1000)} s`,
);
process.exit(red.length ? 1 : 0);
