import { getRepeatCfgRows } from './get-repeat-cfg-rows.util';
import { DEFAULT_TASK_REPEAT_CFG, TaskRepeatCfg } from './task-repeat-cfg.model';

const TODAY = '2026-12-10'; // a Thursday

const cfg = (id: string, changes: Partial<TaskRepeatCfg> = {}): TaskRepeatCfg => ({
  ...DEFAULT_TASK_REPEAT_CFG,
  id,
  title: id,
  repeatCycle: 'DAILY',
  repeatEvery: 1,
  startDate: '2026-12-01',
  lastTaskCreationDay: TODAY,
  ...changes,
});

const nextDayOf = (changes: Partial<TaskRepeatCfg>, hasOpenCopy = false): string | null =>
  getRepeatCfgRows([cfg('a', changes)], hasOpenCopy ? ['a'] : [], TODAY)[0].nextDay;

describe('getRepeatCfgRows', () => {
  it('names the next day and passes over skipped ones', () => {
    expect(nextDayOf({})).toBe('2026-12-11');
    expect(nextDayOf({ deletedInstanceDates: ['2026-12-11'] })).toBe('2026-12-12');
  });

  it('names a day for a fixed series that has an open copy', () => {
    expect(nextDayOf({}, true)).toBe('2026-12-11');
    expect(nextDayOf({ waitForCompletion: true }, true)).toBe('2026-12-11');
  });

  it('names no day while the next copy waits for the open one', () => {
    const lastCopy = { lastTaskCreationDay: '2026-12-08' };
    expect(nextDayOf({ ...lastCopy, waitForCompletion: true }, true)).toBeNull();
    expect(nextDayOf({ ...lastCopy, waitForCompletion: true })).toBe('2026-12-11');
  });

  it('names no day after completion until the open copy is done', () => {
    const changes = { repeatFromCompletionDate: true, repeatEvery: 7 };
    expect(nextDayOf(changes, true)).toBeNull();
    expect(nextDayOf(changes)).toBe('2026-12-17');
  });

  it('names no day for a paused or ended series', () => {
    expect(nextDayOf({ isPaused: true })).toBeNull();
    expect(nextDayOf({ isPaused: true, resumeOnDay: '2026-12-20' })).toBeNull();
    expect(nextDayOf({ repeatUntilDay: TODAY })).toBeNull();
  });

  it('sorts by next day, keeps the order within a day and puts series without a day last', () => {
    const input = [
      cfg('paused', { isPaused: true }),
      cfg('weekly', { repeatEvery: 7, startDate: TODAY }),
      cfg('daily-a'),
      cfg('ended', { repeatUntilDay: TODAY }),
      cfg('daily-b'),
    ];
    const inputOrder = [...input];

    expect(getRepeatCfgRows(input, [], TODAY).map((row) => row.repeatCfg.id)).toEqual([
      'daily-a',
      'daily-b',
      'weekly',
      'paused',
      'ended',
    ]);
    expect(input).toEqual(inputOrder);
  });
});
