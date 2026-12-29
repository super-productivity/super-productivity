// What arrives from another device has to be used at once, not only be stored. B's app is open
// all the time. On A somebody changes the settings one group after the other, and a bit of
// everything else. After each group both sync, and then B's pages have to look the same
//   - as after B is started once more: whatever differs, the running app has not noticed;
//   - as on A, where a person has just done it.
// It is one o'clock at night, so that it matters when a day begins.
//   node tools/field-sync/checks/arrives.mjs <folder of a build with the referee's hook> [--show]
import { createAccount, Device, launch, serveApp } from '../../referee/lib/device.mjs';

const [folder, ...flags] = process.argv.slice(2);
process.env.TZ ??= 'Europe/Berlin';
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const t0 = Date.now();
const red = [];
const app = await serveApp(folder);
const browser = await launch();
const account = await createAccount(`arrives-${Date.now()}`);
const night = new Date();
night.setHours(1, 0, 0, 0);
let now = night.getTime() - 2 * DAY;
const ids = {};
const dev = {};
const run = async (n, verb, ...args) => {
  const { made, gone } = await dev[n].page.evaluate(
    ([i, v, a]) => verbs.run(i, v, a),
    [ids, verb, args],
  );
  if (gone) throw new Error(`${n} can't ${verb} ${args}: ${gone}`);
  if (made && ['add', 'sub', 'repeat', 'project', 'newTag'].includes(verb))
    ids[args[0]] = made;
  await wait(50);
};
const setting = (n, section, changes) => run(n, 'setting', section, changes);
const make = async (n, isFirst) => {
  dev[n] = await Device.make(browser, n, { app: app.url, clockError: 0 });
  await dev[n].open(now);
  if (!isFirst) await dev[n].connect(account);
};
const later = async (ms) => {
  now += ms;
  for (const d of Object.values(dev)) await d.setTime(now);
};

const pages = () => [
  'tag/TODAY/tasks',
  `project/${ids['Home']}/tasks`,
  `tag/${ids['urgent']}/tasks`,
  'planner',
  'schedule',
  'boards',
  'habits',
  'scheduled-list',
  'tag/TODAY/worklog',
  'tag/TODAY/daily-summary',
];
/** What a person sees: the text of each page, and how the whole app looks. */
const look = async (n) => {
  const { page } = dev[n];
  const seen = {};
  for (const path of pages()) {
    await page.evaluate((p) => (location.hash = `#/${p}`), path);
    let last;
    // Until it doesn't change any more.
    for (let i = 0; i < 20; i++) {
      await wait(150);
      const text = await page.evaluate(() => {
        const clone = document.querySelector('app-root').cloneNode(true);
        // Messages at the bottom come and go, and the button says when it last synced.
        for (const x of clone.querySelectorAll(
          'snack-custom, .sync-btn, banner, script, style, svg, mat-icon, mat-tooltip-component',
        ))
          x.remove();
        const lines = [];
        const walk = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
        while (walk.nextNode()) {
          const t = walk.currentNode.textContent.replace(/\s+/g, ' ').trim();
          if (t) lines.push(t);
        }
        for (const x of clone.querySelectorAll('input, textarea'))
          lines.push(`[${x.getAttribute('placeholder') ?? ''}]`);
        return lines;
      });
      if (
        i > (path.endsWith('summary') ? 9 : 2) &&
        JSON.stringify(text) === JSON.stringify(last)
      )
        break;
      last = text;
    }
    seen[path] = last;
  }
  seen.app = await page.evaluate(() => [
    `language ${document.documentElement.lang}`,
    ...[...document.body.classList]
      .filter((c) => !/^(cdk|mat|is(Focus|Touch|Mouse)|page-)/.test(c))
      .sort(),
  ]);
  return seen;
};
/** On another device the order of what was done may differ; after a restart it may not. */
const compare = (group, what, a, b, isAnyOrder = false) => {
  for (const path in a) {
    const [x, y] = [a[path], b[path]].map((l) => (isAnyOrder ? [...l].sort() : l));
    if (JSON.stringify(x) === JSON.stringify(y)) continue;
    const only = (p, q) => p.filter((l) => !q.includes(l)).slice(0, 4);
    red.push(
      `${group}, ${what}, ${path}: ${JSON.stringify(only(x, y))} | ${JSON.stringify(only(y, x))}`,
    );
  }
};

const GROUPS = {
  'when a day begins': () =>
    setting('A', 'misc', { startOfNextDay: 4, startOfNextDayTime: '04:00' }),
  'language and week': () =>
    setting('A', 'localization', {
      lng: 'de',
      firstDayOfWeek: 3,
      dateTimeLocale: 'de-de',
    }),
  'working hours and habits': async () => {
    await setting('A', 'schedule', {
      isWorkStartEndEnabled: true,
      workStart: '7:00',
      workEnd: '15:00',
    });
    await setting('A', 'misc', { isHideNavTaskCount: true, isDisableAnimations: true });
    await setting('A', 'tasks', { priorityIconPreset: 'numbers' });
  },
  'projects, tags and tasks': async () => {
    await run('A', 'add', 'Shelf', 'Home');
    await run('A', 'sub', 'Screws', 'Shelf');
    await run('A', 'work', 'Paint', 25);
    await run('A', 'done', 'Doors');
    await run('A', 'plan', 'Tomorrow', 3);
    await run('A', 'tag', 'Shelf', 'urgent');
    await run('A', 'folder', 'Folder');
    await run('A', 'toFolder', 'Home', 'Folder');
  },
  'switched off': () =>
    setting('A', 'appFeatures', {
      isTimeTrackingEnabled: false,
      isFinishDayEnabled: false,
      isDonatePageEnabled: false,
      isProjectNotesEnabled: false,
      isFocusModeEnabled: false,
    }),
};

try {
  await make('A', true);
  await run('A', 'project', 'Home');
  await run('A', 'newTag', 'urgent');
  for (const t of ['Paint', 'Doors', 'Yesterday', 'Today', 'Tomorrow'])
    await run('A', 'add', t, 'Home');
  await run('A', 'plan', 'Yesterday', -1);
  await run('A', 'plan', 'Today', 0);
  await run('A', 'plan', 'Tomorrow', 1);
  await dev.A.connect(account, true);
  await dev.A.sync();
  await make('B');
  await dev.B.sync();
  await dev.A.sync();
  await look('B');
  for (const [group, change] of Object.entries(GROUPS)) {
    await later(60_000);
    await change();
    for (const n of ['A', 'B', 'A', 'B']) await dev[n].sync();
    await wait(400);
    const [running, onA] = await Promise.all([look('B'), look('A')]);
    await dev.B.shut();
    await dev.B.open(now);
    await dev.B.firstSync();
    const restarted = await look('B');
    if (flags.includes('--show')) console.log(group, running.app);
    compare(group, 'B running | B started again', running, restarted);
    compare(group, 'B | A', running, onA, true);
  }
} catch (e) {
  red.push(`stopped: ${String(e?.stack ?? e).slice(0, 600)}`);
}
for (const d of Object.values(dev)) await d.close().catch(() => undefined);
await browser.close();
app.close();
console.log([...new Set(red)].join('\n'));
console.log(
  `${red.length ? 'RED' : 'GREEN'} arrives: ${Object.keys(GROUPS).length} groups, ${Math.round((Date.now() - t0) / 1000)} s`,
);
process.exit(red.length ? 1 : 0);
