import {
  getAdjacentPlannerRangeStart,
  getPlannerRangeDays,
} from './get-planner-range-days';

const MONDAY = 1;
const SUNDAY = 0;

describe('getPlannerRangeDays', () => {
  it('should return the whole calendar week of a day in the middle of it', () => {
    expect(getPlannerRangeDays('week', '2027-01-02', MONDAY)).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-01',
      '2027-01-02',
      '2027-01-03',
    ]);
  });

  it('should start the week on the configured day', () => {
    const days = getPlannerRangeDays('week', '2027-01-03', SUNDAY);

    expect(days.length).toBe(7);
    expect(days[0]).toBe('2027-01-03');
    expect(days[6]).toBe('2027-01-09');
  });

  it('should fill a month up to whole weeks', () => {
    const days = getPlannerRangeDays('month', '2027-01-15', MONDAY);

    expect(days.length).toBe(35);
    expect(days[0]).toBe('2026-12-28');
    expect(days[34]).toBe('2027-01-31');
  });

  it('should have only the rows a month needs', () => {
    // 28 days from Monday to Sunday
    expect(getPlannerRangeDays('month', '2027-02-10', MONDAY).length).toBe(28);
    // 31 days from a Saturday
    expect(getPlannerRangeDays('month', '2027-05-10', MONDAY).length).toBe(42);
  });

  it('should have every day once in months with a DST change', () => {
    for (const month of ['2027-03-10', '2027-10-10', '2027-11-10']) {
      const days = getPlannerRangeDays('month', month, MONDAY);

      expect(new Set(days).size).toBe(days.length);
      expect(days.length % 7).toBe(0);
      expect([...days].sort()).toEqual(days);
    }
  });
});

describe('getAdjacentPlannerRangeStart', () => {
  it('should go to the first day of the next and the previous week', () => {
    expect(getAdjacentPlannerRangeStart('week', '2027-01-02', 1, MONDAY)).toBe(
      '2027-01-04',
    );
    expect(getAdjacentPlannerRangeStart('week', '2027-01-06', -1, MONDAY)).toBe(
      '2026-12-28',
    );
  });

  it('should go to the first of the next month from its last day', () => {
    expect(getAdjacentPlannerRangeStart('month', '2027-01-31', 1, MONDAY)).toBe(
      '2027-02-01',
    );
  });

  it('should go to the previous month over the turn of the year', () => {
    expect(getAdjacentPlannerRangeStart('month', '2027-01-01', -1, MONDAY)).toBe(
      '2026-12-01',
    );
  });
});
