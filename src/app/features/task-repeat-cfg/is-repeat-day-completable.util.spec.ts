import { isRepeatDayCompletable } from './is-repeat-day-completable.util';
import { DEFAULT_TASK_REPEAT_CFG, TaskRepeatCfg } from './task-repeat-cfg.model';

describe('isRepeatDayCompletable', () => {
  const TODAY = '2026-12-10';

  const daily: TaskRepeatCfg = {
    ...DEFAULT_TASK_REPEAT_CFG,
    id: 'cfg',
    repeatCycle: 'DAILY',
    repeatEvery: 1,
    startDate: '2026-12-01',
    lastTaskCreationDay: TODAY,
  };
  // done on 12/08, so the next one comes on 12/15
  const weekAfterCompletion: TaskRepeatCfg = {
    ...daily,
    repeatEvery: 7,
    startDate: '2026-12-08',
    lastTaskCreationDay: '2026-12-08',
    repeatFromCompletionDate: true,
    waitForCompletion: true,
  };

  it('is true for any future day of fixed dates, also with an open copy', () => {
    expect(isRepeatDayCompletable(daily, '2026-12-11', TODAY, false)).toBe(true);
    expect(isRepeatDayCompletable(daily, '2026-12-20', TODAY, true)).toBe(true);
  });

  it('is false for today, past days and no day', () => {
    expect(isRepeatDayCompletable(daily, TODAY, TODAY, false)).toBe(false);
    expect(isRepeatDayCompletable(daily, '2026-12-09', TODAY, false)).toBe(false);
    expect(isRepeatDayCompletable(daily, undefined, TODAY, false)).toBe(false);
  });

  describe('for a series that repeats after completion', () => {
    it('is true for the next date only', () => {
      const isCompletable = (day: string): boolean =>
        isRepeatDayCompletable(weekAfterCompletion, day, TODAY, false);
      expect(isCompletable('2026-12-15')).toBe(true);
      expect(isCompletable('2026-12-22')).toBe(false);
    });

    it('is false while a copy is open', () => {
      expect(isRepeatDayCompletable(weekAfterCompletion, '2026-12-15', TODAY, true)).toBe(
        false,
      );
    });

    it("is false once today's copy is done", () => {
      const doneToday = { ...weekAfterCompletion, lastTaskCreationDay: TODAY };
      expect(isRepeatDayCompletable(doneToday, '2026-12-17', TODAY, false)).toBe(false);
    });
  });
});
