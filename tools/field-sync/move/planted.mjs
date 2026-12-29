// Does the comparison of two backups notice a difference in each of the 19 kinds of data?
//   node tools/field-sync/move/planted.mjs
// Takes the invented account with everything in it, changes one thing at a time in the copy
// and asks compare-backup.mjs. In every kind something is changed, something is taken away and
// something is added, as far as the kind has entries.
import { compareBackups } from '../own-test/compare-backup.mjs';
import { asBackup, everything } from '../own-test/accounts.mjs';

const base = everything();
const first = (slice) => Object.values(slice.entities)[0];
const byTitle = (slice, title) =>
  Object.values(slice.entities).find((e) => e.title === title || e.content === title);
const drop = (slice, e) => {
  delete slice.entities[e.id];
  slice.ids = slice.ids.filter((id) => id !== e.id);
};
const add = (slice, like) => {
  const e = { ...structuredClone(like), id: 'planted'.padEnd(21, '_') };
  slice.entities[e.id] = e;
  slice.ids.push(e.id);
};
const table = (get, change) => ({
  changed: (s) => change(first(get(s)), get(s)),
  gone: (s) => drop(get(s), first(get(s))),
  new: (s) => add(get(s), first(get(s))),
});
const list = (get, change) => ({
  changed: (s) => change(get(s)[0]),
  gone: (s) => get(s).pop(),
  new: (s) => get(s).push({ ...structuredClone(get(s)[0]), id: 'planted' }),
});
const days = (get) => ({
  changed: (s) => {
    const day = Object.values(Object.values(get(s).project)[0])[0];
    day.e += 3_600_000;
  },
  gone: (s) => {
    const of = Object.values(get(s).project)[0];
    delete of[Object.keys(of)[0]];
  },
  new: (s) => (get(s).project['INBOX_PROJECT'] = { '2026-01-02': { s: 1, e: 2 } }),
});
/** The 19 parts of the app's state, see PARTS in src/app/field-sync/core/field-rules.ts. */
const KINDS = {
  task: {
    ...table(
      (s) => s.task,
      (t) => (t.title += '!'),
    ),
    time: (s) => (
      Object.values(byTitle(s.task, 'Buy seeds').timeSpentOnDay)[0],
      (byTitle(s.task, 'Buy seeds').timeSpentOnDay = {})
    ),
    notes: (s) => (byTitle(s.task, 'Buy seeds').notes = 'short'),
    tag: (s) => byTitle(s.task, 'Buy seeds').tagIds.pop(),
    link: (s) => (byTitle(s.task, 'Buy seeds').attachments = []),
    reminder: (s) => delete byTitle(s.task, 'Call the mill').remindAt,
    parent: (s) => delete byTitle(s.task, 'Paint').parentId,
  },
  archiveYoung: {
    ...table(
      (s) => s.archiveYoung.task,
      (t) => (t.title += '!'),
    ),
    time: (s) =>
      (byTitle(s.archiveYoung.task, 'Archived with everything').timeSpentOnDay = {}),
    'work day': days((s) => s.archiveYoung.timeTracking).changed,
  },
  archiveOld: table(
    (s) => s.archiveOld.task,
    (t) => (t.title += '!'),
  ),
  project: {
    ...table(
      (s) => s.project,
      (p) => (p.title += '!'),
    ),
    color: (s) => (first(s.project).theme.primary = '#123456'),
  },
  tag: table(
    (s) => s.tag,
    (t) => (t.title += '!'),
  ),
  note: table(
    (s) => s.note,
    (n) => (n.content += '!'),
  ),
  simpleCounter: {
    ...table(
      (s) => s.simpleCounter,
      (h) => (h.title += '!'),
    ),
    count: (s) => (byTitle(s.simpleCounter, 'No sugar').countOnDay = {}),
  },
  taskRepeatCfg: {
    ...table(
      (s) => s.taskRepeatCfg,
      (r) => (r.repeatEvery += 1),
    ),
    skipped: (s) => (byTitle(s.taskRepeatCfg, 'Water plants').deletedInstanceDates = []),
  },
  section: table(
    (s) => s.section,
    (x) => (x.title += '!'),
  ),
  issueProvider: table(
    (s) => s.issueProvider,
    (x) => (x.isEnabled = !x.isEnabled),
  ),
  metric: table(
    (s) => s.metric,
    (m) => (m.notes += '!'),
  ),
  boards: {
    ...list(
      (s) => s.boards.boardCfgs,
      (b) => (b.title += '!'),
    ),
    column: (s) => s.boards.boardCfgs.at(-1).panels.pop(),
  },
  pluginUserData: list(
    (s) => s.pluginUserData,
    (p) => (p.data += '!'),
  ),
  pluginMetadata: {
    ...list(
      (s) => s.pluginMetadata,
      (p) => (p.isEnabled = !p.isEnabled),
    ),
    new: undefined,
  },
  menuTree: {
    changed: (s) => (s.menuTree.projectTree.at(-1).name += '!'),
    gone: (s) => s.menuTree.projectTree.pop(),
    new: (s) =>
      s.menuTree.projectTree.push({ id: 'planted', k: 'f', name: 'x', children: [] }),
    moved: (s) =>
      s.menuTree.projectTree.push(s.menuTree.projectTree.at(-1).children.shift()),
  },
  planner: {
    changed: (s) => (Object.values(s.planner.days)[0].length = 0),
    'last shown': (s) => (s.planner.addPlannedTasksDialogLastShown = '2020-01-01'),
  },
  globalConfig: {
    changed: (s) => (s.globalConfig.misc.isDisableAnimations = false),
    gone: (s) => delete s.globalConfig.keyboard,
    shortcut: (s) => (s.globalConfig.keyboard.addNewTask = 'X'),
  },
  timeTracking: days((s) => s.timeTracking),
  // Nothing has written it for years. An old account can still have some.
  reminders: {
    new: (s) =>
      s.reminders.push({
        id: 'r',
        remindAt: 1,
        title: 'x',
        type: 'TASK',
        relatedId: 'y',
      }),
  },
};
let missed = 0;
let n = 0;
for (const [kind, changes] of Object.entries(KINDS))
  for (const [what, plant] of Object.entries(changes)) {
    if (!plant) continue;
    n++;
    const after = structuredClone(base);
    plant(after);
    const { differences } = compareBackups(asBackup(base), asBackup(after));
    const seen = differences.filter((d) => !d.why);
    if (!seen.length) missed++;
    console.log(
      `${seen.length ? 'noticed' : differences.length ? 'EXCUSED' : 'MISSED '} ${kind}, ${what}: ${(seen.length
        ? seen
        : differences
      )
        .map((d) => `${d.field} ${d.how}`)
        .slice(0, 3)
        .join('; ')}`,
    );
  }
const same = compareBackups(asBackup(base), asBackup(structuredClone(base)));
console.log(
  `${Object.keys(KINDS).length} kinds, ${n} differences planted, ${missed} not noticed, ${same.differences.length} false alarms on the same account`,
);
process.exit(missed || same.differences.length ? 1 : 0);
