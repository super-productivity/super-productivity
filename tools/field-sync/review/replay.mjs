import { close, newDisk, Server, providerOf, out } from './lib.mjs';
import { view, diff } from './fuzz-lib.mjs';
const modules = {};
let file = './device.mjs';
export const useModule = (f) => void (file = f);
export const bootAs = async (name, disk, opts = {}) => {
  globalThis.indexedDB = disk.idb;
  const m = (modules[name] ??= await import(`${file}?${name}`));
  const d = await m.createDevice({ disk: disk.archive, name, ...opts });
  await d.engine.start();
  return Object.assign(d, { A: m.A, D: m.D, name, rows: d.engine._rows });
};
/** Runs lines like "A archive t1,t2", "  B syncs", "A killed and started". Returns what differs. */
export const replay = async (lines, { verbose = false, isFinal = true } = {}) => {
  const s = new Server();
  const names = ['A', 'B', 'C'];
  const disks = {};
  const dev = {};
  const svc = {};
  const prov = {};
  const start = async (n, opts) => {
    disks[n] ??= newDisk();
    dev[n] = await bootAs(n, disks[n], opts);
    svc[n] = dev[n].syncService();
    prov[n] ??= providerOf(s, 1);
  };
  for (const n of names) await start(n, { hasMeaningful: () => false });
  const sync = async (n) => {
    globalThis.indexedDB = disks[n].idb;
    await svc[n]._exchange(prov[n]);
  };
  for (const n of [...names, 'A', 'B']) await sync(n);
  const T = (d) => d.state().tasks.entities;
  const sub = (d, id) => d.withSubTasks([id])[0];
  const act = async (n, text) => {
    const d = dev[n];
    if (/^(archiveAll|deleteAll)/.test(text))
      for (const x of ['A', 'B', 'A', 'B']) await sync(x);
    globalThis.indexedDB = disks[n].idb;
    const [what, id, , target] = text.split(' ');
    const day = d.today;
    const tasks = T(d);
    const { A } = d;
    if (what === 'addTask') {
      const isToday = /today=true/.test(text);
      const p = text.match(/ in (\S+)/)[1];
      d.dispatch(
        A.addTask({
          task: {
            ...d.D.task,
            id,
            title: id.replace(/_.*/, ''),
            projectId: d.state().projects.entities[p] ? p : 'INBOX_PROJECT',
            created: 1700000000000,
            ...(isToday ? { dueDay: day } : {}),
          },
          workContextId: 'INBOX_PROJECT',
          workContextType: 'PROJECT',
          isAddToBacklog: false,
          isAddToBottom: false,
        }),
      );
    } else if (what === 'addSub') {
      if (!tasks[target] || tasks[target].parentId) return;
      d.dispatch(
        A.task.addSubTask({
          task: {
            ...d.D.task,
            id,
            title: id.replace(/_.*/, ''),
            projectId: tasks[target].projectId,
            created: 1700000000000,
          },
          parentId: target,
        }),
      );
    } else if (what === 'title')
      tasks[id] &&
        d.dispatch(
          A.updateTask({
            task: { id, changes: { title: id.replace(/_.*/, '') + ' renamed ' + n } },
          }),
        );
    else if (what === 'spent')
      tasks[id] &&
        !tasks[id].subTaskIds.length &&
        d.dispatch(
          A.updateTask({ task: { id, changes: { timeSpentOnDay: { [day]: 60000 } } } }),
        );
    else if (what === 'done')
      tasks[id] &&
        d.dispatch(
          A.updateTask({
            task: {
              id,
              changes: / true/.test(text)
                ? { isDone: true, doneOn: Date.now() }
                : { isDone: false, doneOn: undefined },
            },
          }),
        );
    else if (what === 'archive') {
      const ids = id.split(',').filter((x) => tasks[x] && !tasks[x].parentId);
      if (ids.length) await d.moveToArchive(ids);
    } else if (what === 'restore') {
      const arch = await d.taskArchive.load();
      const t = arch.entities[id];
      if (!t || tasks[id] || t.parentId) return;
      d.dispatch(
        A.restoreTask({
          task: t,
          subTasks: t.subTaskIds.map((x) => arch.entities[x]).filter(Boolean),
          restoreToToday: { today: day, startOfNextDayDiffMs: 0 },
        }),
      );
    } else if (what === 'editArchived') {
      const arch = await d.taskArchive.load();
      if (arch.entities[id])
        await d.taskArchive.updateTask(
          id,
          /title/.test(text)
            ? { title: id.replace(/_.*/, '') + ' renamed in archive ' + n }
            : { timeSpentOnDay: { [day]: 120000 } },
        );
    } else if (what === 'delete')
      tasks[id] && d.dispatch(A.deleteTask({ task: sub(d, id) }));
    else if (what === 'delete+undo') {
      if (!tasks[id]) return;
      d.dispatch(A.deleteTask({ task: sub(d, id) }));
      const p = d.lastDelete();
      if (p) d.dispatch(A.restoreDeletedTask(p));
    } else if (what === 'deleteTasks') {
      const ts = id
        .split(',')
        .map((x) => tasks[x])
        .filter(Boolean);
      if (ts.length)
        d.dispatch(
          A.deleteTasks({
            taskIds: ts.flatMap((t) => [t.id, ...t.subTaskIds]),
            tasks: ts,
          }),
        );
    } else if (what === 'toMain')
      tasks[id]?.parentId &&
        d.dispatch(
          A.convertToMainTask({
            task: tasks[id],
            parentTagIds: [],
            isPlanForToday: false,
            today: day,
          }),
        );
    else if (what === 'toSub')
      tasks[id] &&
        !tasks[id].parentId &&
        !tasks[id].subTaskIds.length &&
        tasks[target] &&
        !tasks[target].parentId &&
        d.dispatch(
          A.convertToSubTask({ taskId: id, targetParentId: target, afterTaskId: null }),
        );
    else if (what === 'moveSub') {
      const to = text.split(' -> ')[1];
      if (tasks[id]?.parentId && tasks[to] && !tasks[to].parentId)
        d.dispatch(
          A.task.moveSubTask({
            taskId: id,
            srcTaskId: tasks[id].parentId,
            targetTaskId: to,
            afterTaskId: null,
          }),
        );
    } else if (what === 'archiveAll') {
      const ids = Object.values(tasks)
        .filter((t) => t && !t.parentId)
        .map((t) => t.id);
      if (ids.length) await d.moveToArchive(ids);
    } else if (what === 'deleteAll') {
      for (const t of Object.values(tasks))
        if (t && T(d)[t.id] && !T(d)[t.id].parentId)
          d.dispatch(A.deleteTask({ task: sub(d, t.id) }));
    } else if (what === 'addProject')
      d.dispatch(
        A.project.addProject({
          project: {
            ...d.D.project,
            id,
            title: id,
            isEnableBacklog: true,
            taskIds: [],
            backlogTaskIds: [],
            noteIds: [],
          },
        }),
      );
    else if (what === 'deleteProject') {
      const p = d.state().projects.entities[id];
      if (p)
        d.dispatch(
          A.deleteProject({
            projectId: id,
            noteIds: p.noteIds,
            allTaskIds: Object.values(tasks)
              .filter((t) => t?.projectId === id)
              .map((t) => t.id),
          }),
        );
    } else if (what === 'moveProject') {
      const to = text.split(' -> ')[1];
      if (
        tasks[id] &&
        !tasks[id].parentId &&
        d.state().projects.entities[to] &&
        tasks[id].projectId !== to
      )
        d.dispatch(A.moveToOtherProject({ task: sub(d, id), targetProjectId: to }));
    } else if (what === 'addTag')
      d.dispatch(
        A.tag.addTag({
          tag: { ...d.D.tag, id, title: id, created: 1700000000000, taskIds: [] },
        }),
      );
    else if (what === 'deleteTag')
      d.state().tag.entities[id] && d.dispatch(A.tag.deleteTag({ id }));
    else if (what === 'tag')
      tasks[id] &&
        d.state().tag.entities[target] &&
        !tasks[id].tagIds.includes(target) &&
        d.dispatch(
          A.updateTask({
            task: { id, changes: { tagIds: [...tasks[id].tagIds, target] } },
          }),
        );
    else if (what === 'untag')
      tasks[id]?.tagIds.includes(target) &&
        d.dispatch(
          A.updateTask({
            task: {
              id,
              changes: { tagIds: tasks[id].tagIds.filter((x) => x !== target) },
            },
          }),
        );
    else if (what === 'plan')
      tasks[id] &&
        d.dispatch(
          A.planner.planTaskForDay({
            task: tasks[id],
            day: d.D.day(new Date(Date.now() + Number(target) * 86400000)),
            isAddToTop: false,
          }),
        );
    else if (what === 'schedule') {
      if (!tasks[id]) return;
      const dueWithTime =
        Math.floor(Date.now() / 3600000) * 3600000 + Number(target) * 3600000;
      d.dispatch(
        (tasks[id].dueWithTime ? A.reScheduleTaskWithTime : A.scheduleTaskWithTime)({
          task: tasks[id],
          dueWithTime,
          remindAt: dueWithTime,
          isMoveToBacklog: false,
        }),
      );
    } else if (what === 'unschedule')
      tasks[id] &&
        (tasks[id].dueWithTime || tasks[id].dueDay) &&
        d.dispatch(A.unscheduleTask({ id }));
    await d.handler.whenLocalOperationsSettled();
  };
  let pings = 0;
  const ping = async () => {
    const d = dev.C;
    globalThis.indexedDB = disks.C.idb;
    const has = d.state().note.entities.ping;
    d.dispatch(
      has
        ? d.A.note.updateNote({
            note: { id: 'ping', changes: { content: `ping ${++pings}` } },
          })
        : d.A.note.addNote({
            note: {
              id: 'ping',
              projectId: 'INBOX_PROJECT',
              isPinnedToToday: false,
              content: 'ping',
              created: 1,
              modified: 1,
            },
          }),
    );
    for (const n of ['C', 'A', 'B', 'C', 'A', 'B']) await sync(n);
  };
  for (const line of lines) {
    const l = line.trim();
    if (!l || l.startsWith('--') || l.startsWith('#')) continue;
    const n = l[0];
    const rest = l.slice(2);
    if (rest === 'syncs') await sync(n);
    else if (rest === 'news') await ping();
    else if (rest.endsWith('and started')) {
      await dev[n].engine.flush();
      await close(dev[n], rest.startsWith('killed'));
      await start(n);
      await dev[n].engine.flush();
    } else if (rest.startsWith('show')) {
      out(`${n} shows`, tree(dev[n]));
    } else await act(n, rest);
    if (verbose) out(line);
  }
  const found = [];
  if (isFinal) {
    for (const n of ['A', 'B', 'A', 'B']) await sync(n);
    await ping();
    for (const d of diff(view(dev.A), view(dev.B))) found.push(`A|B ${d}`);
    for (const d of diff(view(dev.A), view(dev.C))) found.push(`A|C ${d}`);
  }
  return { found, dev, disks, server: s, sync, ping };
};
export const tree = (d) => {
  const e = d.state().tasks.entities;
  const live = Object.values(e)
    .filter((t) => t && !t.parentId)
    .map(
      (t) =>
        t.title +
        (t.subTaskIds.length
          ? `(${t.subTaskIds.map((x) => e[x]?.title ?? '?' + x)})`
          : ''),
    );
  const a = {};
  for (const part of [d.disk.young, d.disk.old])
    Object.assign(a, part?.task.entities ?? {});
  const arch = Object.values(a)
    .filter((t) => t && !t.parentId)
    .map(
      (t) =>
        t.title +
        (t.subTaskIds?.length
          ? `(${t.subTaskIds.map((x) => a[x]?.title ?? '?' + x)})`
          : ''),
    );
  return `list: ${live.sort().join(', ') || '-'} | archive: ${arch.sort().join(', ') || '-'}`;
};
