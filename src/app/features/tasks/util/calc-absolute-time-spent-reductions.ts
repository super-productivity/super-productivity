import { TimeSpentOnDay } from '../task.model';

export interface AbsoluteTimeSpentReduction {
  date: string;
  appliedDurationMs: number;
}

/**
 * Per-day reductions from an absolute `timeSpentOnDay` replacement, as
 * the time-estimate dialog sends through `TaskService.update`: the new
 * map is the day's whole total, not a delta, so lowering a day from
 * 13 minutes to 8 has already removed 5 minutes from the task.
 * Accounting that must not remove that time a second time (the
 * focus-session discard ledger, #13052) debits by these amounts.
 *
 * Only days that actually went down are reported. The dialog sends the
 * full map with unedited days carried over at their current values, so
 * an unchanged day reports nothing, and a raised day reports nothing
 * either: whatever was already in that total is still there. A day
 * missing from the new map was deleted, which is a reduction to zero.
 */
export const calcAbsoluteTimeSpentReductions = (
  previous: TimeSpentOnDay | undefined,
  next: TimeSpentOnDay | undefined,
): AbsoluteTimeSpentReduction[] => {
  const dates = new Set([
    ...Object.keys(previous ?? {}),
    ...Object.keys(next ?? {}),
  ]);
  const reductions: AbsoluteTimeSpentReduction[] = [];
  dates.forEach((date) => {
    const previousMs = +(previous?.[date] ?? 0);
    if (!Number.isFinite(previousMs) || previousMs <= 0) {
      return;
    }
    const nextMs = +(next?.[date] ?? 0);
    if (!Number.isFinite(nextMs)) {
      return;
    }
    const appliedDurationMs = previousMs - Math.max(nextMs, 0);
    if (appliedDurationMs > 0) {
      reductions.push({ date, appliedDurationMs });
    }
  });
  return reductions;
};
