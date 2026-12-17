import { dateStrToUtcDate } from '../../../util/date-str-to-utc-date';
import { getRepeatDueWithTime } from '../../task-repeat-cfg/store/get-repeat-due-with-time.util';

type TimedTaskMove = { dueWithTime: number; remindAt?: number };

export const moveMonthTaskTime = (
  task: TimedTaskMove,
  targetDay: string,
  startOfNextDayDiffMs: number,
  now: number,
): TimedTaskMove | null => {
  const original = new Date(task.dueWithTime);
  const hour = original.getHours();
  const minute = original.getMinutes();
  if (!Number.isFinite(original.getTime())) return null;

  const target = new Date(
    getRepeatDueWithTime(
      `${hour}:${minute}`,
      dateStrToUtcDate(targetDay),
      startOfNextDayDiffMs,
    ),
  );
  // A spring-forward gap must not silently turn the original clock time into a later one.
  if (target.getHours() !== hour || target.getMinutes() !== minute) return null;

  const secondsMs = original.getSeconds() * 1000;
  const dueWithTime = target.getTime() + secondsMs + original.getMilliseconds();
  if (dueWithTime <= now) return null;

  if (
    typeof task.remindAt === 'number' &&
    task.remindAt > 0 &&
    task.remindAt <= task.dueWithTime
  ) {
    const remindAt = dueWithTime - (task.dueWithTime - task.remindAt);
    if (remindAt > now) return { dueWithTime, remindAt };
  }
  return { dueWithTime };
};
