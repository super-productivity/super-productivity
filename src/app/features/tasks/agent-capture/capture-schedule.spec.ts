import { TaskReminderOptionId } from '../task.model';
import { toSchedule } from './capture-schedule';

describe('toSchedule', () => {
  const DUE = new Date(2026, 9, 16, 15, 0).getTime();
  const remindAtWhenAskedAt = (hours: number, minutes: number): number | undefined =>
    toSchedule(
      { dueDay: '2026-10-16', dueTime: [15, 0] },
      TaskReminderOptionId.AtStart,
      new Date(2026, 9, 16, hours, minutes).getTime(),
    ).remindAt;

  it('sets no reminder for a time that had passed when it was asked for', () => {
    expect(remindAtWhenAskedAt(18, 0)).toBeUndefined();
  });

  it('sets the reminder for a time that was still ahead when it was asked for', () => {
    expect(remindAtWhenAskedAt(14, 0)).toBe(DUE);
  });

  it('sets the reminder for the minute that is running', () => {
    expect(remindAtWhenAskedAt(15, 1)).toBe(DUE);
  });
});
