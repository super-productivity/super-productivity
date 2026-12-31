import { Task, TimeSpentOnDay, TimeSpentOnDayCopy } from '../../tasks/task.model';

// Parent totals include their subtasks, but can also contain time tracked
// directly on the parent before a subtask was restored. Subtract only the
// children accounted for separately, on the days they contributed time.
export const getTimeWithoutSubtasks = (
  task: Task,
  getSubtask: (id: string) => Task | undefined,
): TimeSpentOnDay => {
  if (!task.subTaskIds?.length) return task.timeSpentOnDay;
  const result: TimeSpentOnDayCopy = { ...task.timeSpentOnDay };
  for (const id of task.subTaskIds) {
    const child = getSubtask(id);
    if (!child?.timeSpentOnDay) continue;
    for (const [day, ms] of Object.entries(child.timeSpentOnDay)) {
      const remaining = (result[day] ?? 0) - ms;
      if (remaining > 0) {
        result[day] = remaining;
      } else {
        delete result[day];
      }
    }
  }
  return result;
};
