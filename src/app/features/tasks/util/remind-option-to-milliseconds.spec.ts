import { TaskReminderOptionId } from '../task.model';
import {
  getRemindAtForDroppedTime,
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

describe('getRemindAtForDroppedTime', () => {
  const NOW = new Date(2026, 5, 15, 12, 0, 30).getTime();
  const PASSED = new Date(2026, 5, 14, 14, 0).getTime();
  const RUNNING_MINUTE = new Date(2026, 5, 15, 12, 0).getTime();
  const UPCOMING = new Date(2026, 5, 16, 14, 0).getTime();
  const UPCOMING_MINUS_30M = new Date(2026, 5, 16, 13, 30).getTime();

  const UNSCHEDULED = {};
  const REMINDS_30M_BEFORE = {
    dueWithTime: new Date(2026, 5, 15, 18, 0).getTime(),
    remindAt: new Date(2026, 5, 15, 17, 30).getTime(),
  };
  const REMINDER_WITHOUT_TIME = { reminderId: 'legacy-reminder' };
  const SCHEDULED_WITHOUT_REMINDER = {
    dueWithTime: new Date(2026, 5, 15, 18, 0).getTime(),
  };

  beforeEach(() => {
    jasmine.clock().install();
    jasmine.clock().mockDate(new Date(NOW));
  });

  afterEach(() => jasmine.clock().uninstall());

  it('gives an unscheduled task the default reminder', () => {
    expect(
      getRemindAtForDroppedTime(UNSCHEDULED, UPCOMING, TaskReminderOptionId.m30),
    ).toBe(UPCOMING_MINUS_30M);
  });

  it('moves an existing reminder along with its option', () => {
    expect(
      getRemindAtForDroppedTime(
        REMINDS_30M_BEFORE,
        UPCOMING,
        TaskReminderOptionId.AtStart,
      ),
    ).toBe(UPCOMING_MINUS_30M);
  });

  it('reminds at the dropped time if the existing reminder has no usable time', () => {
    expect(
      getRemindAtForDroppedTime(
        REMINDER_WITHOUT_TIME,
        UPCOMING,
        TaskReminderOptionId.m30,
      ),
    ).toBe(UPCOMING);
  });

  it('gives no reminder to a task that was scheduled without one', () => {
    expect(
      getRemindAtForDroppedTime(
        SCHEDULED_WITHOUT_REMINDER,
        UPCOMING,
        TaskReminderOptionId.AtStart,
      ),
    ).toBeUndefined();
  });

  for (const [label, task] of [
    ['an unscheduled task', UNSCHEDULED],
    ['a task with a reminder', REMINDS_30M_BEFORE],
    ['a task whose reminder has no usable time', REMINDER_WITHOUT_TIME],
  ] as const) {
    it(`gives ${label} no reminder for a time that has passed`, () => {
      expect(
        getRemindAtForDroppedTime(task, PASSED, TaskReminderOptionId.AtStart),
      ).toBeUndefined();
    });
  }

  it('still reminds for the minute that is running', () => {
    expect(
      getRemindAtForDroppedTime(
        UNSCHEDULED,
        RUNNING_MINUTE,
        TaskReminderOptionId.AtStart,
      ),
    ).toBe(RUNNING_MINUTE);
  });
});
