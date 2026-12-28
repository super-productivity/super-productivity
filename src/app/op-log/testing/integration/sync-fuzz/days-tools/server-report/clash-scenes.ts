/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
/**
 * Everyday situations in which two devices make the same day's copies of repeating tasks.
 * Written on 2026-12-28 from reading the app's code, before any of them was played.
 *
 * A day change makes the copies after `afterCurrentSyncDone` and one more second
 * (`createRepeatableTasksAndAddDueToday$` in task-due.effects.ts). It doesn't ask the server
 * first: not at midnight in an app that is running, and not after waking up if no sync starts
 * within two seconds (`SYNC_WINDOW_FAILSAFE_MS`) or the first one takes over eight
 * (`MAX_WAIT_FOR_INITIAL_SYNC`).
 *
 * The name of a scene is `scene-<situation>-<act>`:
 *   night      both devices are on at midnight and make the copies at the same moment. The person
 *              uses one of the copies in the morning, on either device.
 *   nighttab   the same, but B is a hidden browser tab, whose timer comes up to a minute late.
 *   nightnow   the same as night, but the person is still up and does it within half a minute.
 *   nightmany  the same as night, with ten repeating tasks.
 *   wake       A makes the copies in the morning, and the person uses one on A. B wakes up later
 *              and makes its own copies a few seconds before its first sync.
 *   wakefresh  the same, but the person only does it after B has synced.
 *   waketap    the same, but the person taps on B's copy before that first sync, and did nothing on A.
 *   wakeboth   the person used the copy on A, and taps on B's before that first sync, too.
 *   nightplain and wakeplain   like night and wake, for somebody without repeating tasks. Every
 *              app repairs the order of Today by itself at the day change. The person uses an
 *              ordinary task that is due on this day.
 *   checklist  for issue 12973: both devices tick off lines in the notes of one task, and one of
 *              them plans two old tasks for today, while the other has no network for a while.
 *   checkcopy  the same with copies of repeating tasks that both devices have made: ticks in the notes of
 *              one copy on both, and the other two copies planned on either device.
 *   listcopy   the same with a series that has a list of ten lines, written on 2026-12-28 before it was
 *              played. B, the phone, ticks some lines of the day's copy and A, the computer, all of
 *              them, each at any time after it made its own copy.
 *   listdays   listcopy over two days, with the other two tasks of the report. The phone has no network
 *              until the second day, and plans the first day's copies of the other two series for
 *              today. The last part of the name says what the computer had done with them.
 *   askwake and askwakeboth   like wake and wakeboth, but with the trial change ask-first.patch: B syncs
 *              before it makes copies. In askwakeboth, the person then uses the copy on B as well.
 *   offline    the phone has no network in the morning. The person uses a copy on it, then
 *              something else with the same copy on the computer, and the phone syncs hours later.
 */
import { Act, createRandom, DayEvent, DayScript, Dev } from '../../days-script';

export const SITUATIONS = [
  'night',
  'nighttab',
  'nightnow',
  'nightmany',
  'wake',
  'wakefresh',
  'waketap',
  'wakeboth',
  'offline',
  'nightplain',
  'wakeplain',
  'checklist',
  'checkcopy',
  'listcopy',
  'listdays',
  'askwake',
  'askwakeboth',
] as const;
/** What people do with a copy, and how often, after the weights in days-script.ts. */
export const ACTS: Record<string, number> = { done: 20, track: 15, note: 11, plan: 7 };

/** The notes of a series with a list, and of a copy with the first `ticked` lines done. */
export const tickedList = (ticked: number): string =>
  Array.from(
    { length: 10 },
    (_, i) => `- [${i < ticked ? 'x' : ' '}] line ${i + 1}`,
  ).join('\n');

const S = 1000;
const M = 60 * S;
const H = 60 * M;

export const makeScene = (name: string, seed: number): DayScript => {
  const [, situation, wanted] = name.split('-');
  const random = createRandom(seed * 7919 + situation.length * 101 + wanted.length);
  const between = (lo: number, hi: number): number => lo + random() * (hi - lo);
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)];
  const events: DayEvent[] = [];

  // ---- a small app: uploads two seconds after the last change, others hear of it at once
  const queue: { t: number; n: number; run: () => void }[] = [];
  let order = 0;
  let now = 0;
  const at = (t: number, run: () => void): void => {
    queue.push({ t: Math.max(t, now), n: order++, run });
  };
  const devs = {
    A: { online: true, dirty: false, token: 0 },
    B: { online: true, dirty: false, token: 0 },
  };
  type Two = keyof typeof devs;
  const sync = (d: Two, why: 'change' | 'push' | 'open'): void => {
    const dev = devs[d];
    if (!dev.online) return;
    events.push({ t: now, d, sync: why });
    if (why === 'push' || !dev.dirty) return;
    dev.dirty = false;
    dev.token++;
    const other: Two = d === 'A' ? 'B' : 'A';
    at(now + between(600, 1100), () => sync(other, 'push'));
  };
  const act = (d: Two, a: Act): void => {
    events.push({ t: now, d, act: a });
    const dev = devs[d];
    dev.dirty = true;
    const token = ++dev.token;
    at(now + 2150, () => {
      if (dev.token === token) sync(d, 'change');
    });
  };
  const makeCopies = (d: Two, t: number): void => {
    at(t, () => events.push({ t: now, d, day: 1 }));
    at(t + 1000 + between(0, 200), () => act(d, { k: 'morning' }));
  };

  // ---- what the person does with one of the copies
  const isPlain = situation.endsWith('plain');
  const id =
    situation === 'checkcopy' || situation.startsWith('list')
      ? 'rpt_rMail'
      : pick(
          isPlain
            ? ['s1', 's2', 's3', 's5']
            : ['rpt_rMail', 'rpt_rStandup', 'rpt_rReview'],
        );
  const use = (d: Two, t: number, kind: string): void => {
    if (kind === 'done') at(t, () => act(d, { k: 'done', id, isDone: true }));
    if (kind === 'note')
      at(t, () =>
        act(d, { k: 'set', id, what: 'notes', value: `note ${d} ${seed} for this copy` }),
      );
    if (kind === 'plan') {
      const day = random() < 0.7 ? 1 : 3;
      at(t, () => act(d, { k: 'plan', id, day }));
    }
    if (kind === 'track') {
      at(t, () => events.push({ t: now, d, act: { k: 'start', id, plans: false } }));
      const parts = pick([1, 2, 3]);
      const length = Math.round(between(20, 280)) * S;
      for (let i = 1; i <= parts; i++)
        at(t + i * length, () => {
          events.push({ t: now, d, act: { k: 'tick', id, ms: length } });
          act(d, { k: 'flush' });
        });
    }
  };
  /** For the second device: another thing than the first one. */
  const another = pick(Object.keys(ACTS).filter((k) => k !== wanted));

  if (situation.startsWith('night')) {
    const isTab = situation === 'nighttab';
    // Two clocks are never quite the same.
    const midnight = 3 * S;
    makeCopies('A', midnight + between(-1500, 1500) + between(0, 1000));
    makeCopies('B', midnight + between(-1500, 1500) + between(0, isTab ? M : 1000));
    if (situation === 'nightnow')
      use(pick(['A', 'B'] as const), midnight + between(3 * S, 30 * S), wanted);
    else use(pick(['A', 'B'] as const), between(7 * H, 12 * H), wanted);
  } else if (situation === 'checklist') {
    makeCopies('A', 7 * H);
    makeCopies('B', 7.2 * H);
    const list = (d: Two, t: number, n: number): void =>
      at(t, () =>
        act(d, { k: 'set', id: 's9', what: 'notes', value: `${n} of 10 ${d}` }),
      );
    const gone = between(8 * H, 9 * H);
    at(gone, () => (devs.B.online = false));
    const ticks = Math.floor(between(1, 6));
    for (let i = 1; i <= ticks; i++) list('B', gone + i * between(5 * S, 5 * M), i);
    for (let i = 1; i <= 5; i++) list('A', gone + i * between(5 * S, 20 * M), 5 + i);
    // s6 and s7 were due yesterday.
    for (const old of ['s6', 's7'])
      at(gone + between(M, 90 * M), () =>
        act(wanted === 'plan' ? 'B' : 'A', { k: 'plan', id: old, day: 0 }),
      );
    if (wanted === 'done')
      at(gone + between(M, 90 * M), () =>
        act('B', { k: 'done', id: 's6', isDone: false }),
      );
    at(gone + between(2 * H, 5 * H), () => {
      devs.B.online = true;
      sync('B', 'open');
    });
    // Both apps are started again in the afternoon.
    for (const d of ['A', 'B'] as const)
      at(gone + 7 * H, () => {
        events.push({ t: now, d, restart: 1 });
        sync(d, 'open');
      });
    // Renaming the task syncs, says the report.
    at(gone + 8 * H, () =>
      act('A', { k: 'set', id: 's9', what: 'title', value: 'renamed' }),
    );
  } else if (situation === 'checkcopy') {
    devs.B.online = false;
    const [first, second] =
      random() < 0.5 ? (['A', 'B'] as const) : (['B', 'A'] as const);
    makeCopies(first, 7 * H);
    makeCopies(second, between(7.2 * H, 8 * H));
    for (const d of ['A', 'B'] as const) {
      const ticks = Math.floor(between(0, 6));
      const from = between(8.1 * H, 9 * H);
      for (let i = 1; i <= ticks; i++)
        at(from + i * between(5 * S, 5 * M), () =>
          act(d, {
            k: 'set',
            id: 'rpt_rMail',
            what: 'notes',
            value: `${i} of 10 on ${d}`,
          }),
        );
    }
    if (wanted !== 'note')
      use(pick(['A', 'B'] as const), between(8.1 * H, 10 * H), wanted);
    for (const old of ['rpt_rStandup', 'rpt_rReview'])
      if (random() < 0.7)
        at(between(8.1 * H, 10 * H), () =>
          act(pick(['A', 'B'] as const), { k: 'plan', id: old, day: 1 }),
        );
    at(between(12 * H, 14 * H), () => {
      devs.B.online = true;
      sync('B', 'open');
    });
    at(16 * H, () =>
      act(pick(['A', 'B'] as const), {
        k: 'set',
        id: 'rpt_rMail',
        what: 'title',
        value: 'renamed',
      }),
    );
  } else if (situation.startsWith('list')) {
    const isTwoDays = situation === 'listdays';
    const later = isTwoDays ? 24 * H : 0;
    devs.B.online = false;
    const [first, second] =
      random() < 0.5 ? (['A', 'B'] as const) : (['B', 'A'] as const);
    const made = { [first]: 7 * H, [second]: between(7.2 * H, 9 * H) } as Record<
      Two,
      number
    >;
    for (const d of [first, second]) {
      makeCopies(d, made[d]);
      const lines = d === 'A' ? 10 : Math.floor(between(1, 10));
      const from = made[d] + between(M, 3 * H);
      const pause = between(2 * S, 5 * M);
      for (let i = 1; i <= lines; i++)
        at(from + i * pause, () =>
          act(d, { k: 'set', id, what: 'notes', value: tickedList(i) }),
        );
    }
    const others = ['rpt_rStandup', 'rpt_rReview'];
    if (isTwoDays) {
      for (const other of others) {
        const t = made.A + between(M, 4 * H);
        if (wanted === 'note')
          at(t, () => act('A', { k: 'set', id: other, what: 'notes', value: 'a note' }));
        if (wanted === 'track') {
          at(t, () =>
            events.push({ t: now, d: 'A', act: { k: 'start', id: other, plans: false } }),
          );
          at(t + 4 * M, () => {
            events.push({ t: now, d: 'A', act: { k: 'tick', id: other, ms: 4 * M } });
            act('A', { k: 'flush' });
          });
        }
      }
      makeCopies('A', later + 7 * H);
      makeCopies('B', later + 7.5 * H);
      for (const other of others)
        at(later + between(8 * H, 10 * H), () =>
          act('B', { k: 'plan', id: other, day: 0 }),
        );
    } else {
      if (wanted !== 'note')
        use(pick(['A', 'B'] as const), between(9.1 * H, 11 * H), wanted);
      for (const other of others)
        if (random() < 0.7)
          at(between(9.1 * H, 11 * H), () =>
            act(pick(['A', 'B'] as const), { k: 'plan', id: other, day: 1 }),
          );
    }
    at(later + between(12.5 * H, 14 * H), () => {
      devs.B.online = true;
      sync('B', 'open');
    });
    for (const d of ['A', 'B'] as const)
      at(later + 15 * H, () => {
        events.push({ t: now, d, restart: 1 });
        sync(d, 'open');
      });
    at(later + 16 * H, () =>
      act(pick(['A', 'B'] as const), { k: 'set', id, what: 'title', value: 'renamed' }),
    );
  } else if (situation === 'offline') {
    const start = between(7 * H, 9 * H);
    devs.B.online = false;
    makeCopies('B', start);
    use('B', start + between(20 * S, 20 * M), wanted);
    const desk = between(8 * H, 9.5 * H);
    at(desk - 500, () => sync('A', 'open'));
    makeCopies('A', desk);
    use('A', Math.max(start, desk) + between(5 * M, 2 * H), another);
    at(Math.max(start, desk) + between(2.5 * H, 8 * H), () => {
      devs.B.online = true;
      sync('B', 'open');
    });
  } else {
    const start = between(7 * H, 9 * H);
    makeCopies('A', start);
    devs.B.online = false;
    const asksFirst = situation.startsWith('ask');
    const isUsedOnA = ['wake', 'wakeboth', 'wakeplain'].includes(
      situation.replace('ask', ''),
    );
    const used = start + between(30 * S, 2 * H);
    if (isUsedOnA) use('A', used, wanted);
    const wakes = (isUsedOnA ? used + 15 * M : start) + between(5 * M, 4 * H);
    const firstSync = wakes + 1200 + between(2 * S, 11 * S);
    // After a sync, the app rests for two seconds and waits for one more.
    makeCopies('B', asksFirst ? firstSync + 2000 : wakes);
    at(firstSync, () => {
      devs.B.online = true;
      sync('B', 'open');
    });
    if (situation === 'askwakeboth')
      use('B', firstSync + between(4 * S, 20 * S), another);
    if (situation === 'waketap' || situation === 'wakeboth')
      // Between the making of the copies and the first sync.
      use(
        'B',
        between(wakes + 1500, firstSync - 200),
        situation === 'waketap' ? wanted : another,
      );
    if (situation === 'wakefresh')
      use(pick(['A', 'B'] as const), firstSync + between(30 * S, 3 * H), wanted);
  }

  while (queue.length) {
    queue.sort((a, b) => a.t - b.t || a.n - b.n);
    const next = queue.shift()!;
    now = next.t;
    next.run();
  }
  // Everybody is online once more in the evening.
  const lastDay = situation === 'listdays' ? 24 * H : 0;
  for (const [i, d] of (['A', 'B', 'A', 'B'] as Dev[]).entries())
    events.push({ t: lastDay + 23 * H + i * M, d, sync: 'end' });
  return {
    seed,
    profile: name,
    mode: 'live',
    events,
    crossings: [],
    userActs: 1,
    trackedMs: 0,
    opens: {},
  };
};
