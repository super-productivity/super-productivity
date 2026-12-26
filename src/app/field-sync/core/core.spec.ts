import { pack, unpack } from './pack';
import { capture } from './capture';
import { Flat } from './flatten';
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
    expect(isDeleted({ deleted: ['5', true], ['arch/task:b']: ['6', true] })).toBe(true);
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
