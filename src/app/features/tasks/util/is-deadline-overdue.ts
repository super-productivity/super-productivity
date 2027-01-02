import { Task } from '../task.model';
import { isDBDateStr } from '../../../util/get-db-date-str';

export const isDeadlineOverdue = (
  task: Task,
  todayStr: string,
  nowMs: number = Date.now(),
): boolean => {
  if (task.isDone) return false;
  if (task.deadlineWithTime) return task.deadlineWithTime < nowMs;
  if (task.deadlineDay && isDBDateStr(task.deadlineDay))
    return task.deadlineDay < todayStr;
  return false;
};
