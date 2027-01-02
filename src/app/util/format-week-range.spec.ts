import { formatWeekRange } from './format-week-range';

describe('formatWeekRange', () => {
  it('should name the month once when the week is within one', () => {
    expect(formatWeekRange(new Date(2026, 9, 12), new Date(2026, 9, 18), 'en-US')).toBe(
      'Oct 12 – 18',
    );
  });

  it('should name both months when the week crosses into the next one', () => {
    expect(formatWeekRange(new Date(2026, 8, 28), new Date(2026, 9, 4), 'en-US')).toBe(
      'Sep 28 – Oct 4',
    );
  });
});
