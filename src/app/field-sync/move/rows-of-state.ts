import type { AppStateSnapshot } from '../../op-log/core/types/backup.types';
import { capture } from '../core/capture';
import { flatten } from '../core/flatten';
import { differences } from '../core/jumps';
import { Clock, LocalStore, Row } from '../core/kernel';
import { project } from '../core/project';

type Day = [todayStr: string, startsAfterMs: number];

/** No clock was ever before this: such a cell says what the old sync had at the move. */
const isFromOldSync = (stamp: string): boolean => {
  const ms = parseInt(stamp.slice(0, 9), 36);
  return ms > 0 && ms < 1e11;
};

/**
 * The rows that say what today's data says. All of it counts as written at the beginning of
 * time: whatever somebody really did, and this device does not know of yet, is newer.
 * `progress` grows with the old sync, for two devices that bring the account at once.
 */
export const rowsOfState = (
  state: AppStateSnapshot,
  clock: Clock,
  progress = 1,
): LocalStore => {
  const old = new LocalStore(new Clock(clock.device, () => progress));
  const flat = flatten(state);
  capture(old, flat, flat, { isReplacement: true });
  const store = new LocalStore(clock);
  for (const [id, row] of old.rows) {
    store.rows.set(id, row);
    store.dirty.add(id);
  }
  return store;
};

/**
 * What this device has done with the old sync after the account had moved, if its log does
 * not go back that far: the difference between its data and what the account had then. It
 * gives way to everything that was done with the new sync.
 */
export const addDifference = (
  store: LocalStore,
  state: AppStateSnapshot,
  day: Day,
  progress: number,
): void => {
  const then = new Map<string, Row>();
  for (const [id, row] of store.rows) {
    const cells = Object.entries(row).filter(([, [stamp]]) => isFromOldSync(stamp));
    if (cells.length) then.set(id, Object.fromEntries(cells));
  }
  const was = project(then, state, ...day);
  const past = new Clock(store.clock.device, () => progress + 1);
  capture(store.atTimeOf(past), flatten(was), flatten(state));
};

/**
 * What would look different if these rows were shown instead: should be nothing. Three
 * things that old accounts have are no loss. Lists are worked out, so a day plan that names a
 * task which is not planned for that day says nothing. A parent task that is gone was shown
 * nowhere. And time of a parent's own is shown on its first subtask: the family's is the same.
 */
export const lostInRows = (
  state: AppStateSnapshot,
  store: LocalStore,
  day: Day,
): string[] => {
  const tasks: Record<string, { parentId?: string } | undefined> = Object.assign(
    {},
    ...[state.archiveOld, state.archiveYoung, state].map(
      (part) => (part as { task: { entities: object } }).task.entities,
    ),
  );
  const familyOf = (id: string): string => tasks[id]?.parentId ?? id;
  const partsOf = (line: string): string[] =>
    /^(task[. ]\w+) \(task:(.*) (\S+)\): (\S+) \| (\S+)$/.exec(line)?.slice(1) ?? [];
  const lines = differences(state, project(store.rows, state, ...day));
  const moved = new Map<string, number>();
  for (const [kind, id, on, a, b] of lines.map(partsOf))
    if (kind === 'task time') {
      const key = `${familyOf(id)} ${on}`;
      moved.set(key, (moved.get(key) ?? 0) + Number(b) - Number(a));
    }
  return lines.filter((line) => {
    if (line.startsWith('list ')) return false;
    const [kind, id, on] = partsOf(line);
    if (kind === 'task time') return moved.get(`${familyOf(id)} ${on}`) !== 0;
    if (kind === 'task.parentId' || kind === 'task.archived')
      return !!tasks[familyOf(id)];
    return true;
  });
};
