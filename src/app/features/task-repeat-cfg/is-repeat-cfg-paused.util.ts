import { TaskRepeatCfg } from './task-repeat-cfg.model';

type PauseFields = Pick<
  TaskRepeatCfg,
  'isPaused' | 'resumeOnDay' | 'repeatFromCompletionDate'
>;

/**
 * Whether a series adds no copy for the occurrence on `dayStr`, judged on
 * `todayStr` (both `YYYY-MM-DD`; `todayStr` defaults to `dayStr`, which is
 * also right for "is it paused on this day?" and for planner projections).
 *
 * - Not paused: never.
 * - Paused without `resumeOnDay`: always, until resumed by hand.
 * - Paused until `resumeOnDay`: every day before it. From that day on the
 *   series runs again without an op being written: every device derives the
 *   same answer from synced data and its logical day (#4865).
 * - After `resumeOnDay`, a fixed schedule still drops the dates that passed
 *   during the pause, like a manual resume does (getResumeCursorChanges). An
 *   after-completion schedule keeps its anchor, so its due copy is added.
 */
export const isRepeatCfgPaused = (
  cfg: PauseFields,
  dayStr: string,
  todayStr: string = dayStr,
): boolean => {
  if (!cfg.isPaused) {
    return false;
  }
  if (!cfg.resumeOnDay || todayStr < cfg.resumeOnDay) {
    return true;
  }
  return !cfg.repeatFromCompletionDate && dayStr < cfg.resumeOnDay;
};

/**
 * `cfg` with `isPaused` as of `todayStr`, for readers that only know
 * `isPaused`: plugins, the local REST API and the Android worker. Stored
 * `isPaused` stays `true` after the resume day, so they would otherwise see a
 * running series as paused.
 */
export const withPauseAsOf = <C extends PauseFields>(cfg: C, todayStr: string): C => {
  const isPaused = isRepeatCfgPaused(cfg, todayStr);
  return isPaused === cfg.isPaused ? cfg : { ...cfg, isPaused };
};
