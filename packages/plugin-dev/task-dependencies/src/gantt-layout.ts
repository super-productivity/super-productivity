/**
 * Pure Gantt layout: turns tasks + dependencies into rows on a day grid.
 *
 * Placement rules (documented in the README):
 * - A bar starts on the task's planned day (`dueWithTime`, else `dueDay`).
 *   A done task without a planned day starts on the day it was done.
 * - Length = time estimate ÷ an 8-hour work day, at least one day.
 *   A done task ends on its done day instead (never before its start).
 * - Tasks without any date are "unscheduled": listed below the chart, no bar.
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

const getStartDay = (t: GanttTask): number | null => {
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

const toRow = (t: GanttTask, tasks: readonly GanttTask[], deps: DepsMap): GanttRow => {
  const startDay = getStartDay(t);
  return {
    id: t.id,
    title: t.title,
    isDone: t.isDone,
    isSubTask: !!t.parentId,
    startDay,
    endDay: startDay === null ? null : getEndDay(t, startDay),
    openBlockerCount: getOpenBlockers(tasks, deps, t.id).length,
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
  const all = tasks.map((t) => toRow(t, allTasks, deps));
  const rows = all
    .filter((r) => r.startDay !== null)
    // stable sort: original order breaks ties
    .sort(
      (a, b) =>
        (a.startDay as number) - (b.startDay as number) ||
        (a.endDay as number) - (b.endDay as number),
    );
  const starts = rows.map((r) => r.startDay as number);
  const ends = rows.map((r) => r.endDay as number);
  const startDay = Math.min(todayDay, ...starts) - 1;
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
