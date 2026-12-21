import { toPluginTaskRepeatCfgs } from './to-plugin-task-repeat-cfgs.util';
import {
  DEFAULT_TASK_REPEAT_CFG,
  TaskRepeatCfg,
} from '../../features/task-repeat-cfg/task-repeat-cfg.model';

const cfg = (id: string, changes: Partial<TaskRepeatCfg> = {}): TaskRepeatCfg => ({
  ...DEFAULT_TASK_REPEAT_CFG,
  id,
  ...changes,
});

describe('toPluginTaskRepeatCfgs', () => {
  it('reports a series whose resume day has passed as not paused', () => {
    const result = toPluginTaskRepeatCfgs(
      { a: cfg('a', { isPaused: true, resumeOnDay: '2026-01-06' }) },
      '2026-01-06',
    );
    expect(result['a'].isPaused).toBe(false);
  });

  it('keeps a running pause and an open-ended pause paused', () => {
    const result = toPluginTaskRepeatCfgs(
      {
        a: cfg('a', { isPaused: true, resumeOnDay: '2026-01-06' }),
        b: cfg('b', { isPaused: true }),
      },
      '2026-01-05',
    );
    expect(result['a'].isPaused).toBe(true);
    expect(result['b'].isPaused).toBe(true);
  });

  it('passes unpaused configs through unchanged and skips missing entities', () => {
    const running = cfg('a');
    const result = toPluginTaskRepeatCfgs({ a: running, b: undefined }, '2026-01-05');
    expect(result['a']).toBe(running as never);
    expect(Object.keys(result)).toEqual(['a']);
  });

  it('handles missing state', () => {
    expect(toPluginTaskRepeatCfgs(undefined, '2026-01-05')).toEqual({});
  });
});
