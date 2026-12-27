import { createRequire } from 'node:module';
import './setup.cjs';
const require = createRequire(new URL('../../../package.json', import.meta.url));
const FI = require('fake-indexeddb');
for (const k of [
  'IDBKeyRange',
  'IDBDatabase',
  'IDBObjectStore',
  'IDBIndex',
  'IDBCursor',
  'IDBTransaction',
  'IDBRequest',
  'IDBOpenDBRequest',
  'IDBVersionChangeEvent',
  'IDBCursorWithValue',
  'IDBFactory',
])
  Object.defineProperty(globalThis, k, {
    value: FI[k] ?? require('fake-indexeddb/lib/FD' + k.slice(3)),
    configurable: true,
    writable: true,
  });

let n = 0;
import { inspect } from 'node:util';
export const out = (...args) =>
  process.stdout.write(
    args
      .map((a) =>
        typeof a === 'string' ? a : inspect(a, { depth: 6, breakLength: 160 }),
      )
      .join(' ') + '\n',
  );
/** The app logs a lot. `LOG=1` shows it. */
if (!process.env.LOG)
  for (const k of ['log', 'info', 'warn', 'error', 'debug']) console[k] = () => undefined;
/** Each start of the app is a new copy of all modules, on the same disk. */
export const boot = async (disk, opts = {}) => {
  globalThis.indexedDB = disk.idb;
  // One copy of the modules per device: a new start only makes everything in it anew.
  const m = await import(`${process.env.DEVICE ?? './device.mjs'}?${opts.name ?? ++n}`);
  const d = await m.createDevice({ disk: disk.archive, ...opts });
  await d.engine.start();
  return Object.assign(d, { A: m.A, D: m.D, name: opts.name, rows: d.engine._rows });
};
/** The same app without the engine: what the reducers alone make of the same actions. */
export const bootPlain = async (disk, opts = {}) => {
  globalThis.indexedDB = disk.idb;
  const m = await import(`./device.mjs?${++n}`);
  const d = await m.createDevice({ disk: disk.archive, ...opts });
  return Object.assign(d, { A: m.A, D: m.D, name: opts.name });
};
/** The tab is gone: what is on its way to the disk arrives, nothing else is written. */
export const close = async (d, isKilled = false) => {
  const e = d.engine;
  if (!isKilled) e._saveState(); // `pagehide`
  await new Promise((r) => setTimeout(r, 15));
  clearTimeout(e._saveStateTimer);
  e._saveStateSoon = () => undefined;
  e._rows._db.write = () => new Promise(() => undefined);
};
export const newDisk = () => ({
  idb: new FI.IDBFactory(),
  archive: { young: undefined, old: undefined, writes: 0 },
});

const token = () => Math.random().toString(36).slice(2, 14);
/** The same steps as `exchangeFieldRows`, in memory. */
export class Server {
  accounts = new Map();
  log = [];
  /** Called after a write has landed, like the WebSocket. */
  onLanded = () => undefined;
  constructor(pageSize = 1000) {
    this.pageSize = pageSize;
  }
  account(user) {
    let a = this.accounts.get(user);
    if (!a)
      this.accounts.set(
        user,
        (a = { head: 0, life: token(), rows: new Map(), marks: new Map() }),
      );
    return a;
  }
  exchange(user, request) {
    const a = this.account(user);
    const head = a.head;
    let landed = null;
    const [mv, mark] = request.mark?.split(':') ?? [];
    const isKnown =
      request.life === a.life &&
      request.since <= head &&
      (!mark || a.marks.get(Number(mv)) === mark);
    const since = isKnown ? request.since : 0;
    const ids = request.rows.map(([id]) => id);
    let next = head;
    const write = () => {
      landed = ids.map(() => ++next);
      request.rows.forEach(([id, , blob], i) =>
        a.rows.set(id, { version: landed[i], blob }),
      );
    };
    const r = request.replaces;
    const isReplacing = !!r && r.life !== a.life;
    if (isReplacing) {
      if (a.next?.life !== r.life) a.next = { life: r.life, rows: [] };
      request.rows.forEach(([id, , blob], i) => (a.next.rows[r.from + i] = [id, blob]));
      landed = [];
      if (!r.isLast) {
        this.log.push(`${request.clientId}: ${ids.length} rows REPLACE, waiting`);
        const { since: cursor, mark: at = '' } = request;
        return {
          life: a.life,
          isFromStart: false,
          landed,
          news: [],
          cursor,
          mark: at,
          more: false,
          time: Date.now(),
        };
      }
      const all = a.next.rows;
      if (all.filter(Boolean).length !== r.from + ids.length) throw new Error('409');
      a.rows.clear();
      a.marks.clear();
      a.life = r.life;
      a.next = undefined;
      landed = all.map(([id, blob]) => {
        a.rows.set(id, { version: ++next, blob });
        return next;
      });
    } else if (ids.length && isKnown && !r) {
      if (request.rows.every(([id, base]) => (a.rows.get(id)?.version ?? 0) === base))
        write();
    }
    const found = isReplacing
      ? []
      : [...a.rows]
          .filter(([, r]) => r.version > since && r.version <= head)
          .sort((x, y) => x[1].version - y[1].version);
    const news = found.slice(0, this.pageSize).map(([id, r]) => [id, r.version, r.blob]);
    const more = news.length < found.length;
    let markNow = '';
    if (landed) {
      a.head = next;
      const fresh = token();
      a.marks.set(next, fresh);
      markNow = `${next}:${fresh}`;
    } else {
      const v = Math.max(...a.marks.keys());
      markNow = a.marks.size ? `${v}:${a.marks.get(v)}` : '';
    }
    const answer = {
      life: a.life,
      isFromStart: !isKnown,
      landed,
      news,
      cursor: more ? news[news.length - 1][1] : next,
      mark: markNow,
      more,
      time: Date.now(),
    };
    this.log.push(
      `${request.clientId}: ${ids.length} rows${isReplacing ? ' REPLACE' : ''} -> ${landed ? 'landed' : 'refused/none'}, news ${news.length}${more ? '+' : ''}`,
    );
    return answer;
  }
}
/** What `provider` is for the real `_exchange`. */
export const providerOf = (server, user, o = {}) => ({
  key: 'password-1',
  isOther: false,
  getEncryptKey() {
    return Promise.resolve(this.key);
  },
  isOtherAccount() {
    return Promise.resolve(this.isOther);
  },
  setLastServerSeq: async () => undefined,
  privateCfg: { load: async () => ({ baseUrl: 'http://localhost:1901' }) },
  async exchangeFieldRows(body) {
    const wire = JSON.parse(JSON.stringify(body));
    await o.before?.(wire);
    const answer = JSON.parse(JSON.stringify(server.exchange(user, wire)));
    await o.after?.(wire, answer);
    if (answer.landed) await server.onLanded(user, wire.clientId);
    return answer;
  },
  ...o.more,
});
export const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const tasksOf = (d) => Object.values(d.state().tasks.entities).filter(Boolean);
export const titles = (d) =>
  tasksOf(d)
    .map((t) => t.title)
    .sort();
export const archived = (d) =>
  [
    ...Object.values(d.disk.young?.task.entities ?? {}),
    ...Object.values(d.disk.old?.task.entities ?? {}),
  ]
    .map((t) => t.title)
    .sort();
let c = 0;
export const newTask = (d, title, over = {}) => {
  const id = over.id ?? `t${++c}-${title.replace(/\W/g, '')}`;
  return {
    ...d.D.task,
    id,
    title,
    projectId: 'INBOX_PROJECT',
    created: Date.now(),
    ...over,
  };
};
export const add = (d, title, over = {}) => {
  const task = newTask(d, title, over);
  d.dispatch(
    d.A.addTask({
      task,
      workContextId: 'TODAY',
      workContextType: 'TAG',
      isAddToBacklog: false,
      isAddToBottom: false,
    }),
  );
  return task.id;
};
export const addSub = (d, parentId, title, over = {}) => {
  const task = newTask(d, title, {
    projectId: d.state().tasks.entities[parentId].projectId,
    ...over,
  });
  d.dispatch(d.A.task.addSubTask({ task, parentId }));
  return task.id;
};
process.on('unhandledRejection', (e) => {
  out('UNHANDLED', e?.stack ?? e);
});
/** Exits at the end: the engine has timers. */
export const run = async (fn) => {
  const t = setTimeout(() => {
    out('TIMEOUT');
    process.exit(2);
  }, 120000);
  try {
    await fn();
  } catch (e) {
    out('FAILED', e?.stack ?? e);
  }
  clearTimeout(t);
  process.exit(0);
};
