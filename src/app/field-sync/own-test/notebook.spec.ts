import { Action } from '@ngrx/store';
import { TaskSharedActions } from '../../root-store/meta/task-shared.actions';
import type { LiveState } from '../field-sync.db';
import { factsOf } from './facts';
import { EntryNotes, Notebook } from './notebook';

describe('the diary of the self-test', () => {
  let now: number;
  let disk: Map<string, unknown>;
  let book: Notebook;
  const open = (): void => {
    book = new Notebook({
      now: () => now,
      isClockSure: () => true,
      put: (key, value) => disk.set(key, structuredClone(value)),
      clear: () => disk.clear(),
      version: '1',
    });
    book.open(new Map(disk));
  };
  const state = (tasks: Record<string, object>): LiveState =>
    ({
      task: {
        ids: Object.keys(tasks),
        entities: Object.fromEntries(
          Object.entries(tasks).map(([id, t]) => [id, { id, subTaskIds: [], ...t }]),
        ),
      },
    }) as unknown as LiveState;
  const act = (from: LiveState, to: LiveState, type = 'x', more: object = {}): void =>
    book.changed({ type, ...more } as Action, from, to, {});
  const note = (id: string): EntryNotes => disk.get(`task:${id}`) as EntryNotes;

  beforeEach(() => {
    now = 1000;
    disk = new Map();
    open();
  });

  it('keeps the last thing a person set, however often it was changed', () => {
    let last = state({ a: { title: '0' } });
    book.shows(last);
    for (let i = 1; i <= 500; i++) {
      now++;
      const next = state({ a: { title: `${i}` } });
      act(last, next);
      last = next;
    }
    expect(disk.size).toBe(2);
    expect(note('a').facts).toEqual({ title: { by: [1500, '500'] } });
    expect(note('a').base).toEqual({ title: '0' });
  });

  it('says nothing about an example task that went when an account was joined', () => {
    book.shows(state({}));
    act(state({}), state({ tip: { title: 'Getting started' } }));
    expect(note('tip').facts['there']).toBeDefined();
    book.forget(['task:tip']);
    expect(note('tip').facts).toEqual({});
  });

  it('knows what the screen showed differently from the start', () => {
    book.startsWith(['task time (task:a time/2026-01-01): 5 | 0']);
    open();
    expect(book.head.screenAtStart).toEqual(['task time (task:a time/2026-01-01)']);
  });

  it('goes on after a restart', () => {
    const [one, two, three] = ['1', '2', '3'].map((title) => state({ a: { title } }));
    book.shows(one);
    act(one, two);
    open();
    expect(book.head.startedAt).toBe(1000);
    expect(book.head.starts.length).toBe(2);
    now = 5000;
    book.shows(two);
    act(two, three);
    expect(note('a').base).toEqual({ title: '1' });
    expect(note('a').facts['title'].by).toEqual([5000, '3']);
  });

  it('adds up tracked seconds, which have no command of their own', () => {
    const tracked = (ms: number): LiveState =>
      state({ a: { title: 'x', timeSpentOnDay: { ['2026-01-05']: ms } } });
    book.shows(tracked(1000));
    book.silent(tracked(2000));
    book.silent(tracked(4000));
    expect(note('a').facts).toEqual({ ['time@2026-01-05']: { added: 3000 } });
  });

  it('says that a task was archived, not that it is gone', () => {
    const task = { id: 'a', title: 'x', subTasks: [] };
    act(state({ a: task }), state({}), TaskSharedActions.moveToArchive.type, {
      tasks: [task],
    });
    expect(note('a').facts).toEqual({
      place: { by: [1000, 'archive'] },
      done: { by: [1000, 'done'] },
    });
    book.shows(state({ b: { title: 'y' } }));
    act(state({ b: { title: 'y' } }), state({}));
    expect(note('b').facts).toEqual({ there: { by: [1000] } });
    expect(note('b').name).toBe('y');
  });

  it('forgets everything when a backup replaces it, also on disk', () => {
    act(state({ a: { title: '1' } }), state({ a: { title: '2' } }));
    book.forgetAll();
    expect([...disk.keys()]).toEqual(['#head']);
  });

  it('takes empty, no and nothing for the same', () => {
    expect(
      factsOf('task', {
        id: 'a',
        title: 'x',
        notes: '',
        isDone: false,
        tagIds: [],
        dueDay: null,
        timeSpentOnDay: {},
        timeEstimate: 0,
      }),
    ).toEqual({ title: 'x' });
  });
});
