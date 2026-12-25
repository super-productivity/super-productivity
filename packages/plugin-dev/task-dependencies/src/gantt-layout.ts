/**
 * Pure Gantt layout: turns tasks + dependencies into rows on a day grid.
 *
 * Placement rules (documented in the README):
 * - A bar starts on the task's planned day (`dueWithTime`, else `dueDay`).
 *   A done task without a planned day starts on the day it was done.
 * - Length = time estimate ÷ an 8-hour work day, at least one day.
 *   A done task ends on its done day instead (never before its start).
 * - An undated open task that is part of a dependency chain is "projected":
 *   it starts today, or the day after its latest open blocker ends.
 * - Other tasks without any date are "unscheduled": listed below the chart.
 * - A task's deadline is marked on its row; an open task is late when it ends,
 *   or is still open today, after its deadline.
 */
import { DepsMap, getOpenBlockers } from './graph';

export interface GanttTask {
  id: string;
  title: string;
  isDone: boolean;
  parentId?: string | null;
  timeEstimate: number;
  dueDay?: string | null;
  dueWithTime?: number | null;
  doneOn?: number | null;
  /** Not in the typed plugin API yet, but present on the task objects the host passes. */
  deadlineDay?: string | null;
  deadlineWithTime?: number | null;
}

export interface GanttRow {
  id: string;
  title: string;
  isDone: boolean;
  isSubTask: boolean;
  /** Day index (days since epoch, local calendar). Null when unscheduled. */
  startDay: number | null;
  /** Inclusive last day index. Null when unscheduled. */
  endDay: number | null;
  /** Placed after its blockers because it has no planned day. */
  isProjected: boolean;
  deadlineDay: number | null;
  /** Open and planned or projected to end after its deadline. */
  isLate: boolean;
  openBlockerCount: number;
}

export interface GanttEdge {
  fromId: string;
  toId: string;
  /** The blocked task starts before its open blocker ends. */
  isConflict: boolean;
}

export interface GanttModel {
  rows: GanttRow[];
  unscheduled: GanttRow[];
  /** First and (inclusive) last day index of the axis. */
  startDay: number;
  endDay: number;
  todayDay: number;
  edges: GanttEdge[];
}

const DAY_MS = 24 * 60 * 60 * 1000;
export const WORKDAY_MS = 8 * 60 * 60 * 1000;
const MIN_VISIBLE_DAYS = 14;

/** Day index of a `YYYY-MM-DD` string. UTC math keeps it free of DST shifts. */
export const dayIndexFromStr = (dayStr: string): number => {
  const [y, m, d] = dayStr.split('-').map(Number);
  return Math.round(Date.UTC(y, m - 1, d) / DAY_MS);
};

/** Day index of a timestamp, using its local calendar date. */
export const dayIndexFromTs = (ts: number): number => {
  const date = new Date(ts);
  return Math.round(
    Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY_MS,
  );
};

/** UTC Date for a day index — format it with `timeZone: 'UTC'`. */
export const dateFromDayIndex = (day: number): Date => new Date(day * DAY_MS);

const getPlannedStartDay = (t: GanttTask): number | null => {
  if (t.dueWithTime) return dayIndexFromTs(t.dueWithTime);
  if (t.dueDay) return dayIndexFromStr(t.dueDay);
  if (t.isDone && t.doneOn) return dayIndexFromTs(t.doneOn);
  return null;
};

const getEndDay = (t: GanttTask, startDay: number): number => {
  if (t.isDone && t.doneOn) return Math.max(startDay, dayIndexFromTs(t.doneOn));
  const days = Math.max(1, Math.ceil((t.timeEstimate || 0) / WORKDAY_MS));
  return startDay + days - 1;
};

const getDeadlineDay = (t: GanttTask): number | null => {
  if (t.deadlineWithTime) return dayIndexFromTs(t.deadlineWithTime);
  if (t.deadlineDay) return dayIndexFromStr(t.deadlineDay);
  return null;
};

interface Placement {
  startDay: number;
  endDay: number;
  isProjected: boolean;
}

/**
 * Place every task: planned tasks on their day, undated open tasks in a chain
 * after their latest open blocker (or today). Synced data may contain a cycle;
 * a task revisited mid-placement is skipped, which only drops that constraint.
 */
const placeAll = (
  allTasks: readonly GanttTask[],
  deps: DepsMap,
  todayDay: number,
): Map<string, Placement> => {
  const byId = new Map(allTasks.map((t) => [t.id, t]));
  const linked = new Set(Object.entries(deps).flatMap(([id, ids]) => [id, ...ids]));
  const placed = new Map<string, Placement>();
  const visiting = new Set<string>();
  const place = (t: GanttTask): Placement | null => {
    if (placed.has(t.id)) return placed.get(t.id) as Placement;
    const planned = getPlannedStartDay(t);
    if (planned !== null) {
      const p = { startDay: planned, endDay: getEndDay(t, planned), isProjected: false };
      placed.set(t.id, p);
      return p;
    }
    if (t.isDone || !linked.has(t.id) || visiting.has(t.id)) return null;
    visiting.add(t.id);
    let startDay = todayDay;
    for (const blocker of (deps[t.id] ?? []).map((id) => byId.get(id))) {
      const b = blocker && !blocker.isDone ? place(blocker) : null;
      if (b) startDay = Math.max(startDay, b.endDay + 1);
    }
    visiting.delete(t.id);
    const p = { startDay, endDay: getEndDay(t, startDay), isProjected: true };
    placed.set(t.id, p);
    return p;
  };
  allTasks.forEach(place);
  return placed;
};

const toRow = (
  t: GanttTask,
  placement: Placement | undefined,
  ctx: { openBlockerCount: number; todayDay: number },
): GanttRow => {
  const deadlineDay = getDeadlineDay(t);
  const endDay = placement?.endDay ?? null;
  // Open work can't finish before today, so an overdue planned bar is late too.
  const finishDay = Math.max(endDay ?? ctx.todayDay, ctx.todayDay);
  return {
    id: t.id,
    title: t.title,
    isDone: t.isDone,
    isSubTask: !!t.parentId,
    startDay: placement?.startDay ?? null,
    endDay,
    isProjected: placement?.isProjected ?? false,
    deadlineDay,
    isLate: !t.isDone && deadlineDay !== null && finishDay > deadlineDay,
    openBlockerCount: ctx.openBlockerCount,
  };
};

const getEdges = (rows: readonly GanttRow[], deps: DepsMap): GanttEdge[] => {
  const byId = new Map(rows.map((r) => [r.id, r]));
  const edges: GanttEdge[] = [];
  for (const blocked of rows) {
    for (const blockerId of deps[blocked.id] ?? []) {
      const blocker = byId.get(blockerId);
      if (!blocker) continue;
      edges.push({
        fromId: blocker.id,
        toId: blocked.id,
        isConflict:
          !blocker.isDone && (blocked.startDay as number) <= (blocker.endDay as number),
      });
    }
  }
  return edges;
};

/**
 * Build the chart model. `tasks` should already be filtered to what the view
 * shows (project, done toggle); blockers outside that set still count as open
 * blockers when `allTasks` contains them.
 */
export const buildGantt = (opts: {
  tasks: readonly GanttTask[];
  allTasks: readonly GanttTask[];
  deps: DepsMap;
  todayStr: string;
}): GanttModel => {
  const { tasks, allTasks, deps } = opts;
  const todayDay = dayIndexFromStr(opts.todayStr);
  const placed = placeAll(allTasks, deps, todayDay);
  const all = tasks.map((t) =>
    toRow(t, placed.get(t.id), {
      openBlockerCount: getOpenBlockers(allTasks, deps, t.id).length,
      todayDay,
    }),
  );
  const rows = all
    .filter((r) => r.startDay !== null)
    // stable sort: original order breaks ties
    .sort(
      (a, b) =>
        (a.startDay as number) - (b.startDay as number) ||
        (a.endDay as number) - (b.endDay as number),
    );
  const starts = rows.map((r) => r.startDay as number);
  const ends = rows.flatMap((r) =>
    r.deadlineDay === null ? [r.endDay as number] : [r.endDay as number, r.deadlineDay],
  );
  const startDay = Math.min(todayDay, ...starts, ...ends) - 1;
  const endDay = Math.max(todayDay, startDay + MIN_VISIBLE_DAYS - 1, ...ends) + 1;
  return {
    rows,
    unscheduled: all.filter((r) => r.startDay === null),
    startDay,
    endDay,
    todayDay,
    edges: getEdges(rows, deps),
  };
};
