import {
  getLogicalDayForClockTime,
  getLogicalDayOfTimestamp,
  getRepeatDueWithTime,
  getRepeatDueWithTimeForCfg,
  getRepeatStartTimeForDay,
  hasDifferentRepeatTimesByWeekday,
} from './get-repeat-due-with-time.util';
import { getDateTimeFromClockString } from '../../../util/get-date-time-from-clock-string';
import { getDbDateStr } from '../../../util/get-db-date-str';

const H = 60 * 60 * 1000;

describe('getRepeatDueWithTime', () => {
  // noon of the logical day, as passed by TaskRepeatCfgService
  const logicalDay = new Date(2026, 5, 10, 12, 0, 0, 0);

  const expectLocal = (ts: number, [y, mo, d, h, mi]: number[]): void => {
    const dt = new Date(ts);
    expect([
      dt.getFullYear(),
      dt.getMonth(),
      dt.getDate(),
      dt.getHours(),
      dt.getMinutes(),
    ]).toEqual([y, mo, d, h, mi]);
  };

  it('matches getDateTimeFromClockString when the offset is 0', () => {
    for (const time of ['0:00', '02:00', '06:00', '23:59']) {
      expect(getRepeatDueWithTime(time, logicalDay, 0)).toBe(
        getDateTimeFromClockString(time, logicalDay),
      );
    }
  });

  it('rolls a time before the offset to the next calendar day (#3378)', () => {
    expectLocal(getRepeatDueWithTime('02:00', logicalDay, 5 * H), [2026, 5, 11, 2, 0]);
  });

  it('keeps a time after the offset on the logical day', () => {
    expectLocal(getRepeatDueWithTime('06:00', logicalDay, 5 * H), [2026, 5, 10, 6, 0]);
  });

  it('keeps a time exactly at the offset on the logical day', () => {
    expectLocal(getRepeatDueWithTime('05:00', logicalDay, 5 * H), [2026, 5, 10, 5, 0]);
  });

  it('respects minutes in the offset', () => {
    const offset = 4.5 * H;
    expectLocal(getRepeatDueWithTime('04:29', logicalDay, offset), [2026, 5, 11, 4, 29]);
    expectLocal(getRepeatDueWithTime('04:30', logicalDay, offset), [2026, 5, 10, 4, 30]);
  });

  it('accepts a midnight timestamp as the logical day', () => {
    const midnight = new Date(2026, 5, 10).getTime();
    expectLocal(getRepeatDueWithTime('02:00', midnight, 5 * H), [2026, 5, 11, 2, 0]);
  });

  // Berlin switches on 2026-03-29 / 2026-10-25, LA on 2026-03-08 / 2026-11-01;
  // each date below is the logical day before one of those nights.
  [
    new Date(2026, 2, 7, 12),
    new Date(2026, 2, 28, 12),
    new Date(2026, 9, 24, 12),
    new Date(2026, 9, 31, 12),
  ].forEach((dstEve) => {
    it(`stays inside logical ${getDbDateStr(dstEve)} across a DST night`, () => {
      const ts = getRepeatDueWithTime('02:00', dstEve, 5 * H);
      const next = new Date(dstEve);
      next.setDate(next.getDate() + 1);
      expect(getDbDateStr(ts)).toBe(getDbDateStr(next));
      const offset = 5 * H;
      expect(getDbDateStr(ts - offset)).toBe(getDbDateStr(dstEve));
    });
  });

  it('throws for an invalid clock string like getDateTimeFromClockString', () => {
    expect(() => getRepeatDueWithTime('nope', logicalDay, 5 * H)).toThrowError();
  });
});

describe('weekday repeat times', () => {
  const logicalMonday = new Date(2026, 5, 15, 12);
  const cfg = {
    repeatCycle: 'WEEKLY' as const,
    startTime: '09:00',
    monday: true,
    wednesday: true,
    weekdayStartTimes: { monday: '11:30', wednesday: '14:00' },
  };
  const expectLocal = (ts: number, [y, mo, d, h, mi]: number[]): void => {
    const date = new Date(ts);
    expect([
      date.getFullYear(),
      date.getMonth(),
      date.getDate(),
      date.getHours(),
      date.getMinutes(),
    ]).toEqual([y, mo, d, h, mi]);
  };

  it('uses the override for that logical weekday and falls back otherwise', () => {
    expect(getRepeatStartTimeForDay(cfg, logicalMonday)).toBe('11:30');
    expect(getRepeatStartTimeForDay(cfg, new Date(2026, 5, 16, 12))).toBe('09:00');
    expect(getRepeatStartTimeForDay(cfg, new Date(2026, 5, 17, 12))).toBe('14:00');
    expect(
      getRepeatStartTimeForDay(
        { ...cfg, weekdayStartTimes: { monday: 'invalid' } },
        logicalMonday,
      ),
    ).toBe('09:00');
  });

  it('places an overridden time through the standard logical-day calculation', () => {
    expectLocal(
      getRepeatDueWithTimeForCfg(cfg, logicalMonday, 5 * H)!,
      [2026, 5, 15, 11, 30],
    );
  });

  it('uses the shared time for older configs without overrides', () => {
    expectLocal(
      getRepeatDueWithTimeForCfg(
        { repeatCycle: 'WEEKLY', startTime: '02:00' },
        logicalMonday,
        5 * H,
      )!,
      [2026, 5, 16, 2, 0],
    );
  });

  it('ignores weekday overrides for daily repeats', () => {
    const dailyCfg = { ...cfg, repeatCycle: 'DAILY' as const };
    expect(getRepeatStartTimeForDay(dailyCfg, logicalMonday)).toBe('09:00');
    expect(hasDifferentRepeatTimesByWeekday(dailyCfg)).toBe(false);
  });

  it('detects only different times among selected weekdays', () => {
    expect(hasDifferentRepeatTimesByWeekday(cfg)).toBe(true);
    expect(
      hasDifferentRepeatTimesByWeekday({
        ...cfg,
        weekdayStartTimes: { monday: '09:00', wednesday: '09:00' },
      }),
    ).toBe(false);
  });
});

describe('getLogicalDayForClockTime', () => {
  const FOUR_HOURS = 4 * 60 * 60 * 1000;

  it('puts a time before the day start on the previous day', () => {
    expect(getLogicalDayForClockTime('02:00', new Date(2026, 2, 31), FOUR_HOURS)).toBe(
      '2026-03-30',
    );
  });

  it('keeps a time at or after the day start on its own day', () => {
    expect(getLogicalDayForClockTime('04:00', new Date(2026, 2, 31), FOUR_HOURS)).toBe(
      '2026-03-31',
    );
  });

  it('keeps the calendar day without an offset', () => {
    expect(getLogicalDayForClockTime('00:30', new Date(2026, 2, 31), 0)).toBe(
      '2026-03-31',
    );
  });
});

describe('getLogicalDayOfTimestamp', () => {
  it('puts a time before the day start on the previous day', () => {
    const ts = new Date(2026, 2, 31, 2, 0).getTime();
    expect(getLogicalDayOfTimestamp(ts, 4 * 60 * 60 * 1000)).toBe('2026-03-30');
  });

  it('keeps a time at or after the day start on its own day', () => {
    const ts = new Date(2026, 2, 31, 4, 0).getTime();
    expect(getLogicalDayOfTimestamp(ts, 4 * 60 * 60 * 1000)).toBe('2026-03-31');
  });
});
