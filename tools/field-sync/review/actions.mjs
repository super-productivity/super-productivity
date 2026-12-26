// Things a person does, with the payloads that the app dispatches. Each returns what it did, or undefined.
let n = 0;
export const makeActions = (R) => {
  const pick = (a) => a[Math.floor(R() * a.length)];
  const chance = (p) => R() < p;
  const nid = (p) => `${p}${++n}_${Math.floor(R() * 1e6).toString(36)}`;
  const word = () =>
    pick([
      'Alpha',
      'Beta',
      'Gamma',
      'Delta',
      'Milk',
      'Bread',
      'Report',
      'Call',
      'Mail',
      'Plan',
    ]) +
    ' ' +
    Math.floor(R() * 1000);
  const day = (d, off) => d.D.day(new Date(Date.now() + off * 86400000));
  const T = (d) => d.state().tasks;
  const all = (d) => T(d).ids.map((id) => T(d).entities[id]);
  const tops = (d) => all(d).filter((t) => !t.parentId);
  const subs = (d) => all(d).filter((t) => t.parentId);
  const withSubs = (d, t) => d.withSubTasks([t.id])[0];
  const projects = (d) =>
    d.state().projects.ids.map((id) => d.state().projects.entities[id]);
  const openProjects = (d) => projects(d).filter((p) => !p.isArchived);
  const tags = (d) =>
    d
      .state()
      .tag.ids.filter((x) => x !== 'TODAY')
      .map((id) => d.state().tag.entities[id]);
  const none = undefined;
  const say = (d, a, text) => (d.dispatch(a), text);
  const today = { today: none };
  return {
    addTask: (d) => {
      const p = pick(openProjects(d));
      const inTag = chance(0.4);
      const tag = chance(0.3) ? pick(tags(d)) : none;
      const id = nid('t');
      const task = {
        ...d.D.task,
        id,
        title: word(),
        projectId: p.id,
        created: Date.now(),
        tagIds: tag ? [tag.id] : [],
        ...(inTag ? { dueDay: d.today } : {}),
        ...(chance(0.3) ? { timeEstimate: 60000 * Math.ceil(R() * 60) } : {}),
        ...(chance(0.2) ? { notes: word() } : {}),
      };
      const isAddToBacklog = !inTag && !!p.isEnableBacklog && chance(0.4);
      return say(
        d,
        d.A.addTask({
          task,
          workContextId: inTag ? 'TODAY' : p.id,
          workContextType: inTag ? 'TAG' : 'PROJECT',
          isAddToBacklog,
          isAddToBottom: chance(0.5),
        }),
        `addTask ${id} in ${p.id} today=${inTag} backlog=${isAddToBacklog}`,
      );
    },
    addSub: (d) => {
      const p = pick(tops(d));
      if (!p) return;
      const id = nid('s');
      return say(
        d,
        d.A.task.addSubTask({
          task: {
            ...d.D.task,
            id,
            title: word(),
            projectId: p.projectId,
            created: Date.now(),
            timeEstimate: chance(0.3) ? 600000 : 0,
          },
          parentId: p.id,
        }),
        `addSub ${id} to ${p.id}`,
      );
    },
    title: (d) => {
      const t = pick(all(d));
      return (
        t &&
        say(
          d,
          d.A.updateTask({ task: { id: t.id, changes: { title: word() } } }),
          `title ${t.id}`,
        )
      );
    },
    notes: (d) => {
      const t = pick(all(d));
      return (
        t &&
        say(
          d,
          d.A.updateTask({
            task: { id: t.id, changes: { notes: chance(0.3) ? '' : word() } },
          }),
          `notes ${t.id}`,
        )
      );
    },
    priority: (d) => {
      const t = pick(all(d));
      return (
        t &&
        say(
          d,
          d.A.updateTask({
            task: { id: t.id, changes: { priority: pick([1, 2, 3, null]) } },
          }),
          `priority ${t.id}`,
        )
      );
    },
    estimate: (d) => {
      const t = pick(all(d).filter((x) => !x.subTaskIds.length));
      return (
        t &&
        say(
          d,
          d.A.updateTask({
            task: {
              id: t.id,
              changes: { timeEstimate: pick([0, 600000, 1800000, 3600000]) },
            },
          }),
          `estimate ${t.id}`,
        )
      );
    },
    spent: (d) => {
      const t = pick(all(d).filter((x) => !x.subTaskIds.length));
      if (!t) return;
      const dd = pick([d.today, day(d, -1), day(d, -2)]);
      return say(
        d,
        d.A.updateTask({
          task: {
            id: t.id,
            changes: {
              timeSpentOnDay: { ...t.timeSpentOnDay, [dd]: Math.floor(R() * 60) * 60000 },
            },
          },
        }),
        `spent ${t.id} ${dd}`,
      );
    },
    done: (d) => {
      const t = pick(all(d));
      return (
        t &&
        say(
          d,
          d.A.updateTask({
            task: {
              id: t.id,
              changes: t.isDone
                ? { isDone: false, doneOn: none }
                : { isDone: true, doneOn: Date.now() },
            },
          }),
          `done ${t.id} -> ${!t.isDone}`,
        )
      );
    },
    track: (d) => {
      const t = pick(all(d).filter((x) => !x.subTaskIds.length && !x.isDone));
      if (!t) return;
      const k = 1 + Math.floor(R() * 5);
      let sum = 0;
      for (let i = 0; i < k; i++) {
        const duration = 1000 * Math.ceil(R() * 30);
        sum += duration;
        d.dispatch(
          d.A.tt.addTimeSpent({
            task: T(d).entities[t.id],
            date: d.today,
            duration,
            isFromTrackingReminder: false,
          }),
        );
      }
      d.dispatch(d.A.ttSync({ taskId: t.id, date: d.today, duration: sum }));
      return `track ${t.id} ${sum}`;
    },
    ttData: (d) => {
      const p = pick(openProjects(d));
      const dd = d.today;
      const s = Date.now() - Math.floor(R() * 8) * 3600000;
      return say(
        d,
        d.A.ttUpdate({
          ctx: { id: p.id, type: 'PROJECT' },
          date: dd,
          updates: pick([
            { s },
            { e: s + 3600000 },
            { b: Math.floor(R() * 3), bt: 60000 * Math.floor(R() * 30) },
          ]),
        }),
        `ttData ${p.id} ${dd}`,
      );
    },
    tags: (d) => {
      const t = pick(all(d));
      if (!t) return;
      const tagIds = tags(d)
        .filter(() => chance(0.4))
        .map((x) => x.id);
      return say(
        d,
        d.A.updateTask({ task: { id: t.id, changes: { tagIds } } }),
        `tags ${t.id} ${tagIds}`,
      );
    },
    moveProject: (d) => {
      const t = pick(tops(d));
      const p = pick(openProjects(d));
      return t && p.id !== t.projectId
        ? say(
            d,
            d.A.moveToOtherProject({ task: withSubs(d, t), targetProjectId: p.id }),
            `moveProject ${t.id} -> ${p.id}`,
          )
        : none;
    },
    deleteTask: (d) => {
      const t = pick(all(d));
      return t && say(d, d.A.deleteTask({ task: withSubs(d, t) }), `delete ${t.id}`);
    },
    deleteTasks: (d) => {
      const ts = tops(d)
        .filter(() => chance(0.2))
        .slice(0, 3);
      return ts.length
        ? say(
            d,
            d.A.deleteTasks({
              taskIds: ts.flatMap((t) => [t.id, ...t.subTaskIds]),
              tasks: ts,
            }),
            `deleteTasks ${ts.map((t) => t.id)}`,
          )
        : none;
    },
    archive: async (d) => {
      const ts = tops(d).filter((t) => t.isDone);
      if (!ts.length) return;
      const ids = ts.filter(() => chance(0.7)).map((t) => t.id);
      if (!ids.length) return;
      await d.moveToArchive(ids);
      return `archive ${ids}`;
    },
    restore: async (d) => {
      const arch = await d.taskArchive.load();
      const t = pick(
        arch.ids.map((id) => arch.entities[id]).filter((x) => x && !x.parentId),
      );
      if (!t || T(d).entities[t.id]) return;
      d.dispatch(
        d.A.restoreTask({
          task: t,
          subTasks: t.subTaskIds.map((id) => arch.entities[id]).filter(Boolean),
          restoreToToday: { today: d.today, startOfNextDayDiffMs: 0 },
        }),
      );
      await d.handler.whenLocalOperationsSettled();
      return `restore ${t.id} with ${t.subTaskIds}`;
    },
    editArchived: async (d) => {
      const arch = await d.taskArchive.load();
      const t = pick(
        arch.ids.map((id) => arch.entities[id]).filter((x) => x && !x.subTaskIds.length),
      );
      if (!t) return;
      const changes = chance(0.5)
        ? { title: word() }
        : {
            timeSpentOnDay: {
              ...t.timeSpentOnDay,
              [day(d, -1)]: Math.floor(R() * 60) * 60000,
            },
          };
      await d.taskArchive.updateTask(t.id, changes);
      return `editArchived ${t.id} ${Object.keys(changes)}`;
    },
    planDay: (d) => {
      const t = pick(all(d));
      const dd = day(d, pick([0, 1, 2, 5]));
      return (
        t &&
        say(
          d,
          d.A.planner.planTaskForDay({ task: t, day: dd, isAddToTop: chance(0.5) }),
          `planDay ${t.id} ${dd}`,
        )
      );
    },
    planToday: (d) => {
      const ts = all(d)
        .filter(() => chance(0.15))
        .slice(0, 3);
      return ts.length
        ? say(
            d,
            d.A.planTasksForToday({
              taskIds: ts.map((t) => t.id),
              today: d.today,
              startOfNextDayDiffMs: 0,
              parentTaskMap: Object.fromEntries(ts.map((t) => [t.id, t.parentId])),
            }),
            `planToday ${ts.map((t) => t.id)}`,
          )
        : none;
    },
    removeFromToday: (d) => {
      const ids = d.state().tag.entities.TODAY.taskIds;
      const id = pick(ids);
      return (
        id &&
        say(d, d.A.removeTasksFromTodayTag({ taskIds: [id] }), `removeFromToday ${id}`)
      );
    },
    schedule: (d) => {
      const t = pick(all(d));
      if (!t) return;
      const dueWithTime = Date.now() + Math.floor((R() * 72 - 2) * 3600000);
      const a = t.dueWithTime ? d.A.reScheduleTaskWithTime : d.A.scheduleTaskWithTime;
      return say(
        d,
        a({
          task: t,
          dueWithTime,
          ...(chance(0.5) ? { remindAt: dueWithTime - 600000 } : {}),
          isMoveToBacklog: false,
        }),
        `schedule ${t.id} ${new Date(dueWithTime).toISOString()}`,
      );
    },
    unschedule: (d) => {
      const t = pick(all(d).filter((x) => x.dueWithTime || x.dueDay));
      return (
        t &&
        say(
          d,
          d.A.unscheduleTask({
            id: t.id,
            ...(chance(0.3) ? { isLeaveInToday: true, today: d.today } : {}),
          }),
          `unschedule ${t.id}`,
        )
      );
    },
    dismissReminder: (d) => {
      const t = pick(all(d).filter((x) => x.remindAt));
      return (
        t && say(d, d.A.dismissReminderOnly({ id: t.id }), `dismissReminder ${t.id}`)
      );
    },
    deadline: (d) => {
      const t = pick(all(d));
      return (
        t &&
        say(
          d,
          t.deadlineDay
            ? d.A.removeDeadline({ taskId: t.id })
            : d.A.setDeadline({ taskId: t.id, deadlineDay: day(d, 3) }),
          `deadline ${t.id}`,
        )
      );
    },
    toSub: (d) => {
      const t = pick(tops(d).filter((x) => !x.subTaskIds.length));
      const p = pick(tops(d).filter((x) => x.id !== t?.id));
      return (
        t &&
        p &&
        say(
          d,
          d.A.convertToSubTask({ taskId: t.id, targetParentId: p.id, afterTaskId: null }),
          `toSub ${t.id} -> ${p.id}`,
        )
      );
    },
    toMain: (d) => {
      const t = pick(subs(d));
      return (
        t &&
        say(
          d,
          d.A.convertToMainTask({
            task: t,
            parentTagIds: T(d).entities[t.parentId].tagIds,
            isPlanForToday: chance(0.4),
            today: d.today,
          }),
          `toMain ${t.id}`,
        )
      );
    },
    moveSub: (d) => {
      const t = pick(subs(d));
      const p = pick(tops(d));
      return (
        t &&
        say(
          d,
          d.A.task.moveSubTask({
            taskId: t.id,
            srcTaskId: t.parentId,
            targetTaskId: p.id,
            afterTaskId: p.id === t.parentId ? null : (p.subTaskIds.at(-1) ?? null),
          }),
          `moveSub ${t.id} ${t.parentId} -> ${p.id}`,
        )
      );
    },
    subUp: (d) => {
      const t = pick(subs(d));
      return (
        t &&
        say(
          d,
          pick([
            d.A.task.moveSubTaskUp,
            d.A.task.moveSubTaskDown,
            d.A.task.moveSubTaskToTop,
            d.A.task.moveSubTaskToBottom,
          ])({ id: t.id, parentId: t.parentId }),
          `subUp ${t.id}`,
        )
      );
    },
    moveInToday: (d) => {
      const ids = d.state().tag.entities.TODAY.taskIds;
      const id = pick(ids);
      if (!id || ids.length < 2) return;
      return say(
        d,
        d.A.context.moveTaskInTodayList({
          taskId: id,
          afterTaskId: chance(0.3) ? null : pick(ids.filter((x) => x !== id)),
          workContextType: 'TAG',
          workContextId: 'TODAY',
          src: 'UNDONE',
          target: 'UNDONE',
        }),
        `moveInToday ${id}`,
      );
    },
    moveInProject: (d) => {
      const p = pick(openProjects(d).filter((x) => x.taskIds.length > 1));
      if (!p) return;
      const id = pick(p.taskIds);
      return say(
        d,
        pick([
          d.A.context.moveTaskUpInTodayList,
          d.A.context.moveTaskToTopInTodayList,
          d.A.context.moveTaskToBottomInTodayList,
        ])({
          taskId: id,
          workContextId: p.id,
          doneTaskIds: [],
          workContextType: 'PROJECT',
        }),
        `moveInProject ${id}`,
      );
    },
    toBacklog: (d) => {
      const p = pick(
        projects(d).filter((x) => x.taskIds.length && x.isEnableBacklog && !x.isArchived),
      );
      if (!p) return;
      const id = pick(p.taskIds);
      return say(
        d,
        d.A.project.moveProjectTaskToBacklogList({
          taskId: id,
          afterTaskId: null,
          workContextId: p.id,
        }),
        `toBacklog ${id}`,
      );
    },
    fromBacklog: (d) => {
      const p = pick(projects(d).filter((x) => x.backlogTaskIds.length));
      if (!p) return;
      if (chance(0.3))
        return say(
          d,
          d.A.project.moveAllProjectBacklogTasksToRegularList({ projectId: p.id }),
          `allFromBacklog ${p.id}`,
        );
      const id = pick(p.backlogTaskIds);
      return say(
        d,
        d.A.project.moveProjectTaskToRegularList({
          taskId: id,
          afterTaskId: null,
          workContextId: p.id,
          src: 'BACKLOG',
          target: 'UNDONE',
        }),
        `fromBacklog ${id}`,
      );
    },
    addProject: (d) => {
      if (projects(d).length > 6) return;
      const id = nid('p');
      return say(
        d,
        d.A.project.addProject({
          project: {
            ...d.D.project,
            id,
            title: word(),
            isEnableBacklog: chance(0.5),
            taskIds: [],
            backlogTaskIds: [],
            noteIds: [],
          },
        }),
        `addProject ${id}`,
      );
    },
    updateProject: (d) => {
      const p = pick(projects(d));
      return say(
        d,
        d.A.project.updateProject({
          project: {
            id: p.id,
            changes: pick([
              { title: word() },
              { isHiddenFromMenu: !p.isHiddenFromMenu },
              { icon: 'star' },
              {
                theme: {
                  ...p.theme,
                  primary: '#' + Math.floor(R() * 0xffffff).toString(16),
                },
              },
            ]),
          },
        }),
        `updateProject ${p.id}`,
      );
    },
    archiveProject: (d) => {
      const p = pick(projects(d).filter((x) => x.id !== 'INBOX_PROJECT'));
      return (
        p &&
        say(
          d,
          p.isArchived
            ? d.A.project.unarchiveProject({ id: p.id })
            : p.isDone
              ? d.A.project.reopenProject({ id: p.id })
              : chance(0.5)
                ? d.A.project.archiveProject({ id: p.id })
                : d.A.project.completeProject({ id: p.id, doneOn: Date.now() }),
          `archiveProject ${p.id}`,
        )
      );
    },
    deleteProject: async (d) => {
      const p = pick(projects(d).filter((x) => x.id !== 'INBOX_PROJECT'));
      if (!p || chance(0.5)) return;
      const allTaskIds = all(d)
        .filter((t) => t.projectId === p.id)
        .map((t) => t.id);
      d.dispatch(d.A.deleteProject({ projectId: p.id, noteIds: p.noteIds, allTaskIds }));
      await d.handler.whenLocalOperationsSettled();
      return `deleteProject ${p.id} with ${allTaskIds}`;
    },
    projectOrder: (d) => {
      const ids = [...d.state().projects.ids];
      ids.reverse();
      return say(d, d.A.project.updateProjectOrder({ ids }), 'projectOrder');
    },
    addTag: (d) => {
      if (tags(d).length > 8) return;
      const id = nid('g');
      return say(
        d,
        d.A.tag.addTag({
          tag: { ...d.D.tag, id, title: word(), created: Date.now(), taskIds: [] },
        }),
        `addTag ${id}`,
      );
    },
    updateTag: (d) => {
      const t = pick(tags(d));
      return (
        t &&
        say(
          d,
          d.A.tag.updateTag({ tag: { id: t.id, changes: { title: word() } } }),
          `updateTag ${t.id}`,
        )
      );
    },
    deleteTag: async (d) => {
      const t = pick(tags(d));
      if (!t || chance(0.5)) return;
      d.dispatch(
        chance(0.7)
          ? d.A.tag.deleteTag({ id: t.id })
          : d.A.tag.deleteTags({ ids: [t.id] }),
      );
      await d.handler.whenLocalOperationsSettled();
      return `deleteTag ${t.id}`;
    },
    addNote: (d) => {
      const p = pick(openProjects(d));
      const id = nid('n');
      return say(
        d,
        d.A.note.addNote({
          note: {
            id,
            projectId: chance(0.7) ? p.id : null,
            isPinnedToToday: chance(0.5),
            content: word(),
            created: Date.now(),
            modified: Date.now(),
          },
        }),
        `addNote ${id}`,
      );
    },
    updateNote: (d) => {
      const s = d.state().note;
      const x = s.entities[pick(s.ids)];
      return (
        x &&
        say(
          d,
          d.A.note.updateNote({
            note: {
              id: x.id,
              changes: pick([
                { content: word() },
                { isPinnedToToday: !x.isPinnedToToday },
                { isLock: true },
              ]),
            },
          }),
          `updateNote ${x.id}`,
        )
      );
    },
    deleteNote: (d) => {
      const s = d.state().note;
      const x = s.entities[pick(s.ids)];
      return x && chance(0.5)
        ? say(
            d,
            d.A.note.deleteNote({
              id: x.id,
              projectId: x.projectId,
              isPinnedToToday: x.isPinnedToToday,
              note: x,
            }),
            `deleteNote ${x.id}`,
          )
        : none;
    },
    moveNote: (d) => {
      const s = d.state().note;
      const x = s.entities[pick(s.ids)];
      const p = pick(openProjects(d));
      return x && x.projectId !== p.id
        ? say(
            d,
            d.A.note.moveNoteToOtherProject({ note: x, targetProjectId: p.id }),
            `moveNote ${x.id} ${p.id}`,
          )
        : none;
    },
    addSection: (d) => {
      const p = chance(0.3) ? { id: 'TODAY' } : pick(openProjects(d));
      const id = nid('x');
      return say(
        d,
        d.A.section.addSection({
          section: {
            id,
            contextId: p.id,
            contextType: p.id === 'TODAY' ? 'TAG' : 'PROJECT',
            title: word(),
            isExpanded: true,
            taskIds: [],
          },
        }),
        `addSection ${id} in ${p.id}`,
      );
    },
    toSection: (d) => {
      const s = d.state().section;
      const x = s.entities[pick(s.ids)];
      if (!x) return;
      const ids =
        x.contextId === 'TODAY'
          ? d.state().tag.entities.TODAY.taskIds
          : (d.state().projects.entities[x.contextId]?.taskIds ?? []);
      const id = pick(ids);
      if (!id) return;
      const source = s.ids
        .map((i) => s.entities[i])
        .find((y) => y.contextId === x.contextId && y.taskIds.includes(id));
      if (source && chance(0.4))
        return say(
          d,
          d.A.section.removeTaskFromSection({
            sectionId: source.id,
            taskId: id,
            workContextId: x.contextId,
            workContextType: x.contextType,
            workContextAfterTaskId: null,
          }),
          `fromSection ${id} ${source.id}`,
        );
      return say(
        d,
        d.A.section.addTaskToSection({
          sectionId: x.id,
          taskId: id,
          afterTaskId: null,
          sourceSectionId: source?.id ?? null,
        }),
        `toSection ${id} -> ${x.id}`,
      );
    },
    updateSection: (d) => {
      const s = d.state().section;
      const x = s.entities[pick(s.ids)];
      return (
        x &&
        say(
          d,
          d.A.section.updateSection({
            section: {
              id: x.id,
              changes: pick([{ title: word() }, { isExpanded: !x.isExpanded }]),
            },
          }),
          `updateSection ${x.id}`,
        )
      );
    },
    deleteSection: (d) => {
      const s = d.state().section;
      const id = pick(s.ids);
      return id && chance(0.5)
        ? say(d, d.A.section.deleteSection({ id }), `deleteSection ${id}`)
        : none;
    },
    counter: (d) => {
      const s = d.state().simpleCounter;
      const x = s.entities[pick(s.ids)];
      if (!x) return;
      const k = Math.floor(R() * 5);
      if (k === 0)
        return say(
          d,
          d.A.counter.setSimpleCounterCounterForDate({
            id: x.id,
            date: pick([d.today, day(d, -1)]),
            newVal: Math.floor(R() * 10),
          }),
          `counterFor ${x.id}`,
        );
      if (k === 1)
        return say(
          d,
          d.A.counter.setSimpleCounterCounterToday({
            id: x.id,
            newVal: Math.floor(R() * 10),
            today: d.today,
          }),
          `counterToday ${x.id}`,
        );
      if (k === 2)
        return say(
          d,
          d.A.counter.updateSimpleCounter({
            simpleCounter: { id: x.id, changes: { title: word(), isEnabled: true } },
          }),
          `updateCounter ${x.id}`,
        );
      d.dispatch(
        d.A.counter.increaseSimpleCounterCounterToday({
          id: x.id,
          increaseBy: 1,
          today: d.today,
        }),
      );
      d.dispatch(
        d.A.counter.setSimpleCounterCounterToday({
          id: x.id,
          newVal: d.state().simpleCounter.entities[x.id].countOnDay[d.today],
          today: d.today,
        }),
      );
      return `increase ${x.id}`;
    },
    metric: (d) => {
      const m = d.state().metric.entities[d.today];
      if (!m)
        return say(
          d,
          d.A.metric.addMetric({
            metric: {
              id: d.today,
              notes: null,
              remindTomorrow: false,
              impactOfWork: 2,
              focusSessions: [],
            },
          }),
          'addMetric',
        );
      return say(
        d,
        chance(0.5)
          ? d.A.metric.updateMetric({
              metric: { id: d.today, changes: { notes: word() } },
            })
          : d.A.metric.logFocusSession({ day: d.today, duration: 1500000 }),
        'metric',
      );
    },
    repeat: (d) => {
      const s = d.state().taskRepeatCfg;
      const k = R();
      if (k < 0.5) {
        const t = pick(tops(d).filter((x) => !x.repeatCfgId));
        if (!t) return;
        const id = nid('r');
        return say(
          d,
          d.A.repeat.addTaskRepeatCfgToTask({
            taskId: t.id,
            taskRepeatCfg: {
              ...d.D.repeat,
              id,
              title: t.title,
              projectId: t.projectId,
              tagIds: t.tagIds,
              startDate: d.today,
            },
          }),
          `addRepeat ${id} to ${t.id}`,
        );
      }
      const x = s.entities[pick(s.ids)];
      if (!x) return;
      if (k < 0.8)
        return say(
          d,
          d.A.repeat.updateTaskRepeatCfg({
            taskRepeatCfg: {
              id: x.id,
              changes: pick([
                { title: word() },
                { isPaused: !x.isPaused },
                { lastTaskCreationDay: d.today, lastTaskCreation: Date.now() },
              ]),
            },
          }),
          `updateRepeat ${x.id}`,
        );
      if (k < 0.9)
        return say(
          d,
          d.A.repeat.deleteTaskRepeatCfgInstance({
            repeatCfgId: x.id,
            dateStr: day(d, 2),
          }),
          `skipRepeat ${x.id}`,
        );
      return say(
        d,
        d.A.deleteTaskRepeatCfg({ taskRepeatCfgId: x.id }),
        `deleteRepeat ${x.id}`,
      );
    },
    config: (d) => {
      const s = d.state().globalConfig;
      return say(
        d,
        d.A.config.updateGlobalConfigSection({
          sectionKey: 'misc',
          sectionCfg: { isDisableAnimations: chance(0.5), startOfNextDay: 0 },
        }),
        'config',
      );
    },
    menu: (d) => {
      const tree = structuredClone(d.state().menuTree.projectTree);
      const ids = projects(d).map((p) => p.id);
      if (chance(0.4) && !tree.some((x) => x.k === 'f')) {
        const f = {
          id: nid('f'),
          k: 'f',
          name: word(),
          isExpanded: true,
          children: ids.slice(0, 2).map((id) => ({ id, k: 'p' })),
        };
        return say(
          d,
          d.A.menu.updateProjectTree({
            tree: [f, ...ids.slice(2).map((id) => ({ id, k: 'p' }))],
          }),
          'menu folder',
        );
      }
      tree.reverse();
      return say(d, d.A.menu.updateProjectTree({ tree }), 'menu order');
    },
    undoDelete: (d) => {
      const t = pick(all(d));
      if (!t) return;
      d.dispatch(d.A.deleteTask({ task: withSubs(d, t) }));
      const payload = d.lastDelete();
      if (payload) d.dispatch(d.A.restoreDeletedTask(payload));
      return `delete+undo ${t.id}`;
    },
    shortSyntax: (d) => {
      const t = pick(tops(d));
      if (!t) return;
      const p = pick(openProjects(d));
      const k = R();
      return say(
        d,
        d.A.applyShortSyntax({
          task: t,
          taskChanges: {
            title: word(),
            ...(chance(0.4) ? { timeEstimate: 900000 } : {}),
            ...(chance(0.3) && tags(d).length ? { tagIds: [pick(tags(d)).id] } : {}),
          },
          ...(chance(0.4) ? { targetProjectId: p.id } : {}),
          ...(k < 0.3
            ? { schedulingInfo: { day: day(d, 1) } }
            : k < 0.6
              ? {
                  schedulingInfo: {
                    dueWithTime: Date.now() + 3600000 * 5,
                    remindAt: null,
                    isMoveToBacklog: false,
                  },
                }
              : {}),
        }),
        `shortSyntax ${t.id}`,
      );
    },
    upsertDay: (d) => {
      const days = d.state().planner.days;
      const dd = pick(Object.keys(days).filter((x) => days[x].length > 1));
      return (
        dd &&
        say(
          d,
          d.A.planner.upsertPlannerDay({ day: dd, taskIds: [...days[dd]].reverse() }),
          `upsertDay ${dd}`,
        )
      );
    },
    attachment: (d) => {
      const t = pick(all(d));
      if (!t) return;
      const a = t.attachments ?? [];
      return say(
        d,
        d.A.updateTask({
          task: {
            id: t.id,
            changes: {
              attachments:
                a.length && chance(0.4)
                  ? a.slice(1)
                  : [
                      ...a,
                      { id: nid('a'), type: 'LINK', path: 'http://x', title: word() },
                    ],
            },
          },
        }),
        `attachment ${t.id}`,
      );
    },
  };
};
