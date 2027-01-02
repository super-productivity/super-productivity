import { TimeSpentOnDay } from '../task.model';

/**
 * How much of a requested time removal actually comes off a task on a given
 * day. The task reducer clamps `removeTimeSpent` to that day's balance
 * (`Math.max(balance - duration, 0)`), so a removal attributed to a day
 * holding less than the requested amount — or nothing at all, e.g. an idle
 * removal landing today for a session that credited yesterday — applies
 * only part of it. Accounting that debits by the applied amount (the
 * focus-session ledger, #13052) must use this, never the requested amount.
 */
export const calcAppliedTimeRemoval = (
  timeSpentOnDay: TimeSpentOnDay | undefined,
  date: string,
  durationMs: number,
): number => {
  if (!Number.isFinite(durationMs) || durationMs <= 0) {
    return 0;
  }
  const balance = +(timeSpentOnDay?.[date] ?? 0);
  if (!Number.isFinite(balance) || balance <= 0) {
    return 0;
  }
  return Math.min(durationMs, balance);
};
