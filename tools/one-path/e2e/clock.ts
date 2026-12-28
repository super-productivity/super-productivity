import { writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { Device } from './device';
import { clock } from './names';

const DAY = 86_400_000;
const DIR = process.env.TRIAL_DIR ?? `${homedir()}/.super-productivity-one-path`;
const CLOCK = `${DIR}/clock${process.env.TEST_PARALLEL_INDEX ?? 0}`;

/** Moves the clock of this worker's servers, and of whatever is opened from now on. */
export const setClock = async (devices: Device[], days: number): Promise<void> => {
  clock.offset = days * DAY;
  writeFileSync(CLOCK, String(clock.offset));
  await new Promise((r) => setTimeout(r, 150));
  // Whatever is opened from now on is in the new time.
  for (const d of devices)
    await d.client.context.addInitScript((ms) => {
      const w = window as any;
      w.realDate ??= Date;
      const Real = w.realDate;
      w.Date = class extends Real {
        constructor(...args: any[]) {
          super(...((args.length ? args : [Real.now() + ms]) as []));
        }
        static now(): number {
          return Real.now() + ms;
        }
      };
    }, clock.offset);
};
