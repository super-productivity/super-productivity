import { Log } from '../../core/log';
import { dateStrToUtcDate } from '../../util/date-str-to-utc-date';
import { getDbDateStr } from '../../util/get-db-date-str';
import { isRepeatCfgPaused } from './is-repeat-cfg-paused.util';
import { getNewestPossibleDueDate } from './store/get-newest-possible-due-date.util';
import { getNextCreatedOccurrence } from './store/get-next-created-occurrence.util';
import { TaskRepeatCfg } from './task-repeat-cfg.model';

export interface RepeatCfgRow {
  repeatCfg: TaskRepeatCfg;
  /** Day (`YYYY-MM-DD`) of the next new copy, or null when none can be named. */
  nextDay: string | null;
}

/**
 * The day the series adds its next copy after `todayStr`. Null when it is
 * paused or ended, and when the day depends on finishing the open copy.
 */
export const getNextCopyDay = (
  cfg: TaskRepeatCfg,
  todayStr: string,
  hasOpenCopy: boolean,
): string | null => {
  if (isRepeatCfgPaused(cfg, todayStr)) {
    return null;
  }
  const today = dateStrToUtcDate(todayStr);
  if (hasOpenCopy && cfg.repeatFromCompletionDate) {
    return null;
  }
  if (hasOpenCopy && cfg.waitForCompletion) {
    // A date that is already due is held back until the open copy is done, and
    // its copy is added at that moment (same rule as in the repeat dialog).
    const due = getNewestPossibleDueDate(cfg, today);
    if (due && !cfg.deletedInstanceDates?.includes(getDbDateStr(due))) {
      return null;
    }
  }
  const next = getNextCreatedOccurrence(cfg, today);
  return next ? getDbDateStr(next) : null;
};

/**
 * The series with their next day, soonest first. Series without a day come
 * last; within one day the given order (by title) stays.
 */
export const getRepeatCfgRows = (
  repeatCfgs: TaskRepeatCfg[],
  repeatCfgIdsWithOpenCopy: string[],
  todayStr: string,
): RepeatCfgRow[] => {
  const openIds = new Set(repeatCfgIdsWithOpenCopy);
  return repeatCfgs
    .map((repeatCfg) => {
      let nextDay: string | null = null;
      try {
        nextDay = getNextCopyDay(repeatCfg, todayStr, openIds.has(repeatCfg.id));
      } catch (e) {
        // One broken series must not take the whole list down.
        Log.warn('Failed to compute next repeat occurrence', e);
      }
      return { repeatCfg, nextDay };
    })
    .sort((a, b) =>
      a.nextDay === b.nextDay
        ? 0
        : !a.nextDay
          ? 1
          : !b.nextDay || a.nextDay < b.nextDay
            ? -1
            : 1,
    );
};
