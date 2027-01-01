import { vi } from 'vitest';

export const MINUTE = 60_000;

export interface Clock {
  advance: (ms: number) => void;
  /** The computer sleeps: the time goes on, but no timer does. */
  sleep: (ms: number) => void;
}

/** Sets the time of the whole test computer: for the plugin, its scripts and the files. */
export const createClock = (): Clock => {
  const realNow = Date.now.bind(Date);
  const realTimerNow = performance.now.bind(performance);
  let ahead = 0;
  let asleep = 0;
  const advance = (ms: number): void => {
    ahead += ms;
  };
  const sleep = (ms: number): void => {
    ahead += ms;
    asleep += ms;
  };
  vi.spyOn(Date, 'now').mockImplementation(() => realNow() + ahead);
  vi.spyOn(performance, 'now').mockImplementation(() => realTimerNow() + ahead - asleep);
  // A test doesn't wait: the clock moves on instead.
  vi.stubGlobal('setTimeout', (work: () => void, ms = 0) => {
    advance(ms);
    queueMicrotask(work);
  });
  return { advance, sleep };
};
