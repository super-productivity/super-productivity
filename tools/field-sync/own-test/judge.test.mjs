// node --test tools/field-sync/own-test/judge.test.mjs
// Two devices over 30 days that agree. Then one thing is damaged or odd, and the judge has to
// say so, or has to know better.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { judge, seal } from './judge.mjs';
import { compareBackups } from './compare-backup.mjs';
import { swapColours } from './brand.mjs';
import { deflateSync, inflateSync } from 'node:zlib';

const MIN = 60_000;
const DAY = 24 * 60 * MIN;
const T0 = Date.parse('2027-01-01T08:00:00Z');
const at = (day, minute = 0) => T0 + day * DAY + minute * MIN;

/** The account at the start, and what each device noted after that. */
const world = () => {
  const start = {
    'task:quiet': { title: 'Quiet', home: 'p' },
    'task:milk': { title: 'Milk', home: 'p', 'time@d1': 600_000 },
    'task:anna': { title: 'Anna', home: 'p', plan: '{"day":"2027-01-05"}' },
    'task:old': { title: 'Old', home: 'p' },
    'project:p': { title: 'Home' },
  };
  const now = {
    'task:quiet': start['task:quiet'],
    'task:milk': { title: 'Oat milk', home: 'p', notes: 'two', 'time@d1': 900_000 },
    'task:anna': { ...start['task:anna'], plan: '{"day":"2027-01-20"}', done: 'done' },
    'task:new': { title: 'New', home: 'p' },
    'project:p': start['project:p'],
  };
  const device = (name, notes) => ({
    format: 1,
    device: { id: name, name, system: 'Test', version: '1' },
    savedAt: at(30, 5),
    head: {
      startedAt: at(0),
      begins: { at: at(0), why: name === 'computer' ? 'replaced' : 'joined' },
      starts: [],
      problems: [],
      receivedUpTo: at(30),
      sentUpTo: at(30),
    },
    unsent: 0,
    screen: [],
    lost: [],
    start: Object.fromEntries(Object.entries(start).map(([k, f]) => [k, seal(f)])),
    notes,
    entries: structuredClone(now),
  });
  const entry = (key, since, facts) => ({ since, base: start[key], facts });
  return {
    computer: device('computer', {
      'task:milk': entry('task:milk', at(1), {
        title: { by: [at(1), 'Oat milk'] },
        'time@d1': { added: 200_000 },
      }),
      'task:anna': entry('task:anna', at(2), {
        plan: { by: [at(2), '{"day":"2027-01-10"}'] },
      }),
      'task:old': entry('task:old', at(9), { there: { by: [at(9)] } }),
      'task:new': {
        since: at(3),
        facts: {
          there: { by: [at(3), 'yes'] },
          title: { by: [at(3), 'New'] },
          home: { by: [at(3), 'p'] },
        },
      },
    }),
    phone: device('phone', {
      'task:milk': entry('task:milk', at(1, 5), {
        notes: { by: [at(1, 5), 'two'] },
        'time@d1': { added: 100_000 },
      }),
      'task:anna': entry('task:anna', at(4), {
        plan: { by: [at(20), '{"day":"2027-01-20"}'] },
        done: { by: [at(29), 'done'] },
      }),
    }),
  };
};
const look = (change = () => {}) => {
  const w = world();
  change(w);
  return judge(Object.values(w));
};
const texts = ({ problems }) => problems.map((p) => `${p.device}: ${p.entry} ${p.text}`);

test('two devices that agree after 30 days', () => {
  assert.deepEqual(texts(look()), []);
});

const FAULTS = {
  'an older plan won': [
    (w) => (w.computer.entries['task:anna'].plan = '{"day":"2027-01-10"}'),
    /computer: Task "Anna" the plan was changed on phone, but the older one from computer is shown/,
  ],
  'a note is gone': [
    (w) => delete w.computer.entries['task:milk'].notes,
    /computer: Task "Oat milk" the notes was changed on phone/,
  ],
  'a task is missing': [
    (w) => delete w.phone.entries['task:new'],
    /phone: Task "New" is missing, and nobody deleted it/,
  ],
  'a deleted task is back': [
    (w) => (w.phone.entries['task:old'] = { title: 'Old', home: 'p' }),
    /phone: Task "Old" is back/,
  ],
  'five minutes are gone': [
    (w) => (w.phone.entries['task:milk']['time@d1'] -= 300_000),
    /phone: .* tracked time on d1 is 10 min, but 15 min were counted/,
  ],
  'five minutes were counted twice': [
    (w) => (w.phone.entries['task:milk']['time@d1'] += 300_000),
    /tracked time on d1 is 20 min/,
  ],
  'something nobody touched is different': [
    (w) => (w.phone.entries['task:quiet'].title = 'x'),
    /phone: Task "Quiet" is different than at the start/,
  ],
  'something nobody touched is missing': [
    (w) => delete w.phone.entries['task:quiet'],
    /phone: .* is missing, and nobody touched it/,
  ],
  'a field nobody touched of a task that somebody did': [
    (w) => delete w.phone.entries['task:anna'].title,
    /"title" |the title is different now, and nobody changed it/,
  ],
  'something came from nowhere': [
    (w) => (w.phone.entries['task:ghost'] = { title: 'Ghost' }),
    /Ghost" is here, and nobody added it/,
  ],
  'a task in no list': [
    (w) => w.phone.lost.push('milk'),
    /phone: Task "Oat milk" is in no list/,
  ],
  'the screen and the rows differ': [
    (w) => w.phone.screen.push('task.title (task:milk title): "a" | "b"'),
    /the screen shows something else/,
  ],
};
for (const [name, [plant, expected]] of Object.entries(FAULTS))
  test(`is noticed: ${name}`, () =>
    assert.match(texts(look(plant)).join('\n'), expected));

const EXCUSES = {
  'a device that has not synced for a week': (w) => {
    w.computer.head.receivedUpTo = at(19);
    w.computer.entries['task:anna'].plan = '{"day":"2027-01-10"}';
    delete w.computer.entries['task:anna'].done;
  },
  'a change that has not been sent yet': (w) => {
    w.phone.head.sentUpTo = at(28);
    w.phone.unsent = 1;
    delete w.computer.entries['task:anna'].done;
  },
  'the same field within seconds on both': (w) => {
    w.computer.notes['task:anna'].facts.plan.by = [at(20) - 4000, '{"day":"2027-01-19"}'];
    for (const d of Object.values(w))
      d.entries['task:anna'].plan = '{"day":"2027-01-19"}';
  },
  'a value that the app set by itself': (w) => {
    w.computer.notes['task:anna'].facts.plan.app = ['{"day":"2027-01-21"}'];
    for (const d of Object.values(w))
      d.entries['task:anna'].plan = '{"day":"2027-01-21"}';
  },
  'an archived task reads as done and without a plan': (w) => {
    w.computer.notes['task:anna'].facts.place = { by: [at(29, 5), 'archive'] };
    for (const d of Object.values(w)) {
      delete d.entries['task:anna'].plan;
      d.entries['task:anna'].place = 'archive';
    }
  },
  'two tasks that were put into each other': (w) => {
    w.computer.notes['task:anna'].facts.home = { by: [at(5), 'in milk'] };
    w.phone.notes['task:milk'].facts.home = { by: [at(5, 1), 'in anna'] };
  },
  'seconds that a clock and a restart cost': (w) =>
    (w.phone.entries['task:milk']['time@d1'] -= 1500),
  'notes from before a backup was put in': (w) => {
    w.computer.head.begins.at = at(10);
    w.phone.notes['task:quiet'] = {
      since: at(5),
      base: {},
      facts: { title: { by: [at(5), 'thrown away'] } },
    };
    delete w.computer.notes['task:milk'];
    delete w.computer.notes['task:old'];
    delete w.computer.notes['task:new'];
    delete w.phone.notes['task:milk'];
    for (const [k, f] of Object.entries(w.computer.entries))
      w.computer.start[k] = seal(f);
    delete w.computer.start['task:old'];
    w.phone.entries = structuredClone(w.computer.entries);
  },
};
for (const [name, change] of Object.entries(EXCUSES))
  test(`is no alarm: ${name}`, () => assert.deepEqual(texts(look(change)), []));

test('a clock that was off is a hint and no alarm', () => {
  const result = look((w) => {
    w.computer.notes['task:anna'].facts.plan.isClockUnsure = true;
    for (const d of Object.values(w))
      d.entries['task:anna'].plan = '{"day":"2027-01-10"}';
  });
  assert.deepEqual(texts(result), []);
  assert.match(result.hints[0].text, /clock/);
});

test('the newest diary of a device counts', () => {
  const [w, older] = [world(), world()];
  older.phone.savedAt -= DAY;
  older.phone.entries = {};
  assert.deepEqual(texts(judge([w.computer, older.phone, w.phone])), []);
});

test('a backup that lost something is noticed, without its content', () => {
  const task = (id, more = {}) => ({
    id,
    title: 'secret',
    subTaskIds: [],
    timeSpentOnDay: {},
    ...more,
  });
  const backup = (...tasks) => ({
    data: {
      task: { ids: [], entities: Object.fromEntries(tasks.map((t) => [t.id, t])) },
    },
  });
  const a = backup(
    task('a', { notes: 'secret', timeSpentOnDay: { d: 1000 } }),
    task('b'),
  );
  assert.deepEqual(compareBackups(a, structuredClone(a)).differences, []);
  const { differences, tracked } = compareBackups(a, backup(task('a', { plannedAt: 1 })));
  assert.deepEqual(
    differences
      .filter((d) => !d.why)
      .map((d) => `${d.field}: ${d.how}`)
      .sort(),
    [
      'task.notes: empty now',
      'task.plannedAt (old field): was empty',
      'task.timeSpentOnDay: empty now',
      'task: missing',
    ],
  );
  assert.deepEqual(tracked, [1000, 0]);
  assert.ok(!JSON.stringify(differences).includes('secret'));
});

test('a picture changes its colours and stays a picture', () => {
  const chunk = (type, data) => {
    const out = Buffer.alloc(data.length + 12);
    out.writeUInt32BE(data.length, 0);
    out.write(type, 4, 'latin1');
    data.copy(out, 8);
    return out;
  };
  const head = Buffer.from([0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
  const png = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]),
    chunk('IHDR', head),
    chunk('IDAT', deflateSync(Buffer.from([0, 10, 20, 30, 255]))),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  const out = swapColours(png);
  const from = out.indexOf('IDAT') + 4;
  const size = out.readUInt32BE(from - 8);
  assert.deepEqual(
    [...inflateSync(out.subarray(from, from + size))],
    [0, 30, 20, 10, 255],
  );
  // Twice is as before.
  assert.deepEqual(swapColours(swapColours(out)), out);
});
