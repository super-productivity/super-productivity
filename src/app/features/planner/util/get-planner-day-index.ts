/**
 * The index in `planner.days[day]` that shows a card right below `afterTaskId`, or on
 * top for null. It isn't the index among the shown cards, because the stored list can
 * also have tasks without a card there: deleted ones, those of archived projects, and
 * those that got a time by typing it into the title.
 */
export const getPlannerDayIndex = (
  dayIds: readonly string[],
  taskId: string,
  afterTaskId: string | null,
): number =>
  afterTaskId === null
    ? 0
    : dayIds.filter((id) => id !== taskId).indexOf(afterTaskId) + 1;
