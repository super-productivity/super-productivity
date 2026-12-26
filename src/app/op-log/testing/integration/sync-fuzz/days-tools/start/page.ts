/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
/* eslint-disable @typescript-eslint/naming-convention -- cell names such as 'pos/list' */
/**
 * How long does the app wait for its data at start, and what does one edit cost?
 *   today   one saved state (IndexedDB record), as the app stores it now
 *   rows    one record per entry; the state is built from the rows at every start
 *   both    the saved state for the start, the rows only when an edit or a sync needs them
 */
import { Clock, LocalStore, Row } from '../../../../../../field-sync/core/kernel';
import { project } from '../../../../../../field-sync/core/project';

export const rng = (seed: number) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
export const words =
  'call mail fix plan review invoice sync notes buy draft test release garden meeting report update clean book'.split(
    ' ',
  );
export const id21 = (r: () => number): string =>
  Array.from(
    { length: 21 },
    () =>
      'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_-'[
        Math.floor(r() * 64)
      ],
  ).join('');

export const makeRows = (live: number, archived: number): [string, Row][] => {
  const r = rng(1);
  let now = 1_700_000_000_000;
  const clocks = ['Bk3x', 'Am9q'].map((d) => new Clock(d, () => now));
  const text = (n: number): string =>
    Array.from({ length: n }, () => words[Math.floor(r() * words.length)]).join(' ');
  const rows: [string, Row][] = [];
  const day = (n: number): string => new Date(now - n * 864e5).toISOString().slice(0, 10);
  const projects = Array.from({ length: 15 }, (_, i) => (i ? id21(r) : 'INBOX_PROJECT'));
  const tags = Array.from({ length: 12 }, (_, i) => (i ? id21(r) : 'TODAY'));
  const add = (id: string, cells: Record<string, unknown>, edits = 0): void => {
    now += 60_000;
    const row: Row = {};
    const s = clocks[0].next();
    for (const c in cells) row[c] = [s, cells[c]];
    const names = Object.keys(cells);
    for (let i = 0; i < edits; i++) {
      now += 60_000;
      const c = names[Math.floor(r() * names.length)];
      row[c] = [clocks[i % 2].next(), row[c][1]];
    }
    rows.push([id, row]);
  };
  projects.forEach((p, i) =>
    add(`project:${p}`, { title: text(2), 'pos/list': [i, ''] }),
  );
  tags.forEach((t, i) => add(`tag:${t}`, { title: text(1), 'pos/list': [i, ''] }));
  for (let i = 0; i < live + archived; i++) {
    const isOld = i >= live;
    const id = id21(r);
    const cells: Record<string, unknown> = {
      title: text(3 + Math.floor(r() * 6)),
      created: now,
      timeEstimate: 36e5,
      attachments: [],
      projectId: projects[Math.floor(r() * 15)],
      'pos/project': [i, ''],
    };
    if (r() < 0.3) cells['notes'] = text(20 + Math.floor(r() * 60));
    if (r() < 0.5 || isOld) cells['due'] = { dueDay: day(Math.floor(r() * 30)) };
    if (isOld) {
      cells['done'] = { isDone: true, doneOn: now };
      cells['archived'] = [];
    }
    if (r() < 0.6) cells[`tag/${tags[1 + Math.floor(r() * 11)]}`] = true;
    for (let d = 0; d < Math.floor(r() * 5); d++) cells[`time/${day(d)}/Bk3x`] = 6e5;
    add(`task:${id}`, cells, Math.floor(r() * 6));
  }
  return rows;
};

const open = (name: string): Promise<IDBDatabase> =>
  new Promise<IDBDatabase>((ok, no) => {
    const q = indexedDB.open(name, 1);
    q.onupgradeneeded = () => {
      for (const s of ['live', 'archive', 'state', 'ops']) q.result.createObjectStore(s);
    };
    q.onsuccess = () => ok(q.result);
    q.onerror = () => no(q.error);
  });
const done = (tx: IDBTransaction): Promise<void> =>
  new Promise<void>((ok, no) => {
    tx.oncomplete = () => ok();
    tx.onabort = tx.onerror = () => no(tx.error);
  });
const req = <T>(q: IDBRequest<T>): Promise<T> =>
  new Promise<T>((ok, no) => {
    q.onsuccess = () => ok(q.result);
    q.onerror = () => no(q.error);
  });
const median = (xs: number[]): number =>
  xs.sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const heap = (): number => {
  (window as any).gc?.();
  return (performance as any).memory?.usedJSHeapSize / 1e6;
};
const base = {
  task: {},
  project: {},
  tag: {},
  note: {},
  simpleCounter: {},
  archiveYoung: {},
  archiveOld: {},
} as never;

(window as any).fill = async (live: number, archived: number) => {
  const rows = makeRows(live, archived);
  const db = await open('bench');
  for (let i = 0; i < rows.length; i += 2000) {
    const tx = db.transaction(['live', 'archive'], 'readwrite');
    for (const [id, row] of rows.slice(i, i + 2000))
      tx.objectStore(row['archived'] ? 'archive' : 'live').put(JSON.stringify(row), id);
    await done(tx);
  }
  // Today's saved state holds the active entries; the archive has records of its own.
  const state = project(
    new Map(rows.filter(([, r]) => !r['archived'])),
    base,
    '2023-11-14',
  );
  const tx = db.transaction('state', 'readwrite');
  tx.objectStore('state').put(state, 'now');
  await done(tx);
  db.close();
  return rows.length;
};

(window as any).start = async (kind: 'today' | 'rows' | 'both') => {
  const db = await open('bench');
  const before = heap();
  const t0 = performance.now();
  let state: any;
  let rows: Map<string, Row> | undefined;
  let ready = 0;
  const readRows = async (): Promise<Map<string, Row>> => {
    const tx = db.transaction('live');
    const [keys, values] = await Promise.all([
      req(tx.objectStore('live').getAllKeys()),
      req(tx.objectStore('live').getAll()),
    ]);
    return new Map(
      keys.map((k, i) => [k as string, JSON.parse(values[i] as string) as Row]),
    );
  };
  let read = 0;
  if (kind === 'rows') {
    rows = await readRows();
    read = performance.now() - t0;
    state = project(rows, base, '2023-11-14');
  } else {
    state = await req(db.transaction('state').objectStore('state').get('now'));
  }
  ready = performance.now() - t0;
  const after = heap();

  // One edit of one task, until it is safely stored.
  const id = state.task.ids[5];
  const key = `task:${id}`;
  const store = new LocalStore(new Clock('Zz11', () => Date.now()));
  if (rows) for (const [k, r] of rows) store.rows.set(k, r);
  const edits: number[] = [];
  for (let i = 0; i < 40; i++) {
    const t = performance.now();
    if (kind === 'today') {
      const w = db.transaction('ops', 'readwrite');
      w.objectStore('ops').put(
        {
          id: `op${i}`,
          entityId: id,
          payload: { task: { id, changes: { title: `edit ${i}` } } },
          vectorClock: { a: i, b: 1 },
          timestamp: Date.now(),
        },
        i,
      );
      await done(w);
    } else {
      if (!store.rows.has(key))
        store.rows.set(
          key,
          JSON.parse(
            (await req(db.transaction('live').objectStore('live').get(key))) as string,
          ),
        );
      store.write(key, { title: `edit ${i}` });
      const w = db.transaction('live', 'readwrite');
      w.objectStore('live').put(JSON.stringify(store.rows.get(key)), key);
      await done(w);
    }
    edits.push(performance.now() - t);
  }
  db.close();
  return {
    ready,
    read,
    edit: median(edits),
    heap: after - before,
    tasks: state.task.ids.length,
  };
};
