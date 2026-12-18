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
 * Deliberately not recursive: a link counts only when its target has no
 * candidate link of its own, which caps the depth at three and leaves every
 * chain or cycle flat instead of picking a winner.
 */
export const getNestTarget = <T extends NestLinkTask>(
  task: T,
  entities: NestEntities<T>,
): string | null => {
  const target = getCandidateTarget(task, entities);
  return target && !getCandidateTarget(target, entities) ? target.id : null;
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

const indexOfInParent = <T extends NestLinkTask>(
  task: T,
  entities: NestEntities<T>,
): number => {
  const siblingIds = task.parentId ? entities[task.parentId]?.subTaskIds : undefined;
  return siblingIds ? siblingIds.indexOf(task.id) : -1;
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
    for (const targetId of Object.keys(grouped)) {
      const group = grouped[targetId].sort(
        (a, b) => indexOfInParent(a, entities) - indexOfInParent(b, entities),
      );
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
 * The `afterTaskId` for a subtask reorder when the dropped list shows only part
 * of the stored order (a nested group, or level-2 rows without their nested
 * children). Placing the task right before its new displayed successor keeps
 * every other displayed relation intact, whatever order the stored list has; a
 * task dropped last goes to the stored end. Null means "first".
 */
export const getStoredAnchorForDisplayedOrder = (
  taskId: string,
  displayedIds: readonly string[],
  storedIds: readonly string[],
): string | null => {
  const others = storedIds.filter((id) => id !== taskId);
  const nextId = displayedIds[displayedIds.indexOf(taskId) + 1];
  const nextIndex = nextId ? others.indexOf(nextId) : -1;
  if (nextIndex === -1) {
    return others[others.length - 1] ?? null;
  }
  return nextIndex > 0 ? others[nextIndex - 1] : null;
};

/** Rows shown under a task: its stored subtasks, or else its nested children. */
export const getDisplayChildren = <T extends NestLinkTask>(
  task: T,
  entities: NestEntities<T>,
): T[] => {
  const stored = (task.subTaskIds ?? [])
    .map((id) => entities[id])
    .filter((child): child is T => !!child);
  return stored.length ? stored : nestedChildrenOf(task.id, entities);
};

/**
 * Whether "hide done" hides a row. A done middle task stays visible while one
 * of its nested children is still open, so that child isn't hidden with it.
 */
export const isHiddenAsDone = (
  task: { readonly isDone: boolean },
  nestedChildren?: readonly { readonly isDone: boolean }[],
): boolean => task.isDone && !nestedChildren?.some((child) => !child.isDone);

/** Why a task can't be indented; the snack names it. */
export type IndentRefusal = 'TOP_LEVEL' | 'FIRST' | 'DEPTH';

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
 * The middle task an indent nests `task` under: the level-2 row displayed
 * above it. Refused where the result would be a fourth level or a link that
 * isn't honored, so an indent never writes a link that shows flat.
 */
export const getIndentTarget = <T extends NestLinkTask>(
  task: T,
  entities: NestEntities<T>,
): { readonly targetId: string } | { readonly refusal: IndentRefusal } => {
  const storedIds = task.parentId ? entities[task.parentId]?.subTaskIds : undefined;
  if (!storedIds) {
    return { refusal: 'TOP_LEVEL' };
  }
  if (getNestTarget(task, entities) || nestedChildrenOf(task.id, entities).length) {
    return { refusal: 'DEPTH' };
  }
  const rows = levelTwoIds(storedIds, entities);
  const target = entities[rows[rows.indexOf(task.id) - 1]];
  if (!target) {
    return { refusal: 'FIRST' };
  }
  return getCandidateTarget(target, entities)
    ? { refusal: 'DEPTH' }
    : { targetId: target.id };
};

export type DisplayedMove =
  | {
      readonly kind: 'reorder';
      readonly taskId: string;
      readonly parentId: string;
      readonly afterTaskId: string | null;
    }
  | { readonly kind: 'moveParent'; readonly parentId: string };

/**
 * Move up/down among displayed neighbours inside a family that has nesting.
 * Null leaves the move to the stored-order path (no nesting, or not a
 * subtask), so families without nesting keep emitting the same ops. At the
 * edge of its rows a task moves what it shows under, as a first subtask
 * moves its parent today.
 */
export const getDisplayedMove = <T extends NestLinkTask>(
  taskId: string,
  isUp: boolean,
  entities: NestEntities<T>,
): DisplayedMove | null => {
  const task = entities[taskId];
  const parentId = task?.parentId;
  const storedIds = parentId ? entities[parentId]?.subTaskIds : undefined;
  if (!task || !parentId || !storedIds) {
    return null;
  }
  const targetId = getNestTarget(task, entities);
  const rows = targetId
    ? nestedChildrenOf(targetId, entities).map((child) => child.id)
    : levelTwoIds(storedIds, entities);
  if (!targetId && rows.length === storedIds.length) {
    return null;
  }
  const i = rows.indexOf(taskId);
  const j = isUp ? i - 1 : i + 1;
  if (i === -1 || j < 0 || j >= rows.length) {
    return targetId
      ? getDisplayedMove(targetId, isUp, entities)
      : { kind: 'moveParent', parentId };
  }
  const moved = [...rows];
  [moved[i], moved[j]] = [moved[j], moved[i]];
  const afterTaskId = getStoredAnchorForDisplayedOrder(taskId, moved, storedIds);
  return { kind: 'reorder', taskId, parentId, afterTaskId };
};
