// Two versions of the app in one account: N is the newer one, O the older one, updated at
// the end. The newer one has `newer-app.patch`: a task field with a cell of its own
// (energy), one in a shared cell (doneMood, beside isDone), a new kind of entry (mood), a
// new value (priority "urgent") and another format (priority as an object).
//   node tools/field-sync/two-versions/play.mjs <out.jsonl> [--engines=today,field]
// The builds: .tmp/volder and .tmp/vnewer, each with fieldSyncBench and todaySyncBench.
import http from 'node:http';
import { appendFileSync, createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join } from 'node:path';
import { createAccount, Device, launch, ROOT } from '../lib/bench.mjs';

process.env.TZ ??= 'Europe/Berlin';
const [out, ...rest] = process.argv.slice(2);
const only = rest.find((a) => a.startsWith('--scene='))?.slice(8);
const builds = rest.find((a) => a.startsWith('--builds='))?.slice(9) ?? '.tmp/v';
const engines = (
  rest.find((a) => a.startsWith('--engines='))?.slice(10) ?? 'today,field'
).split(',');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const BUILDS = { today: 'todaySyncBench', field: 'fieldSyncBench' };

/** An address of its own per device, so that its data survives the update of the app. */
const serve = (engine, version) =>
  new Promise((done) => {
    const app = { version };
    const server = http.createServer((req, res) => {
      const dir = join(ROOT, `${builds}${app.version}`, BUILDS[engine], 'browser');
      const path = join(dir, new URL(req.url, 'http://x').pathname);
      const isFile = existsSync(path) && statSync(path).isFile();
      if (!isFile && extname(path)) return void res.writeHead(404).end();
      const file = isFile ? path : join(dir, 'index.html');
      res.writeHead(200, {
        'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
        'Cache-Control': 'no-store',
      });
      createReadStream(file).pipe(res);
    });
    server.listen(0, '127.0.0.1', () =>
      done(Object.assign(app, { url: `http://localhost:${server.address().port}` })),
    );
  });

const browser = await launch();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const midnight = new Date().setHours(0, 0, 0, 0);

class Player {
  constructor(engine) {
    this.engine = engine;
  }
  async open(name, version) {
    const app = await serve(this.engine, version);
    const device = await Device.open(browser, name, { app: app.url, dayStart: midnight });
    return Object.assign(device, { app });
  }
  async update(device) {
    // The state is saved a moment after the last change, and when the page is left.
    await wait(6000);
    device.app.version = 'newer';
    await device.restart();
  }
}
const act = (device, a) => device.page.evaluate((x) => bench.act({ t: 1, act: x }), a);
const change = (device, id, changes) =>
  device.page.evaluate(
    async ([i, c]) => {
      await bench._player.harness.dispatch({
        type: '[Task Shared] updateTask',
        task: { id: i, changes: c },
        meta: { isPersistent: true, entityType: 'TASK', entityId: i, opType: 'UPD' },
      });
      await bench.flush();
    },
    [id, changes],
  );
const mood = (device, m) =>
  device.page.evaluate(async (x) => {
    await bench._player.harness.dispatch({
      type: '[Mood] Upsert Mood',
      mood: x,
      meta: { isPersistent: true, entityType: 'MOOD', entityId: x.id, opType: 'UPD' },
    });
    await bench.flush();
  }, m);

/** What the device shows: tasks in the list and in the archive, and moods. */
const look = (device) =>
  device.page.evaluate(async () => {
    await bench.flush();
    const kept = bench.backup;
    await bench._player.harness.backup();
    const { data } = JSON.parse(bench.backup);
    bench.backup = kept;
    const shown = {};
    const add = (tasks, place) => {
      for (const id of tasks?.ids ?? []) {
        const { title, energy, doneMood, priority, isDone } = tasks.entities[id];
        if (/^t_/.test(id))
          shown[id] = { place, title, energy, doneMood, priority, isDone };
      }
    };
    add(data.task, 'list');
    add(data.archiveYoung.task, 'archive');
    add(data.archiveOld.task, 'archive');
    for (const id of data.mood?.ids ?? []) shown[id] = data.mood.entities[id];
    return JSON.parse(JSON.stringify(shown));
  });

/** What the newer app wrote, and what each device should still show of it. */
const EXPECTED = {
  t_title: { energy: 'high' },
  t_archived: { energy: 'high' },
  t_back: { energy: 'high' },
  t_shared: { doneMood: 'proud' },
  t_value: { priority: 'urgent' },
  t_format: { priority: { level: 2 } },
  m_1: { level: 4 },
};
/** What the older app did. */
const DONE_BY_OLDER = {
  t_title: { title: 'changed by the older app' },
  t_archived: { place: 'archive' },
  t_back: { place: 'list' },
  t_shared: { isDone: true },
  t_value: { title: 'changed by the older app' },
  t_format: { title: 'changed by the older app' },
};
/** Tasks whose new value isn't written in this scene, see SCENES. */
let left = [];
const missing = (shown, expected) =>
  Object.entries(expected).flatMap(([id, fields]) =>
    Object.entries(fields)
      .filter(([f]) => !(f === 'priority' && left.includes(id)))
      .filter(([f, v]) => JSON.stringify(shown[id]?.[f]) !== JSON.stringify(v))
      .map(([f]) => `${id}.${f} = ${JSON.stringify(shown[id]?.[f]) ?? 'nothing'}`),
  );

const report = (engine, scene, step, shown, extra = {}) => {
  const row = {
    engine,
    scene,
    step,
    lostOfNewer: missing(shown, EXPECTED),
    lostOfOlder: missing(shown, DONE_BY_OLDER),
    ...extra,
  };
  appendFileSync(out, `${JSON.stringify(row)}\n`);
  console.log(
    `${engine} | ${scene} | ${step}: newer's work missing ${row.lostOfNewer.length}, older's ${row.lostOfOlder.length}`,
    row.lostOfNewer.join('; '),
    row.lostOfOlder.join('; '),
    extra.problems?.length ? JSON.stringify(extra.problems) : '',
  );
};
const problemsOf = (d) => [
  ...d.events,
  ...new Set(d.errors.filter((e) => !/404/.test(e))),
];

const SCENES = {
  /** The older app changes, archives and restores, then it's updated. */
  everyday: async (o) => {
    for (const id of ['t_title', 't_value', 't_format'])
      await change(o, id, { title: 'changed by the older app' });
    await act(o, { k: 'archiveOne', id: 't_archived' });
    await act(o, { k: 'archiveOne', id: 't_back' });
    await o.sync();
    await act(o, { k: 'unarchive', id: 't_back' });
    // The day on which it was finished is corrected.
    await change(o, 't_shared', { doneOn: Date.now() - 86_400_000 });
  },
  /** The same, and then so many changes that today's sync tidies up its log. */
  busy: async (o) => {
    await SCENES.everyday(o);
    for (let i = 0; i < 520; i++) await change(o, 't_title', { notes: `note ${i}` });
    await wait(4000);
  },
  /** The same, and then a backup is made and restored on the older app. */
  backup: async (o) => {
    await SCENES.everyday(o);
    await o.sync();
    await act(o, { k: 'backup' });
    await act(o, { k: 'restore' });
  },
  /** The same, and then the older app writes everything again, as "use this device's data". */
  replace: async (o) => {
    await SCENES.everyday(o);
    await o.sync();
    await o.page.evaluate(() => globalThis.fieldSync?.claimAll());
  },
};

for (const engine of engines)
  for (const [scene, play] of Object.entries(SCENES)) {
    if (only && only !== scene) continue;
    if (scene === 'replace' && engine === 'today') continue;
    // A backup with a value that the older app doesn't know can't be read by it at all.
    left = scene === 'backup' ? ['t_value', 't_format'] : [];
    const player = new Player(engine);
    const devices = [];
    try {
      const account = await createAccount(`two-${engine}-${scene}-${Date.now()}`);
      const n = await player.open('N', 'newer');
      const o = await player.open('O', 'older');
      devices.push(n, o);
      await n.connect(account);
      await n.sync();
      for (const id of Object.keys(EXPECTED).filter((x) => x.startsWith('t_')))
        await act(n, { k: 'add', id, title: id, projectId: 'INBOX_PROJECT' });
      await n.sync();
      await o.connect(account);
      await o.sync();
      // ---- the newer app writes what the older one doesn't know
      for (const id of ['t_title', 't_archived', 't_back'])
        await change(n, id, { energy: 'high' });
      await change(n, 't_shared', {
        isDone: true,
        doneOn: Date.now(),
        doneMood: 'proud',
      });
      if (!left.length) {
        await change(n, 't_value', { priority: 'urgent' });
        await change(n, 't_format', { priority: { level: 2 } });
      }
      await mood(n, { id: 'm_1', title: 'fine', level: 4 });
      await n.sync();
      const result = await o.sync();
      const before = await look(o);
      report(engine, scene, 'older app, after the news', before, {
        shows: before,
        syncResult: result,
        problems: problemsOf(o),
      });
      await play(o);
      await o.sync();
      await n.sync();
      await o.sync();
      await o.restart();
      await o.sync();
      report(engine, scene, 'older app, restarted', await look(o), {
        problems: problemsOf(o),
      });
      report(engine, scene, 'newer app', await look(n), { problems: problemsOf(n) });
      const fresh = await player.open('F', 'newer');
      devices.push(fresh);
      await fresh.connect(account);
      await fresh.sync();
      report(engine, scene, 'a new device with the newer app', await look(fresh), {
        problems: problemsOf(fresh),
      });
      // ---- the older app is updated
      o.events = [];
      o.errors = [];
      await player.update(o);
      report(engine, scene, 'updated, first start, no sync', await look(o), {
        problems: problemsOf(o),
      });
      // The archive is brought up to date after the start.
      await wait(3000);
      report(engine, scene, 'updated, 3 s later, no sync', await look(o));
      await change(o, 't_title', { notes: 'after the update' });
      await o.sync();
      report(engine, scene, 'updated, after a change and a sync', await look(o));
      await n.sync();
      await change(n, 't_value', { notes: 'news' });
      await n.sync();
      await o.sync();
      report(engine, scene, 'updated, after news from elsewhere', await look(o), {
        problems: problemsOf(o),
        ...(engine === 'field'
          ? { jumps: await o.page.evaluate(() => fieldSync.check()) }
          : {}),
      });
      await n.sync();
      report(engine, scene, 'newer app, at the end', await look(n));
    } catch (e) {
      const row = { engine, scene, error: String(e?.stack ?? e).slice(0, 700) };
      appendFileSync(out, `${JSON.stringify(row)}\n`);
      console.log(row.error);
    } finally {
      for (const device of devices) await device.close();
    }
  }
await browser.close();
process.exit(0);
