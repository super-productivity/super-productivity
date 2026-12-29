// Calculates what a working day moves with each way of laying the rows out in files. The
// row sizes come from real gzip on invented tasks, the rest is arithmetic: an estimate.
//   node tools/field-sync/files/shapes.mjs     prints CSV
import { gzipSync } from 'node:zlib';
let seed = 7;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
const WORDS = Array.from({ length: 3000 }, () =>
  Array.from(
    { length: 3 + Math.floor(rnd() * 7) },
    () => 'etaoinshrdlucmfwyp'[Math.floor(rnd() * rnd() * 18)],
  ).join(''),
);
const id = () =>
  Array.from(
    { length: 21 },
    () =>
      'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'[
        Math.floor(rnd() * 64)
      ],
  ).join('');
const stamp = () =>
  `0mj${Math.floor(rnd() * 36 ** 6)
    .toString(36)
    .padStart(6, '0')}0000Ab3dE9`;
const text = (n) =>
  Array.from({ length: n }, () => WORDS[Math.floor(rnd() * rnd() * 3000)]).join(' ');
const task = (isOld) => [
  `task:${id()}`,
  [
    [
      stamp(),
      {
        title: text(3 + rnd() * 6),
        projectId: id(),
        created: 1.76e12 + rnd() * 1e10,
        timeEstimate: 3600000,
        'pos/today': [Math.floor(rnd() * 900), '', 'x'],
        ...(rnd() < 0.3 ? { notes: text(rnd() * 60) } : {}),
      },
    ],
    ...(rnd() < 0.6
      ? [[stamp(), { 'time/2026-10-12/Ab3dE9': Math.floor(rnd() * 1e7) }]]
      : []),
    ...(isOld
      ? [
          [stamp(), { isDone: true, doneOn: 1.76e12 + rnd() * 1e10 }],
          [stamp(), { archived: true }],
        ]
      : []),
  ],
];
// base64 on top of gzip, because the providers take text.
const size = (rows) => Math.ceil((gzipSync(JSON.stringify(rows)).length * 4) / 3) + 200;
const out = [
  [
    'tasks',
    'layout',
    'storage',
    'polls that find nothing',
    'uploads',
    'down MB',
    'up MB',
    'requests',
    'stored MB',
    'new device MB',
  ],
];
const CHANGED = 24; // rows a working day touches, both devices (the trial counted 16 new and changed)
const UPLOADS = 40;
const POLLS = 2 * 480; // 8 h, every minute (the default), two devices
for (const [live, old] of [
  [1000, 5000],
  [10000, 50000],
]) {
  const rows = [
    ...Array.from({ length: live }, () => task(false)),
    ...Array.from({ length: old }, () => task(true)),
  ];
  const all = size(rows);
  const bit = size(rows.slice(0, 2));
  const liveSize = size(rows.slice(0, live));
  const perDay = size(rows.slice(0, CHANGED));
  const top = Math.sqrt(all * 500); // when the small file gets folded into the base
  const folds = perDay / top;
  for (const storage of ['WebDAV', 'Dropbox']) {
    const dav = storage === 'WebDAV';
    // Reading: WebDAV has no cheap look (as today), Dropbox asks for the revision first.
    const add = (
      layout,
      { poll, up, news, extraDown = 0, extraUp = 0, req, stored, fresh },
    ) => {
      const down = POLLS * poll + UPLOADS * (news + (dav ? up : 0)) + extraDown;
      out.push([
        live + old,
        layout,
        storage,
        POLLS,
        UPLOADS,
        (down / 1e6).toFixed(1),
        ((UPLOADS * up + extraUp) / 1e6).toFixed(1),
        Math.round(req),
        (stored / 1e6).toFixed(1),
        (fresh / 1e6).toFixed(1),
      ]);
    };
    const reqOf = POLLS + UPLOADS * (dav ? 4 : 2);
    add('one file', {
      poll: dav ? all : 300,
      up: all,
      news: all,
      req: reqOf,
      stored: all,
      fresh: all,
    });
    // A listing per look (about 400 bytes a file), its own full copy every 30 files.
    add('one file per device', {
      poll: 2 * 15 * 400,
      up: bit,
      news: bit,
      extraDown: (UPLOADS / 30) * all * (dav ? 2 : 1),
      extraUp: (UPLOADS / 30) * all,
      req: POLLS + UPLOADS * (dav ? 5 : 3),
      stored: 2 * all,
      fresh: 2 * all,
    });
    add('small file on a base', {
      poll: dav ? top / 2 : 300,
      up: top / 2,
      news: top / 2,
      extraDown: folds * all * (dav ? 2 : 1),
      extraUp: folds * all,
      req: reqOf + folds * 4,
      stored: 2 * all,
      fresh: all + top / 2,
    });
    add('live tasks and archive apart', {
      poll: dav ? liveSize : 300,
      up: liveSize,
      news: liveSize,
      req: reqOf,
      stored: all,
      fresh: all,
    });
  }
}
for (const r of out) console.log(r.join(','));
