import { getRepeatCfgSnapshotForNative } from './get-repeat-cfg-snapshot-for-native';
import {
  DEFAULT_TASK_REPEAT_CFG,
  TaskRepeatCfg,
} from '../../task-repeat-cfg/task-repeat-cfg.model';

describe('getRepeatCfgSnapshotForNative', () => {
  const cfg: TaskRepeatCfg = {
    ...DEFAULT_TASK_REPEAT_CFG,
    id: 'cfg1',
    title: 'Standup',
    projectId: 'p1',
    tagIds: ['t1'],
    startTime: '09:00',
    remindAt: 'AtStart' as TaskRepeatCfg['remindAt'],
    notes: 'private notes',
    subTaskTemplates: [{ title: 'sub' }],
  };

  it('keeps schedule fields and drops notes and subtask templates', () => {
    const parsed = JSON.parse(
      getRepeatCfgSnapshotForNative([cfg], new Set(), '2026-06-15', false),
    );
    expect(parsed.cfgs[0]).toEqual(
      jasmine.objectContaining({
        id: 'cfg1',
        title: 'Standup',
        projectId: 'p1',
        tagIds: ['t1'],
        startTime: '09:00',
        remindAt: 'AtStart',
      }),
    );
    expect(parsed.cfgs[0].notes).toBeUndefined();
    expect(parsed.cfgs[0].subTaskTemplates).toBeUndefined();
    expect(parsed.cfgs[0].order).toBeUndefined();
  });

  it('tells native whether sync is off', () => {
    const isSyncOff = (value: boolean): boolean =>
      JSON.parse(getRepeatCfgSnapshotForNative([], new Set(), '2026-06-15', value))
        .isSyncOff;
    expect(isSyncOff(true)).toBe(true);
    expect(isSyncOff(false)).toBe(false);
  });

  it('lists archived project ids in a stable order', () => {
    const parsed = JSON.parse(
      getRepeatCfgSnapshotForNative([], new Set(['b', 'a']), '2026-06-15', false),
    );
    expect(parsed).toEqual({
      cfgs: [],
      archivedProjectIds: ['a', 'b'],
      isSyncOff: false,
    });
  });

  it('sends a series paused until a day as paused only before that day (#4865)', () => {
    const pausedUntil: TaskRepeatCfg = {
      ...cfg,
      isPaused: true,
      resumeOnDay: '2026-06-20',
    };
    const before = JSON.parse(
      getRepeatCfgSnapshotForNative([pausedUntil], new Set(), '2026-06-19', false),
    );
    const onDay = JSON.parse(
      getRepeatCfgSnapshotForNative([pausedUntil], new Set(), '2026-06-20', false),
    );
    expect(before.cfgs[0].isPaused).toBe(true);
    // Native arms the days from here on by itself
    expect(before.cfgs[0].resumeOnDay).toBe('2026-06-20');
    expect(onDay.cfgs[0].isPaused).toBe(false);
  });
});
