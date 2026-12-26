// Plays one day: once on one device without sync, and once on several with it.
import { createAccount, Device } from './device.mjs';
import { look } from './view.mjs';

const DAY = 86_400_000;
const M = 60_000;
/** Verbs that make something. Its name is this argument. */
const MAKES = {
  add: 0,
  sub: 0,
  project: 0,
  newTag: 0,
  folder: 0,
  section: 0,
  board: 0,
  note: 0,
  repeat: 0,
  habit: 0,
  calendar: 0,
  takeEvent: 0,
  copy: 1,
  copyProject: 1,
  api: 3,
};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
export const parseTime = (text) => {
  const [, plus, h, m] = /^(?:([+-]\d+) )?(\d+):(\d+)$/.exec(text);
  return Number(plus ?? 0) * DAY + (Number(h) * 60 + Number(m)) * M;
};

/** What every account has on the evening before. */
export const WORLD = [
  ['project', 'Work'],
  ['project', 'Home'],
  ['project', 'Garden'],
  ['newTag', 'urgent'],
  ['newTag', 'phone'],
  ['newTag', 'errand'],
  ['add', 'Report', 'Work', { estimate: 60, notes: 'two pages' }],
  ['add', 'Budget', 'Work'],
  ['sub', 'Collect numbers', 'Budget', { estimate: 20 }],
  ['sub', 'Make table', 'Budget', { estimate: 30 }],
  ['add', 'Call Anna', 'Work', { tags: ['phone'] }],
  ['add', 'Slides', 'Work', { due: 1 }],
  ['add', 'Old idea', 'Work', { backlog: true }],
  ['add', 'Groceries', 'Home', { notes: 'milk' }],
  ['add', 'Fix bike', 'Home', { tags: ['errand'] }],
  ['add', 'Paint fence', 'Home'],
  ['add', 'Move house', 'Home'],
  ['sub', 'Boxes', 'Move house'],
  ['sub', 'Van', 'Move house'],
  ['add', 'Seeds', 'Garden'],
  ['add', 'Taxes', 'Home'],
  ['sub', 'Receipts', 'Taxes'],
  ['work', 'Receipts', 30],
  ['done', 'Receipts', 'Taxes'],
  ['archive', 'Taxes'],
  ['habit', 'Water'],
  ['note', 'Wifi', 'Home', 'wifi code 1234'],
  ['note', 'Ideas', 'Work', 'idea one'],
];

/**
 * @param o.fault 'lost' | 'closed' | 'skip:<n>' (a planted fault: step n isn't done)
 * @param o.clock { A: minutes }
 */
export const play = async (browser, app, dayScript, o = {}) => {
  const isAlone = !!o.isAlone;
  const steps = dayScript.steps.map(([t, d, verb, ...args]) => ({
    t: parseTime(t),
    d,
    verb,
    args,
  }));
  for (let i = 1; i < steps.length; i++)
    if (steps[i].t < steps[i - 1].t) throw new Error(`step ${i} goes back in time`);
  const last = steps.at(-1).t;
  // In the past, because today's server doesn't take what comes from the future.
  const midnight = new Date();
  midnight.setHours(0, 0, 0, 0);
  midnight.setDate(midnight.getDate() - Math.floor(last / DAY) - 3);
  const zero = midnight.getTime();
  // Clocks change in spring and autumn, so days are counted, not added up.
  const real = (t) => {
    const d = new Date(zero);
    d.setDate(d.getDate() + Math.floor(t / DAY));
    return d.getTime() + (t - Math.floor(t / DAY) * DAY);
  };
  const dateOf = (t) => Math.floor(t / DAY);

  const names = isAlone ? ['A'] : (dayScript.devices ?? ['A', 'B']);
  const devices = new Map();
  const ids = {};
  const couldnt = [];
  const log = [];
  let hits = 0;
  let seed = [...dayScript.id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) | 0, 7);
  const random = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  let isFaulty = false;
  let where = 'the start';

  const account =
    !isAlone &&
    (await createAccount(
      `referee-${dayScript.id}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    ));
  const isUp = (d) => d.isOpen && d.isOnline && !d.isAlone;
  let now = -DAY / 6; // eight in the evening before
  const make = async (name) => {
    const device = await Device.make(browser, name, {
      app: app.url,
      clockError: isAlone ? 0 : (o.clock?.[name] ?? 0) * M,
    });
    devices.set(name, device);
    device.seenDay = undefined;
    await device.open(real(now));
    if (!isAlone && name !== 'A') await device.connect(account);
    return device;
  };
  const sync = async (d, path) => {
    where = `${d.name} syncs (${path}) after: ${where.replace(/^.* after: /, '')}`;
    // The tab is closed while a request is on its way, and opened again.
    if (isFaulty && o.fault === 'closed' && random() < 0.15) {
      let isHit = false;
      const isUnderWay = new Promise((r) => {
        d.proxy.onRequest = () => ((isHit = true), r());
      });
      const running = d.sync(path).catch(() => undefined);
      await Promise.race([isUnderWay, running]);
      d.proxy.onRequest = undefined;
      if (isHit) {
        hits++;
        await wait(random() * 60);
        await d.page.close();
        d.isOpen = false;
        await running;
        await d.open(real(now));
        await d.firstSync();
        return;
      }
      await running;
      return;
    }
    await d.sync(path);
  };
  /** What a device does by itself on a new day comes about a second later. */
  const settleDay = async (d) => {
    const today = dateOf(now + d.error * 1);
    if (d.seenDay === today) return;
    const isNew = d.seenDay !== undefined || now >= 0;
    d.seenDay = today;
    if (!isNew) return;
    const expected = await d.page.evaluate(() => verbs.day(0));
    for (
      let i = 0;
      i < 40 && (await d.page.evaluate(() => verbs.today())) !== expected;
      i++
    )
      await wait(100);
    // Without a network the app waits eight seconds for its first sync before it makes the
    // day's repeating tasks.
    await wait(isAlone || d.isOnline ? 1700 : 10_000);
    if (isUp(d) && !isAlone) await sync(d, 'full');
    await wait(150);
  };
  const others = (d) => [...devices.values()].filter((x) => x !== d && isUp(x));
  /** News go to every device that is open and online, as over the WebSocket. */
  const spread = async (d) => {
    if (isAlone || !isUp(d)) return;
    await sync(d, 'upload');
    for (const x of others(d)) await sync(x, 'download');
  };
  const advance = async (t) => {
    now = Math.max(now, t);
    const open = [...devices.values()].filter((d) => d.isOpen);
    await Promise.all(open.map((d) => d.setTime(real(now))));
    await Promise.all(open.map((d) => d.page.evaluate(() => verbs.tick())));
    for (const d of open) await settleDay(d);
  };
  const act = async (d, verb, args) => {
    where = `${d.name} ${verb} ${args.filter((a) => typeof a === 'string').join(', ')}`;
    const result = await d.page.evaluate(
      ([known, v, a]) => verbs.run(known, v, a),
      [ids, verb, args],
    );
    if (result.gone)
      couldnt.push(
        `${d.name} ${verb} ${args.filter((a) => typeof a === 'string').join(', ')}: ${result.gone}`,
      );
    else if (verb in MAKES && result.made && args[MAKES[verb]]) {
      const name = args[MAKES[verb]];
      ids[name] ??= result.made;
    }
  };

  const limit = (o.limit ?? 600) * 1000;
  let timer;
  const isStuck = new Promise((_, no) => {
    timer = setTimeout(() => no(new Error(`stuck for good: ${where}`)), limit);
  });
  const go = async () => {
    const first = await make('A');
    for (const [verb, ...args] of dayScript.world ?? WORLD) await act(first, verb, args);
    for (const [verb, ...args] of dayScript.before ?? []) {
      now += M;
      await first.setTime(real(now));
      await act(first, verb, args);
    }
    if (!isAlone) {
      await first.connect(account, true);
      await first.sync();
      for (const name of names.filter((n) => n !== 'A' && !dayScript.later?.includes(n)))
        await (await make(name)).sync();
      await first.sync();
    }
    for (const d of devices.values()) d.errors.length = d.events.length = 0;
    isFaulty = true;
    if (o.fault === 'lost')
      for (const { proxy } of devices.values())
        proxy.loseAnswer = (req) =>
          req.method === 'POST' && random() < 0.15 && ++hits > 0;

    for (const [i, { t, d: name, verb, args }] of steps.entries()) {
      if (isAlone) {
        await advance(t);
        if (['offline', 'online', 'close', 'open', 'kill', 'sync', 'join'].includes(verb))
          continue;
        for (const [v, a] of verb === 'batch'
          ? args[0].map(([v, ...a]) => [v, a])
          : [[verb, args]])
          await act(devices.get('A'), v, a);
        continue;
      }
      if (verb === 'join') {
        await advance(t);
        await (await make(name)).sync();
        await settleDay(devices.get(name));
        for (const x of others(devices.get(name))) await sync(x, 'download');
        continue;
      }
      const d = devices.get(name);
      if (!d) throw new Error(`no device ${name}`);
      if (verb === 'open') now = Math.max(now, t);
      else await advance(t);
      if (verb === 'offline') {
        d.isOnline = false;
        d.proxy.isDown = true;
      } else if (verb === 'online') {
        d.isOnline = true;
        d.proxy.isDown = false;
        if (d.isOpen) await sync(d, 'full');
        for (const x of others(d)) await sync(x, 'download');
      } else if (verb === 'close') await d.shut();
      else if (verb === 'kill') await d.kill();
      else if (verb === 'open') {
        await d.open(real(now));
        // Without a network the app tries, too.
        await d.firstSync();
        await settleDay(d);
        for (const x of isUp(d) ? others(d) : []) await sync(x, 'download');
      } else if (verb === 'sync') await sync(d, 'full');
      else if (o.fault === `skip:${i}`)
        log.push(`planted: ${name} doesn't ${verb} ${args[0]}`);
      else {
        if (!d.isOpen) throw new Error(`step ${i}: ${name} is closed`);
        // An assistant does a lot before the app sends it.
        for (const [v, a] of verb === 'batch'
          ? args[0].map(([v, ...a]) => [v, a])
          : [[verb, args]])
          await act(d, v, a);
        await spread(d);
      }
    }

    // Everybody comes back, a new device joins, all are opened once more, and one more
    // change arrives. Some faults only show then.
    isFaulty = false;
    if (!isAlone) {
      for (const d of devices.values()) {
        d.proxy.loseAnswer = undefined;
        d.proxy.isDown = false;
        d.isOnline = true;
      }
      now += 5 * M;
      for (const d of devices.values())
        if (!d.isOpen) {
          await d.open(real(now));
          await d.firstSync();
        }
      await advance(now);
      const all = [...devices.values()];
      for (const d of [...all, ...all]) await d.sync();
      now += M;
      await (await make('New')).sync();
      for (const d of all) await d.sync();
      now += M;
      all.push(devices.get('New'));
      await Promise.all(
        all.map(async (d) => {
          await d.shut();
          await d.open(real(now));
        }),
      );
      for (const d of all) await d.firstSync();
      for (const d of [...all, ...all]) await d.sync();
    } else {
      await advance(now + 7 * M);
      await first.shut();
      await first.open(real(now));
    }
    now += M;
    await advance(now);
    await act(devices.get('A'), 'add', ['Last word', 'INBOX']);
    if (!isAlone)
      for (const d of ['A', ...devices.keys()].map((n) => devices.get(n))) await d.sync();

    const seen = {};
    for (const [name, { page }] of devices)
      seen[name] = look(await page.evaluate(() => verbs.snapshot()), ids, zero);
    return {
      seen,
      made: Object.keys(ids),
      couldnt,
      log,
      hits,
      events: [...devices.values()].flatMap((d) => d.events.map((e) => `${d.name} ${e}`)),
      errors: [...devices.values()].flatMap((d) => d.errors.map((e) => `${d.name} ${e}`)),
    };
  };
  try {
    return await Promise.race([go(), isStuck]);
  } finally {
    clearTimeout(timer);
    for (const d of devices.values()) await d.close().catch(() => undefined);
  }
};
