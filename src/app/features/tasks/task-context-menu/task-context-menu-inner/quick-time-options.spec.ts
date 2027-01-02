import { getQuickTimeDueDate, QUICK_TIME_OPTIONS } from './quick-time-options';

describe('quick-time-options', () => {
  const selectedDay = new Date(2030, 5, 20);

  it('exposes the five quick scheduling choices in menu order', () => {
    expect(QUICK_TIME_OPTIONS.map(({ id }) => id)).toEqual([
      'previous',
      'oneHourBefore',
      'morning',
      'evening',
      'custom',
    ]);
  });

  for (const [option, hour] of [
    ['morning', 9],
    ['evening', 18],
  ] as const) {
    it(`uses ${hour}:00 on the selected logical day for ${option}`, () => {
      const dueDate = getQuickTimeDueDate({
        option,
        selectedDay,
        startOfNextDayDiffMs: 4 * 60 * 60 * 1000,
      });

      expect(dueDate?.getTime()).toBe(new Date(2030, 5, 20, hour).getTime());
    });
  }

  it('uses the existing clock time on the selected logical day', () => {
    const previousDue = new Date(2030, 5, 18, 2, 30).getTime();
    const dueDate = getQuickTimeDueDate({
      option: 'previous',
      selectedDay,
      existingDueWithTime: previousDue,
      startOfNextDayDiffMs: 4 * 60 * 60 * 1000,
    });

    expect(dueDate?.getTime()).toBe(new Date(2030, 5, 21, 2, 30).getTime());
  });

  it('uses the previous task time for the one-hour-before reminder preset', () => {
    const previousDue = new Date(2030, 5, 18, 14, 30).getTime();
    const dueDate = getQuickTimeDueDate({
      option: 'oneHourBefore',
      selectedDay,
      existingDueWithTime: previousDue,
      startOfNextDayDiffMs: 4 * 60 * 60 * 1000,
    });

    expect(dueDate?.getTime()).toBe(new Date(2030, 5, 20, 14, 30).getTime());
  });

  for (const option of ['previous', 'oneHourBefore'] as const) {
    it(`returns no date for ${option} when there is no prior task time`, () => {
      expect(
        getQuickTimeDueDate({
          option,
          selectedDay,
          startOfNextDayDiffMs: 0,
        }),
      ).toBeNull();
    });
  }
});
