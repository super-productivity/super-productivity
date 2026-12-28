/**
 * The `ids` that have a row in the same list as `row`. A section, a group or a
 * filtered list shows only some of the tasks that its work context holds, so
 * others can lie between two neighbouring rows in the stored order.
 *
 * All `ids` if the list shows none of them, like the one for done tasks.
 */
export const getIdsShownWithRow = (ids: string[], row: HTMLElement): string[] => {
  const list = row.closest('task-list');
  const rowIds = new Set(
    Array.from(list?.querySelectorAll('task') ?? [])
      // A nested list holds the subtasks of a row.
      .filter((el) => el.closest('task-list') === list)
      .map((el) => el.id),
  );
  const shownIds = ids.filter((id) => rowIds.has(`t-${id}`));
  return shownIds.length ? shownIds : ids;
};
