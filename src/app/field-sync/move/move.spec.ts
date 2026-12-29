import { Clock, LocalStore, onlyIn, read, readCounter, Row } from '../core/kernel';
import { project } from '../core/project';
import { createValidAppData } from '../../op-log/validation/state-validity-test-utils';
import type { AppStateSnapshot } from '../../op-log/core/types/backup.types';
import { withoutOldContent } from '../archive-of-actions';
import { LiveState } from '../field-sync.db';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import { TaskWithSubTasks } from '../../features/tasks/task.model';
import { DEFAULT_TASK } from '../../features/tasks/task.model';
import { DEFAULT_PROJECT } from '../../features/project/project.const';
import { capture } from '../core/capture';
import { flatten } from '../core/flatten';
import { addDifference, lostInRows, rowsOfState } from './rows-of-state';

const DAY: [string, number] = ['2026-12-29', 0];
const T = 'task:t1';

const stateWith = (...tasks: Partial<TaskWithSubTasks>[]): AppStateSnapshot => {
  const state = createValidAppData() as unknown as AppStateSnapshot;
  const all = tasks.map((task) => ({
    ...DEFAULT_TASK,
    projectId: 'INBOX_PROJECT',
    title: task.id,
    ...task,
  }));
  return {
    ...state,
    task: {
      ...(state.task as object),
      ids: all.map(({ id }) => id),
      entities: Object.fromEntries(all.map((task) => [task.id, task])),
    },
  } as unknown as AppStateSnapshot;
};
const taskIn = (store: LocalStore, state: AppStateSnapshot): Record<string, unknown> =>
  (
    project(store.rows, state, ...DAY).task as unknown as {
      entities: Record<string, Record<string, unknown>>;
    }
  ).entities['t1'];

describe('the move to field sync', () => {
  const now = (): number => 1798550000000;
  const track = (ms: number): Partial<TaskWithSubTasks> => ({
    timeSpent: ms,
    timeSpentOnDay: { ['2026-12-28']: ms },
  });

  it('says the same in rows as in the state', () => {
    const state = stateWith({ id: 't1', notes: 'A note', ...track(5000) });
    const store = rowsOfState(state, new Clock('a', now));
    expect(lostInRows(state, store, DAY)).toEqual([]);
    // It would notice.
    store.rows.set(T, { ...store.rows.get(T)!, notes: ['1'] });
    expect(lostInRows(state, store, DAY).length).toBe(1);
  });

  it('moves an account with time of a parent task, or a parent that is gone', () => {
    const state = stateWith(
      { id: 'dad', subTaskIds: ['t1', 't2'], ...track(5000) },
      { id: 't1', parentId: 'dad', ...track(1000) },
      { id: 't2', parentId: 'dad' },
      { id: 'lost', parentId: 'nobody' },
    );
    const store = rowsOfState(state, new Clock('a', now));
    expect(lostInRows(state, store, DAY)).toEqual([]);
    // But not if some of the time is gone, or the parent is not.
    const times = Object.keys(store.rows.get(T)!).filter((x) => x.startsWith('time/'));
    const half = Object.fromEntries(times.map((x) => [x, ['1', 999]] as const));
    const cut = rowsOfState(state, new Clock('a', now));
    cut.rows.set(T, { ...cut.rows.get(T)!, ...half } as Row);
    expect(times.length).toBe(1);
    expect(lostInRows(state, cut, DAY)).not.toEqual([]);
    store.rows.set('task:t2', { ...store.rows.get('task:t2')!, parentId: ['1', 'x'] });
    expect(lostInRows(state, store, DAY)).not.toEqual([]);
  });

  it('lets everything count that was done later than the move, or not known at it', () => {
    const state = stateWith({ id: 't1', title: 'Old' });
    const store = rowsOfState(state, new Clock('a', now), 40);
    store
      .atTimeOf(new Clock('b', () => 1700000000000))
      .write(T, { title: 'Never sent, from weeks ago' });
    expect(taskIn(store, state)['title']).toBe('Never sent, from weeks ago');
  });

  it('does something again at its own time: what is newer stays', () => {
    const store = new LocalStore(new Clock('a', now));
    store.write(T, { title: 'Newer' });
    const past = store.atTimeOf(new Clock('a', () => 1700000000000));
    past.write(T, { title: 'Older', notes: 'Kept' });
    expect(read(store.rows.get(T)!, 'title')).toBe('Newer');
    expect(read(store.rows.get(T)!, 'notes')).toBe('Kept');
    expect(store.dirty.has(T)).toBeTrue();
    expect(store.hasNewContent).toBeTrue();
  });

  it('keeps old work sessions if a restored backup is done again', () => {
    const state = stateWith({ id: 't1' });
    const day = { s: 1700000000000, e: 1700003600000, b: 1, bt: 60000 };
    // A work session goes with its project, so there has to be one.
    state.project = {
      ids: ['INBOX_PROJECT'],
      entities: { ['INBOX_PROJECT']: { ...DEFAULT_PROJECT, id: 'INBOX_PROJECT' } },
    } as unknown as typeof state.project;
    state.timeTracking = {
      project: { ['INBOX_PROJECT']: { ['2023-11-14']: day } },
      tag: {},
    } as unknown as typeof state.timeTracking;
    const store = rowsOfState(state, new Clock('a', now));
    const flat = flatten(state);
    capture(store.atTimeOf(new Clock('a', () => now() - 1000)), flat, flat, {
      isReplacement: true,
    });
    expect(lostInRows(state, store, DAY)).toEqual([]);
  });

  it('gives the later of two states of the old sync the same rows as an update', () => {
    const earlier = rowsOfState(
      stateWith({ id: 't1', title: 'One' }),
      new Clock('z', now),
      12,
    );
    const later = rowsOfState(
      stateWith({ id: 't1', title: 'Two' }),
      new Clock('a', now),
      13,
    );
    const [one, two] = [earlier, later].map((s) => s.rows.get(T)!['title']);
    expect(two[0] > one[0]).toBeTrue();
  });

  it('finds what a device did with the old files if its log is gone', () => {
    const then = stateWith({ id: 't1', title: 'A', notes: 'n', ...track(1000) });
    const store = rowsOfState(then, new Clock('a', now), 12);
    store.write(T, { title: 'Changed with the new sync' });
    const mine = stateWith(
      { id: 't1', title: 'Changed with the old', notes: 'More', ...track(4000) },
      { id: 't2' },
    );
    addDifference(store, mine, DAY, 20);
    const task = taskIn(store, then);
    expect(task['title']).toBe('Changed with the new sync');
    expect(task['notes']).toBe('More');
    expect(task['timeSpent']).toBe(4000);
    expect(store.rows.has('task:t2')).toBeTrue();
  });

  it('does not bring back or delete anything if nothing was done with the old files', () => {
    const then = stateWith({ id: 't1' }, { id: 't2' });
    const store = rowsOfState(then, new Clock('a', now), 12);
    store.write('task:t2', { deleted: true });
    store.write('task:t3', { title: 'New', projectId: 'INBOX_PROJECT' });
    const before = JSON.stringify([...store.rows]);
    addDifference(store, then, DAY, 12);
    expect(JSON.stringify([...store.rows])).toBe(before);
  });

  it('knows on the way back what only this device has, also of what it counted', () => {
    const theirs: Row = {
      title: ['5', 'T'],
      ['time/2026-12-28/a']: ['5', 3000],
      ['time/2026-12-28/b']: ['5', 1000],
    };
    const mine: Row = {
      ...theirs,
      notes: ['7', 'Only here'],
      ['time/2026-12-28/a']: ['7', 5000],
    };
    const only = onlyIn(mine, theirs, 'a');
    expect(Object.keys(only).sort()).toEqual(['notes', 'time/2026-12-28/a']);
    const sumOfOld: Row = { ['time/2026-12-28']: ['1', { total: 4000, seen: {} }] };
    expect(readCounter({ ...sumOfOld, ...only }, 'time/2026-12-28')).toBe(6000);
  });

  it('archives a task as it is now, not as it was when that was done', () => {
    const task = { ...DEFAULT_TASK, id: 't1', title: 'Before', subTasks: [] };
    const action = TaskSharedActions.moveToArchive({
      tasks: [task as unknown as TaskWithSubTasks],
    });
    const state = stateWith({ id: 't1', title: 'Renamed elsewhere' });
    const again = withoutOldContent(action, state as unknown as LiveState);
    expect(again.tasks[0].title).toBe('Renamed elsewhere');
  });
});
