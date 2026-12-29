// Invented accounts to send around: one with every kind of data and every field, one as an
// old version wrote it, and a large one.
//   node tools/field-sync/own-test/accounts.mjs <folder>
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '../../..');
const frozen = () =>
  JSON.parse(
    readFileSync(
      join(ROOT, 'src/app/op-log/validation/test-fixtures/frozen-state-v18.15.json'),
      'utf8',
    ),
  ).state;
const DAY = 86_400_000;
const dayOf = (offset) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
const at = (offset, hour) => {
  const d = new Date(Date.now() + offset * DAY);
  d.setHours(hour, 0, 0, 0);
  return d.getTime();
};
const id = (name) => name.padEnd(21, '_');

/** As v18.15 wrote it, with fields that no longer mean anything beside it. */
export const old = () => {
  const s = frozen();
  const task = Object.values(s.task.entities)[0];
  Object.assign(task, { plannedAt: at(-300, 9), _showSubTasksMode: 2, isDone: false });
  // What they pointed to was deleted years ago.
  const lost = (name, more) => {
    const t = {
      id: id(name),
      title: name,
      projectId: 'proj-1',
      isDone: true,
      doneOn: at(-500, 9),
      created: at(-600, 9),
      subTaskIds: [],
      tagIds: [],
      attachments: [],
      timeEstimate: 0,
      timeSpent: 60_000,
      timeSpentOnDay: { [dayOf(-500)]: 60_000 },
      ...more,
    };
    s.archiveOld.task.ids.push(t.id);
    s.archiveOld.task.entities[t.id] = t;
  };
  lost('Tag is gone', { tagIds: ['tag-1', 'deleted-tag'] });
  lost('Project is gone', { projectId: 'deleted-project' });
  lost('Series is gone', { repeatCfgId: 'deleted-series' });
  lost('Tracker is gone', {
    issueId: '77',
    issueType: 'GITHUB',
    issueProviderId: 'deleted-provider',
    issueLastUpdated: at(-500, 9),
    issueWasUpdated: false,
    issueAttachmentNr: 0,
    issuePoints: 3,
  });
  lost('Task is gone', { parentId: 'deleted-task' });
  return s;
};

/** Every kind of data, every field somewhere. */
export const everything = () => {
  const s = frozen();
  const put = (slice, entity) => {
    slice.ids.push(entity.id);
    slice.entities[entity.id] = entity;
    return entity;
  };
  const project = (name, more = {}) =>
    put(s.project, {
      ...structuredClone(s.project.entities['proj-1']),
      id: id(name),
      title: name,
      taskIds: [],
      backlogTaskIds: [],
      noteIds: [],
      ...more,
    });
  const tag = (name, more = {}) =>
    put(s.tag, {
      ...structuredClone(s.tag.entities['tag-1']),
      id: id(name),
      title: name,
      taskIds: [],
      ...more,
    });
  const garden = project('Garden', {
    icon: 'yard',
    created: at(-200, 9),
    updated: at(-2, 9),
    isEnableBacklog: true,
    isHiddenFromMenu: false,
  });
  const hidden = project('Old flat', {
    isArchived: true,
    isDone: true,
    doneOn: at(-20, 9),
    isHiddenFromMenu: true,
  });
  const urgent = tag('urgent', { icon: 'bolt', color: '#ff0000', updated: at(-3, 9) });
  const emoji = tag('Ünïcödé 🌱 <b>"quotes"</b>');
  const provider = Object.values(s.issueProvider.entities)[0];
  const repeatBase = Object.values(s.taskRepeatCfg.entities)[0];
  const repeat = (name, more) =>
    put(s.taskRepeatCfg, {
      ...structuredClone(repeatBase),
      id: id(name),
      title: name,
      projectId: garden.id,
      ...more,
    });
  const water = repeat('Water plants', {
    quickSetting: 'CUSTOM',
    repeatCycle: 'WEEKLY',
    repeatEvery: 2,
    monday: true,
    thursday: true,
    startDate: dayOf(-60),
    repeatUntilDay: dayOf(300),
    startTime: '09:30',
    remindAt: 'AtStart',
    defaultEstimate: 900_000,
    priority: 2,
    deadlineOffsetDays: 1,
    notes: 'not the cactus',
    tagIds: [urgent.id],
    lastTaskCreation: at(0, 12),
    lastTaskCreationDay: dayOf(0),
    shouldInheritSubtasks: true,
    subTaskTemplates: [{ title: 'balcony', timeEstimate: 60_000, notes: 'left' }],
    deletedInstanceDates: [dayOf(5), dayOf(9)],
    skipOverdue: true,
  });
  repeat('Rent', {
    quickSetting: 'CUSTOM',
    repeatCycle: 'MONTHLY',
    repeatEvery: 1,
    startDate: dayOf(-90),
    monthlyWeekOfMonth: 1,
    monthlyWeekday: 1,
    isPaused: true,
    resumeOnDay: dayOf(40),
    lastTaskCreationDay: dayOf(0),
  });
  repeat('Last day', {
    quickSetting: 'CUSTOM',
    repeatCycle: 'MONTHLY',
    repeatEvery: 1,
    startDate: dayOf(-90),
    monthlyLastDay: true,
    repeatFromCompletionDate: true,
    waitForCompletion: true,
    isPaused: true,
    lastTaskCreationDay: dayOf(0),
  });
  const taskBase = {
    subTaskIds: [],
    timeSpentOnDay: {},
    timeSpent: 0,
    timeEstimate: 0,
    isDone: false,
    notes: '',
    tagIds: [],
    created: at(-30, 9),
    attachments: [],
    projectId: garden.id,
  };
  const task = (name, more = {}, slice = s.task) => {
    const t = put(slice, {
      ...structuredClone(taskBase),
      id: id(name),
      title: name,
      ...more,
    });
    t.timeSpent = Object.values(t.timeSpentOnDay).reduce((a, b) => a + b, 0);
    if (slice === s.task) {
      if (!t.parentId)
        s.project.entities[t.projectId][t.isBacklog ? 'backlogTaskIds' : 'taskIds'].push(
          t.id,
        );
      for (const x of t.tagIds) s.tag.entities[x].taskIds.push(t.id);
    }
    delete t.isBacklog;
    return t;
  };
  const family = (names, more, childMore, slice = s.task) => {
    const [parentName, ...subs] = names;
    const parent = task(parentName, more, slice);
    parent.subTaskIds = subs.map((name, i) => {
      const child = task(name, { parentId: parent.id, ...childMore(i) }, slice);
      for (const [d, ms] of Object.entries(child.timeSpentOnDay))
        parent.timeSpentOnDay[d] = (parent.timeSpentOnDay[d] ?? 0) + ms;
      parent.timeSpent += child.timeSpent;
      if (!child.isDone)
        parent.timeEstimate += Math.max(0, child.timeEstimate - child.timeSpent);
      return child.id;
    });
    return parent;
  };
  task('Buy seeds', {
    notes:
      '# Seeds\n\n- [ ] tomatoes\n- [x] basil\n\n```js\nalert("x")\n```\n' +
      'y'.repeat(3000),
    updated: at(-1, 9),
    priority: 3,
    dueDay: dayOf(3),
    tagIds: [urgent.id, emoji.id],
    timeSpentOnDay: { [dayOf(-1)]: 1_234_567, [dayOf(-8)]: 60_000 },
    timeEstimate: 3_600_000,
    attachments: [
      {
        id: id('link'),
        type: 'LINK',
        path: 'https://example.org/a?b=c',
        title: 'shop',
        icon: 'link',
      },
    ],
  });
  task('Call the mill', {
    dueWithTime: at(2, 15),
    remindAt: at(2, 15) - 600_000,
    hasPlannedTime: true,
    deadlineDay: dayOf(10),
    tagIds: [emoji.id],
  });
  task('With a deadline', {
    deadlineWithTime: at(6, 12),
    deadlineRemindAt: at(6, 11),
    priority: 'high',
  });
  task('Some day', { isBacklog: true, dueDay: null, priority: null });
  task('Done and dusted', { isDone: true, doneOn: at(-1, 17) });
  const never = task('Not doing it', { isDone: true, doneOn: at(-1, 18) });
  never.wontDoOn = never.doneOn;
  task('From the tracker', {
    issueId: '1234',
    issueProviderId: provider.id,
    issueType: provider.issueProviderKey,
    issueWasUpdated: true,
    issueLastUpdated: at(-4, 9),
    issueAttachmentNr: 2,
    issuePoints: 5,
    issueLastSyncedValues: { title: 'From the tracker', isDone: false },
  });
  task(`${'Water plants'} today`, { repeatCfgId: water.id, dueDay: dayOf(0) });
  const beds = family(
    ['Raised beds', 'Saw', 'Paint', 'Second coat'],
    { _hideSubTasksMode: 1 },
    (i) => ({
      timeEstimate: 1_800_000,
      timeSpentOnDay: i < 2 ? { [dayOf(-2 + i)]: 600_000 * (i + 1) } : {},
      isDone: i === 0,
      ...(i === 0 ? { doneOn: at(-1, 10) } : {}),
    }),
  );
  s.task.entities[id('Second coat')].nestedUnderId = id('Paint');
  // The archives, a family in each.
  family(
    ['Shed', 'Floor', 'Roof'],
    { isDone: true, doneOn: at(-10, 9), dueDay: undefined },
    (i) => ({ isDone: i === 0, timeSpentOnDay: { [dayOf(-12)]: 1_000_000 + i } }),
    s.archiveYoung.task,
  );
  task(
    'Archived with everything',
    {
      isDone: true,
      doneOn: at(-40, 9),
      notes: 'kept',
      tagIds: [urgent.id],
      issueId: '99',
      issueProviderId: provider.id,
      issueType: provider.issueProviderKey,
      timeSpentOnDay: { [dayOf(-41)]: 7_200_000 },
      attachments: [
        { id: id('old link'), type: 'LINK', path: 'https://example.org', title: 'x' },
      ],
    },
    s.archiveYoung.task,
  );
  family(
    ['Fence', 'Posts'],
    { isDone: true, doneOn: at(-400, 9) },
    () => ({
      isDone: true,
      doneOn: at(-400, 8),
      timeSpentOnDay: { [dayOf(-401)]: 500_000 },
    }),
    s.archiveOld.task,
  );
  const note = (name, more) =>
    put(s.note, {
      id: id(name),
      projectId: garden.id,
      isPinnedToToday: false,
      content: name,
      created: at(-9, 9),
      modified: at(-8, 9),
      ...more,
    });
  note('Pinned', {
    isPinnedToToday: true,
    isLock: true,
    backgroundColor: '#ffee00',
    imgUrl: 'https://example.org/i.png',
    projectId: null,
  });
  garden.noteIds.push(note('In the garden', {}).id);
  s.note.todayOrder = [...(s.note.todayOrder ?? []), id('Pinned')];
  put(s.simpleCounter, {
    id: id('No sugar'),
    title: 'No sugar',
    isEnabled: true,
    isHideButton: true,
    icon: 'cake',
    type: 'ClickCounter',
    isTrackStreaks: true,
    streakMinValue: 1,
    streakMode: 'weekly-frequency',
    streakWeeklyFrequency: 3,
    streakDirection: 'avoid',
    countdownDuration: 1_800_000,
    countOnDay: { [dayOf(-1)]: 2, [dayOf(-2)]: 0 },
    isOn: false,
  });
  put(s.section, {
    id: id('This week'),
    contextId: garden.id,
    contextType: 'PROJECT',
    title: 'This week',
    isExpanded: false,
    taskIds: [id('Buy seeds'), id('Call the mill')],
  });
  s.boards.boardCfgs.push({
    ...structuredClone(s.boards.boardCfgs[0]),
    id: id('Kitchen'),
    title: 'Kitchen',
    cols: 1,
    boardCols: 3,
    panels: s.boards.boardCfgs[0].panels.map((panel, i) => ({
      ...structuredClone(panel),
      id: id(`Panel ${i}`),
      title: `Panel ${i}`,
      taskIds: [id('Buy seeds')],
      includedTagIds: [urgent.id],
      includedTagsMatch: 'any',
      excludedTagsMatch: 'all',
      projectIds: [garden.id],
      sortBy: 'dueDate',
      sortDir: 'desc',
    })),
  });
  s.menuTree.projectTree.push({
    id: id('Home folder'),
    k: 'f',
    name: 'Home folder',
    isExpanded: true,
    children: [
      { k: 'p', id: garden.id },
      {
        id: id('Inner'),
        k: 'f',
        name: 'Inner',
        isExpanded: false,
        children: [{ k: 'p', id: hidden.id }],
      },
    ],
  });
  s.menuTree.tagTree.push({ k: 't', id: urgent.id }, { k: 't', id: emoji.id });
  put(s.metric, {
    id: dayOf(-1),
    focusSessions: [1_500_000, 1_500_000, 900_000],
    notes: 'fine',
    remindTomorrow: true,
    reflections: [{ text: 'slept well', created: at(-1, 20) }],
    impactOfWork: 3,
    energyCheckin: 2,
    totalWorkMinutes: 200,
    completedTasks: 4,
    plannedTasks: 5,
  });
  s.timeTracking.project[garden.id] = {
    [dayOf(0)]: { s: at(0, 1), e: at(0, 2), b: 1, bt: 600_000 },
  };
  s.archiveYoung.timeTracking.project[garden.id] = {
    [dayOf(-1)]: { s: at(-1, 8), e: at(-1, 17), b: 2, bt: 1_800_000 },
  };
  s.archiveYoung.timeTracking.tag[urgent.id] = {
    [dayOf(-1)]: { s: at(-1, 9), e: at(-1, 10) },
  };
  s.archiveOld.timeTracking.project[garden.id] = {
    [dayOf(-400)]: { s: at(-400, 8), e: at(-400, 9) },
  };
  s.pluginUserData.push({
    id: 'plugin-b',
    data: JSON.stringify({ deep: [1, { a: 'ü' }] }),
  });
  s.pluginMetadata.push({ id: 'plugin-b', isEnabled: false });
  Object.assign(s.globalConfig.misc, {
    startOfNextDay: 4,
    startOfNextDayTime: '04:00',
    isDisableAnimations: true,
  });
  Object.assign(s.globalConfig.tasks ?? {}, { notesTemplate: 'my own template' });
  Object.assign(s.globalConfig.keyboard, {
    addNewTask: 'Ctrl+J',
    globalShowHide: 'Ctrl+Shift+X',
  });
  // From an app that syncs with the real server. None of this may matter in the test app.
  Object.assign(s.globalConfig.sync, {
    isEnabled: true,
    isEncryptionEnabled: true,
    syncProvider: 'SuperSync',
    syncInterval: 60_000,
    superSync: { baseUrl: 'https://real.invalid', accessToken: 'the-real-one' },
  });
  // Two plans for days to come.
  s.planner.days = { [dayOf(3)]: [id('Buy seeds')] };
  s.reminders = [];
  s.task.currentTaskId = null;
  s.task.selectedTaskId = beds.id;
  return s;
};

/** `everything`, with a lot more of the ordinary. */
export const large = (open = 10_000, archived = 20_000) => {
  const s = everything();
  const words = 'call mail fix plan review invoice notes draft garden report'.split(' ');
  const projects = Object.keys(s.project.entities).filter(
    (p) => !s.project.entities[p].isArchived,
  );
  for (let i = 0; i < open + archived; i++) {
    const isOld = i >= open;
    const into = !isOld ? s.task : i % 3 ? s.archiveYoung.task : s.archiveOld.task;
    const spent = Object.fromEntries(
      Array.from({ length: i % 4 }, (_, d) => [dayOf(-1 - d - (i % 300)), 600_000 + i]),
    );
    const t = {
      id: `large-${i}`.padEnd(21, 'x'),
      projectId: projects[i % projects.length],
      title:
        Array.from({ length: 5 }, (_, w) => words[(i * 7 + w) % 10]).join(' ') + ` ${i}`,
      subTaskIds: [],
      timeSpentOnDay: spent,
      timeSpent: Object.values(spent).reduce((a, b) => a + b, 0),
      timeEstimate: (i % 5) * 900_000,
      isDone: isOld,
      ...(isOld ? { doneOn: at(-1 - (i % 300), 12) } : {}),
      ...(i % 3 ? {} : { notes: words.join(' ').repeat(1 + (i % 5)) }),
      ...(!isOld && i % 2 ? { dueDay: dayOf(1 + (i % 60)) } : {}),
      tagIds: i % 5 ? [] : [id('urgent')],
      created: at(-1 - (i % 400), 8),
      attachments: [],
    };
    into.ids.push(t.id);
    into.entities[t.id] = t;
    if (!isOld) {
      s.project.entities[t.projectId].taskIds.push(t.id);
      for (const x of t.tagIds) s.tag.entities[x].taskIds.push(t.id);
      if (t.dueDay) (s.planner.days[t.dueDay] ??= []).push(t.id);
    }
  }
  return s;
};

export const asBackup = (data) => ({
  timestamp: Date.now(),
  lastUpdate: Date.now(),
  crossModelVersion: 4.5,
  data,
});

const [dir] = process.argv.slice(2);
if (dir && process.argv[1]?.endsWith('accounts.mjs')) {
  mkdirSync(dir, { recursive: true });
  for (const [name, make] of Object.entries({ old, everything, large }))
    writeFileSync(join(dir, `${name}.json`), JSON.stringify(asBackup(make())));
}
