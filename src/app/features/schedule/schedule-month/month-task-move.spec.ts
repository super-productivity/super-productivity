import { getDbDateStr } from '../../../util/get-db-date-str';
import { findSpringForwardSunday } from '../../tasks/dst.test-helper';
import { moveMonthTaskTime } from './month-task-move';

const HOUR = 60 * 60 * 1000;

describe('moveMonthTaskTime', () => {
  it('keeps the local clock time, seconds and exact lead time across calendar days', () => {
    const original = new Date(2030, 2, 30, 9, 15, 42, 91).getTime();
    const target = new Date(2030, 2, 31, 9, 15, 42, 91).getTime();
    const thirtySixHours = 36 * HOUR;
    const lead = thirtySixHours + 7;
    expect(
      moveMonthTaskTime(
        { dueWithTime: original, remindAt: original - lead },
        '2030-03-31',
        0,
        0,
      ),
    ).toEqual({
      dueWithTime: target,
      remindAt: target - lead,
    });
  });

  it('keeps a clock time before the logical day start on the next calendar date', () => {
    const original = new Date(2030, 4, 14, 2, 17, 55, 12).getTime();
    expect(
      moveMonthTaskTime({ dueWithTime: original }, '2030-05-20', 4 * HOUR, 0),
    ).toEqual({
      dueWithTime: new Date(2030, 4, 21, 2, 17, 55, 12).getTime(),
    });
  });

  it('does not shift an unrepresentable spring-forward time or its reminder', () => {
    const gap = findSpringForwardSunday(2030);
    if (!gap) return;
    const original = new Date(gap.sunday);
    original.setDate(original.getDate() - 1);
    original.setHours(gap.missingHour, 10);
    expect(
      moveMonthTaskTime(
        { dueWithTime: original.getTime() },
        getDbDateStr(gap.sunday),
        0,
        0,
      ),
    ).toBeNull();
  });

  it('preserves the reminder lead time even when the shifted reminder is already overdue', () => {
    const original = new Date(2030, 4, 23, 14).getTime();
    const target = new Date(2030, 4, 22, 14).getTime();
    const now = target - HOUR;
    const lead = 2 * HOUR;
    expect(
      moveMonthTaskTime(
        { dueWithTime: original, remindAt: original - lead },
        '2030-05-22',
        0,
        now,
      ),
    ).toEqual({ dueWithTime: target, remindAt: target - lead });
  });

  it('reschedules a snoozed reminder at the new start time', () => {
    const original = new Date(2030, 4, 21, 14).getTime();
    const target = new Date(2030, 4, 22, 14).getTime();
    const snoozed = new Date(2030, 4, 21, 14, 10).getTime();
    const now = new Date(2030, 4, 21, 14, 5).getTime();
    expect(
      moveMonthTaskTime(
        { dueWithTime: original, remindAt: snoozed },
        '2030-05-22',
        0,
        now,
      ),
    ).toEqual({ dueWithTime: target, remindAt: target });
  });

  it('does not move a timed task into an elapsed slot', () => {
    const original = new Date(2030, 4, 23, 14).getTime();
    const now = new Date(2030, 4, 22, 14).getTime();
    expect(moveMonthTaskTime({ dueWithTime: original }, '2030-05-22', 0, now)).toBeNull();
  });
});
