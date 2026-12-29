import { TaskReminderOptionId } from '../task.model';
import {
  getRemindAtForDroppedTask,
  getRemindAtForPickedTime,
  millisecondsDiffToRemindOption,
  remindOptionToMilliseconds,
} from './remind-option-to-milliseconds';

describe('remindOptionToMilliseconds roundtrip', () => {
  const DUE_DATE = new Date('2026-01-01T12:00:00Z').getTime();

  const options = [
    TaskReminderOptionId.AtStart,
    TaskReminderOptionId.m5,
    TaskReminderOptionId.m10,
    TaskReminderOptionId.m15,
    TaskReminderOptionId.m30,
    TaskReminderOptionId.h1,
    TaskReminderOptionId.d1,
    TaskReminderOptionId.d3,
    TaskReminderOptionId.w1,
  ];

  options.forEach((optId) => {
    it(`should roundtrip correctly for ${optId}`, () => {
      const remindAt = remindOptionToMilliseconds(DUE_DATE, optId);
      expect(remindAt).toBeDefined();
      const resultOptId = millisecondsDiffToRemindOption(DUE_DATE, remindAt);
      expect(resultOptId).toBe(optId);
    });
  });

  it('should handle quantization correctly (rounding to nearest bucket)', () => {
    // 7 minutes before -> should round to m5 (since it's < 10m but >= 5m)
    const m7 = 7 * 60 * 1000;
    const remindAt7m = DUE_DATE - m7;
    expect(millisecondsDiffToRemindOption(DUE_DATE, remindAt7m)).toBe(
      TaskReminderOptionId.m5,
    );

    // 12 minutes before -> should round to m10
    const m12 = 12 * 60 * 1000;
    const remindAt12m = DUE_DATE - m12;
    expect(millisecondsDiffToRemindOption(DUE_DATE, remindAt12m)).toBe(
      TaskReminderOptionId.m10,
    );

    // 3 minutes before -> should round to m5 (since it's closer to 5 than 0)
    const m3 = 3 * 60 * 1000;
    const remindAt3m = DUE_DATE - m3;
    expect(millisecondsDiffToRemindOption(DUE_DATE, remindAt3m)).toBe(
      TaskReminderOptionId.m5,
    );

    // 1 minute before -> should round to AtStart
    const m1 = 1 * 60 * 1000;
    const remindAt1m = DUE_DATE - m1;
    expect(millisecondsDiffToRemindOption(DUE_DATE, remindAt1m)).toBe(
      TaskReminderOptionId.AtStart,
    );
  });
});

describe('millisecondsDiffToRemindOption long lead times', () => {
  const DUE = new Date('2026-01-10T12:00:00Z').getTime();
  const HOUR = 60 * 60 * 1000;
  const DAY = 24 * HOUR;
  const TWO_HOURS = 2 * HOUR;
  const TWENTY_HOURS = 20 * HOUR;
  const TWO_AND_HALF_DAYS = 2.5 * DAY;
  const TWO_DAYS = 2 * DAY;
  const SIX_DAYS = 6 * DAY;

  it('should snap in-between diffs to the nearest long-lead bucket', () => {
    expect(millisecondsDiffToRemindOption(DUE, DUE - TWO_HOURS)).toBe(
      TaskReminderOptionId.h1,
    );
    expect(millisecondsDiffToRemindOption(DUE, DUE - TWENTY_HOURS)).toBe(
      TaskReminderOptionId.d1,
    );
    expect(millisecondsDiffToRemindOption(DUE, DUE - TWO_AND_HALF_DAYS)).toBe(
      TaskReminderOptionId.d3,
    );
    expect(millisecondsDiffToRemindOption(DUE, DUE - SIX_DAYS)).toBe(
      TaskReminderOptionId.w1,
    );
  });

  it('should return DoNotRemind without a reminder', () => {
    expect(millisecondsDiffToRemindOption(DUE, undefined)).toBe(
      TaskReminderOptionId.DoNotRemind,
    );
  });

  it('should keep a reminder after the due time at start', () => {
    // a snoozed reminder can lie after the due time
    expect(millisecondsDiffToRemindOption(DUE, DUE + TWO_DAYS)).toBe(
      TaskReminderOptionId.AtStart,
    );
  });
});

describe('getRemindAtForPickedTime', () => {
  const NOW = new Date(2026, 5, 15, 12, 0, 30).getTime();

  beforeEach(() => {
    jasmine.clock().install();
    jasmine.clock().mockDate(new Date(NOW));
  });

  afterEach(() => jasmine.clock().uninstall());

  it('gives no reminder for a time on a past day', () => {
    const due = new Date(2026, 5, 10, 14, 0).getTime();
    expect(getRemindAtForPickedTime(due, TaskReminderOptionId.AtStart)).toBeUndefined();
    expect(getRemindAtForPickedTime(due, TaskReminderOptionId.d1)).toBeUndefined();
  });

  it('gives no reminder for a time that passed earlier today', () => {
    const due = new Date(2026, 5, 15, 11, 0).getTime();
    expect(getRemindAtForPickedTime(due, TaskReminderOptionId.AtStart)).toBeUndefined();
  });

  it('still reminds for the minute that is running', () => {
    const due = new Date(2026, 5, 15, 12, 0).getTime();
    expect(getRemindAtForPickedTime(due, TaskReminderOptionId.AtStart)).toBe(due);
  });

  it('still reminds for an upcoming time whose lead has already started', () => {
    const due = new Date(2026, 5, 15, 12, 30).getTime();
    expect(getRemindAtForPickedTime(due, TaskReminderOptionId.h1)).toBe(
      new Date(2026, 5, 15, 11, 30).getTime(),
    );
  });

  it('gives no reminder when none was chosen', () => {
    const due = new Date(2026, 5, 16, 12, 0).getTime();
    expect(
      getRemindAtForPickedTime(due, TaskReminderOptionId.DoNotRemind),
    ).toBeUndefined();
  });
});

describe('getRemindAtForDroppedTask', () => {
  const NOW = new Date(2026, 5, 15, 12, 0, 30).getTime();
  const YESTERDAY_10_00 = new Date(2026, 5, 14, 10, 0).getTime();
  const TOMORROW_10_00 = new Date(2026, 5, 16, 10, 0).getTime();
  const TOMORROW_09_30 = new Date(2026, 5, 16, 9, 30).getTime();
  const DAY_AFTER_14_00 = new Date(2026, 5, 17, 14, 0).getTime();
  const DAY_AFTER_13_30 = new Date(2026, 5, 17, 13, 30).getTime();
  const { m30, h1 } = TaskReminderOptionId;

  beforeEach(() => {
    jasmine.clock().install();
    jasmine.clock().mockDate(new Date(NOW));
  });

  afterEach(() => jasmine.clock().uninstall());

  it('gives an unscheduled task the default reminder', () => {
    expect(getRemindAtForDroppedTask({}, TOMORROW_10_00, m30)).toBe(TOMORROW_09_30);
  });

  it('keeps the lead time of a scheduled task instead of the default', () => {
    const task = { dueWithTime: TOMORROW_10_00, remindAt: TOMORROW_09_30 };
    expect(getRemindAtForDroppedTask(task, DAY_AFTER_14_00, h1)).toBe(DAY_AFTER_13_30);
  });

  it('keeps a scheduled task without a reminder that way', () => {
    const task = { dueWithTime: TOMORROW_10_00 };
    expect(getRemindAtForDroppedTask(task, DAY_AFTER_14_00, m30)).toBeUndefined();
  });

  it('gives no reminder on a time that has passed', () => {
    const scheduled = { dueWithTime: TOMORROW_10_00, remindAt: TOMORROW_09_30 };
    expect(getRemindAtForDroppedTask({}, YESTERDAY_10_00, m30)).toBeUndefined();
    expect(getRemindAtForDroppedTask(scheduled, YESTERDAY_10_00, m30)).toBeUndefined();
  });
});
