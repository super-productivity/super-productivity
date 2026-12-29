// What the app does by itself must never undo what a person did elsewhere and this device had
// not seen. One evening, one night and one morning on two devices: B is offline and changes
// something in each of a dozen tasks. Later A's app acts on the very same things by itself,
// by its real effects. Then both sync, and everything that was done on B has to be there.
//   node tools/field-sync/checks/by-itself.mjs <folder of a build with the referee's hook> [--show]
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAccount, Device, launch, serveApp } from '../../referee/lib/device.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const [folder, ...flags] = process.argv.slice(2);
process.env.TZ ??= 'Europe/Berlin';
const HOUR = 3_600_000;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();

// ---- every place in the app that is marked as "by itself", and the scene that plays it.
// With all marks planted as broken (../faults/marks.mjs), every scene turns red but three: the
// tags, "due today" and the menu. There the app writes nothing that wasn't there before.
const SCENES = {
  'global-config.effects.ts': ['a day that begins later'],
  'task-internal.effects.ts': [
    'a parent whose subtasks are done',
    // A new task has nobody else's changes yet, so there is nothing that could be undone.
    'nothing: the default estimate of a new task',
    'tags after becoming a subtask',
    'tags after becoming a subtask',
    'a finished task that is started',
    'a task that is started',
  ],
  'task-related-model.effects.ts': ['a task with tracked time'],
  'task-due.effects.ts': [
    'due today, in the morning',
    'a deadline today, in the morning',
  ],
  'add-tasks-for-tomorrow.service.ts': ['due today, in the morning'],
  'task-repeat-cfg.service.ts': ["the day's copy of a repeating task"],
  'task-repeat-cleanup.effects.ts': ["yesterday's copy that is cleared away"],
  'task-repeat-cfg.effects.ts': [
    'a series that counts from the day it is done',
    'nothing: the subtasks of a repeating task are played in night.mjs',
  ],
  'tag.effects.ts': ['nothing: only an order', 'nothing: only an order'],
  'issue.service.ts': ['news from an issue tracker'],
  'magic-nav-config.service.ts': [
    'a new device and the menu',
    'a new device and the menu',
  ],
  'plugin-issue-provider-adapter.service.ts': ['deleted in the issue tracker'],
};
const root = join(HERE, '../../..');
const marks = {};
for (const line of execFileSync(
  'grep',
  [
    '-rnE',
    'markAutomatic(DayPlanAction)?\\)?\\(|automatically\\(|map\\(markAutomatic\\)',
    'src/app',
    '--include=*.ts',
    '--exclude=*.spec.ts',
  ],
  { cwd: root, encoding: 'utf8' },
).split('\n')) {
  const [path] = line.split(':');
  if (!path || /field-sync|util\/automatic-action|automatic-day-plan-actions/.test(path))
    continue;
  const file = path.split('/').pop();
  marks[file] = (marks[file] ?? 0) + 1;
}
const red = [];
for (const file of new Set([...Object.keys(marks), ...Object.keys(SCENES)]))
  if ((marks[file] ?? 0) !== (SCENES[file]?.length ?? 0))
    red.push(
      `${file} has ${marks[file] ?? 0} marks, and scenes for ${SCENES[file]?.length ?? 0}: play the new one here`,
    );

// ---- the scenes
const app = await serveApp(folder);
const browser = await launch();
const account = await createAccount(`by-itself-${Date.now()}`);
const midnight = new Date();
midnight.setHours(0, 0, 0, 0);
midnight.setDate(midnight.getDate() - 3);
const at = (day, hour) => midnight.getTime() + (day * 24 + hour) * HOUR;
const ids = {};
const dev = {};
let now;
const setTime = async (time) => {
  now = Math.max(now ?? 0, time);
  for (const d of Object.values(dev)) if (d.isOpen) await d.setTime(now);
};
const run = async (n, verb, ...args) => {
  const { made, gone } = await dev[n].page.evaluate(
    ([i, v, a]) => verbs.run(i, v, a),
    [ids, verb, args],
  );
  if (gone) throw new Error(`${n} can't ${verb} ${args}: ${gone}`);
  if (made && ['add', 'sub', 'repeat', 'project', 'newTag'].includes(verb))
    ids[args[0]] = made;
  // Its effects come right after it.
  await wait(60);
};
const inPage = (n, fn, ...args) => dev[n].page.evaluate(fn, [ids, ...args]);
const make = async (n) => {
  dev[n] = await Device.make(browser, n, { app: app.url, clockError: 0 });
  await dev[n].open(now);
  // It rejects what comes from it, and the console shows which.
  if (n !== 'A') await dev[n].connect(account);
};
const checks = [];
const expect = (scene, title, field, value) =>
  checks.push({ scene, title, field, value });

try {
  now = at(0, 19);
  await make('A');
  await run('A', 'setting', 'tasks', {
    isAutoMarkParentAsDone: true,
    isAutoAddWorkedOnToToday: true,
  });
  await run('A', 'project', 'Home');
  await run('A', 'newTag', 'urgent');
  for (const t of [
    'Party',
    'Box',
    'Lid',
    'Finished',
    'Started',
    'Tracked',
    'Tomorrow',
    'Deadline',
    'Daily',
    'Weekly',
    'From done',
    'Bug',
    'Closed bug',
    'Night',
  ])
    await run('A', 'add', t, 'Home');
  await run('A', 'sub', 'Invite', 'Party');
  await run('A', 'tag', 'Lid', 'urgent');
  await run('A', 'done', 'Finished');
  await run('A', 'plan', 'Tomorrow', 1);
  await run('A', 'deadline', 'Deadline', 1);
  await run('A', 'repeat', 'every day', 'Daily');
  await run('A', 'repeat', 'if I get to it', 'Weekly', { skipOverdue: true });
  await run('A', 'repeat', 'plants', 'From done', {
    repeatEvery: 3,
    quickSetting: 'CUSTOM',
    repeatFromCompletionDate: true,
  });
  await dev.A.connect(account, true);
  await dev.A.sync();
  await make('B');
  await dev.B.sync();
  await dev.A.sync();

  // B has no network from now on, and somebody works on it.
  dev.B.isOnline = false;
  dev.B.proxy.isDown = true;
  await setTime(at(0, 20));
  const wontDo = (n, title) =>
    inPage(
      n,
      async ([known, t]) => {
        const now_ = Date.now();
        referee
          .get('task')
          .update(known[t], { isDone: true, doneOn: now_, wontDoOn: now_ });
        await referee.get('flush').flushPendingWrites();
      },
      title,
    );
  await wontDo('B', 'Party');
  expect('a parent whose subtasks are done', 'Party', 'isWontDo', true);
  await run('B', 'untag', 'Lid', 'urgent');
  expect('tags after becoming a subtask', 'Lid', 'tags', 0);
  await wontDo('B', 'Finished');
  expect('a finished task that is started', 'Finished', 'isWontDo', true);
  await run('B', 'plan', 'Started', 5);
  expect('a task that is started', 'Started', 'day', 5);
  await run('B', 'plan', 'Tracked', 6);
  expect('a task with tracked time', 'Tracked', 'day', 6);
  await run('B', 'plan', 'Tomorrow', 7);
  expect('due today, in the morning', 'Tomorrow', 'day', 7);
  await run('B', 'plan', 'Deadline', 8);
  expect('a deadline today, in the morning', 'Deadline', 'day', 8);
  await run('B', 'editRepeat', 'plants', { repeatEvery: 7, startDate: '2020-01-01' });
  expect('a series that counts from the day it is done', 'plants', 'every', 7);
  await run('B', 'notes', 'Weekly', 'I did begin with it');
  expect(
    "yesterday's copy that is cleared away",
    'Weekly',
    'notes',
    'I did begin with it',
  );
  await run('B', 'rename', 'Bug', 'Bug, and why');
  expect('news from an issue tracker', 'Bug', 'title', 'Bug, and why');
  await run('B', 'notes', 'Closed bug', 'still happens');
  expect('deleted in the issue tracker', 'Closed bug', 'notes', 'still happens');

  // Later, A's app does something to each of them by itself. A person only gives the cause.
  await setTime(at(0, 22));
  await run('A', 'done', 'Invite');
  await run('A', 'toSub', 'Lid', 'Box');
  for (const t of ['Finished', 'Started']) {
    await run('A', 'start', t);
    await wait(200);
    await run('A', 'stop');
  }
  await run('A', 'work', 'Tracked', 10);
  await inPage('A', async ([known]) => {
    // Seconds of a timer that was started before anything here was loaded.
    const { entities } = (await referee.state()).tasks;
    referee.dispatch({
      type: '[TimeTracking] Add time spent',
      task: entities[known['Tracked']],
      date: verbs.day(0),
      duration: 1000,
      isFromTrackingReminder: false,
    });
  });
  await run('A', 'done', 'From done');
  await inPage('A', async ([known]) => {
    const { entities } = (await referee.state()).tasks;
    referee
      .get('issue')
      ._updateTaskFromPoll(entities[known['Bug']], { title: 'Bug (tracker)' });
    referee.get('pluginIssues')._handleRemoteDeletion(entities[known['Closed bug']]);
    await referee.get('flush').flushPendingWrites();
  });
  await wait(300);

  // The night: B has the new day's copy first, and somebody finishes it there.
  dev.A.isAsleep = true;
  now = at(1, 6);
  await dev.B.setTime(now);
  await wait(10_500);
  await run('B', 'notes', 'every day@0', 'done on the train');
  await run('B', 'done', 'every day@0');
  expect(
    "the day's copy of a repeating task",
    'every day@0',
    'notes',
    'done on the train',
  );
  expect("the day's copy of a repeating task", 'every day@0', 'isDone', true);
  await setTime(at(1, 8));
  await wait(3000);

  // The next night: at one o'clock somebody lets the day begin at four. What was planned for
  // "today" moves with it, by itself.
  await run('A', 'plan', 'Night', 1);
  await dev.A.sync();
  dev.B.proxy.isDown = false;
  await dev.B.sync();
  await dev.A.sync();
  await dev.B.sync();
  dev.B.proxy.isDown = true;
  await setTime(at(2, 0.6));
  await wait(2000);
  await run('B', 'plan', 'Night', 9);
  expect('a day that begins later', 'Night', 'day', 9);
  await setTime(at(2, 1));
  await run('A', 'setting', 'misc', { startOfNextDay: 4, startOfNextDayTime: '04:00' });
  await wait(500);
  dev.B.proxy.isDown = false;

  // Somebody has put a project into a folder. A new device draws up its menu by itself.
  await run('A', 'folder', 'Folder');
  await run('A', 'toFolder', 'Home', 'Folder');
  for (const n of ['A', 'B', 'A', 'B']) await dev[n].sync();
  await make('C');
  await dev.C.sync();
  for (const n of ['A', 'B', 'C', 'A']) await dev[n].sync();

  for (const [n, d] of Object.entries(dev)) {
    const seen = await inPage(
      n,
      async ([known, first]) => {
        const s = await referee.state();
        const archive = await referee.get('archiveStore').load();
        const day = (t) =>
          t.dueWithTime ? new Date(t.dueWithTime).toLocaleDateString('sv') : t.dueDay;
        const id = (title) => {
          const [cfg, copy] = title.split('@');
          return copy
            ? Object.keys({ ...s.tasks.entities, ...archive.entities }).find(
                (x) => x.startsWith(`rpt_${known[cfg]}`) && x.endsWith(first),
              )
            : known[title];
        };
        const folder_ = s.menuTree.projectTree.find((x) => x.k === 'f');
        return {
          menu: folder_?.children.map((x) => x.id).includes(known['Home']) ?? false,
          of: Object.fromEntries(
            [...Object.keys(known), 'every day@0'].map((title) => {
              const t = s.tasks.entities[id(title)] ?? archive.entities[id(title)];
              const cfg = s.taskRepeatCfg.entities[known[title]];
              return [
                title,
                t
                  ? {
                      title: t.title,
                      notes: t.notes,
                      isDone: t.isDone,
                      isWontDo: !!t.wontDoOn && t.isDone,
                      tags: t.tagIds.length,
                      dueDay: day(t),
                    }
                  : cfg
                    ? { every: cfg.repeatEvery }
                    : undefined,
              ];
            }),
          ),
        };
      },
      new Date(at(1, 12)).toLocaleDateString('sv'),
    );
    for (const { scene, title, field, value } of checks) {
      const x = seen.of[title];
      const is = field === 'day' ? x?.dueDay : x?.[field];
      // B planned "in n days" on day 0, or on day 2 for the night.
      const base = title === 'Night' ? 2 : 0;
      const should =
        field === 'day' ? new Date(at(base + value, 12)).toLocaleDateString('sv') : value;
      if (flags.includes('--show')) console.log(n, scene, '|', title, field, is, should);
      if (is !== should)
        red.push(
          `${scene}, on ${n}: ${x ? `${field} of "${title}" is ${JSON.stringify(is)}, B had made it ${JSON.stringify(should)}` : `"${title}" is gone`}`,
        );
    }
    if (!seen.menu)
      red.push(`a new device and the menu, on ${n}: the project is not in its folder`);
    if (d.errors.length && flags.includes('--show'))
      console.log(n, 'errors', d.errors.slice(0, 4));
  }
} catch (e) {
  red.push(`stopped: ${String(e?.stack ?? e).slice(0, 600)}`);
}
for (const d of Object.values(dev)) await d.close().catch(() => undefined);
await browser.close();
app.close();
console.log([...new Set(red)].join('\n'));
console.log(
  `${red.length ? 'RED' : 'GREEN'} by itself: ${checks.length + 1} scenes, ${Math.round((Date.now() - t0) / 1000)} s`,
);
process.exit(red.length ? 1 : 0);
