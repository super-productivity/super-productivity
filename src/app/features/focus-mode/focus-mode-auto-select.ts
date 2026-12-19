import { dateStrToUtcDate } from '../../util/date-str-to-utc-date';
import { isDBDateStr } from '../../util/get-db-date-str';
import { getTaskPriority } from '../tasks/task-priority.const';
import { Task } from '../tasks/task.model';
import { FocusModeAutoSelectTask } from '../config/global-config.model';

/**
 * Chronological due key, earliest due first. Mirrors the overdue-list sort
 * (_overdueSortKey in task.selectors): dueWithTime wins over dueDay (start of
 * that day); deadline-only tasks fall back to their deadline; an invalid
 * dateStr parses to NaN and is pinned to the front so the comparator stays
 * total. Tasks with no date at all sort last (should not occur in the
 * candidate pool, which only contains due today / overdue tasks).
 */
export const getDueSortKeyForAutoSelect = (
  t: Readonly<Pick<Task, 'dueWithTime' | 'dueDay' | 'deadlineWithTime' | 'deadlineDay'>>,
): number => {
  const key = t.dueWithTime ?? t.deadlineWithTime;
  if (key) {
    return key;
  }
  const day = t.dueDay ?? t.deadlineDay;
  if (!day || !isDBDateStr(day)) {
    return Number.MAX_SAFE_INTEGER;
  }
  return dateStrToUtcDate(day).getTime() || Number.MAX_SAFE_INTEGER;
};

/**
 * Picks the next task for focus mode from the given candidates (today's due
 * and overdue undone tasks). `byDueTime` = earliest due first; `byPriority` =
 * highest priority first, ties broken by earliest due, then input order
 * (Today-list order). `off` and empty pools return null → manual selection.
 */
export const pickNextFocusTask = (
  mode: FocusModeAutoSelectTask,
  candidates: readonly Task[],
): Task | null => {
  if (mode === 'off' || candidates.length === 0) {
    return null;
  }
  const undone = candidates.filter((t) => !t.isDone);
  if (undone.length === 0) {
    return null;
  }
  if (mode === 'byDueTime') {
    let best: Task | null = null;
    let bestKey = Infinity;
    for (const task of undone) {
      const key = getDueSortKeyForAutoSelect(task);
      if (key < bestKey) {
        best = task;
        bestKey = key;
      }
    }
    return best;
  }
  // byPriority: highest priority wins; no priority sorts after any priority.
  let best: { task: Task; prio: number; key: number; i: number } | null = null;
  for (let i = 0; i < undone.length; i++) {
    const task = undone[i];
    const key = getDueSortKeyForAutoSelect(task);
    const prio = getTaskPriority(task.priority) ?? 0;
    if (!best || prio > best.prio || (prio === best.prio && key < best.key)) {
      best = { task, prio, key, i };
    }
  }
  return best ? best.task : null;
};
