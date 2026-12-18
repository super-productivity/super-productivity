/**
 * Pure dependency-graph logic. No PluginAPI access here so it stays unit-testable.
 *
 * The graph is stored per blocked task: `deps:<taskId>` holds the ids that
 * block it. "Blocks" (the reverse direction) is always derived, never stored,
 * so two devices editing different tasks never write the same key.
 */

/** blocked task id → ids of the tasks blocking it */
export type DepsMap = Readonly<Record<string, readonly string[]>>;

/** Minimal task shape the graph logic needs. */
export interface TaskLike {
  id: string;
  isDone: boolean;
}

export const DEPS_KEY_PREFIX = 'deps:';
const RECORD_VERSION = 1;

export const depsKey = (taskId: string): string => `${DEPS_KEY_PREFIX}${taskId}`;

export const taskIdFromKey = (key: string): string | null =>
  key.startsWith(DEPS_KEY_PREFIX) && key.length > DEPS_KEY_PREFIX.length
    ? key.slice(DEPS_KEY_PREFIX.length)
    : null;

/** Serialize one task's blocker list. Always versioned so the format can evolve. */
export const serializeBlockers = (blockedBy: readonly string[]): string =>
  JSON.stringify({ v: RECORD_VERSION, blockedBy: [...new Set(blockedBy)] });

/**
 * Parse one stored record. Anything unreadable becomes an empty list: the
 * record is advisory data, so a corrupt entry must never break the app.
 */
export const parseBlockers = (raw: string | null | undefined): string[] => {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return [];
    const list = (parsed as { blockedBy?: unknown }).blockedBy;
    if (!Array.isArray(list)) return [];
    return [
      ...new Set(list.filter((id): id is string => typeof id === 'string' && !!id)),
    ];
  } catch {
    // Corrupt record (e.g. hand-edited backup): treat as "no blockers".
    return [];
  }
};

/** Ids of tasks that `taskId` blocks (reverse lookup). */
export const getBlocking = (deps: DepsMap, taskId: string): string[] =>
  Object.keys(deps).filter((id) => deps[id].includes(taskId));

/**
 * True when adding "`taskId` is blocked by `blockerId`" would close a cycle,
 * i.e. `blockerId` already (transitively) waits on `taskId`.
 * Uses a visited set: synced data can still contain a cycle (two devices each
 * adding one half), and this must terminate on it.
 */
export const wouldCreateCycle = (
  deps: DepsMap,
  taskId: string,
  blockerId: string,
): boolean => {
  if (taskId === blockerId) return true;
  const visited = new Set<string>();
  const stack = [blockerId];
  while (stack.length) {
    const current = stack.pop() as string;
    if (current === taskId) return true;
    if (visited.has(current)) continue;
    visited.add(current);
    stack.push(...(deps[current] ?? []));
  }
  return false;
};

/**
 * Tasks the user may pick as a new blocker for `taskId`: open, not itself,
 * not already linked, and not closing a cycle.
 */
export const getBlockerCandidates = <T extends TaskLike>(
  tasks: readonly T[],
  deps: DepsMap,
  taskId: string,
): T[] => {
  const existing = new Set(deps[taskId] ?? []);
  return tasks.filter(
    (t) =>
      !t.isDone &&
      t.id !== taskId &&
      !existing.has(t.id) &&
      !wouldCreateCycle(deps, taskId, t.id),
  );
};

/**
 * Blockers of `taskId` that are still open. A blocker that is not in `tasks`
 * (archived or deleted) counts as resolved — archived tasks are done.
 */
export const getOpenBlockers = (
  tasks: readonly TaskLike[],
  deps: DepsMap,
  taskId: string,
): string[] => {
  const byId = new Map(tasks.map((t) => [t.id, t]));
  return (deps[taskId] ?? []).filter((id) => {
    const t = byId.get(id);
    return !!t && !t.isDone;
  });
};

/**
 * Open tasks that became unblocked because `completedId` was finished:
 * they were blocked by it, and every other blocker is resolved too.
 * `completedId` counts as done even if `tasks` is a stale snapshot.
 */
export const getNewlyUnblocked = (
  tasks: readonly TaskLike[],
  deps: DepsMap,
  completedId: string,
): string[] => {
  const withCompleted = tasks.map((t) =>
    t.id === completedId ? { id: t.id, isDone: true } : t,
  );
  const byId = new Map(withCompleted.map((t) => [t.id, t]));
  return getBlocking(deps, completedId).filter((id) => {
    const t = byId.get(id);
    return !!t && !t.isDone && getOpenBlockers(withCompleted, deps, id).length === 0;
  });
};

/**
 * The record writes needed after `deletedIds` were deleted: their own records
 * are cleared and they are removed from every other blocker list.
 * Returns only the keys that actually change, as taskId → new blocker list.
 */
export const getDeleteCleanup = (
  deps: DepsMap,
  deletedIds: readonly string[],
): Record<string, string[]> => {
  const deleted = new Set(deletedIds);
  const writes: Record<string, string[]> = {};
  for (const [taskId, blockers] of Object.entries(deps)) {
    if (deleted.has(taskId)) {
      if (blockers.length) writes[taskId] = [];
      continue;
    }
    const kept = blockers.filter((id) => !deleted.has(id));
    if (kept.length !== blockers.length) writes[taskId] = kept;
  }
  return writes;
};
