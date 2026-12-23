import { getUpcomingRepeatReminders } from './get-upcoming-repeat-reminders';
import { DEFAULT_TASK_REPEAT_CFG, TaskRepeatCfg } from './task-repeat-cfg.model';

// Local time so the expectations hold in every test time zone.
const NOW = new Date(2026, 5, 15, 15, 0, 0).getTime(); // Mon 2026-06-15 15:00
const LIMITS = { lookaheadDays: 14, maxScheduled: 32, soonestFirst: false };

const cfg = (over: Partial<TaskRepeatCfg>): TaskRepeatCfg => ({
  ...DEFAULT_TASK_REPEAT_CFG,
  id: 'cfg',
  title: 'Standup',
  repeatCycle: 'DAILY',
  startDate: '2026-01-01',
  startTime: '08:00',
  remindAt: 'AtStart' as TaskRepeatCfg['remindAt'],
  lastTaskCreation: new Date(2026, 5, 15, 12).getTime(),
  lastTaskCreationDay: '2026-06-15',
  ...over,
});

describe('getUpcomingRepeatReminders', () => {
  it('uses the time override for each selected weekday', () => {
    const result = getUpcomingRepeatReminders(
      [
        cfg({
          id: 'meetings',
          repeatCycle: 'WEEKLY',
          startDate: '2026-06-01',
          sunday: false,
          monday: false,
          tuesday: true,
          wednesday: false,
          thursday: true,
          friday: false,
          saturday: false,
          weekdayStartTimes: { tuesday: '10:00', thursday: '12:00' },
        }),
      ],
      NOW,
      0,
      LIMITS,
    );

    expect(result.slice(0, 2)).toEqual([
      {
        taskId: 'rpt_meetings_2026-06-16',
        triggerAtMs: new Date(2026, 5, 16, 10, 0, 0).getTime(),
        title: 'Standup',
      },
      {
        taskId: 'rpt_meetings_2026-06-18',
        triggerAtMs: new Date(2026, 5, 18, 12, 0, 0).getTime(),
        title: 'Standup',
      },
    ]);
  });

  describe('waitForCompletion (#10781)', () => {
    const waitCfg = cfg({ id: 'wait', waitForCompletion: true });

    it('arms only the next occurrence when no copy is still open', () => {
      const result = getUpcomingRepeatReminders([waitCfg], NOW, 0, {
        ...LIMITS,
        armableWaitCfgIds: new Set(['wait']),
      });

      expect(result).toEqual([
        {
          taskId: 'rpt_wait_2026-06-16',
          triggerAtMs: new Date(2026, 5, 16, 8, 0, 0).getTime(),
          title: 'Standup',
        },
      ]);
    });

    it('arms nothing while a copy is still open', () => {
      const result = getUpcomingRepeatReminders([waitCfg], NOW, 0, {
        ...LIMITS,
        armableWaitCfgIds: new Set(),
      });

      expect(result).toEqual([]);
    });

    it('arms nothing when the caller does not know which copies are open', () => {
      expect(getUpcomingRepeatReminders([waitCfg], NOW, 0, LIMITS)).toEqual([]);
    });
  });
});
