import { TaskRepeatCfg } from '../../task-repeat-cfg/task-repeat-cfg.model';
import { withPauseAsOf } from '../../task-repeat-cfg/is-repeat-cfg-paused.util';

// The fields the native repeat-reminder port reads (RepeatCfg.kt). Notes and
// subtask templates stay out: they are never needed to schedule an alarm.
const SCHEDULE_KEYS = [
  'id',
  'title',
  'projectId',
  'tagIds',
  'lastTaskCreation',
  'lastTaskCreationDay',
  'startTime',
  'weekdayStartTimes',
  'remindAt',
  'isPaused',
  'repeatCycle',
  'startDate',
  'repeatUntilDay',
  'repeatEvery',
  'sunday',
  'monday',
  'tuesday',
  'wednesday',
  'thursday',
  'friday',
  'saturday',
  'monthlyWeekOfMonth',
  'monthlyWeekday',
  'monthlyLastDay',
  'repeatFromCompletionDate',
  'waitForCompletion',
  'deletedInstanceDates',
] as const satisfies readonly (keyof TaskRepeatCfg)[];

/**
 * JSON of every repeat config's schedule fields plus the archived project ids,
 * for the Android background worker. It replaces the worker's own cache, so a
 * config it never saw an op for (created before background sync was on) or
 * one removed by an op it does not fold still ends up right.
 *
 * The worker knows no `resumeOnDay`, so `isPaused` is sent as of `todayStr`:
 * a series paused until a day is armed again from the first snapshot on or
 * after that day (#4865).
 *
 * `isSyncOff` lets native keep arming from this list while the app is closed.
 * With a sync provider it cannot read, the list could go stale instead.
 */
export const getRepeatCfgSnapshotForNative = (
  cfgs: readonly TaskRepeatCfg[],
  archivedProjectIds: ReadonlySet<string>,
  todayStr: string,
  isSyncOff: boolean,
): string =>
  JSON.stringify({
    cfgs: cfgs.map((storedCfg) => {
      const cfg = withPauseAsOf(storedCfg, todayStr);
      const picked: Partial<Record<(typeof SCHEDULE_KEYS)[number], unknown>> = {};
      for (const key of SCHEDULE_KEYS) {
        if (cfg[key] !== undefined) picked[key] = cfg[key];
      }
      return picked;
    }),
    archivedProjectIds: [...archivedProjectIds].sort(),
    isSyncOff,
  });
