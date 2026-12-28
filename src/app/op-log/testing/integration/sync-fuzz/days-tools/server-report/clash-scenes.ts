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
] as const;
/** What people do with a copy, and how often, after the weights in days-script.ts. */
export const ACTS: Record<string, number> = { done: 20, track: 15, note: 11, plan: 7 };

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
  const id = pick(
    isPlain ? ['s1', 's2', 's3', 's5'] : ['rpt_rMail', 'rpt_rStandup', 'rpt_rReview'],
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
    const isUsedOnA = ['wake', 'wakeboth', 'wakeplain'].includes(situation);
    const used = start + between(30 * S, 2 * H);
    if (isUsedOnA) use('A', used, wanted);
    const wakes = (isUsedOnA ? used + 15 * M : start) + between(5 * M, 4 * H);
    makeCopies('B', wakes);
    const firstSync = wakes + 1200 + between(2 * S, 11 * S);
    at(firstSync, () => {
      devs.B.online = true;
      sync('B', 'open');
    });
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
  for (const [i, d] of (['A', 'B', 'A', 'B'] as Dev[]).entries())
    events.push({ t: 23 * H + i * M, d, sync: 'end' });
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
