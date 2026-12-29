// What a person or an assistant does, through the app's own services. Runs in the page.
// Things are named by the script; `ids` knows their real ids. A verb throws `Gone` if the
// thing isn't on this device, because then nobody could have done it there.
globalThis.verbs = (() => {
  const S = (name) => referee.get(name);
  const A = referee.actions;
  const MIN = 60_000;
  const DAY = 86_400_000;
  class Gone extends Error {}
  const pad = (n) => String(n).padStart(2, '0');
  const dateStr = (ms) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  let ids = {};
  const day = (n) => dateStr(new Date().setHours(12, 0, 0, 0) + n * DAY);
  const at = (n, clock) => {
    const [h, m] = clock.split(':').map(Number);
    return new Date(new Date().setHours(12, 0, 0, 0) + n * DAY).setHours(h, m, 0, 0);
  };
  const id = (name) => {
    if (name === null || name === undefined) return name;
    if (name === 'INBOX') return 'INBOX_PROJECT';
    if (name === 'TODAY') return 'TODAY';
    const [cfg, offset] = name.split('@');
    if (offset !== undefined) return `rpt_${id(cfg)}_${day(Number(offset))}`;
    if (!ids[name]) throw new Gone(`never made: ${name}`);
    return ids[name];
  };
  const entity = async (slice, name) => {
    const found = (await referee.state())[slice].entities[id(name)];
    if (!found) throw new Gone(`${slice} ${name}`);
    return found;
  };
  const task = (name) => entity('tasks', name);
  const withSubs = async (name) => {
    const t = await task(name);
    const { entities } = (await referee.state()).tasks;
    return { ...t, subTasks: t.subTaskIds.map((x) => entities[x]).filter(Boolean) };
  };
  const newest = async (slice, before) => {
    const list = (await referee.state())[slice].ids.filter((x) => !before.includes(x));
    if (list.length !== 1) throw new Error(`expected one new ${slice}: ${list.length}`);
    return list[0];
  };
  const own = async (slice, fn) => {
    const before = [...(await referee.state())[slice].ids];
    await fn();
    return newest(slice, before);
  };
  const more = (o = {}) => ({
    ...(o.notes ? { notes: o.notes } : {}),
    ...(o.estimate ? { timeEstimate: o.estimate * MIN } : {}),
    ...(o.due !== undefined ? { dueDay: day(o.due) } : {}),
    ...(o.tags ? { tagIds: o.tags.map(id) } : {}),
  });
  const board = async (name) => {
    const b = (await referee.state()).boards.boardCfgs.find((x) => x.id === id(name));
    if (!b) throw new Gone(`board ${name}`);
    return b;
  };
  const saveBoard = async (name, change) => {
    const b = await board(name);
    referee.dispatch(A.updateBoard({ id: b.id, updates: { ...b, ...change(b) } }));
  };
  const panel = (title) => ({
    id: `panel-${title}-${Math.random().toString(36).slice(2)}`,
    title,
    taskIds: [],
    includedTagIds: [],
    excludedTagIds: [],
    taskDoneState: 1,
    scheduledState: 1,
    backlogState: 1,
    isParentTasksOnly: false,
    projectIds: [''],
  });
  const sectionOf = async (taskId, contextId) =>
    Object.values((await referee.state()).section.entities).find(
      (s) => s.contextId === contextId && s.taskIds.includes(taskId),
    )?.id ?? null;
  const context = async (name) => {
    const { taskIds } = await entity('projects', name);
    void taskIds;
    return { id: id(name), type: 'PROJECT' };
  };
  const folderId = async (name) => {
    const walk = (nodes) => {
      for (const n of nodes) {
        if (n.k !== 'f') continue;
        if (n.name === name) return n.id;
        const inner = walk(n.children);
        if (inner) return inner;
      }
      return undefined;
    };
    const found = walk((await referee.state()).menuTree.projectTree);
    if (!found) throw new Gone(`folder ${name}`);
    return found;
  };

  const openProject = async (projectId) => {
    location.hash = `#/project/${projectId}/tasks`;
    for (let i = 0; i < 40 && S('context').activeWorkContextId !== projectId; i++)
      await new Promise((r) => setTimeout(r, 50));
  };

  const V = {
    // ---- tasks
    async add(name, project, o) {
      const made = S('task').add(
        o?.title ?? name,
        !!o?.backlog,
        {
          projectId: id(project),
          dueDay: undefined,
          ...more(o),
        },
        true,
        true,
      );
      return made;
    },
    async sub(name, parent, o) {
      const p = await task(parent);
      return S('task').addSubTaskTo(p.id, { title: o?.title ?? name, ...more(o) });
    },
    async rename(name, title) {
      S('task').update((await task(name)).id, { title }, true);
    },
    async notes(name, text) {
      S('task').updateNotes(await task(name), text);
    },
    async estimate(name, minutes) {
      S('task').update((await task(name)).id, { timeEstimate: minutes * MIN });
    },
    async tag(name, ...tags) {
      const t = await task(name);
      S('task').updateTags(t, [...t.tagIds, ...tags.map(id)]);
    },
    async untag(name, tag) {
      const t = await task(name);
      S('task').updateTags(
        t,
        t.tagIds.filter((x) => x !== id(tag)),
      );
    },
    async done(...names) {
      for (const n of names) S('task').setDone((await task(n)).id);
    },
    async undone(name) {
      S('task').setUnDone((await task(name)).id);
    },
    /** Time that is put in as a whole, as after a break or a reminder. */
    async work(name, minutes, dayOffset) {
      S('task').addTimeSpentAndSync(
        await task(name),
        minutes * MIN,
        dayOffset === undefined ? undefined : day(dayOffset),
      );
    },
    async setTime(name, dayOffset, minutes) {
      const t = await task(name);
      S('task').update(t.id, {
        timeSpentOnDay: { ...t.timeSpentOnDay, [day(dayOffset)]: minutes * MIN },
      });
    },
    async start(name) {
      const t = await task(name);
      S('interval').resetTrackingStart();
      S('task').setCurrentId(t.id);
    },
    async stop() {
      S('interval').triggerWakeUpTick();
      await new Promise((r) => setTimeout(r, 50));
      S('task').setCurrentId(null);
      S('task').flushAccumulatedTimeSpent();
    },
    async plan(name, dayOffset) {
      const t = await task(name);
      if (dayOffset === 0) S('task').scheduleForTodayById(t.id);
      else referee.dispatch(A.planTaskForDay({ task: t, day: day(dayOffset) }));
    },
    async schedule(name, dayOffset, clock) {
      const t = await task(name);
      const due = at(dayOffset, clock);
      if (t.dueWithTime)
        S('scheduling').reScheduleTask({ task: t, due, remindCfg: 'AtStart' });
      else S('scheduling').scheduleTask(t, due, 'AtStart');
    },
    async unschedule(name) {
      referee.dispatch(A.unscheduleTask({ id: (await task(name)).id }));
    },
    async dismiss(name) {
      const t = await task(name);
      if (!t.remindAt) throw new Gone(`no reminder on ${name}`);
      referee.dispatch(A.dismissReminderOnly({ id: t.id }));
    },
    /** Snoozed for some minutes in the window that rings. */
    async snooze(name, minutes) {
      const t = await task(name);
      if (!t.remindAt) throw new Gone(`no reminder on ${name}`);
      const remindAt = Date.now() + minutes * MIN;
      referee.dispatch(
        A.reScheduleTaskWithTime({
          task: t,
          dueWithTime: t.dueWithTime || remindAt,
          remindAt,
          isMoveToBacklog: false,
          isIndirectDateChange: true,
        }),
      );
    },
    /** The same time as before, but it rings earlier. */
    async ringEarlier(name, option) {
      const t = await task(name);
      if (!t.dueWithTime) throw new Gone(`${name} has no time`);
      S('scheduling').reScheduleTask({ task: t, due: t.dueWithTime, remindCfg: option });
    },
    async deadlineWithBell(name, dayOffset, clock) {
      const t = await task(name);
      referee.dispatch(
        A.setDeadline({
          taskId: t.id,
          deadlineDay: day(dayOffset),
          deadlineRemindAt: at(dayOffset, clock),
        }),
      );
    },
    /** The window with the deadline's bell is closed. */
    async closeDeadlineBell(name) {
      const t = await task(name);
      if (!t.deadlineRemindAt) throw new Gone(`no deadline bell on ${name}`);
      referee.dispatch(A.clearDeadlineReminder({ taskId: t.id }));
    },
    async compressArchive() {
      const timestamp = Date.now();
      const oneYearAgoTimestamp = timestamp - 365 * DAY;
      referee.dispatch(A.compressArchive({ timestamp, oneYearAgoTimestamp }));
      await new Promise((r) => setTimeout(r, 500));
    },
    async deadline(name, dayOffset) {
      const t = await task(name);
      referee.dispatch(A.setDeadline({ taskId: t.id, deadlineDay: day(dayOffset) }));
    },
    async move(name, project) {
      const t = await withSubs(name);
      if (t.parentId || t.projectId === id(project)) throw new Gone(`${name} can't move`);
      await entity('projects', project);
      S('task').moveToProject(t, id(project));
    },
    async toBacklog(name) {
      const t = await task(name);
      if (t.parentId) throw new Gone(`${name} is a subtask`);
      S('project').moveTaskToBacklog(t.id, t.projectId);
    },
    async toList(name) {
      const t = await task(name);
      if (t.parentId) throw new Gone(`${name} is a subtask`);
      S('project').moveTaskToTodayList(t.id, t.projectId, true);
    },
    async remove(...names) {
      referee.lastDeleted(); // only the newest one can be undone
      if (names.length > 1) {
        for (const n of names) await task(n);
        S('task').removeMultipleTasks(names.map(id));
      } else S('task').remove(await withSubs(names[0]));
    },
    async undoRemove() {
      const payload = referee.lastDeleted();
      if (!payload) throw new Gone('nothing to undo');
      referee.dispatch(A.restoreDeletedTask(payload));
    },
    async archive(...names) {
      const tasks = [];
      for (const n of names) tasks.push(await withSubs(n));
      await S('archive').moveToArchive(tasks);
    },
    /** Ticks it and puts it away, as from its menu. */
    async putAway(name) {
      const t = await task(name);
      if (t.parentId) throw new Gone(`${name} is a subtask`);
      if (!t.isDone) S('task').setDone(t.id);
      await S('archive').moveToArchive(await withSubs(name));
    },
    /** "Finish day": everything that is done goes to the archive. */
    async finishDay() {
      const { entities, ids: all } = (await referee.state()).tasks;
      const tasks = all
        .map((x) => entities[x])
        .filter((t) => t.isDone && !t.parentId)
        .map((t) => ({
          ...t,
          subTasks: t.subTaskIds.map((x) => entities[x]).filter(Boolean),
        }));
      if (tasks.length) await S('archive').moveToArchive(tasks);
    },
    async restore(name) {
      const archive = await S('archiveStore').load();
      const t = archive.entities[id(name)];
      if (!t || (await referee.state()).tasks.entities[t.id])
        throw new Gone(`archived ${name}`);
      // Its details offer that only for the task that it belongs to.
      if (t.parentId) throw new Gone(`${name} is an archived subtask`);
      const subTasks = t.subTaskIds.map((x) => archive.entities[x]).filter(Boolean);
      const restoreToToday = { today: day(0), startOfNextDayDiffMs: 0 };
      referee.dispatch(A.restoreTask({ task: t, subTasks, restoreToToday }));
    },
    async renameArchived(name, title) {
      const archive = await S('archiveStore').load();
      if (!archive.entities[id(name)]) throw new Gone(`archived ${name}`);
      await S('archive').updateArchiveTask(id(name), { title });
    },
    async toSub(name, parent) {
      const t = await task(name);
      const p = await task(parent);
      if (t.parentId || t.subTaskIds.length || p.parentId || t.repeatCfgId || t.issueId)
        throw new Gone(`${name} can't go under ${parent}`);
      if (t.dueWithTime || t.remindAt)
        referee.dispatch(A.unscheduleTask({ id: t.id, isIndirectDateChange: true }));
      referee.dispatch(
        A.convertToSubTask({ taskId: t.id, targetParentId: p.id, afterTaskId: null }),
      );
    },
    async toMain(name) {
      const t = await task(name);
      if (!t.parentId) throw new Gone(`${name} is no subtask`);
      await S('promotion').convertToMainTask(t);
    },
    async moveSub(name, parent) {
      const t = await task(name);
      const p = await task(parent);
      if (!t.parentId || p.parentId) throw new Gone(`${name} to ${parent}`);
      referee.dispatch(
        A.moveSubTask({
          taskId: t.id,
          srcTaskId: t.parentId,
          targetTaskId: p.id,
          afterTaskId: null,
        }),
      );
    },
    async copy(name) {
      return S('duplicate').duplicate(await withSubs(name));
    },
    async link(name, title) {
      S('attachment').addAttachment((await task(name)).id, {
        id: `link-${title}`,
        type: 'LINK',
        path: `https://example.com/${title}`,
        title,
      });
    },
    async unlink(name, title) {
      S('attachment').deleteAttachment((await task(name)).id, `link-${title}`);
    },
    async paste(project, titles) {
      for (const title of titles)
        S('task').add(
          title,
          false,
          { projectId: id(project), dueDay: undefined },
          true,
          true,
        );
    },
    // ---- projects, tags, folders, sections, boards
    async project(name, o) {
      return S('project').add({ title: name, isEnableBacklog: true, ...o });
    },
    async editProject(name, changes) {
      S('project').update((await entity('projects', name)).id, changes);
    },
    async copyProject(name) {
      return S('project').duplicateProject((await entity('projects', name)).id);
    },
    async removeProject(name) {
      await S('project').remove(await entity('projects', name));
    },
    async archiveProject(name) {
      referee.dispatch(A.archiveProject({ id: (await entity('projects', name)).id }));
    },
    async unarchiveProject(name) {
      await S('project').unarchive((await entity('projects', name)).id);
    },
    async completeProject(name) {
      S('project').complete((await entity('projects', name)).id, Date.now());
    },
    async newTag(name) {
      return S('tag').addTag({ title: name, color: '#336699' });
    },
    async editTag(name, changes) {
      S('tag').updateTag((await entity('tag', name)).id, changes);
    },
    async removeTag(name) {
      S('tag').deleteTag((await entity('tag', name)).id);
    },
    async folder(name) {
      S('menu').createProjectFolder(name);
      return folderId(name);
    },
    async toFolder(project, folder) {
      S('menu').addProjectToFolder(
        (await entity('projects', project)).id,
        await folderId(folder),
      );
    },
    async section(name, project) {
      return S('section').addSection(
        name,
        (await entity('projects', project)).id,
        'PROJECT',
      );
    },
    async renameSection(name, title) {
      S('section').updateSection((await entity('section', name)).id, { title });
    },
    async removeSection(name) {
      S('section').deleteSection((await entity('section', name)).id);
    },
    async toSection(name, section) {
      const t = await task(name);
      const s = await entity('section', section);
      if (s.contextId !== t.projectId) throw new Gone(`${name} is in another project`);
      const from = await sectionOf(t.id, s.contextId);
      if (from !== s.id)
        S('section').addTaskToSection(s.id, t.id, s.taskIds.at(-1) ?? null, from);
    },
    async board(name, panels) {
      const b = {
        id: `board-${name}-${Math.random().toString(36).slice(2)}`,
        title: name,
        cols: panels.length,
        panels: panels.map(panel),
      };
      referee.dispatch(A.addBoard({ board: b }));
      return b.id;
    },
    renameBoard: (name, title) => saveBoard(name, () => ({ title })),
    addColumn: (name, title) =>
      saveBoard(name, (b) => ({ cols: b.cols + 1, panels: [...b.panels, panel(title)] })),
    renameColumn: (name, from, title) =>
      saveBoard(name, (b) => ({
        panels: b.panels.map((p) => (p.title === from ? { ...p, title } : p)),
      })),
    async card(name, column, taskName) {
      const p = (await board(name)).panels.find((x) => x.title === column);
      if (!p) throw new Gone(`column ${column}`);
      const t = await task(taskName);
      referee.dispatch(
        A.updatePanelCfgTaskIds({ panelId: p.id, taskIds: [...p.taskIds, t.id] }),
      );
    },
    // ---- notes
    note: (name, project, content) =>
      own('note', () =>
        S('note').add({ content, projectId: id(project), isPinnedToToday: false }, true),
      ),
    async editNote(name, content) {
      S('note').update((await entity('note', name)).id, { content });
    },
    async pinNote(name) {
      S('note').update((await entity('note', name)).id, { isPinnedToToday: true });
    },
    async moveNote(name, project) {
      await entity('projects', project);
      S('note').moveToOtherProject(await entity('note', name), id(project));
    },
    async removeNote(name) {
      S('note').remove(await entity('note', name));
    },
    // ---- repeating tasks
    repeat: async (name, taskName, o = {}) => {
      const t = await task(taskName);
      return S('repeat').addTaskRepeatCfgToTask(t.id, t.projectId, {
        repeatFromCompletionDate: false,
        waitForCompletion: false,
        shouldInheritSubtasks: false,
        disableAutoUpdateSubtasks: false,
        skipOverdue: false,
        lastTaskCreation: Date.now(),
        notes: undefined,
        title: t.title,
        tagIds: t.tagIds,
        repeatEvery: 1,
        repeatCycle: 'DAILY',
        quickSetting: 'DAILY',
        startDate: day(0),
        lastTaskCreationDay: day(0),
        isPaused: false,
        order: 0,
        monday: true,
        tuesday: true,
        wednesday: true,
        thursday: true,
        friday: true,
        saturday: true,
        sunday: true,
        ...o,
      });
    },
    async editRepeat(name, changes) {
      S('repeat').updateTaskRepeatCfg((await entity('taskRepeatCfg', name)).id, changes);
    },
    async skip(name, dayOffset) {
      await S('repeat').deleteTaskRepeatCfgInstance(
        (await entity('taskRepeatCfg', name)).id,
        day(dayOffset),
      );
    },
    async removeRepeat(name) {
      S('repeat').deleteTaskRepeatCfg((await entity('taskRepeatCfg', name)).id);
    },
    // ---- habits, evaluation, work times, settings
    async habit(name, o = {}) {
      const made = await own('simpleCounter', () =>
        S('counter').addSimpleCounter({
          id: '',
          title: name,
          isEnabled: true,
          icon: null,
          type: 'ClickCounter',
          isOn: false,
          countOnDay: {},
          ...o,
        }),
      );
      if (o.streakDirection === 'avoid') S('counter').markAvoidStartIfEmpty(made);
      return made;
    },
    async count(name, n = 1) {
      for (let i = 0; i < n; i++)
        await S('counter').increaseCounterToday(
          (await entity('simpleCounter', name)).id,
          1,
        );
    },
    async setCount(name, dayOffset, value) {
      S('counter').setCounterForDate(
        (await entity('simpleCounter', name)).id,
        day(dayOffset),
        value,
      );
    },
    async editHabit(name, changes) {
      S('counter').updateSimpleCounter((await entity('simpleCounter', name)).id, changes);
    },
    async focus(minutes) {
      S('metric').logFocusSession(minutes * MIN);
    },
    /** The daily summary saves what it shows, with the change in it. */
    async evaluate(changes) {
      const old = (await referee.state()).metric.entities[day(0)] ?? {};
      S('metric').upsertTodayMetric({ ...old, ...changes });
    },
    async pause(minutes) {
      await S('context').addToBreakTimeForActiveContext(undefined, minutes * MIN);
    },
    async setting(section, changes) {
      S('config').updateSection(section, changes, true);
    },
    // ---- things from elsewhere
    async calendar(name, project) {
      const made = `cal-${name}-${Math.random().toString(36).slice(2)}`;
      referee.dispatch(
        A.addIssueProvider({
          issueProvider: {
            id: made,
            isEnabled: true,
            issueProviderKey: 'ICAL',
            icalUrl: `https://example.com/${name}.ics`,
            defaultProjectId: id(project),
            pinnedSearch: null,
            isAutoPoll: false,
            isAutoAddToBacklog: false,
            isIntegratedAddTaskBar: false,
            isAutoImportForCurrentDay: false,
            checkUpdatesEvery: 3_600_000,
            showBannerBeforeThreshold: null,
          },
        }),
      );
      return made;
    },
    async editCalendar(name, changes) {
      const { id: found } = await entity('issueProvider', name);
      referee.dispatch(A.updateIssueProvider({ issueProvider: { id: found, changes } }));
    },
    async takeEvent(name, calendar, dayOffset, clock) {
      const { id: found } = await entity('issueProvider', calendar);
      const added = await S('issue').addOrReuseTaskFromIssue({
        issueProviderId: found,
        issueProviderKey: 'ICAL',
        issueDataReduced: {
          id: `event-${name}`,
          calProviderId: found,
          title: name,
          start: at(dayOffset, clock),
          duration: 30 * MIN,
        },
        isForceDefaultProject: true,
      });
      return added.taskId;
    },
    // ---- the assistant: the app's own interface for other programs
    async api(method, path, body) {
      const real = path.replace(/\{([^}]+)\}/g, (_all, n) => id(n));
      const fill = (v) =>
        typeof v === 'string' && v.startsWith('$day')
          ? day(Number(v.slice(4)))
          : typeof v === 'string' && v.startsWith('$id:')
            ? id(v.slice(4))
            : Array.isArray(v)
              ? v.map(fill)
              : v && typeof v === 'object'
                ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fill(x)]))
                : v;
      const answer = await S('api')._routeRequest({
        requestId: 'r',
        method,
        path: real,
        query: {},
        body: fill(body),
      });
      const { status } = answer;
      if (status === 404) throw new Gone(`${method} ${path}: 404`);
      if (status >= 400)
        throw new Error(`${method} ${path}: ${status} ${JSON.stringify(answer.body)}`);
      return answer.body?.data?.id;
    },
    /** The settings of a project, saved as its dialog does: with every field it shows. */
    async projectDialog(name, changes) {
      const p = await entity('projects', name);
      const { title, icon, isEnableBacklog, theme } = p;
      S('project').update(
        p.id,
        { title, icon, isEnableBacklog, theme: { ...theme }, ...changes },
        true,
      );
    },
    /** Dragged from the backlog to the open tasks, in the open project. */
    async dragToList(name) {
      const t = await task(name);
      const p = (await referee.state()).projects.entities[t.projectId];
      if (t.parentId || !p.backlogTaskIds.includes(t.id))
        throw new Gone(`${name} is not in the backlog`);
      await openProject(p.id);
      S('task').move(t.id, 'BACKLOG', 'UNDONE', [t.id, ...p.taskIds]);
      await new Promise((r) => setTimeout(r, 200));
    },
    /** Dragged to the top of the open project's list. */
    async drag(name) {
      const t = await task(name);
      const p = (await referee.state()).projects.entities[t.projectId];
      if (!p.taskIds.includes(t.id)) throw new Gone(`${name} is not in the list`);
      await openProject(p.id);
      const others = p.taskIds.filter((x) => x !== t.id);
      S('task').move(t.id, 'UNDONE', 'UNDONE', [t.id, ...others]);
      await new Promise((r) => setTimeout(r, 200));
    },
    async subToTop(name) {
      const t = await task(name);
      if (!t.parentId) throw new Gone(`${name} is no subtask`);
      S('task').moveToTop(t.id, t.parentId, false);
    },
    async renameFolder(name, title) {
      S('menu').updateFolderInProject(await folderId(name), title);
    },
    /** Real time goes by, so that a timer on another device really runs. */
    async pauseFor(ms) {
      await new Promise((r) => setTimeout(r, ms));
    },
    /** Opened or closed, as a click on it in the side menu does. */
    async toggleFolder(name) {
      const wanted = await folderId(name);
      const { ids: all, entities } = (await referee.state()).projects;
      const flip = (nodes) =>
        nodes.map((n) =>
          n.k !== 'f'
            ? n
            : n.id === wanted
              ? { ...n, isExpanded: !(n.isExpanded ?? true) }
              : { ...n, children: flip(n.children) },
        );
      const shown = S('menu').buildProjectViewTree(all.map((x) => entities[x]));
      S('menu').persistProjectViewTree(flip(shown));
    },
    async removeFolder(name) {
      S('menu').deleteFolderFromProject(await folderId(name));
    },
    async roundUp(name) {
      await S('task').roundTimeSpentForDayEverywhere({
        day: day(0),
        taskIds: [(await task(name)).id],
        roundTo: 'QUARTER',
        isRoundUp: true,
      });
    },
    async habitDialog(name, changes) {
      // What the dialog keeps of a habit, see _extractSettingsModel there.
      const { countOnDay, isOn, id: _id, ...shown } = await entity('simpleCounter', name);
      S('counter').updateSimpleCounter(id(name), { ...shown, ...changes });
    },
    async backup() {
      const data = await S('backup').loadCompleteBackup(true);
      sessionStorage.setItem('__backup', JSON.stringify(data));
    },
    async restoreBackup() {
      const text = sessionStorage.getItem('__backup');
      await S('backup').importCompleteBackup(JSON.parse(text), false, true, true);
    },
    async password(next) {
      await S('password').changePassword(next);
    },
    async fill(open, archived) {
      await bench.fill(open, archived);
    },
  };
  return {
    async run(known, verb, args) {
      ids = known;
      try {
        const made = await V[verb](...args);
        await S('flush').flushPendingWrites();
        return { made: typeof made === 'string' ? made : undefined };
      } catch (e) {
        if (e instanceof Gone) return { gone: e.message };
        throw e;
      }
    },
    /** The clock was moved on: what runs every second in the app takes note of it. */
    async tick() {
      if (S('task').currentTaskId()) S('interval').triggerWakeUpTick();
      await new Promise((r) => setTimeout(r, 0));
    },
    today: async () => (await referee.state()).appState.todayStr,
    day,
    async snapshot() {
      S('task').flushAccumulatedTimeSpent();
      await S('flush').flushPendingWrites();
      return S('snapshot').getStateSnapshotAsync();
    },
  };
})();
