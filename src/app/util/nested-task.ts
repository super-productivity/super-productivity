/**
 * Display-only third task level. The stored tree stays two levels; a subtask
 * names a sibling subtask in `nestedUnderId` and shows under it. Structural
 * types keep this usable from `util/` (which can't import `features/`).
 */
export interface NestLinkTask {
  readonly id: string;
  readonly parentId?: string | null;
  readonly nestedUnderId?: string | null;
  readonly subTaskIds?: readonly string[];
}

export type NestEntities<T extends NestLinkTask> = Readonly<
  Record<string, T | undefined>
>;

export interface NestIndex<T extends NestLinkTask> {
  /** Honored nested children per middle task, in their stored relative order. */
  readonly childrenById: Readonly<Record<string, readonly T[]>>;
  /** Middle task id per honored nested child. */
  readonly targetById: Readonly<Record<string, string>>;
}

const getCandidateTarget = <T extends NestLinkTask>(
  task: T,
  entities: NestEntities<T>,
): T | null => {
  const targetId = task.nestedUnderId;
  if (!targetId || targetId === task.id || !task.parentId) {
    return null;
  }
  const target = entities[targetId];
  return target && target.parentId === task.parentId ? target : null;
};

/**
 * The id of the sibling `task` shows under, or null when it shows flat.
 * Links can chain: a later version may nest deeper, or two devices nest at once.
 * A chain shows in the group of the task it ends at, so the depth stays three
 * and a deeper task keeps its group. A task that leads into a cycle shows flat.
 */
export const getNestTarget = <T extends NestLinkTask>(
  task: T,
  entities: NestEntities<T>,
): string | null => {
  const passedIds = new Set<string>();
  let target = getCandidateTarget(task, entities);
  while (target && !passedIds.has(target.id)) {
    const next = getCandidateTarget(target, entities);
    if (!next) {
      return target.id;
    }
    passedIds.add(target.id);
    target = next;
  }
  return null;
};

type TaggedNestTask = NestLinkTask & { readonly tagIds: readonly string[] };

/**
 * An untagged child can be on a tag page solely through its middle task.
 * Keep that tag alongside the stored parent's usual fallback on promotion.
 */
export const getNestedPromotionTagIds = (
  task: TaggedNestTask,
  entities: NestEntities<TaggedNestTask>,
  tagId: string,
): string[] | undefined => {
  if (!task.parentId || task.tagIds.length) {
    return;
  }
  const middleId = getNestTarget(task, entities);
  if (!middleId || !entities[middleId]?.tagIds.includes(tagId)) {
    return;
  }
  const inherited = entities[task.parentId]?.tagIds ?? [];
  return inherited.includes(tagId) ? undefined : [...inherited, tagId];
};

/**
 * Whether a link to `taskId` nests a task right under it. Stricter than "shows
 * flat": a task that leads into a cycle shows flat too, but has a candidate link
 * of its own.
 */
export const canHoldNested = <T extends NestLinkTask>(
  taskId: string,
  entities: NestEntities<T>,
): boolean => {
  const task = entities[taskId];
  return !task || !getCandidateTarget(task, entities);
};

/** Honored nested children of `taskId`, in the stored parent's subtask order. */
export const nestedChildrenOf = <T extends NestLinkTask>(
  taskId: string,
  entities: NestEntities<T>,
): T[] => {
  const parentId = entities[taskId]?.parentId;
  const siblingIds = (parentId && entities[parentId]?.subTaskIds) || [];
  const children: T[] = [];
  for (const id of siblingIds) {
    const sibling = entities[id];
    if (sibling && getNestTarget(sibling, entities) === taskId) {
      children.push(sibling);
    }
  }
  return children;
};

/**
 * Drops rows that render under another row of the same scope. A nested child
 * whose middle task isn't in `scopeRows` stays a row of its own.
 */
export const filterOutNestedRows = <T extends { readonly id: string }>(
  rows: T[],
  targetById: Readonly<Record<string, string>>,
  scopeRows: readonly { readonly id: string }[] = rows,
): T[] => {
  if (!rows.some((row) => targetById[row.id])) {
    return rows;
  }
  const scopeIds = new Set(scopeRows.map((row) => row.id));
  const kept = rows.filter((row) => {
    const targetId = targetById[row.id];
    return !targetId || !scopeIds.has(targetId);
  });
  return kept.length === rows.length ? rows : kept;
};

const siblingPositions = (ids: readonly string[]): Map<string, number> => {
  const positions = new Map<string, number>();
  // Match indexOf even if the stored list contains duplicates.
  for (let i = ids.length - 1; i >= 0; i--) {
    positions.set(ids[i], i);
  }
  return positions;
};

const isSameList = <T>(a: readonly T[] | undefined, b: readonly T[]): boolean =>
  !!a && a.length === b.length && a.every((item, i) => item === b[i]);

/**
 * Builds the nest index and keeps the previous object identities for groups
 * that didn't change, so a time-tracking tick on one task re-renders only the
 * group it belongs to.
 */
export const createNestIndexBuilder = <T extends NestLinkTask>(): ((
  entities: NestEntities<T>,
) => NestIndex<T>) => {
  let prev: NestIndex<T> = { childrenById: {}, targetById: {} };
  return (entities) => {
    const grouped: Record<string, T[]> = {};
    const targetById: Record<string, string> = {};
    for (const id of Object.keys(entities)) {
      const task = entities[id];
      const targetId = task?.nestedUnderId && getNestTarget(task, entities);
      if (task && targetId) {
        (grouped[targetId] ??= []).push(task);
        targetById[task.id] = targetId;
      }
    }
    const childrenById: Record<string, readonly T[]> = {};
    const positionsByParent = new Map<string, Map<string, number>>();
    for (const targetId of Object.keys(grouped)) {
      const group = grouped[targetId];
      const parentId = group[0].parentId;
      if (group.length > 1 && parentId) {
        const positions =
          positionsByParent.get(parentId) ??
          siblingPositions(entities[parentId]?.subTaskIds ?? []);
        positionsByParent.set(parentId, positions);
        group.sort((a, b) => (positions.get(a.id) ?? -1) - (positions.get(b.id) ?? -1));
      }
      const prevGroup = prev.childrenById[targetId];
      childrenById[targetId] = isSameList(prevGroup, group) ? prevGroup : group;
    }
    const isSameChildren = isSameRecord(prev.childrenById, childrenById);
    const isSameTargets = isSameRecord(prev.targetById, targetById);
    if (!isSameChildren || !isSameTargets) {
      prev = {
        childrenById: isSameChildren ? prev.childrenById : childrenById,
        targetById: isSameTargets ? prev.targetById : targetById,
      };
    }
    return prev;
  };
};

const isSameRecord = <V>(
  a: Readonly<Record<string, V>>,
  b: Readonly<Record<string, V>>,
): boolean => {
  const keys = Object.keys(b);
  return keys.length === Object.keys(a).length && keys.every((key) => a[key] === b[key]);
};

/**
 * Whether "hide done" hides a row. A done middle task stays visible while one
 * of its nested children is still open, so that child isn't hidden with it.
 */
export const isHiddenAsDone = (
  task: { readonly isDone: boolean },
  nestedChildren?: readonly { readonly isDone: boolean }[],
): boolean => task.isDone && !nestedChildren?.some((child) => !child.isDone);

/**
 * Counts the rows shown directly under a task, and those "hide done" hides:
 * its stored subtasks without the nested ones, which show under their middle
 * task, or else its own nested children.
 */
export const countDisplayRows = <T extends NestLinkTask & { readonly isDone: boolean }>(
  task: T,
  entities: NestEntities<T>,
): { total: number; hiddenAsDone: number } => {
  const stored = (task.subTaskIds ?? [])
    .map((id) => entities[id])
    .filter((child): child is T => !!child);
  const rows = stored.length
    ? stored.filter((child) => !getNestTarget(child, entities))
    : nestedChildrenOf(task.id, entities);
  // Scan each stored sibling list once, even if rows have stale parent links.
  const childrenById: Record<string, T[]> = Object.create(null);
  for (const parentId of new Set(rows.map((row) => row.parentId))) {
    if (!parentId) {
      continue;
    }
    for (const id of entities[parentId]?.subTaskIds ?? []) {
      const child = entities[id];
      const targetId = child?.parentId === parentId && getNestTarget(child, entities);
      if (targetId) {
        (childrenById[targetId] ??= []).push(child);
      }
    }
  }
  const hidden = rows.filter((row) => isHiddenAsDone(row, childrenById[row.id]));
  return { total: rows.length, hiddenAsDone: hidden.length };
};

/** Why a task can't be indented; the snack names it. */
export type IndentRefusal = 'FIRST' | 'DEPTH';

const isLevelTwo = <T extends NestLinkTask>(
  id: string,
  entities: NestEntities<T>,
): boolean => {
  const task = entities[id];
  return !!task && !getNestTarget(task, entities);
};

/** Level-2 rows of `parentId`, in displayed (= stored relative) order. */
const levelTwoIds = <T extends NestLinkTask>(
  storedIds: readonly string[],
  entities: NestEntities<T>,
): string[] => storedIds.filter((id) => isLevelTwo(id, entities));

/**
 * The middle task an indent nests `task` under: the nearest level-2 sibling among
 * `idsAbove`, the rows listed above it in display order. Refused where the
 * result would be a fourth level or a link that isn't honored, so an indent
 * never writes a link that shows flat. Null for a top-level task, which has no
 * level to nest into.
 */
export const getIndentTarget = <T extends NestLinkTask>(
  task: T,
  entities: NestEntities<T>,
  idsAbove: readonly string[],
): { readonly targetId: string } | { readonly refusal: IndentRefusal } | null => {
  if (!task.parentId) {
    return null;
  }
  if (getNestTarget(task, entities) || nestedChildrenOf(task.id, entities).length) {
    return { refusal: 'DEPTH' };
  }
  const targetId = idsAbove
    .filter((id) => entities[id]?.parentId === task.parentId && isLevelTwo(id, entities))
    .pop();
  if (!targetId) {
    return { refusal: 'FIRST' };
  }
  return canHoldNested(targetId, entities) ? { targetId } : { refusal: 'DEPTH' };
};

export type DisplayedMove =
  | {
      readonly kind: 'reorder';
      readonly taskId: string;
      readonly parentId: string;
      readonly afterTaskId: string | null;
    }
  | { readonly kind: 'moveShownUnder'; readonly shownUnderId: string };

/**
 * Move up/down among displayed neighbours inside a family. Null leaves the move
 * to the stored-order path: the task is no subtask, or nothing is nested or
 * hidden, so such a family keeps emitting the same ops. At the edge of its rows
 * a task moves what it shows under (its middle task or the stored parent).
 * `isHidden` tells which subtasks "hide done" leaves out.
 */
export const getDisplayedMove = <T extends NestLinkTask>(
  taskId: string,
  { isUp, isHidden }: { isUp: boolean; isHidden: (id: string) => boolean },
  entities: NestEntities<T>,
): DisplayedMove | null => {
  const task = entities[taskId];
  const parentId = task?.parentId;
  const storedIds = parentId ? entities[parentId]?.subTaskIds : undefined;
  if (!task || !parentId || !storedIds) {
    return null;
  }
  const targetId = getNestTarget(task, entities);
  const rows = (
    targetId
      ? nestedChildrenOf(targetId, entities).map((child) => child.id)
      : levelTwoIds(storedIds, entities)
  ).filter((id) => id === taskId || !isHidden(id));
  const i = rows.indexOf(taskId);
  const j = isUp ? i - 1 : i + 1;
  if (i === -1 || j < 0 || j >= rows.length) {
    return { kind: 'moveShownUnder', shownUnderId: targetId ?? parentId };
  }
  if (rows.length === storedIds.length) {
    return null;
  }
  // Right after its new displayed predecessor, as a drop is anchored.
  const afterTaskId = (isUp ? rows[i - 2] : rows[i + 1]) ?? null;
  return { kind: 'reorder', taskId, parentId, afterTaskId };
};
