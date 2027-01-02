import { TaskCopy } from '../../tasks/task.model';

/**
 * The tasks the Schedule page's task panel offers to drag onto the schedule:
 * open top-level tasks without a time. Tasks planned for a day come first, by
 * day (so earlier, overdue days lead), then the rest in their stored order.
 * `filterText` narrows them to titles containing it, case-insensitively.
 */
export const getTasksToSchedule = (
  tasks: readonly TaskCopy[],
  filterText: string,
): TaskCopy[] => {
  const needle = filterText.trim().toLocaleLowerCase();
  const matching = tasks.filter(
    (task) =>
      !task.isDone &&
      !task.parentId &&
      !task.dueWithTime &&
      (!needle || task.title.toLocaleLowerCase().includes(needle)),
  );
  const planned = matching
    .filter((task) => !!task.dueDay)
    .sort((a, b) => (a.dueDay as string).localeCompare(b.dueDay as string));
  return [...planned, ...matching.filter((task) => !task.dueDay)];
};
