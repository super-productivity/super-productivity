import { PluginTaskRepeatCfg } from '@super-productivity/plugin-api';
import { TaskRepeatCfg } from '../../features/task-repeat-cfg/task-repeat-cfg.model';
import { withPauseAsOf } from '../../features/task-repeat-cfg/is-repeat-cfg-paused.util';

/**
 * Repeat configs as plugins see them. A series paused until a day stays
 * `isPaused: true` in storage after that day (it resumes without a write), so
 * `isPaused` is reported as of `todayStr`: plugins never see a running series
 * as paused.
 */
export const toPluginTaskRepeatCfgs = (
  entities: Record<string, TaskRepeatCfg | undefined> | undefined,
  todayStr: string,
): Record<string, PluginTaskRepeatCfg> => {
  const result: Record<string, PluginTaskRepeatCfg> = {};
  for (const [id, cfg] of Object.entries(entities ?? {})) {
    if (!cfg) continue;
    result[id] = withPauseAsOf(cfg, todayStr) as PluginTaskRepeatCfg;
  }
  return result;
};
