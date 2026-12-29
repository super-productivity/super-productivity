// Two or three devices write at the same moment, over the app's own providers. After every
// round everybody syncs again, and then nothing may be missing and all have to be equal.
//   node tools/field-sync/files/races.mjs <storage> <devices> <rounds> <seed> [--fault] [--key]
//     [--defect=noSecondLook|noChecksum] [--csv=<file>]
// Storages: apache, hacdias, rclone, nextcloud (see README), dropbox, onedrive, folder,
// syncthing (see `RealFolders`).
// --fault: in every round one device is closed, loses its connection in the middle of an
// upload, does not get an answer, or is told that there were too many requests.
import http from 'node:http';
import { appendFileSync, existsSync } from 'node:fs';
import { add, boot, close, newDisk, out, wait } from '../review/lib.mjs';
import { makeActions } from '../review/actions.mjs';
import { alike, diff, rng, view } from '../review/fuzz-lib.mjs';
import { Cloud } from './clouds.mjs';
import { RealFolders, SyncTool } from './sync-tool.mjs';

process.env.DEVICE = '../files/device.mjs';
const args = process.argv.slice(2);
const [kind, count = '2', roundsText = '25', seedText = '1'] = args.filter(
  (a) => !a.startsWith('--'),
);
const option = (name) =>
  args.find((a) => a.startsWith(`--${name}`))?.split('=')[1] ??
  args.includes(`--${name}`);
const [rounds, seed] = [Number(roundsText), Number(seedText)];
const NAMES = ['A', 'B', 'C'].slice(0, Number(count));
const R = rng(seed);
const key = option('key') ? 'a password' : undefined;
const DAV = {
  apache: ['webdav', 'http://localhost:2345/', 'admin', 'admin'],
  hacdias: ['webdav', 'http://localhost:2346/', 'admin', 'admin'],
  rclone: ['webdav', 'http://localhost:2347/', 'admin', 'admin'],
  nextcloud: ['nextcloud', 'http://localhost:2348', 'admin', 'admin-Pass-42'],
}[kind];
const cloud = ['dropbox', 'onedrive'].includes(kind) && new Cloud(kind);
const tool =
  kind === 'folder'
    ? new SyncTool(R)
    : kind === 'syncthing' && new RealFolders(process.env.REAL_FOLDERS.split(','));
if (cloud) cloud.random = R;
if (!DAV && !cloud && !tool) throw new Error(`No such storage: ${kind}`);
const folder = `/race-${kind}-${count}-${seed}-${Date.now()}`;
const realFetch = globalThis.fetch;

/** Half of the text arrives, then the connection is gone. */
const halfAnUpload = (url, { headers, body }) =>
  new Promise((done) => {
    const { hostname, port, pathname } = new URL(url);
    const req = http.request({
      hostname,
      port,
      path: pathname,
      method: 'PUT',
      headers: {
        ...Object.fromEntries(new Headers(headers)),
        'content-length': Buffer.byteLength(body),
      },
    });
    req
      .on('error', done)
      .on('close', done)
      .on('response', (r) => r.resume());
    req.write(body.slice(0, body.length / 2));
    setTimeout(() => req.destroy(), 60);
  });

/**
 * Worse than chance: the first upload of every device waits until all of them have one, and
 * then they go off together. In every second round one goes first, and the others, which have
 * already looked whether anything changed, land on top of it a quarter of a second later.
 */
const gate = {
  waiting: [],
  passed: new Set(),
  isOpen: true,
  close(isOneAhead) {
    this.isOneAhead = isOneAhead;
    this.isOpen = false;
    this.passed.clear();
    this.together = 0;
  },
  release() {
    this.together = Math.max(this.together, this.waiting.length);
    if (this.isOneAhead) this.waiting.shift()?.();
    const others = this.waiting.splice(0);
    setTimeout(() => others.forEach((go) => go()), this.isOneAhead ? 250 : 0);
  },
  pass(name) {
    if (this.isOpen || this.passed.has(name)) return undefined;
    this.passed.add(name);
    return new Promise((go) => {
      this.waiting.push(go);
      if (this.waiting.length === NAMES.length) this.release();
      else setTimeout(() => this.release(), 400);
    });
  },
};
const hits = {};
let overwritten = 0;
class Device {
  disk = newDisk();
  life = { isOn: true };
  armed = undefined;
  constructor(name) {
    this.name = name;
    this.folder = tool && tool.folder(name);
  }
  async start(isFirst) {
    globalThis.indexedDB = this.disk.idb;
    const app = await boot(this.disk, {
      name: this.name,
      ...(isFirst ? { hasMeaningful: () => false } : {}),
    });
    this.app = app;
    this.life = { isOn: true };
    const m = await import(`../files/device.mjs?${this.name}`);
    this.m = m;
    m.DEFECT.is = option('defect') || undefined;
    const provider = m.makeProvider(DAV ? DAV[0] : tool ? 'folder' : kind, {
      url: DAV?.[1],
      user: DAV?.[2],
      password: DAV?.[3],
      folder: tool ? this._faultyFolder() : folder,
      fetch: this._faultyFetch(cloud ? cloud.fetch : realFetch),
    });
    this.files = m.makeFiles(app.engine, provider, key);
    const { askFiles } = this.files;
    this.files.askFiles = async (q) => {
      const a = await askFiles(q);
      // A row of this round that is gone, or is older than what this device wrote there.
      const rows = app.rows.store.rows;
      if (
        !a.isFromStart &&
        a.page.some(
          ({ id, row }) =>
            !app.rows.store.dirty.has(id) && rows.has(id) && m.isAhead(rows.get(id), row),
        )
      )
        overwritten++;
      if (process.env.TRACE)
        out(
          `${this.name} asks with ${q.rows.length} rows: ${a.isFromStart ? 'FROM START, ' : ''}${a.page.length} news (${a.page.filter((p) => !Object.keys(p.row).length).length} gone), ${a.versions ? 'landed' : 'nothing written'}, base ${a.cursor.base?.slice(0, 4)}, ${a.cursor.ids.length} in the small file`,
        );
      return a;
    };
    this.service = app.syncService();
  }
  /** The planned fault hits one of the next requests. */
  _fault(isWrite) {
    if (!this.armed) return undefined;
    if (this.armed.kind === 'half' && !isWrite) return undefined;
    if (this.armed.after-- > 0) return undefined;
    const { kind: what } = this.armed;
    this.armed = undefined;
    hits[what] = (hits[what] ?? 0) + 1;
    return what;
  }
  _faultyFetch(base) {
    const { life } = this;
    return async (url, init = {}) => {
      if (!life.isOn) return new Promise(() => undefined);
      const what = this._fault(init.method === 'PUT' || /upload$/.test(url));
      if (what === 'limit')
        return new Response('{"error_summary":"too_many_requests/"}', {
          status: 429,
          headers: { 'retry-after': '1' },
        });
      if (what === 'half') {
        if (DAV) await halfAnUpload(url, init);
        throw new TypeError('fetch failed');
      }
      if (what === 'close') {
        // The request is on its way, and nobody is there any more for its answer.
        life.isOn = false;
        void base(url, init).catch(() => undefined);
        life.onClosed();
        return new Promise(() => undefined);
      }
      const arg = new Headers(init.headers).get('dropbox-api-arg') ?? '';
      const isMain = /field-sync\.json/.test(url + arg);
      if (isMain && (init.method === 'PUT' || /upload$/.test(url)))
        await gate.pass(this.name);
      const answer = await base(url, init);
      if (what === 'answer') {
        await answer.text();
        throw new TypeError('fetch failed');
      }
      if (!life.isOn) return new Promise(() => undefined);
      return answer;
    };
  }
  _faultyFolder() {
    const { life, folder: real } = this;
    const through = (method, isWrite) => async (name, text) => {
      if (!life.isOn) return new Promise(() => undefined);
      const what = this._fault(isWrite);
      if (what === 'half' || (what === 'close' && isWrite)) {
        // Android writes into the file itself, so it can stay half written.
        await real[method](name, text?.slice(0, text.length / 2));
        if (what === 'half') throw new Error('EIO');
      }
      if (what === 'close') {
        life.isOn = false;
        life.onClosed();
        return new Promise(() => undefined);
      }
      if (what === 'limit') throw new Error('EBUSY');
      const answer = await real[method](name, text);
      if (what === 'answer') throw new Error('EIO');
      return answer;
    };
    return {
      readFile: through('readFile'),
      writeFile: through('writeFile', true),
      deleteFile: through('deleteFile'),
    };
  }
  sync() {
    const closed = new Promise((r) => (this.life.onClosed = () => r('closed')));
    return Promise.race([closed, this.service._exchange(this.files).then(() => 'ok')]);
  }
  /** As the app does: again with the next timer. */
  async syncUntilDone() {
    for (let i = 1; ; i++)
      try {
        return await this.sync();
      } catch (e) {
        if (i === 12) throw e;
        retries[e.name] = (retries[e.name] ?? 0) + 1;
        if (tool) await tool.settled();
        await wait(50 * i);
      }
  }
  async restart() {
    this.life.isOn = false;
    await close(this.app, true);
    await this.start();
  }
  async allRows() {
    await this.app.engine.flush();
    await this.app.rows.load('all');
    return new Map(this.app.rows.store.rows);
  }
}
const retries = {};

let bad = 0;
const complain = (text) => {
  bad++;
  if (bad < 12) out(text);
};
const guard = setTimeout(
  () => {
    out('TIMEOUT');
    process.exit(2);
  },
  1000 * Number(process.env.LIMIT ?? 540),
);
const devices = NAMES.map((n) => new Device(n));
for (const d of devices) await d.start(true);
for (const d of [...devices, ...devices]) {
  await d.syncUntilDone();
  if (tool) await tool.settled();
}
if (option('defect') === 'ignoresRevisions') cloud.ignoresRevisions = true;
const actions = makeActions(R);
const BAG =
  'addTask,addTask,addTask,addSub,title,title,notes,done,archive,archive,restore,editArchived,track,tags,addTag,addNote,updateNote,moveProject,addProject,toMain,toSub,moveInProject,deleteTask,undoDelete,planDay,deadline'.split(
    ',',
  );
const start = Date.now();
let together = 0;
let atOnce = 0;
for (let r = 1; r <= rounds; r++) {
  // Everybody adds a task, so that everybody has something to write, and often all of them
  // change the same one.
  for (const d of devices) add(d.app, `new ${r} ${d.name}`, { id: `r${r}${d.name}` });
  const shared =
    r > 1 && R() < 0.5 && devices[0].app.state().tasks.entities[`r${r - 1}A`];
  if (shared)
    for (const d of devices)
      if (d.app.state().tasks.entities[shared.id])
        d.app.dispatch(
          d.app.A.updateTask({
            task: {
              id: shared.id,
              changes:
                R() < 0.5 ? { title: `${d.name} ${r}` } : { notes: `${d.name} ${r}` },
            },
          }),
        );
  for (const d of devices)
    for (let k = Math.floor(R() * 3); k > 0; k--)
      await Promise.resolve(actions[BAG[Math.floor(R() * BAG.length)]](d.app)).catch(
        () => undefined,
      );
  // What exists before anybody syncs, put together by the kernel's own rule.
  const expected = new Map();
  for (const d of devices)
    for (const [id, row] of await d.allRows())
      expected.set(id, d.m.mergeRow(expected.get(id), row));
  if (option('fault')) {
    const d = devices[r % devices.length];
    d.armed = {
      kind: ['close', 'half', 'answer', 'limit'][Math.floor(r / devices.length) % 4],
      after: Math.floor(R() * 5),
    };
  }
  gate.close(r % 2 === 0);
  const from = Date.now();
  const results = await Promise.all(
    devices.map(async (d) => {
      await wait(R() * 15);
      return d.sync().catch((e) => {
        retries[e.name] = (retries[e.name] ?? 0) + 1;
        return e.name;
      });
    }),
  );
  gate.isOpen = true;
  if (Date.now() - from < 1000) together++;
  if (gate.together > 1) atOnce++;
  for (const d of devices) d.armed = undefined;
  for (const [i, d] of devices.entries()) if (results[i] === 'closed') await d.restart();
  for (let k = 0; k < (tool ? 3 : 2); k++)
    for (const d of devices) {
      if (tool) await tool.settled();
      await d
        .syncUntilDone()
        .catch((e) =>
          complain(
            `round ${r}, ${d.name} cannot sync: ${e.name} ${String(e.message).slice(0, 150)}`,
          ),
        );
    }
  if (tool) await tool.settled();
  for (const d of devices) {
    const rows = await d.allRows();
    const missing = [...expected]
      .filter(([id, row]) => d.m.isAhead(row, rows.get(id)))
      .map(([id]) => id);
    if (missing.length)
      complain(`round ${r}: ${d.name} lacks ${missing.length}: ${missing.slice(0, 3)}`);
    await d.app.handler.whenLocalOperationsSettled();
  }
  if (r % 5 === 0 || r === rounds)
    for (const d of devices.slice(1))
      for (const f of diff(...alike(view(devices[0].app), view(d.app))))
        if (!/\.archived:\w+\.(remindAt|parentId|subTaskIds|timeEstimate)/.test(f))
          complain(`round ${r}: A and ${d.name} differ ${f.slice(0, 200)}`);
  if (bad > 40) break;
  if (r % 20 === 0 || r === rounds) {
    // A new device knows only the files.
    const n = new Device(`N${r}`);
    await n.start(true);
    if (tool) await tool.settled();
    await n
      .syncUntilDone()
      .catch((e) =>
        complain(`round ${r}: a new device cannot join: ${e.name} ${e.message}`),
      );
    const rows = await n.allRows();
    const lost = [...expected].filter(([id, row]) => n.m.isAhead(row, rows.get(id)));
    if (lost.length)
      complain(
        `round ${r}: a new device lacks ${lost.length}: ${lost.slice(0, 3).map(([id]) => id)}`,
      );
    await close(n.app, true);
    if (tool) tool.folders.delete(n.name);
  }
}
const line = [
  kind,
  count,
  rounds,
  seed,
  option('fault') ? 'interrupted' : 'same moment',
  key ? 'encrypted' : 'plain',
  option('defect') || '',
  bad,
  together,
  tool ? '' : atOnce,
  JSON.stringify(hits).replaceAll(',', ' ').replaceAll('"', ''),
  JSON.stringify(retries).replaceAll(',', ' ').replaceAll('"', ''),
  overwritten,
  cloud ? cloud.count.refused : '',
  tool ? tool.conflicts : '',
  Math.round((Date.now() - start) / 1000),
].join(',');
if (option('csv')) {
  if (!existsSync(option('csv')))
    appendFileSync(
      option('csv'),
      'storage,devices,rounds,seed,test,encryption,planted fault,problems,rounds within a second,rounds with uploads at the same moment,faults that hit,syncs that had to be repeated,writes that another one replaced,refused writes,conflict copies,seconds\n',
    );
  appendFileSync(option('csv'), `${line}\n`);
}
out(line);
clearTimeout(guard);
process.exit(bad ? 1 : 0);
