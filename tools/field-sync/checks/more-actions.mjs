// What a person can do and the review's list (../review/actions.mjs) lacks. `anyField` takes
// its fields from the engine's own table, so that a new field is played without a line here.
let n = 0;
export const makeMoreActions = (R, extra) => {
  const { SCHEMA, plugins, IssueProviderActions, roundTimeSpentForDay, setCurrentTask } =
    extra;
  const pick = (a) => a[Math.floor(R() * a.length)];
  const id = (p) => `${p}${++n}-${Math.floor(R() * 1e6).toString(36)}`;
  const word = () => `${pick(['Tea', 'Rain', 'Boat', 'Lamp', 'Stone'])} ${++n}`;
  const say = (d, a, text) => (d.dispatch(a), text);
  const list = (d, slice) => {
    const s = d.state()[slice];
    return s.ids.map((x) => s.entities[x]).filter(Boolean);
  };
  const leaves = (d) => list(d, 'tasks').filter((t) => !t.subTaskIds.length);
  const board = (d) =>
    pick(d.state().boards.boardCfgs.filter((b) => /^board/.test(b.id)));
  const panel = () => ({
    id: id('panel'),
    title: word(),
    taskIds: [],
    includedTagIds: [],
    excludedTagIds: [],
    taskDoneState: 1,
    scheduledState: 1,
    backlogState: 1,
    isParentTasksOnly: false,
    projectIds: [''],
  });
  const tree = (d) => structuredClone(d.state().menuTree.projectTree ?? []);
  const folders = (nodes) =>
    nodes.flatMap((x) => (x.k === 'f' ? [x, ...folders(x.children)] : []));
  const without = (nodes, x) =>
    nodes
      .filter((y) => y.id !== x)
      .map((y) => (y.k === 'f' ? { ...y, children: without(y.children, x) } : y));

  /** How each type is changed, and the fields that have an action of their own. */
  const UPDATES = {
    task: ['tasks', (d, x, changes) => d.A.updateTask({ task: { id: x, changes } })],
    project: [
      'projects',
      (d, x, changes) => d.A.project.updateProject({ project: { id: x, changes } }),
    ],
    tag: ['tag', (d, x, changes) => d.A.tag.updateTag({ tag: { id: x, changes } })],
    note: ['note', (d, x, changes) => d.A.note.updateNote({ note: { id: x, changes } })],
    habit: [
      'simpleCounter',
      (d, x, changes) =>
        d.A.counter.updateSimpleCounter({ simpleCounter: { id: x, changes } }),
    ],
    repeat: [
      'taskRepeatCfg',
      (d, x, changes) =>
        d.A.repeat.updateTaskRepeatCfg({ taskRepeatCfg: { id: x, changes } }),
    ],
    section: [
      'section',
      (d, x, changes) => d.A.section.updateSection({ section: { id: x, changes } }),
    ],
    metric: [
      'metric',
      (d, x, changes) => d.A.metric.updateMetric({ metric: { id: x, changes } }),
    ],
    provider: [
      'issueProvider',
      (d, x, changes) =>
        IssueProviderActions.updateIssueProvider({ issueProvider: { id: x, changes } }),
    ],
  };
  const OWN = new Set(
    'projectId parentId tagIds timeSpentOnDay timeEstimate dueDay dueWithTime remindAt repeatCfgId nestedUnderId contextId contextType issueId issueProviderId issueType isDone doneOn wontDoOn deletedInstanceDates reflections focusSessions countOnDay isPinnedToToday isArchived attachments created title'.split(
      ' ',
    ),
  );
  const OBJECTS = {
    theme: ['primary', 'accent'],
    advancedCfg: ['worklogExportSettings'],
  };
  const anyField = (d, type) => {
    const [slice, action] = UPDATES[type];
    const x = pick(list(d, slice).filter((e) => e.id !== 'TODAY'));
    if (!x) return undefined;
    const names =
      type === 'provider'
        ? ['name', 'color', 'icon', 'isEnabled', 'defaultNote']
        : Object.entries(SCHEMA[type])
            .filter(
              ([f, rule]) => !/^(id|derived|own rule|device)$/.test(rule) && !OWN.has(f),
            )
            .map(([f]) => f);
    const field = pick(names);
    const value = OBJECTS[field]
      ? { ...x[field], [pick(OBJECTS[field])]: word() }
      : /^is[A-Z]|day$/.test(field)
        ? !x[field]
        : word();
    return say(d, action(d, x.id, { [field]: value }), `${type} ${x.id} ${field}`);
  };
  const SETTINGS = {
    misc: ['isDisableAnimations', 'isMinimizeToTray', 'customTheme'],
    tasks: ['isAutoMarkParentAsDone', 'defaultProjectId', 'notesTemplate'],
    keyboard: ['addNewTask', 'goToSettings'],
    evaluation: ['isHideEvaluationSheet'],
    timeTracking: ['trackingInterval', 'defaultEstimate'],
    pomodoro: ['cyclesBeforeLongerBreak', 'duration'],
    sound: ['volume', 'doneSound'],
    schedule: ['workStart', 'workEnd'],
    dailySummaryNote: ['txt'],
  };
  return {
    ...Object.fromEntries(
      Object.keys(UPDATES).map((type) => [
        `any field of a ${type}`,
        (d) => anyField(d, type),
      ]),
    ),
    setting: (d) => {
      const sectionKey = pick(Object.keys(SETTINGS));
      const key = pick(SETTINGS[sectionKey]);
      const was = d.state().globalConfig[sectionKey]?.[key];
      const value =
        typeof was === 'boolean' ? !was : typeof was === 'number' ? was + 1 : word();
      return say(
        d,
        d.A.config.updateGlobalConfigSection({
          sectionKey,
          sectionCfg: { [key]: value },
        }),
        `setting ${sectionKey}.${key}`,
      );
    },
    addBoard: (d) => {
      if (d.state().boards.boardCfgs.length > 5) return undefined;
      const x = id('board');
      const board = { id: x, title: word(), cols: 2, panels: [panel(), panel()] };
      return say(d, d.A.boards.addBoard({ board }), `addBoard ${x}`);
    },
    renameBoard: (d) => {
      const b = board(d);
      const updates = b && { ...b, title: word() };
      return (
        b && say(d, d.A.boards.updateBoard({ id: b.id, updates }), `renameBoard ${b.id}`)
      );
    },
    addColumn: (d) => {
      const b = board(d);
      if (!b) return undefined;
      const updates = { ...b, panels: [...b.panels, panel()] };
      return say(d, d.A.boards.updateBoard({ id: b.id, updates }), `addColumn ${b.id}`);
    },
    changeColumn: (d) => {
      const b = board(d);
      const p = b && pick(b.panels);
      if (!p) return undefined;
      const panelCfg = {
        ...p,
        ...pick([{ title: word() }, { taskDoneState: 1 + (n % 3) }, { sortBy: word() }]),
      };
      return say(d, d.A.boards.updatePanelCfg({ panelCfg }), `changeColumn ${p.id}`);
    },
    removeColumn: (d) => {
      const b = board(d);
      if (!b || b.panels.length < 2) return undefined;
      const updates = { ...b, panels: b.panels.slice(1) };
      return say(
        d,
        d.A.boards.updateBoard({ id: b.id, updates }),
        `removeColumn ${b.id}`,
      );
    },
    removeBoard: (d) => {
      const b = board(d);
      return b && R() < 0.4
        ? say(d, d.A.boards.removeBoard({ id: b.id }), `removeBoard ${b.id}`)
        : undefined;
    },
    card: (d) => {
      const b = board(d);
      const p = b && pick(b.panels);
      const t = pick(list(d, 'tasks'));
      if (!p || !t || p.taskIds.includes(t.id)) return undefined;
      const taskIds = [t.id, ...p.taskIds];
      return say(
        d,
        d.A.boards.updatePanelCfgTaskIds({ panelId: p.id, taskIds }),
        `card ${t.id} ${p.id}`,
      );
    },
    addFolder: (d) => {
      const nodes = tree(d);
      if (folders(nodes).length > 3) return undefined;
      const x = id('folder');
      const f = { id: x, k: 'f', name: word(), isExpanded: true, children: [] };
      return say(
        d,
        d.A.menu.updateProjectTree({ tree: [f, ...nodes] }),
        `addFolder ${x}`,
      );
    },
    renameFolder: (d) => {
      const f = pick(folders(tree(d)));
      return (
        f &&
        say(
          d,
          d.A.menu.updateFolder({ folderId: f.id, name: word(), treeType: 'p' }),
          `renameFolder ${f.id}`,
        )
      );
    },
    removeFolder: (d) => {
      const f = pick(folders(tree(d)));
      return f && R() < 0.4
        ? say(
            d,
            d.A.menu.deleteFolder({ folderId: f.id, treeType: 'p' }),
            `removeFolder ${f.id}`,
          )
        : undefined;
    },
    toFolder: (d) => {
      const nodes = tree(d);
      const f = pick([undefined, ...folders(nodes)]);
      const p = pick(list(d, 'projects'));
      const rest = without(nodes, p.id);
      const node = { id: p.id, k: 'p' };
      if (f)
        folders(rest)
          .find((x) => x.id === f.id)
          .children.unshift(node);
      else rest.push(node);
      return say(
        d,
        d.A.menu.updateProjectTree({ tree: rest }),
        `toFolder ${p.id} ${f?.id ?? 'top'}`,
      );
    },
    /** Instead of the review's, which begins a day with an empty note. The app has none then. */
    metric: (d) => {
      const isNew = !d.state().metric.entities[d.today];
      const { metric } = d.A;
      if (isNew)
        return say(
          d,
          metric.addMetric({
            metric: {
              id: d.today,
              focusSessions: [],
              remindTomorrow: false,
              reflections: [],
              impactOfWork: 2,
            },
          }),
          'addMetric',
        );
      return say(
        d,
        R() < 0.5
          ? metric.updateMetric({ metric: { id: d.today, changes: { notes: word() } } })
          : metric.logFocusSession({ day: d.today, duration: 1500000 }),
        'metric',
      );
    },
    addHabit: (d) => {
      if (list(d, 'simpleCounter').length > 8) return undefined;
      const x = id('habit');
      const avoid = R() < 0.4;
      return say(
        d,
        d.A.counter.addSimpleCounter({
          simpleCounter: {
            id: x,
            title: word(),
            isEnabled: true,
            icon: null,
            type: 'ClickCounter',
            isOn: false,
            ...(avoid ? { streakDirection: 'avoid' } : {}),
            countOnDay: avoid ? { [d.today]: 0 } : {},
          },
        }),
        `addHabit ${x}${avoid ? ' to avoid' : ''}`,
      );
    },
    /** Instead of the review's: the app only sets today's number itself, right after a tap. */
    counter: (d) => {
      const h = pick(list(d, 'simpleCounter'));
      if (!h) return undefined;
      const was = h.countOnDay[d.today] ?? 0;
      if (R() < 0.6) {
        d.dispatch(
          d.A.counter.increaseSimpleCounterCounterToday({
            id: h.id,
            increaseBy: 1,
            today: d.today,
          }),
        );
        d.dispatch(
          d.A.counter.setSimpleCounterCounterToday({
            id: h.id,
            newVal: was + 1,
            today: d.today,
            increaseBy: 1,
          }),
        );
        return `increase ${h.id}`;
      }
      const newVal = Math.floor(R() * 10);
      const date = R() < 0.7 ? d.today : d.D.day(new Date(Date.now() - 86_400_000));
      return say(
        d,
        d.A.counter.setSimpleCounterCounterForDate({ id: h.id, date, newVal }),
        `counterFor ${h.id}`,
      );
    },
    /** A tap on the page of the habits, for any day. */
    tapHabit: (d) => {
      const h = pick(list(d, 'simpleCounter'));
      if (!h) return undefined;
      const newVal = (h.countOnDay[d.today] ?? 0) + 1;
      return say(
        d,
        d.A.counter.setSimpleCounterCounterForDate({
          id: h.id,
          date: d.today,
          newVal,
          increaseBy: 1,
        }),
        `tapHabit ${h.id}`,
      );
    },
    removeHabit: (d) => {
      const h = pick(list(d, 'simpleCounter').filter((x) => /^habit/.test(x.id)));
      return h && R() < 0.3
        ? say(d, d.A.counter.deleteSimpleCounter({ id: h.id }), `removeHabit ${h.id}`)
        : undefined;
    },
    addProvider: (d) => {
      if (list(d, 'issueProvider').length > 3) return undefined;
      const x = id('calendar');
      return say(
        d,
        IssueProviderActions.addIssueProvider({
          issueProvider: {
            id: x,
            isEnabled: true,
            issueProviderKey: 'ICAL',
            icalUrl: `https://example.com/${x}.ics`,
            defaultProjectId: pick(list(d, 'projects')).id,
          },
        }),
        `addProvider ${x}`,
      );
    },
    pluginData: (d) =>
      say(
        d,
        plugins.upsertPluginUserData({
          pluginUserData: { id: pick(['plugin-a', 'plugin-b']), data: word() },
        }),
        'pluginData',
      ),
    pluginOnOff: (d) => {
      const x = pick(['plugin-a', 'plugin-b']);
      const is = d.state().pluginMetadata?.find?.((p) => p.id === x)?.isEnabled;
      return say(
        d,
        plugins.upsertPluginMetadata({ pluginMetadata: { id: x, isEnabled: !is } }),
        `pluginOnOff ${x}`,
      );
    },
    /** A timer that runs: seconds without a command, until something else is done. */
    tick: (d) => {
      const t = pick(leaves(d).filter((x) => !x.isDone));
      if (!t) return undefined;
      d.dispatch(setCurrentTask({ id: t.id }));
      for (const duration of [1000, 2000])
        d.dispatch(
          d.A.tt.addTimeSpent({
            task: d.state().tasks.entities[t.id],
            date: d.today,
            duration,
            isFromTrackingReminder: false,
          }),
        );
      return `tick ${t.id}`;
    },
    roundUp: (d) => {
      const ts = leaves(d).filter((t) => t.timeSpentOnDay[d.today] % 900_000);
      const t = pick(ts);
      return (
        t &&
        say(
          d,
          roundTimeSpentForDay({
            day: d.today,
            taskIds: [t.id],
            roundTo: 'QUARTER',
            isRoundUp: true,
          }),
          `roundUp ${t.id}`,
        )
      );
    },
    wontDo: (d) => {
      const t = pick(list(d, 'tasks'));
      const now = Date.now();
      return (
        t &&
        say(
          d,
          d.A.updateTask({
            task: { id: t.id, changes: { isDone: true, doneOn: now, wontDoOn: now } },
          }),
          `wontDo ${t.id}`,
        )
      );
    },
    /** Ticks it and puts it away, with its subtasks, as from its menu. */
    putAway: async (d) => {
      const t = pick(list(d, 'tasks').filter((x) => !x.parentId));
      if (!t) return undefined;
      if (!t.isDone)
        d.dispatch(
          d.A.updateTask({
            task: { id: t.id, changes: { isDone: true, doneOn: Date.now() } },
          }),
        );
      await d.moveToArchive([t.id]);
      return `archive ${t.id}`;
    },
    editArchived: async (d) => {
      const { entities } = await d.taskArchive.load();
      const t = pick(Object.values(entities).filter((x) => x && !x.subTaskIds.length));
      if (!t) return undefined;
      const isTime = R() < 0.5;
      const day = d.D.day(new Date(Date.now() - 86_400_000));
      const minutes = Math.floor(R() * 60) * 60_000;
      const changes = isTime
        ? { timeSpentOnDay: { ...t.timeSpentOnDay, [day]: minutes } }
        : { title: word() };
      await d.taskArchive.updateTask(t.id, changes);
      return `editArchived ${t.id} ${Object.keys(changes)}`;
    },
    finishDay: async (d) => {
      const ids = list(d, 'tasks')
        .filter((t) => t.isDone && !t.parentId)
        .map((t) => t.id);
      if (!ids.length) return undefined;
      await d.moveToArchive(ids);
      return `finishDay ${ids}`;
    },
    sortSections: (d) => {
      const all = list(d, 'section');
      const one = pick(all);
      const ids = all.filter((s) => s.contextId === one?.contextId).map((s) => s.id);
      return ids.length > 1
        ? say(
            d,
            d.A.section.updateSectionOrder({
              contextId: one.contextId,
              ids: ids.reverse(),
            }),
            `sortSections ${one.contextId}`,
          )
        : undefined;
    },
  };
};
