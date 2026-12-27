import { isDBDateStr } from '../../util/get-db-date-str';
import { getNextCopyDay } from './get-repeat-cfg-rows.util';
import { TaskRepeatCfg } from './task-repeat-cfg.model';

/**
 * Whether this day of a series can be finished early: a future day, as today
 * and past days already have their copy.
 *
 * After completion only the next date is real, the ones behind it move with
 * every completion. There, an open copy is the one to complete, and once
 * today's copy is done the count already starts from today.
 */
export const isRepeatDayCompletable = (
  cfg: TaskRepeatCfg,
  day: string | undefined,
  todayStr: string,
  hasOpenCopy: boolean,
): boolean => {
  if (!day || !isDBDateStr(day) || day <= todayStr) {
    return false;
  }
  return (
    !cfg.repeatFromCompletionDate ||
    (cfg.lastTaskCreationDay !== todayStr &&
      day === getNextCopyDay(cfg, todayStr, hasOpenCopy))
  );
};
