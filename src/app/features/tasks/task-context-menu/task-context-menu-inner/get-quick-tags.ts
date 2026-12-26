import { Tag } from '../../../tag/tag.model';

/**
 * Picks the tags offered as one-click chips in the task context menu: the task's
 * own tags first (in the task's order), then the tags on the most tasks.
 * Derived from existing state, so it needs no setting and nothing synced.
 */
export const getQuickTags = (
  tags: readonly Tag[],
  taskTagIds: readonly string[],
  max: number,
): Tag[] => {
  const byId = new Map(tags.map((t) => [t.id, t]));
  // ids missing from `tags` (the virtual Today tag) are not offered
  const own = taskTagIds.map((id) => byId.get(id)).filter((t): t is Tag => !!t);
  // sort is stable, so equally used tags keep the list's tree order
  const mostUsed = tags
    .filter((t) => !taskTagIds.includes(t.id))
    .sort((a, b) => b.taskIds.length - a.taskIds.length);
  return [...own, ...mostUsed].slice(0, max);
};
