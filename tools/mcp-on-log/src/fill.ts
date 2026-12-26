/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
import '@angular/compiler';
import { randomBytes, randomUUID } from 'node:crypto';
import {
  DEFAULT_PROJECT,
  INBOX_PROJECT,
} from '../../../src/app/features/project/project.const';
import { DEFAULT_TAG } from '../../../src/app/features/tag/tag.const';
import { DEFAULT_TASK, Task } from '../../../src/app/features/tasks/task.model';
import { AppHost } from './app-host';
import { Wire } from './wire';

/**
 * Makes a test account as an app would have left it: one full state and then ordinary changes.
 *   fill.cjs <sync url> <sync token> <password> <open tasks> <archived tasks> <changes since>
 */
const [url, syncToken, password, open, archived, since] = process.argv.slice(2);
const say = (line: string): void => void process.stdout.write(`${line}\n`);

const words =
  'call mail fix plan review invoice sync notes buy draft test release garden meeting report update clean book'.split(
    ' ',
  );
const DAY = 86_400_000;
let seed = 1;
const random = (): number => {
  seed = (seed * 48271) % 2147483647;
  return seed / 2147483647;
};
const some = (n: number): number => Math.floor(random() * n);
const text = (n: number): string =>
  Array.from({ length: n }, () => words[some(words.length)]).join(' ');
const id = (): string => randomBytes(16).toString('base64url').slice(0, 21);
const day = (ago: number): string =>
  new Date(Date.now() - DAY * ago).toISOString().slice(0, 10);

const collect = (list: { id: string }[]): unknown => ({
  ids: list.map((e) => e.id),
  entities: Object.fromEntries(list.map((e) => [e.id, e])),
});

const main = async (): Promise<void> => {
  const clientId = `B_${randomBytes(3).toString('hex')}`;
  const wire = new Wire({ url, syncToken, password, clientId, timeZone: 'UTC' }, {});
  const host = new AppHost(clientId);
  const empty = host.save().state.data as Record<string, Record<string, unknown>>;

  const projects = [
    { ...INBOX_PROJECT, taskIds: [] as string[] },
    ...Array.from({ length: 14 }, () => ({
      ...DEFAULT_PROJECT,
      id: id(),
      title: text(2),
      taskIds: [] as string[],
    })),
  ];
  const tags = Array.from({ length: 11 }, () => ({
    ...DEFAULT_TAG,
    id: id(),
    title: text(1),
    taskIds: [] as string[],
  }));
  const makeTask = (isOld: boolean): Task => {
    const project = projects[some(projects.length)];
    const timeSpentOnDay: Record<string, number> = {};
    for (let i = some(5); i > 0; i--) timeSpentOnDay[day(i)] = 600_000;
    const task: Task = {
      ...DEFAULT_TASK,
      timeSpentOnDay,
      timeSpent: Object.values(timeSpentOnDay).reduce((a, b) => a + b, 0),
      id: id(),
      title: text(3 + some(6)),
      projectId: project.id,
      created: Date.now() - DAY * some(300),
      timeEstimate: 3_600_000,
      tagIds: random() < 0.6 ? [tags[some(tags.length)].id] : [],
      ...(random() < 0.3 ? { notes: text(20 + some(60)) } : {}),
      ...(!isOld && random() < 0.3 ? { dueDay: day(-some(30)) } : {}),
      ...(isOld ? { isDone: true, doneOn: Date.now() - DAY * some(300) } : {}),
    };
    if (!isOld) {
      project.taskIds.push(task.id);
      for (const tag of tags) if (task.tagIds.includes(tag.id)) tag.taskIds.push(task.id);
    }
    return task;
  };
  const list = (n: string, isOld: boolean): Task[] =>
    Array.from({ length: +n }, () => makeTask(isOld));
  const live = list(open, false);
  const old = list(archived, true);
  const time = { project: {}, tag: {} };
  const state = {
    ...empty,
    task: { ...empty['task'], ...(collect(live) as object) },
    project: { ...empty['project'], ...(collect(projects) as object) },
    tag: {
      ids: [...(empty['tag']['ids'] as string[]), ...tags.map((t) => t.id)],
      entities: {
        ...(empty['tag']['entities'] as object),
        ...Object.fromEntries(tags.map((t) => [t.id, t])),
      },
    },
    archiveYoung: {
      task: collect(old.slice(0, old.length / 10)),
      timeTracking: time,
      lastTimeTrackingFlush: Date.now(),
    },
    archiveOld: {
      task: collect(old.slice(old.length / 10)),
      timeTracking: time,
      lastTimeTrackingFlush: Date.now(),
    },
  };
  await wire.uploadState(state, { [clientId]: 1 }, randomUUID());

  // Ordinary changes, through the app's own code, sent as they come.
  const first = await wire.download(0);
  await host.apply(first.ops);
  const n = +since;
  for (let i = 0; i < n; i++) {
    const task = live[some(live.length)];
    const what = random();
    if (what < 0.25)
      await host.ask('POST', '/tasks', { title: text(5), projectId: task.projectId });
    else if (what < 0.6) await host.ask('PATCH', `/tasks/${task.id}`, { title: text(5) });
    else if (what < 0.8)
      await host.ask('PATCH', `/tasks/${task.id}`, { isDone: random() < 0.5 });
    else
      await host.ask('POST', `/tasks/${task.id}/time`, {
        date: day(0),
        duration: 60_000,
      });
    if (host.made.length >= 90 || i === n - 1) {
      await host.settle();
      while (host.made.length) {
        const results = await wire.upload(host.made.splice(0, 100), first.seq);
        const bad = results.find((r) => !r.accepted);
        if (bad) throw new Error(`Refused: ${bad.errorCode}`);
      }
    }
  }
  const { seq } = await wire.download(0);
  say(JSON.stringify({ open: +open, archived: +archived, seq }));
  process.exit(0);
};

main().catch((e: Error) => {
  say(e.stack ?? e.message);
  process.exit(1);
});
