import { pack, unpack } from './pack';
import { capture } from './capture';
import { Flat, flatten } from './flatten';
import { project } from './project';
import { Action } from '@ngrx/store';
import { Task } from '../../features/tasks/task.model';
import { setSimpleCounterCounterForDate } from '../../features/simple-counter/store/simple-counter.actions';
import { roundTimeSpentForDay } from '../../features/tasks/store/task.actions';
import type { AppStateSnapshot } from '../../op-log/core/types/backup.types';
import type { AppDataComplete } from '../../op-log/model/model-config';
import { meaningOf } from '../meaning-of-actions';
import {
  Answer,
  Clock,
  isDeleted,
  LocalStore,
  mergeRow,
  posBetween,
  comparePos,
  Question,
  readCounter,
  Row,
  syncSteps,
} from './kernel';

/** The smallest server: one version per row, as in `field-sync.store.ts`. */
class Server {
  head = 0;
  life = 'a';
  isRestored = false;
  rows = new Map<string, { version: number; row: Row }>();
  ask({ life, cursor, rows }: Question): Answer {
    const isKnown = life === this.life && !this.isRestored;
    const since = isKnown ? ((cursor as number) ?? 0) : 0;
    const before = this.head;
    const page = [...this.rows]
      .filter(([, r]) => r.version > since)
      .map(([id, r]) => ({ id, ...r }));
    let versions: number[] | null = null;
    if (
      rows.length &&
      isKnown &&
      rows.every((r) => (this.rows.get(r.id)?.version ?? 0) === r.version)
    )
      versions = rows.map(({ id, row }) => {
        this.rows.set(id, { version: ++this.head, row });
        return this.head;
      });
    this.isRestored = false;
    return {
      life: this.life,
      isFromStart: !isKnown,
      versions,
      page,
      cursor: versions ? this.head : before,
      more: false,
    };
  }
}

const syncAll = (store: LocalStore, server: Server, maxRows?: number): number => {
  const steps = syncSteps(store, { maxRows });
  let questions = 0;
  for (let step = steps.next(); !step.done; step = steps.next(server.ask(step.value)))
    if (++questions > 50) throw new Error('It never ends');
  return questions;
};

describe('field sync kernel', () => {
  let time = 1000;
  const device = (name: string): LocalStore =>
    new LocalStore(new Clock(name, () => ++time));

  it('sends no more at once than fits, but a long row alone', () => {
    const a = device('A');
    for (const [id, length] of [
      ['a', 40],
      ['b', 40],
      ['c', 500],
      ['d', 1],
    ] as const)
      a.write(id, { notes: 'x'.repeat(length) });
    const sizes = (isReplacing: boolean): number[] => {
      const server = new Server();
      const steps = syncSteps(a, { maxSize: 300, isReplacing });
      const all: number[] = [];
      for (let step = steps.next(); !step.done; ) {
        const { rows, replaces } = step.value;
        if (rows.length) all.push(rows.length);
        const isPart = replaces && !replaces.isLast;
        step = steps.next(
          isPart
            ? { ...server.ask({ cursor: 0, rows: [] }), versions: [] }
            : {
                ...server.ask(step.value),
                ...(replaces ? { versions: [1, 2, 3, 4] } : {}),
              },
        );
      }
      return all;
    };
    expect(sizes(true)).toEqual([2, 1, 1]);
    for (const id of ['a', 'b', 'c', 'd']) a.write(id, { title: 'again' });
    a.life = undefined;
    expect(sizes(false)).toEqual([2, 1, 1]);
  });

  it('merges field by field, in any order', () => {
    const a: Row = { title: ['1', 'old'], notes: ['3', 'a'] };
    const b: Row = { title: ['2', 'new'], notes: ['1', 'b'] };
    expect(mergeRow(a, b)).toEqual({ title: ['2', 'new'], notes: ['3', 'a'] });
    expect(mergeRow(b, a)).toEqual(mergeRow(a, b));
    expect(mergeRow(a, a)).toBe(a);
  });

  it('never lets what the app wrote by itself beat a person', () => {
    const [mine, theirs] = [new Clock('M', () => 5000), new Clock('T', () => 1000)];
    const planned = theirs.next();
    const person = theirs.next();
    // Written by the app much later, but it had only seen the first plan.
    const automatic = mine.after(planned);
    expect(automatic > planned).toBe(true);
    expect(person > automatic).toBe(true);
    expect(mine.after(automatic) > automatic).toBe(true);
    expect(planned > mine.after(undefined)).toBe(true);
  });

  it("counts what changed without a command as a person's, but nothing else", () => {
    const store = device('A');
    const other = device('B');
    const habit = (title: string, count: number): Flat => {
      const cells = new Map([['habit:h', { title }]]);
      return {
        has: (id) => cells.has(id),
        cells,
        counters: new Map([['habit:h', { ['count/2026-01-02']: count }]]),
        lists: new Map(),
        sessions: new Map(),
        silent: new Map(),
      };
    };
    store.write('habit:h', { title: 'Tea' });
    other.merge([{ id: 'habit:h', version: 1, row: store.rows.get('habit:h')! }], 1);
    other.write('habit:h', { deleted: true });
    const { deleted } = other.rows.get('habit:h')!;
    time += 90_000;
    // The title changes on its own: nobody chose it. The count is one more cup of tea.
    capture(store, habit('Tea', 0), habit('TEA', 0), { isSilent: true });
    expect(isDeleted({ ...store.rows.get('habit:h')!, deleted })).toBe(true);
    capture(store, habit('TEA', 0), habit('TEA', 1), { isSilent: true });
    expect(isDeleted({ ...store.rows.get('habit:h')!, deleted })).toBe(false);
  });

  it('brings two devices together that changed the same row unseen', () => {
    const server = new Server();
    const [a, b] = [device('A'), device('B')];
    a.write('task:1', { title: 'x', notes: 'x' });
    syncAll(a, server);
    syncAll(b, server);
    a.write('task:1', { title: 'from A' });
    b.write('task:1', { notes: 'from B' });
    syncAll(a, server);
    syncAll(b, server);
    syncAll(a, server);
    expect(a.rows.get('task:1')).toEqual(b.rows.get('task:1'));
    expect(a.rows.get('task:1')!['title'][1]).toBe('from A');
    expect(a.rows.get('task:1')!['notes'][1]).toBe('from B');
    expect(a.dirty.size + b.dirty.size).toBe(0);
  });

  it('sends many rows in several questions', () => {
    const server = new Server();
    const a = device('A');
    for (let i = 0; i < 25; i++) a.write(`task:${i}`, { title: i });
    syncAll(a, server, 10);
    expect(server.rows.size).toBe(25);
  });

  describe('a replacement in several questions', () => {
    const begin = (n: number): { a: LocalStore; server: Server } => {
      const server = new Server();
      const a = device('A');
      for (let i = 0; i < n; i++) a.write(`task:${i}`, { title: i });
      syncAll(a, server);
      return { a, server };
    };

    it('changes nothing here before the last answer', () => {
      const { a } = begin(25);
      const { life, cursor } = a;
      const steps = syncSteps(a, { maxRows: 10, isReplacing: true });
      const ask = (): Question => steps.next().value as Question;
      expect(ask().replaces).toEqual({ from: 0, isLast: false });
      const waiting: Answer = {
        life: life!,
        isFromStart: false,
        versions: [],
        page: [],
        cursor,
        more: false,
      };
      const second = steps.next(waiting).value as Question;
      expect(second.replaces).toEqual({ from: 10, isLast: false });
      // The connection breaks here.
      expect([a.life, a.cursor, a.dirty.size]).toEqual([life, cursor, 0]);
    });

    it('sends what was changed meanwhile, and nothing twice', () => {
      const { a } = begin(15);
      const steps = syncSteps(a, { maxRows: 10, isReplacing: true });
      steps.next();
      a.write('task:1', { title: 'meanwhile' });
      const answer = { isFromStart: false, page: [], more: false };
      steps.next({ ...answer, life: 'a', versions: [], cursor: 15 });
      const versions = Array.from({ length: 15 }, (_, i) => 16 + i);
      const next = steps.next({ ...answer, life: 'b', versions, cursor: 30 });
      const { rows, life, replaces } = next.value as Question;
      expect(replaces).toBeUndefined();
      expect(life).toBe('b');
      expect(rows.map(({ id, version }) => [id, version])).toEqual([['task:1', 17]]);
    });
  });

  it('gives back to a restored server what it lost', () => {
    const server = new Server();
    const a = device('A');
    a.write('task:1', { title: 'old' });
    syncAll(a, server);
    const backup = new Map(server.rows);
    a.write('task:2', { title: 'after the backup' });
    syncAll(a, server);
    server.rows = backup;
    server.head = 1;
    server.isRestored = true;
    syncAll(a, server);
    expect([...server.rows.keys()]).toEqual(['task:1', 'task:2']);
  });

  it('asks once when there is nothing new', () => {
    const server = new Server();
    const a = device('A');
    a.write('task:1', { title: 'x' });
    syncAll(a, server);
    expect(syncAll(a, server)).toBe(1);
    a.write('task:1', { title: 'y' });
    expect(syncAll(a, server)).toBe(1);
  });

  it('adds up what devices counted, on top of what somebody typed in', () => {
    const row: Row = {
      ['time/d/A']: ['1', 10],
      ['time/d/B']: ['2', 5],
      ['time/d']: ['3', { total: 100, seen: { A: 4 } }],
    };
    expect(readCounter(row, 'time/d')).toBe(100 + 6 + 5);
  });

  it('keeps an entry that was changed after it was deleted, but not one that was moved', () => {
    const deleted: Row = { title: ['1', 'x'], deleted: ['2', true] };
    expect(isDeleted(deleted)).toBe(true);
    expect(isDeleted({ ...deleted, ['pos/list']: ['3', [1, '']] })).toBe(true);
    expect(isDeleted({ ...deleted, title: ['3', 'y'] })).toBe(false);
    // Archived on a device that did not know: that is no reason to bring it back either.
    expect(isDeleted({ deleted: ['5', true], archived: ['6', true] })).toBe(true);
  });

  it('reads back from its short form what was written', () => {
    const row: Row = { title: ['2', 'a'], at: ['2'], notes: ['1', null], tag: ['1', 0] };
    expect(unpack(JSON.parse(JSON.stringify(pack(row))))).toEqual(row);
  });

  it('always finds a place between two others', () => {
    let [low, high] = [posBetween(undefined, undefined), posBetween([0, ''], undefined)];
    for (let i = 0; i < 200; i++) {
      const mid = posBetween(low, high);
      expect(comparePos(low, mid)).toBeLessThan(0);
      expect(comparePos(mid, high)).toBeLessThan(0);
      if (i % 3) low = mid;
      else high = mid;
    }
  });
});

describe('field sync in the app state', () => {
  const day = '2026-01-05';
  const empty = {
    ids: [],
    entities: {},
  };
  const slices = [
    'task',
    'tag',
    'note',
    'simpleCounter',
    'taskRepeatCfg',
    'section',
    'issueProvider',
    'metric',
  ];
  const TT = { project: {}, tag: {} };
  const none = {
    ...Object.fromEntries(slices.map((s) => [s, empty])),
    note: { ...empty, todayOrder: [] },
    project: {
      ids: ['INBOX_PROJECT'],
      entities: { INBOX_PROJECT: { id: 'INBOX_PROJECT', title: 'Inbox', taskIds: [] } },
    },
    timeTracking: TT,
    archiveYoung: { task: empty, timeTracking: TT },
    archiveOld: { task: empty, timeTracking: TT },
    planner: { days: {} },
    boards: { boardCfgs: [] },
    menuTree: { projectTree: [], tagTree: [] },
    globalConfig: {},
    pluginUserData: [],
    pluginMetadata: [],
    reminders: [],
  } as unknown as AppStateSnapshot;
  const shown = (rows: ReadonlyMap<string, Row>): AppDataComplete =>
    project(
      new Map([['project:INBOX_PROJECT', PROJECT], ...rows]),
      none,
      day,
    ) as AppDataComplete;
  type Tasks = Record<string, { parentId?: string; subTaskIds: string[] }>;
  const read = (rows: Record<string, Row>): Record<'list' | 'archive', Tasks> => {
    const state = shown(new Map(Object.entries(rows)));
    return {
      list: state.task.entities as unknown as Tasks,
      archive: state.archiveYoung.task.entities as unknown as Tasks,
    };
  };
  const PROJECT: Row = { title: ['1', 'Inbox'] };
  const task = (title: string, cells: Row = {}): Row => ({
    title: ['1', title],
    created: ['1', 1],
    projectId: ['1', 'INBOX_PROJECT'],
    ...cells,
  });

  it('shows two tasks that were put into each other as two tasks', () => {
    const { list } = read({
      ['task:a']: task('A', { parentId: ['2', 'b'] }),
      ['task:b']: task('B', { parentId: ['2', 'a'] }),
    });
    expect(Object.values(list).map((t) => t.parentId)).toEqual([undefined, undefined]);
  });

  it('archives a subtask by itself if its task is not beside it', () => {
    const late = { parentId: ['2', 'trip'] } as Row;
    const trip = task('Trip', { archived: ['3', true] });
    const open = read({ ['task:trip']: trip, ['task:late']: task('Tickets', late) });
    expect(Object.keys(open.list)).toEqual(['late']);
    const done = task('Tickets', { ...late, archived: ['4', true] });
    const both = read({ ['task:trip']: trip, ['task:late']: done });
    expect(Object.keys(both.list)).toEqual([]);
    expect(both.archive['trip'].subTaskIds).toEqual([]);
    expect(both.archive['late'].parentId).toBeUndefined();
  });

  it('leaves in the list what was moved out while its task was archived', () => {
    const { list, archive } = read({
      ['task:trip']: task('Trip', { archived: ['3', true] }),
      ['task:pack']: task('Pack', { parentId: ['1', 'trip'], archived: ['3', 'trip'] }),
      ['task:moved']: task('Moved', { parentId: ['2'], archived: ['3', 'trip'] }),
    });
    expect(Object.keys(list)).toEqual(['moved']);
    expect(archive['trip'].subTaskIds).toEqual(['pack']);
  });

  it('leaves an archived task its links to what this account never knew', () => {
    const links: Row = {
      projectId: ['1', 'p'],
      ['tag/t']: ['1', true],
      repeatCfgId: ['1', 'r'],
      issue: ['1', { issueId: '7', issueType: 'GITHUB', issueProviderId: 'g' }],
    };
    const old = task('Old', { ...links, archived: ['3', true] });
    const show = (more: Record<string, Row>): object => {
      const { projectId, tagIds, repeatCfgId, issueId } = (
        read({ ['task:old']: old, ...more }).archive as unknown as Record<string, Task>
      )['old'];
      return { projectId, tagIds, repeatCfgId, issueId };
    };
    expect(show({})).toEqual({
      projectId: 'p',
      tagIds: ['t'],
      repeatCfgId: 'r',
      issueId: '7',
    });
    // Deleted here, so nobody shows it any more.
    const deleted: Row = { deleted: ['1', true] };
    const names = ['tag:t', 'repeat:r', 'provider:g'];
    expect(show(Object.fromEntries(names.map((id) => [id, deleted])))).toEqual({
      projectId: 'p',
      tagIds: [],
      repeatCfgId: undefined,
      issueId: undefined,
    });
    // A task in the list needs what it points to.
    const open = task('Open', links);
    const { list } = read({ ['task:open']: open });
    expect((list['open'] as unknown as Task).projectId).toBe('INBOX_PROJECT');
  });

  it('gives a date only to what it ticks itself', () => {
    const { archive } = read({
      ['task:old']: task('Old', { done: ['1', { isDone: true }], archived: ['3', true] }),
      ['task:open']: task('Open', { archived: ['00000000z0000A', true] }),
    }) as unknown as { archive: Record<string, { isDone: boolean; doneOn?: number }> };
    expect(archive['old'].isDone).toBe(true);
    expect(archive['old'].doneOn).toBeUndefined();
    expect(archive['open'].isDone).toBe(true);
    expect(archive['open'].doneOn).toBe(35);
  });

  const write = (store: LocalStore, was: object, now: object): void => {
    const [a, b] = [was, now].map((x) => ({ ...none, ...x }) as AppStateSnapshot);
    capture(store, flatten(a, b), flatten(b, a));
  };

  it('keeps the day a habit to avoid starts on, which has a 0', () => {
    const store = new LocalStore(new Clock('A', () => 1000));
    const habit = { id: 'h', title: 'No smoking', countOnDay: { [day]: 0 } };
    write(store, {}, { simpleCounter: { ids: ['h'], entities: { h: habit } } });
    const { simpleCounter } = shown(store.rows);
    expect(simpleCounter.entities['h']!.countOnDay).toEqual({ [day]: 0 });
  });

  it('takes nothing out of a work session that is in the archive here', () => {
    const store = new LocalStore(new Clock('A', () => 1000));
    const id = `tt:project:INBOX_PROJECT:${day}`;
    const session = (data: object): object => ({
      timeTracking: { project: { INBOX_PROJECT: { [day]: data } }, tag: {} },
    });
    write(store, {}, session({ b: 1, bt: 600_000 }));
    // Only the start is typed in: the store does not have the rest.
    write(store, {}, session({ s: 5 }));
    const { timeTracking } = shown(store.rows);
    expect(store.rows.has(id)).toBe(true);
    expect(timeTracking.project['INBOX_PROJECT'][day]).toEqual({
      b: 1,
      bt: 600_000,
      s: 5,
    });
  });

  it('keeps a task deleted whose timer still ran when that arrived', () => {
    let time = 1_000_000;
    const store = new LocalStore(new Clock('A', () => ++time));
    const tracked = (ms: number): object => ({
      task: {
        ids: ['t'],
        entities: { t: { id: 't', title: 'x', timeSpentOnDay: ms ? { [day]: ms } : {} } },
      },
    });
    const silently = (from: number, to: number): void => {
      const [a, b] = [from, to].map(
        (ms) => ({ ...none, ...tracked(ms) }) as AppStateSnapshot,
      );
      capture(store, flatten(a, b), flatten(b, a), { isSilent: true });
    };
    write(store, {}, tracked(0));
    silently(0, 1000);
    store.write('task:t', { deleted: true });
    silently(1000, 3000);
    expect(shown(store.rows).task.entities['t']).toBeUndefined();
    // Without the mark, the time is all there.
    store.write('task:t', { deleted: undefined });
    expect(shown(store.rows).task.entities['t']!.timeSpentOnDay).toEqual({ [day]: 3000 });
    // Tracked for a while before the deletion was known here: that is work.
    const deleted = store.clock.next();
    time += 90_000;
    silently(3000, 9000);
    store.add('task:t', { deleted: [deleted, true] });
    expect(shown(store.rows).task.entities['t']).toBeDefined();
  });

  it('dates what was tracked by when that was, not by when it is noted', () => {
    const minute = 60_000;
    let time = 1e13;
    const store = new LocalStore(new Clock('A', () => time));
    const tracked = (ms: number): AppStateSnapshot =>
      ({
        ...none,
        task: {
          ids: ['t'],
          entities: { t: { id: 't', title: 'x', timeSpentOnDay: { [day]: ms } } },
        },
      }) as AppStateSnapshot;
    const [a, b, c] = [1000, 2000, 3000].map(tracked);
    write(store, {}, a);
    const after = (ms: number): Row => ({
      deleted: [new Clock('B', () => time + ms).next(), true],
    });
    const deletion = after(5 * minute);
    time += 30 * minute;
    const silentFor = 30 * minute;
    capture(store, flatten(a, b), flatten(b, a), { isSilent: true, silentFor });
    store.add('task:t', deletion);
    expect(isDeleted(store.rows.get('task:t')!)).toBe(true);
    // Tracked just now, long after the deletion: that is work.
    capture(store, flatten(b, c), flatten(c, b), { isSilent: true });
    expect(isDeleted(store.rows.get('task:t')!)).toBe(false);
  });

  it('forgets that a task was archived with the one it is put under again', () => {
    const store = new LocalStore(new Clock('A', () => 1000));
    const trip = task('Trip');
    store.rows.set('project:INBOX_PROJECT', PROJECT);
    store.rows.set('task:trip', trip);
    store.rows.set('task:pack', task('Pack', { archived: ['3', 'trip'] }));
    const was = shown(store.rows);
    const again = { ...was.task.entities['pack']!, parentId: 'trip' };
    const now = {
      ...was,
      task: { ...was.task, entities: { ...was.task.entities, pack: again } },
    } as unknown as AppStateSnapshot;
    capture(
      store,
      flatten(was as unknown as AppStateSnapshot, now),
      flatten(now, was as unknown as AppStateSnapshot),
    );
    expect(shown(store.rows).task.entities['pack']!.parentId).toBe('trip');
  });

  it('keeps a task deleted whose last subtask is deleted elsewhere', () => {
    const store = new LocalStore(new Clock('B', () => 1e13));
    store.rows.set('project:INBOX_PROJECT', PROJECT);
    store.rows.set('task:trip', task('Trip'));
    store.rows.set('task:pack', task('Pack', { parentId: ['1', 'trip'] }));
    const was = shown(store.rows) as unknown as AppStateSnapshot;
    const { trip } = (was.task as unknown as { entities: Record<string, object> })
      .entities;
    const alone = { ids: ['trip'], entities: { trip: { ...trip, subTaskIds: [] } } };
    const now = {
      ...was,
      task: { ...(was.task as object), ...alone },
    } as AppStateSnapshot;
    capture(store, flatten(was, now), flatten(now, was));
    expect(shown(store.rows).task.entities['trip']).toBeDefined();
    store.add('task:trip', { deleted: ['2', true], ['gone/task:pack']: ['2', true] });
    expect(isDeleted(store.rows.get('task:trip')!)).toBe(true);
  });

  it('leaves alone what a newer app has written', () => {
    const store = new LocalStore(new Clock('O', () => 1000));
    const newer: Row = {
      energy: ['1', 'high'],
      done: ['1', { isDone: true, doneMood: 'proud' }],
    };
    store.rows.set('project:INBOX_PROJECT', PROJECT);
    store.rows.set('task:t', task('T', newer));
    const was = shown(store.rows) as unknown as AppStateSnapshot;
    const { t } = (was.task as unknown as { entities: Record<string, object> }).entities;
    const changed = { ids: ['t'], entities: { t: { ...t, doneOn: 5 } } };
    const now = {
      ...was,
      task: { ...(was.task as object), ...changed },
    } as AppStateSnapshot;
    capture(store, flatten(was, now), flatten(now, was));
    expect(store.rows.get('task:t')!['done'][1]).toEqual({
      isDone: true,
      doneOn: 5,
      doneMood: 'proud',
    });
    // A restored backup says nothing about it either.
    capture(store, flatten(now), flatten(now), { isReplacement: true });
    expect(store.rows.get('task:t')!['energy']).toEqual(['1', 'high']);
    expect(store.rows.get('task:t')!['done'][1]).toEqual(
      jasmine.objectContaining({ doneMood: 'proud' }),
    );
  });

  it('does not keep a setting that only another account had', () => {
    const base = {
      ...none,
      globalConfig: { dailySummaryNote: { txt: 'Call the bank' }, misc: { a: 1 } },
    } as unknown as AppStateSnapshot;
    const sections = (rows: Record<string, Row>): string[] =>
      Object.keys(
        project(
          new Map(Object.entries({ ['project:INBOX_PROJECT']: PROJECT, ...rows })),
          base,
          day,
        ).globalConfig as object,
      );
    expect(sections({})).toEqual(['misc']);
    expect(sections({ ['config:dailySummaryNote']: { txt: ['1', 'x'] } })).toEqual([
      'dailySummaryNote',
      'misc',
    ]);
  });

  it('writes a time together with its day, which another time zone can have moved', () => {
    const store = new LocalStore(new Clock('T', () => 1e13));
    const at = new Date(`${day}T04:00`).getTime();
    // Planned where it was still the evening before.
    const plan: Row = {
      day: ['1', '2020-01-01'],
      at: ['1', [at, '2020-01-01']],
      [`remind/${at}`]: ['1', at],
    };
    store.rows.set('project:INBOX_PROJECT', PROJECT);
    store.rows.set('task:call', task('Call', plan));
    const was = shown(store.rows) as unknown as AppStateSnapshot;
    const { call } = (was.task as unknown as { entities: Record<string, object> })
      .entities;
    const snoozed = { ids: ['call'], entities: { call: { ...call, remindAt: at + 1 } } };
    const now = { ...was, task: { ...(was.task as object), ...snoozed } };
    capture(store, flatten(was, now), flatten(now, was), {
      writes: ['dueWithTime', 'dueDay', 'remindAt'].map((field) => ({
        entity: 'task:call',
        field,
      })),
    });
    const { dueWithTime, remindAt } = shown(store.rows).task.entities['call']!;
    expect([dueWithTime, remindAt]).toEqual([at, at + 1]);
  });

  describe('a task with time of its own that got a subtask', () => {
    const day1 = `time/${day}`;
    const own = (ms: number): Row => ({ [day1]: ['1', { total: ms, seen: {} }] });
    let store: LocalStore;
    const change = (more: Record<string, object>): void => {
      const was = shown(store.rows) as unknown as AppStateSnapshot;
      const { ids, entities } = was.task as unknown as {
        ids: string[];
        entities: Record<string, object>;
      };
      const next = { ...entities };
      for (const id in more) next[id] = { ...next[id], ...more[id] };
      const now = { ...was, task: { ids, entities: next } } as AppStateSnapshot;
      capture(store, flatten(was, now), flatten(now, was));
    };
    const times = (): unknown[] =>
      ['trip', 'pack'].map(
        (id) => shown(store.rows).task.entities[id]!.timeSpentOnDay[day] ?? 0,
      );
    beforeEach(() => {
      store = new LocalStore(new Clock('A', () => 1e13));
      store.rows.set('project:INBOX_PROJECT', PROJECT);
      store.rows.set('task:trip', task('Trip', own(98)));
    });

    const drag = (): void => {
      store.rows.set('task:pack', task('Pack'));
      // The app forgets the time of the main task.
      change({
        pack: { parentId: 'trip' },
        trip: { subTaskIds: ['pack'], timeSpentOnDay: {} },
      });
    };

    it('shows what the app shows if another task is dragged onto it', () => {
      drag();
      expect(times()).toEqual([0, 0]);
    });

    it('keeps its time, and the other one has none below zero, if they are apart', () => {
      drag();
      store.add('task:trip', { archived: ['4', true] });
      const state = shown(store.rows);
      const trip = state.archiveYoung.task.entities['trip']!;
      expect(trip.timeSpentOnDay).toEqual({ [day]: 98 });
      expect(state.task.entities['pack']!.timeSpentOnDay).toEqual({});
      // What is tracked from then on counts in full.
      change({ pack: { timeSpentOnDay: { [day]: 7 } } });
      expect(shown(store.rows).task.entities['pack']!.timeSpentOnDay).toEqual({
        [day]: 7,
      });
    });
  });

  it('does not delete what is only missing here', () => {
    const store = new LocalStore(new Clock('A', () => 1e13));
    store.rows.set('project:INBOX_PROJECT', PROJECT);
    for (const id of ['kept', 'gone'])
      store.rows.set(`task:${id}`, task(id, { archived: ['1', true] }));
    const was = shown(store.rows) as unknown as AppStateSnapshot;
    const now = {
      ...was,
      archiveYoung: none.archiveYoung,
    } as unknown as AppStateSnapshot;
    const missing = new Set(['task:kept']);
    for (const isReplacement of [false, true])
      capture(store, flatten(was), flatten(now), { isReplacement, missing });
    expect(isDeleted(store.rows.get('task:kept')!)).toBe(false);
    expect(isDeleted(store.rows.get('task:gone')!)).toBe(true);
  });

  it('takes rounding for a typed number', () => {
    const type = roundTimeSpentForDay.type;
    const { writes } = meaningOf({ type, taskIds: ['a', 'b'] } as Action);
    expect(writes!.map(({ entity, number }) => [entity, number])).toEqual([
      ['task:a', 'set'],
      ['task:b', 'set'],
    ]);
  });

  it('counts a tap on the habits page, and takes over what is typed in', () => {
    const type = setSimpleCounterCounterForDate.type;
    const set = { type, id: 'h', newVal: 4, date: day };
    expect(meaningOf(set).writes!.length).toBe(1);
    expect(meaningOf({ ...set, increaseBy: 1 } as Action).writes).toEqual([]);
  });
});
