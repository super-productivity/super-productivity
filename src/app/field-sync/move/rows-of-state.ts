import type { AppStateSnapshot } from '../../op-log/core/types/backup.types';
import { capture } from '../core/capture';
import { flatten } from '../core/flatten';
import { differences } from '../core/jumps';
import { Clock, LocalStore } from '../core/kernel';
import { project } from '../core/project';

/**
 * The rows that say what today's data says. All of it counts as written at the beginning of
 * time: whatever somebody really did, and this device does not know of yet, is newer.
 */
export const rowsOfState = (state: AppStateSnapshot, clock: Clock): LocalStore => {
  const old = new LocalStore(new Clock(clock.device, () => 1));
  const flat = flatten(state);
  capture(old, flat, flat, { isReplacement: true });
  const store = new LocalStore(clock);
  for (const [id, row] of old.rows) {
    store.rows.set(id, row);
    store.dirty.add(id);
  }
  return store;
};

/** What would look different if these rows were shown instead: should be nothing. */
export const lostInRows = (
  state: AppStateSnapshot,
  store: LocalStore,
  day: [todayStr: string, startsAfterMs: number],
): string[] => differences(state, project(store.rows, state, ...day));
