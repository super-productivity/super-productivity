/* eslint-disable no-mixed-operators -- Prettier removes the parentheses this rule asks for */
/**
 * Ordinary days (light, work, heavy from days-script.ts) with one thing added that real devices do.
 * The name is `real-<kind>-<light|work|heavy>`:
 *   plain   nothing added
 *   none    nothing added, for somebody without repeating tasks
 *   night   both devices are on at midnight and go to the new day at the same moment
 *   nonight the same, for somebody without repeating tasks
 *   wake    the second device goes to the new day 2 to 11 seconds before its first sync
 *   restart for issue 12973, over files: in the evening every app is started again and syncs, then the
 *           desktop renames each task that was changed that day, and all sync again
 */
import { createRandom, DayEvent, DayScript, makeDay } from '../../days-script';

const S = 1000;

export const makeRealDay = (name: string, seed: number): DayScript => {
  const [, kind, profile] = name.split('-');
  const script = makeDay(seed, profile, kind === 'restart' ? 'poll' : 'live');
  const random = createRandom(seed * 104729 + kind.length);
  const between = (lo: number, hi: number): number => lo + random() * (hi - lo);
  let events = script.events;
  const isMorning = (e: DayEvent): boolean => e.act?.k === 'morning';

  if (kind.endsWith('night')) {
    // The new day has come already when the devices are opened in the morning.
    events = events.flatMap((e): DayEvent[] => {
      if (isMorning(e)) return [];
      if (!e.day) return [e];
      return e.restart || e.act || e.sync ? [{ ...e, day: undefined }] : [];
    });
    for (const [d, other] of [
      ['A', 'B'],
      ['B', 'A'],
    ] as const) {
      const t = 3 * S + between(-1500, 1500) + between(0, 1000);
      const made = t + 1000 + between(0, 200);
      const sent = made + 2150;
      events.push(
        { t, d, day: 1 },
        { t: made, d, act: { k: 'morning' } },
        { t: sent, d, sync: 'change' },
        { t: sent + between(600, 1100), d: other, sync: 'push' },
      );
    }
  }
  if (kind === 'wake') {
    // Whichever device comes second.
    const first = (d: string): number => events.find((e) => e.d === d && e.day)?.t ?? 0;
    const d = first('A') > first('B') ? 'A' : 'B';
    const opened = first(d);
    const synced = opened + 1200 + between(2 * S, 11 * S);
    events = events
      .filter((e) => !(e.d === d && e.sync && e.t >= opened && e.t < synced))
      .map((e) => (e.d === d && isMorning(e) ? { ...e, t: opened + 1100 } : e));
    events.push({ t: synced, d, sync: 'open' });
  }
  if (kind === 'restart') {
    const devs = [...new Set(events.map((e) => e.d))];
    let t = 23.5 * 3600 * S;
    const all = (e: Partial<DayEvent>): void => {
      for (const d of devs) events.push({ t: (t += 5 * S), d, ...e });
    };
    events = [...events];
    all({ restart: 1 });
    all({ sync: 'open' });
    all({ sync: 'open' });
    for (const id of ['s0', 's4', 's6'])
      events.push({
        t: (t += S),
        d: 'A',
        act: { k: 'set', id, what: 'title', value: `renamed ${id}` },
      });
    all({ sync: 'change' });
    all({ sync: 'open' });
  }
  if (events !== script.events) {
    events.sort((a, b) => a.t - b.t);
    // Nobody planned for this when working out which syncs have nothing to do.
    events = events.map((e) => ({ ...e, idle: undefined }));
  }
  return { ...script, profile: name, events };
};
