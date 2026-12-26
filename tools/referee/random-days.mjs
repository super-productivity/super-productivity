// Random days, to attack a way: nobody wrote down what is right for each of them. They only
// ask that all devices agree, that everything can be found somewhere, that the app goes on,
// and that nothing is missing that nobody deleted.
//   node tools/referee/play.mjs out.jsonl --file=$PWD/tools/referee/random-days.mjs …
//   SEEDS=1-20 STEPS=45 in the environment
const [from, to = from] = (process.env.SEEDS ?? '1-10').split('-').map(Number);
const N = Number(process.env.STEPS ?? 45);
const randomOf = (seed) => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const make = (seed) => {
  const random = randomOf(seed * 7919);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const devices = seed % 3 ? ['A', 'B'] : ['A', 'B', 'C'];
  const tasks = [
    'Report',
    'Budget',
    'Collect numbers',
    'Make table',
    'Call Anna',
    'Slides',
    'Old idea',
    'Groceries',
    'Fix bike',
    'Paint fence',
    'Move house',
    'Boxes',
    'Van',
    'Seeds',
    'Taxes',
    'Receipts',
  ];
  // A few are used again and again, so that the devices meet.
  const hot = Array.from({ length: 5 }, () => pick(tasks));
  const task = () => (random() < 0.65 ? pick(hot) : pick(tasks));
  const projects = ['Work', 'Home', 'Garden', 'INBOX'];
  const removed = new Set();
  const made = [];
  const state = Object.fromEntries(
    devices.map((d) => [d, { isOpen: true, isOnline: true }]),
  );
  const steps = [];
  let undo = false;
  let t = 9 * 60;
  const clock = () =>
    `${t >= 1440 ? `+${Math.floor(t / 1440)} ` : ''}${String(Math.floor((t % 1440) / 60)).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
  const kinds = [
    [
      3,
      (d) => {
        const n = `New ${made.length + 1}`;
        made.push([n]);
        hot[Math.floor(random() * 5)] = n;
        tasks.push(n);
        return ['add', n, pick(projects.slice(0, 3))];
      },
    ],
    [
      4,
      () => {
        const n = `Sub ${made.length + 1}`;
        const p = task();
        made.push([n, p]);
        tasks.push(n);
        return ['sub', n, p];
      },
    ],
    [3, () => ['rename', task(), `title ${steps.length}`]],
    [2, () => ['notes', task(), `notes ${steps.length}`]],
    [3, () => ['work', task(), 5 + Math.floor(random() * 30)]],
    [4, () => ['done', task()]],
    [2, () => ['undone', task()]],
    [5, () => ['putAway', task()]],
    [4, () => ['restore', task()]],
    [4, () => ['toSub', task(), task()]],
    [4, () => ['toMain', task()]],
    [3, () => ['moveSub', task(), task()]],
    [3, () => ['move', task(), pick(projects)]],
    [
      2,
      () => {
        const n = task();
        if (random() < 0.7) removed.add(n);
        else undo = true;
        return ['remove', n];
      },
    ],
    [2, () => ['plan', task(), Math.floor(random() * 4)]],
    [1, () => ['toBacklog', task()]],
    [1, () => ['toList', task()]],
    [1, () => ['tag', task(), pick(['urgent', 'phone', 'errand'])]],
    [1, () => ['count', 'Water']],
    [1, () => ['finishDay']],
  ];
  const sum = kinds.reduce((n, [w]) => n + w, 0);
  while (steps.length < N) {
    t += random() < 0.06 ? 600 : 1 + Math.floor(random() * 12);
    const d = pick(devices);
    const s = state[d];
    const r = random();
    if (r < 0.1) {
      s.isOnline = !s.isOnline;
      steps.push([clock(), d, s.isOnline ? 'online' : 'offline']);
      continue;
    }
    if (!s.isOpen) {
      s.isOpen = true;
      steps.push([clock(), d, 'open']);
      continue;
    }
    if (r < 0.15) {
      s.isOpen = false;
      steps.push([clock(), d, random() < 0.5 ? 'kill' : 'close']);
      continue;
    }
    let roll = random() * sum;
    const [, fn] = kinds.find(([w]) => (roll -= w) < 0);
    const step = fn(d);
    steps.push([clock(), d, ...step]);
    // Undo is only offered right after it.
    if (undo) steps.push([clock(), d, 'undoRemove']);
    undo = false;
  }
  // Whoever may have been under a task that was deleted can be gone with it.
  const parents = [
    ['Collect numbers', 'Budget'],
    ['Make table', 'Budget'],
    ['Boxes', 'Move house'],
    ['Van', 'Move house'],
    ['Receipts', 'Taxes'],
  ];
  for (const [, , verb, x, y] of steps)
    if (['sub', 'toSub', 'moveSub'].includes(verb)) parents.push([x, y]);
  for (let i = 0; i < 5; i++)
    for (const [x, y] of parents) if (removed.has(y)) removed.add(x);
  // A new subtask was never made if its parent was not there.
  return {
    id: `r${seed}`,
    kind: 'random',
    line: `random day ${seed}`,
    right:
      'All devices agree, everything can be found, and nothing is missing that nobody deleted.',
    devices,
    steps,
    fine: [[/./, '*']],
    checks: (see, names) => [
      ...see
        .keys()
        .filter(
          (k) =>
            k.startsWith('task ') &&
            (see(k).place === 'NOWHERE' || see(k).parent === 'MISSING'),
        )
        .map((k) => [`${k} can be found`, false]),
      ...[...tasks]
        .filter(
          (n) =>
            names.includes(n) &&
            !removed.has(n) &&
            !made.some(([x, p]) => x === n && removed.has(p)) &&
            !see.has(`task ${n}`),
        )
        .map((n) => [`${n} is there: nobody deleted it`, false]),
    ],
    removed,
  };
};
export const DAYS = Array.from({ length: to - from + 1 }, (_, i) => make(from + i));
