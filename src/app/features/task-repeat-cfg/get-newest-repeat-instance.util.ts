import { Task } from '../tasks/task.model';
import { getRepeatInstanceDay } from './get-repeatable-task-id.util';

/**
 * Whether this copy was finished before its day (completeTaskRepeatCfgInstance).
 * Until then it is not the current copy of its series, although its `created`
 * is the latest.
 */
export const isRepeatInstanceFinishedEarly = (task: Task, todayStr: string): boolean =>
  task.isDone &&
  !!task.repeatCfgId &&
  getRepeatInstanceDay(task, task.repeatCfgId) > todayStr;

/** The newest copy of a series, one finished early only if there is no other. */
export const getNewestRepeatInstance = <T extends Task>(
  instances: T[],
  todayStr: string,
): T | undefined => {
  const current = instances.filter((t) => !isRepeatInstanceFinishedEarly(t, todayStr));
  return (current.length ? current : instances).reduce<T | undefined>(
    (newest, t) => (newest && newest.created > t.created ? newest : t),
    undefined,
  );
};
