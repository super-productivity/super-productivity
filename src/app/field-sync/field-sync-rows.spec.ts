import { Clock, LocalStore } from './core/kernel';
import { FieldRows } from './field-sync-rows';
import { Cells } from './core/flatten';
import { FieldDb, LiveState } from './field-sync.db';
import { followTasks } from './field-sync-state';

/** On a real IndexedDB, as in the app. */
describe('field sync rows on disk', () => {
  let rows: FieldRows;
  const state = { task: 'as saved' } as unknown as LiveState;
  const open = async (): Promise<LiveState | undefined> => {
    rows = new FieldRows();
    const { saved } = await rows.open(() => Date.now());
    await rows.readLive();
    return saved;
  };
  /** Written, sent and accepted: from now on it can rest. */
  const land = async (all: Record<string, Cells>): Promise<void> => {
    for (const id in all) rows.store.write(id, all[id]);
    const sent = [...rows.store.dirty].map((id) => ({
      id,
      version: 0,
      row: rows.store.rows.get(id)!,
    }));
    rows.store.pushed(
      sent,
      sent.map(() => 1),
    );
    await rows.write();
  };
  const PARENT = { archived: true };
  const SUB = { archived: 'parent', parentId: 'parent' };

  beforeEach(async () => {
    rows = new FieldRows();
    await rows.open(() => Date.now());
    await rows.write(undefined, true);
  });

  it('keeps archived tasks on disk only, and brings a family back together', async () => {
    await land({ ['task:parent']: PARENT, ['task:sub']: SUB });
    rows.rest();
    expect([...rows.store.rows.keys()]).toEqual([]);
    await rows.load(['task:sub']);
    expect([...rows.store.rows.keys()].sort()).toEqual(['task:parent', 'task:sub']);

    await open();
    expect([...rows.store.rows.keys()]).toEqual([]);
    await rows.load(['task:parent']);
    expect([...rows.store.rows.keys()].sort()).toEqual(['task:parent', 'task:sub']);
  });

  it('keeps an archived parent at hand while a subtask of it is still open', async () => {
    await land({
      ['task:parent']: PARENT,
      ['task:sub']: SUB,
      ['task:late']: { parentId: 'parent' },
    });
    rows.rest();
    const all = ['task:late', 'task:parent', 'task:sub'];
    expect([...rows.store.rows.keys()].sort()).toEqual(all);
    await open();
    expect([...rows.store.rows.keys()]).toContain('task:late');
    expect([...rows.store.rows.keys()]).toContain('task:parent');
  });

  it('lets go of an archived family only as a whole', async () => {
    const sub = (title: string): Cells => ({ ...SUB, title });
    await land({
      ['task:parent']: PARENT,
      ['task:pack']: sub('Pack'),
      ['task:tickets']: sub('Tickets'),
    });
    rows.rest();
    await rows.load(['task:tickets']);
    // Changed in the archive and not sent yet.
    rows.store.write('task:tickets', { title: 'Tickets for two' });
    await rows.write();
    rows.rest();
    const all = ['task:pack', 'task:parent', 'task:tickets'];
    expect([...rows.store.rows.keys()].sort()).toEqual(all);
    await open();
    expect([...rows.store.rows.keys()].sort()).toEqual(all);
    // The parent alone is waiting: the same.
    await land({ ['task:tickets']: { title: 'Three' } });
    rows.store.write('task:parent', { title: 'Trip' });
    await rows.write();
    rows.rest();
    expect([...rows.store.rows.keys()].sort()).toEqual(all);
    await open();
    expect([...rows.store.rows.keys()].sort()).toEqual(all);
  });

  it('keeps what is of this device alone when all rows are replaced', async () => {
    await land({ ['task:mine']: PARENT });
    const other = new LocalStore(new Clock('B', () => Date.now()));
    other.write('task:theirs', { title: 'Theirs' });
    await rows.replaceBy(other, ['task:theirs'], state);
    expect(await open()).toBeUndefined();
    expect(await rows.oldState()).toEqual(state);
    expect([...rows.store.rows.keys()]).toEqual(['task:theirs']);
    // Closed before the app's own archive had it.
    expect([...rows.toArchive]).toEqual(['task:theirs']);
  });

  it('remembers how wrong the clock was', async () => {
    rows.clockError = 7_200_000;
    await rows.write();
    await open();
    expect(rows.clockError).toBe(7_200_000);
  });

  it('does not trust a state that an app with other fields has saved', async () => {
    await land({ ['task:old']: PARENT });
    rows.store.write('task:a', { title: 'A' });
    await rows.write(state);
    expect(await open()).toEqual(state);
    const { meta, saved } = await new FieldDb().start();
    spyOn(FieldDb.prototype, 'start').and.resolveTo({
      meta,
      saved: { ...saved!, model: 'another' },
    });
    rows = new FieldRows();
    expect((await rows.open(() => Date.now())).saved).toBeUndefined();
    await rows.readLive();
    // The app's own archive lacks what the older app could not show.
    expect([...rows.toArchive]).toEqual(['task:old']);
  });

  it('has the subtasks of a restored task again after the next start', async () => {
    await land({ ['task:parent']: PARENT, ['task:sub']: SUB });
    rows.rest();
    await rows.load(['task:parent']);
    const back = { archived: undefined };
    await land({ ['task:parent']: back, ['task:sub']: back });
    rows.rest();
    await open();
    expect([...rows.store.rows.keys()].sort()).toEqual(['task:parent', 'task:sub']);
  });

  it('knows whether the saved state still says what the rows say', async () => {
    rows.store.write('task:a', { title: 'A' });
    await rows.write(state);
    expect(await open()).toEqual(state);
    // Sent: that changes no content.
    const row = rows.store.rows.get('task:a')!;
    rows.store.pushed([{ id: 'task:a', version: 0, row }], [1]);
    await rows.write();
    expect(await open()).toEqual(state);
    expect(rows.store.dirty.size).toBe(0);
    // Changed, and closed before the state was saved again.
    rows.store.write('task:a', { title: 'B' });
    await rows.write();
    expect(await open()).toBeUndefined();
  });
});

describe('followTasks', () => {
  const stateOf = (current: string | null, tasks: Record<string, string[]>): LiveState =>
    ({
      task: {
        ids: Object.keys(tasks),
        entities: Object.fromEntries(
          Object.entries(tasks).map(([id, subTaskIds]) => [id, { id, subTaskIds }]),
        ),
        currentTaskId: current,
        selectedTaskId: current,
      },
    }) as unknown as LiveState;
  const currentOf = (state: LiveState): unknown =>
    (state.task as { currentTaskId: unknown }).currentTaskId;

  it('goes on with the first subtask that another device gave the tracked task', () => {
    const was = stateOf('a', { a: [] });
    expect(currentOf(followTasks(was, stateOf('a', { a: ['b'], b: [] })))).toBe('b');
  });

  it('stops with a task that is gone, and else changes nothing', () => {
    const was = stateOf('a', { a: [], c: [] });
    expect(currentOf(followTasks(was, stateOf('a', { c: [] })))).toBeNull();
    const same = stateOf('a', { a: [], c: [] });
    expect(followTasks(was, same)).toBe(same);
  });
});
