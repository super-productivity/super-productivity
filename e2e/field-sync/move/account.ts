import { readFileSync } from 'node:fs';
import path from 'node:path';

type Entity = Record<string, unknown> & { id: string };
export type State = Record<string, any>;

const ROOT = path.resolve(__dirname, '../../..');
const DAY = 24 * 60 * 60 * 1000;
const dayStr = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const daysAgo = (n: number, ms = Date.now()): number => {
  const days = n * DAY;
  return ms - days;
};

/**
 * An invented account with something in each of the 19 parts of the data. It starts from the
 * state that v18.15 really wrote, and adds what an account has after a year: folders,
 * sections, notes, archived tasks with subtasks, work sessions, repeating tasks.
 */
export const makeAccount = (open = 40, archived = 60): State => {
  // Or a shared one: node tools/field-sync/own-test/accounts.mjs <folder>
  const given = process.env.MOVE_ACCOUNT;
  if (given) {
    const { data } = JSON.parse(readFileSync(given, 'utf8')) as { data: State };
    // It names a server that nobody has, on purpose.
    Object.assign(data['globalConfig'].sync, { isEnabled: false, syncProvider: null });
    return data;
  }
  const file = `${ROOT}/src/app/op-log/validation/test-fixtures/frozen-state-v18.15.json`;
  const text = readFileSync(file, 'utf8').replaceAll('"INBOX"', '"INBOX_PROJECT"');
  const s = JSON.parse(text).state as State;
  const now = Date.now();
  const model = s['task'].entities['task-1'] as Entity;
  const put = (part: { ids: string[]; entities: State }, e: Entity): void => {
    if (!part.entities[e.id]) part.ids.push(e.id);
    part.entities[e.id] = e;
  };
  // The day plan and the list of pinned notes say the same as the task and the note.
  s['task'].entities['task-3'].dueDay = '2026-07-19';
  s['note'].entities['note-1'].isPinnedToToday = true;
  // Two things in the old state that no app would show: a parent with time of its own, and
  // an archived task that nobody finished.
  Object.assign(s['task'].entities['task-2'], {
    timeSpent: model['timeSpent'],
    timeSpentOnDay: model['timeSpentOnDay'],
  });
  for (const part of ['archiveYoung', 'archiveOld'])
    for (const task of Object.values(s[part].task.entities) as Entity[])
      task['doneOn'] = task['created'];
  const project = s['project'].entities['proj-1'];
  const tag = s['tag'].entities['tag-1'];
  for (let i = 2; i <= 5; i++) {
    put(s['project'], {
      ...structuredClone(project),
      id: `proj-${i}`,
      title: `Project ${i}`,
      taskIds: [],
      backlogTaskIds: [],
      noteIds: [],
      isEnableBacklog: i === 2,
      isArchived: i === 5,
    });
    put(s['tag'], {
      ...structuredClone(tag),
      id: `tag-${i}`,
      title: `Tag ${i}`,
      taskIds: [],
    });
  }
  s['menuTree'].projectTree = [
    { k: 'p', id: 'INBOX_PROJECT' },
    {
      k: 'f',
      id: 'folder-1',
      name: 'Work',
      isExpanded: true,
      children: [
        { k: 'p', id: 'proj-1' },
        { k: 'p', id: 'proj-2' },
      ],
    },
    { k: 'p', id: 'proj-3' },
    { k: 'p', id: 'proj-4' },
    { k: 'p', id: 'proj-5' },
  ];
  s['menuTree'].tagTree = [1, 2, 3, 4, 5].map((i) => ({ k: 't', id: `tag-${i}` }));

  const makeTask = (id: string, i: number, more: State = {}): Entity => {
    const day = dayStr(daysAgo(i % 300));
    const spent = (i % 4) * 600_000;
    return {
      ...structuredClone(model),
      id,
      title: `Task ${id}`,
      created: daysAgo(i + 1),
      projectId: `proj-${(i % 4) + 1}`,
      tagIds: i % 3 ? [] : [`tag-${(i % 5) + 1}`],
      subTaskIds: [],
      timeEstimate: (i % 5) * 900_000,
      timeSpent: spent,
      timeSpentOnDay: spent ? { [day]: spent } : {},
      attachments: i % 7 ? [] : model['attachments'],
      ...(i % 6 ? {} : { notes: `Notes of ${id}: äöü € 漢字` }),
      ...more,
    } as Entity;
  };
  for (let i = 1; i <= open; i++) {
    const task = makeTask(`open-${i}`, i, {
      ...(i % 8 === 1 ? { dueDay: dayStr(daysAgo(-(i % 20))) } : {}),
      ...(i % 11 === 2 ? { dueWithTime: daysAgo(-3), remindAt: daysAgo(-3) } : {}),
      ...(i % 9 === 4 ? { isDone: true, doneOn: daysAgo(1) } : {}),
    });
    put(s['task'], task);
    if (task['dueDay'] && (task['dueDay'] as string) > dayStr(now))
      (s['planner'].days[task['dueDay'] as string] ??= []).push(task.id);
    const home = s['project'].entities[task['projectId'] as string];
    (i % 10 === 5 && home.isEnableBacklog ? home.backlogTaskIds : home.taskIds).push(
      task.id,
    );
    for (const id of task['tagIds'] as string[])
      s['tag'].entities[id].taskIds.push(task.id);
    if (i % 12 === 3) {
      const subs = [1, 2, 3].map((n) =>
        makeTask(`open-${i}-sub-${n}`, i + n, {
          projectId: task['projectId'],
          parentId: task.id,
          tagIds: [],
        }),
      );
      subs.forEach((sub) => put(s['task'], sub));
      const sum = (key: string): number =>
        subs.reduce((n, sub) => n + (sub[key] as number), 0);
      Object.assign(task, {
        subTaskIds: subs.map(({ id }) => id),
        // As the app works it out: what is left of the open ones.
        timeEstimate: subs.reduce(
          (n, sub) =>
            n +
            Math.max(0, (sub['timeEstimate'] as number) - (sub['timeSpent'] as number)),
          0,
        ),
        timeSpent: sum('timeSpent'),
        timeSpentOnDay: subs.reduce<Record<string, number>>((all, sub) => {
          for (const [day, n] of Object.entries(sub['timeSpentOnDay'] as object))
            all[day] = (all[day] ?? 0) + n;
          return all;
        }, {}),
      });
    }
  }
  for (let i = 1; i <= archived; i++) {
    const part = s[i % 3 ? 'archiveYoung' : 'archiveOld'];
    const id = `done-${i}`;
    const task = makeTask(id, i, { isDone: true, doneOn: daysAgo(i % 300) });
    put(part.task, task);
    if (i % 10 === 0) {
      const sub = makeTask(`${id}-sub`, i, {
        isDone: true,
        doneOn: task['doneOn'],
        projectId: task['projectId'],
        parentId: id,
        tagIds: [],
      });
      put(part.task, sub);
      Object.assign(task, {
        subTaskIds: [sub.id],
        timeEstimate: sub['timeEstimate'],
        timeSpent: sub['timeSpent'],
        timeSpentOnDay: sub['timeSpentOnDay'],
      });
    }
    const day = dayStr(daysAgo(i + 2, now));
    for (const [kind, ctx] of [
      ['project', `proj-${(i % 4) + 1}`],
      ['tag', 'TODAY'],
    ])
      (part.timeTracking[kind][ctx] ??= {})[day] = {
        s: daysAgo(i + 2, now),
        e: daysAgo(i + 2, now + 7_200_000),
        b: i % 3,
        bt: (i % 3) * 300_000,
      };
  }
  const note = s['note'].entities['note-1'] as Entity;
  for (let i = 2; i <= 6; i++) {
    put(s['note'], {
      ...structuredClone(note),
      id: `note-${i}`,
      content: `# Note ${i}\n- one\n- two`,
      projectId: 'proj-2',
      isPinnedToToday: i === 3,
    });
    s['project'].entities['proj-2'].noteIds.push(`note-${i}`);
    if (i === 3) s['note'].todayOrder.push(`note-${i}`);
  }
  for (let i = 1; i <= 20; i++) {
    const day = dayStr(daysAgo(i));
    s['simpleCounter'].entities['COFFEE_COUNTER'].countOnDay[day] = i % 5;
  }
  const inProject = s['project'].entities['proj-3'].taskIds as string[];
  const section = s['section'].entities['section-1'] as Entity;
  put(s['section'], {
    ...structuredClone(section),
    id: 'section-2',
    title: 'Next',
    contextId: 'proj-3',
    contextType: 'PROJECT',
    taskIds: inProject.slice(0, 3),
  });
  return s;
};

export const asBackup = (data: State): string =>
  JSON.stringify({
    timestamp: Date.now(),
    lastUpdate: Date.now(),
    crossModelVersion: 4.5,
    data,
  });
