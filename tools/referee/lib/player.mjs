// Plays one day: once on one device without sync, and once on several with it.
import { createAccount, Device } from './device.mjs';
import { MailboxDevice, reachBox } from './mailbox-device.mjs';
import { McpDevice } from './mcp-device.mjs';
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
    if (o.isMailbox && !isAlone && /^M/.test(name)) {
      const d = await MailboxDevice.add(name, devices.get('A'), real(now));
      devices.set(name, d);
      return d;
    }
    if (o.isMcp && /^M/.test(name)) {
      const d = await McpDevice.make(name, account, real(now));
      devices.set(name, d);
      return d;
    }
    const device = await Device.make(browser, name, {
      // `--mixed=B:<folder>`: this device has another version of the app.
      app: (o.apps?.[name] ?? app).url,
      clockError: isAlone ? 0 : (o.clock?.[name] ?? 0) * M,
    });
    devices.set(name, device);
    if (o.isMailbox && !isAlone) await reachBox(device);
    device.seenDay = undefined;
    await device.open(real(now));
    if (!isAlone && name !== 'A') await device.connect(account);
    return device;
  };
  const sync = async (d, path = 'full') => {
    // It takes in what is new with every call, and sends what it did.
    if (d.isMcp) return;
    if (o.isMailbox && !isAlone) {
      // The app also syncs by itself for the assistant. One at a time.
      for (let i = 0; i < 12; i++) {
        await d.page.evaluate(() => referee.get('mailbox')._busy).catch(() => undefined);
        if ((await d.sync(path)) !== 'HANDLED_ERROR' || !d.isOnline) return;
        d.events.pop();
        await wait(300);
      }
      d.events.push('sync stayed busy');
      return;
    }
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
  /** Whoever opens the app or gets a network back lets it finish what waits for it. */
  const letMailboxWork = async () => {
    const assistants = [...devices.values()].filter((d) => d.isMailbox);
    if (!assistants.length || ![...devices.values()].some((d) => !d.isMcp && isUp(d)))
      return;
    for (let i = 0; i < 80; i++) {
      if (!(await assistants[0].waiting()).length) break;
      if (i === 79)
        assistants[0].errors.push('requests still wait although an app is open');
      await wait(400);
    }
    for (const d of [...devices.values()].filter((x) => !x.isMcp && isUp(x)))
      await sync(d, 'full');
  };
  const settleDay = async (d) => {
    if (d.isMcp) return;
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
    await Promise.all(
      open.filter((d) => !d.isMcp).map((d) => d.page.evaluate(() => verbs.tick())),
    );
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
      await sync(first);
      for (const name of names.filter((n) => n !== 'A' && !dayScript.later?.includes(n)))
        await sync(await make(name));
      await sync(first);
      if (o.isMailbox) for (const d of devices.values()) await sync(d, 'full');
    }
    for (const d of devices.values()) d.errors.length = d.events.length = 0;
    isFaulty = true;
    if (o.fault === 'lost')
      for (const { proxy } of devices.values())
        proxy.loseAnswer = (req) =>
          req.method === 'POST' && random() < 0.15 && ++hits > 0;

    for (const [i, step] of steps.entries()) {
      const { t, d: name, verb } = step;
      let { args } = step;
      if (isAlone) {
        await advance(t);
        if (
          [
            'offline',
            'online',
            'close',
            'open',
            'kill',
            'openAndKill',
            'sync',
            'join',
          ].includes(verb)
        )
          continue;
        if (verb === 'together')
          args = Object.values(args[0])
            .flat()
            .flatMap((x) => (x[0] === 'batch' ? x[1] : [x]));
        else if (verb === 'cutOff') args = args[1];
        if (verb === 'together' || verb === 'cutOff') {
          for (const [v, ...a] of args) await act(devices.get('A'), v, a);
          continue;
        }
        for (const [v, a] of verb === 'batch'
          ? args[0].map(([v, ...a]) => [v, a])
          : [[verb, args]])
          await act(devices.get('A'), v, a);
        continue;
      }
      if (verb === 'join') {
        await advance(t);
        await sync(await make(name));
        await settleDay(devices.get(name));
        for (const x of others(devices.get(name))) await sync(x, 'download');
        continue;
      }
      const d = devices.get(name);
      if (!d) throw new Error(`no device ${name}`);
      if (verb === 'open' || verb === 'openAndKill') now = Math.max(now, t);
      else await advance(t);
      // The app leaves a new copy at most once a minute. In the day that is played minutes have
      // passed since the last change, in real time only a moment.
      if (o.isMailbox && ['offline', 'close'].includes(verb) && !d.isMcp && isUp(d))
        await d.page.evaluate(() => referee.get('mailbox').leaveCopy());
      if (verb === 'offline') {
        d.isOnline = false;
        d.proxy.isDown = true;
        d.cutBox?.();
      } else if (verb === 'online') {
        d.isOnline = true;
        d.proxy.isDown = false;
        if (d.isOpen) await sync(d, 'full');
        await letMailboxWork();
        for (const x of others(d)) await sync(x, 'download');
      } else if (verb === 'close') await d.shut();
      else if (verb === 'kill') await d.kill();
      else if (verb === 'open') {
        await d.open(real(now));
        // Without a network the app tries, too.
        await d.firstSync();
        await settleDay(d);
        await letMailboxWork();
        for (const x of isUp(d) ? others(d) : []) await sync(x, 'download');
      } else if (verb === 'openAndKill') {
        // It starts, syncs, carries out what waits, and loses its power so many ms later.
        await d.open(real(now));
        const running = d.firstSync().catch(() => undefined);
        // A number: ms after its start. 'claim:80': 80 ms after it took the requests.
        if (typeof args[0] === 'string') {
          const [what, ms] = args[0].split(':');
          const isThere = await Promise.race([
            new Promise((done) => {
              // 'report': the first report after it took the requests, not the copy before.
              let hasTaken = false;
              d.onBox = (url) => {
                if (url.endsWith('claim')) hasTaken = true;
                if (
                  what === 'report'
                    ? hasTaken && url.endsWith('done')
                    : url.endsWith(what)
                )
                  done(true);
              };
            }),
            wait(25_000),
          ]);
          d.onBox = undefined;
          if (!isThere) log.push(`never came to ${what}`);
          await wait(Number(ms));
        } else await wait(args[0]);
        await d.kill();
        await running;
        const m = [...devices.values()].find((x) => x.isMailbox);
        if (m)
          log.push(
            `after the kill: ${(await m.waiting()).map((w) => `${w.tool}${w.isBegun ? ' begun' : ''}`).join(', ') || 'nothing waits'}`,
          );
      } else if (verb === 'sync') await sync(d, 'full');
      else if (o.fault === `skip:${i}`)
        log.push(`planted: ${name} doesn't ${verb} ${args[0]}`);
      else {
        if (!d.isOpen) throw new Error(`step ${i}: ${name} is closed`);
        const one = async (x, todo) => {
          if (x.isMcp) {
            await x.lookAtTags(todo, ids);
            couldnt.push(...(await x.run(todo, ids)));
          } else {
            for (const [v, ...a] of todo) await act(x, v, a);
            if (isUp(x)) await sync(x, 'upload');
          }
        };
        // Several devices at the same moment, each with its own steps, and each sends them.
        if (verb === 'together') {
          await Promise.all(
            Object.entries(args[0]).map(async ([n, todo]) => {
              for (const x of todo)
                await one(devices.get(n), x[0] === 'batch' ? x[1] : [x]);
            }),
          );
          for (const x of [...devices.values()].filter(isUp)) await sync(x, 'full');
          continue;
        }
        // It ends without a warning so many ms after it began, and is started again.
        if (verb === 'cutOff') {
          const running = one(d, args[1]).catch((e) =>
            couldnt.push(`${name}: ${String(e).slice(0, 90)}`),
          );
          await wait(args[0]);
          await d.kill();
          await running;
          await d.open(real(now));
          await d.firstSync();
          for (const x of others(d)) await sync(x, 'download');
          continue;
        }
        const list = verb === 'batch' ? args[0] : [[verb, ...args]];
        if (d.isMcp) {
          where = `${name} calls the MCP: ${list[0].slice(0, 3).join(' ')}`;
          await d.lookAtTags(list, ids);
          couldnt.push(...(await d.run(list, ids)));
          for (const x of others(d)) await sync(x, 'download');
          continue;
        }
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
      for (const d of [...all, ...all]) await sync(d);
      now += M;
      await sync(await make('New'));
      for (const d of all) await sync(d);
      now += M;
      all.push(devices.get('New'));
      await Promise.all(
        all.map(async (d) => {
          await d.shut();
          await d.open(real(now));
        }),
      );
      for (const d of all) await d.firstSync();
      for (const d of [...all, ...all]) await sync(d);
    } else {
      await advance(now + 7 * M);
      await first.shut();
      await first.open(real(now));
    }
    await letMailboxWork();
    now += M;
    await advance(now);
    await act(devices.get('A'), 'add', ['Last word', 'INBOX']);
    if (!isAlone)
      for (const d of ['A', ...devices.keys()].map((n) => devices.get(n))) await sync(d);

    const lookAtAll = async () => {
      const seen = {};
      for (const [name, d] of devices) {
        if (d.isMailbox) continue;
        const { page } = d;
        seen[name] = look(
          await (d.isMcp ? d.snapshot() : page.evaluate(() => verbs.snapshot())),
          ids,
          zero,
        );
      }
      return seen;
    };
    const seen = await lookAtAll();
    // `--update`: the devices with another version get the newest one, and all sync.
    let updated;
    if (!isAlone && o.update) {
      const main = (d) =>
        d.page.evaluate(() => document.querySelector('script[src*=main]')?.src);
      now += M;
      for (const [name, d] of devices) {
        if (!o.apps?.[name]) continue;
        const before = await main(d);
        await d.shut();
        o.apps[name].use(o.update);
        await d.open(real(now));
        if ((await main(d)) === before) throw new Error('the update did not arrive');
        await d.firstSync();
      }
      for (const d of [...devices.values(), ...devices.values()]) await sync(d);
      updated = await lookAtAll();
    }
    return {
      seen,
      updated,
      made: Object.keys(ids),
      told: [...devices.values()].flatMap((d) => d.told ?? []),
      beliefs: Object.fromEntries(
        await Promise.all(
          [...devices.values()]
            .filter((d) => d.isMailbox)
            .map(async (d) => [d.name, await d.believes(ids)]),
        ),
      ),
      calls: [...devices.values()].flatMap((d) => d.calls ?? []),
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
    for (const d of devices.values()) {
      d.closeBox?.();
      await d.close().catch(() => undefined);
    }
  }
};
