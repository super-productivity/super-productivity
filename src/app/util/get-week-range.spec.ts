import { getWeekRange } from './get-week-range';

describe('getWeekRange', () => {
  it('returns correct range for a date in the middle of the week', () => {
    const inputDate = new Date(2025, 10, 26); // Wednesday
    const startOfWeekDay = 0; // Sunday
    const expectedStart = new Date(2025, 10, 23, 0, 0, 0, 0); // Start of the week (Sunday)
    const expectedEnd = new Date(2025, 10, 29, 23, 59, 59, 999); // End of the week (Saturday)

    const result = getWeekRange(inputDate, startOfWeekDay);

    expect(result.start).toEqual(expectedStart);
    expect(result.end).toEqual(expectedEnd);
  });

  it('handles week starting on Monday', () => {
    const inputDate = new Date(2025, 10, 26); // Wednesday
    const startOfWeekDay = 1; // Monday
    const expectedStart = new Date(2025, 10, 24, 0, 0, 0, 0); // Start of week (Monday)
    const expectedEnd = new Date(2025, 10, 30, 23, 59, 59, 999); // End of week (Sunday)

    const result = getWeekRange(inputDate, startOfWeekDay);

    expect(result.start).toEqual(expectedStart);
    expect(result.end).toEqual(expectedEnd);
  });

  it('correctly calculates the range for a Sunday input', () => {
    const inputDate = new Date(2025, 10, 30); // Sunday
    const startOfWeekDay = 0; // Sunday
    const expectedStart = new Date(2025, 10, 30, 0, 0, 0, 0); // Start of week (Sunday)
    const expectedEnd = new Date(2025, 11, 6, 23, 59, 59, 999); // End of week (Saturday)

    const result = getWeekRange(inputDate, startOfWeekDay);

    expect(result.start).toEqual(expectedStart);
    expect(result.end).toEqual(expectedEnd);
  });

  it('correctly handles startOfWeekDay greater than current day', () => {
    const inputDate = new Date(2025, 10, 30); // Sunday
    const startOfWeekDay = 3; // Wednesday
    const expectedStart = new Date(2025, 10, 26, 0, 0, 0, 0); // Start of week (Wednesday)
    const expectedEnd = new Date(2025, 11, 2, 23, 59, 59, 999); // End of week (Tuesday)

    const result = getWeekRange(inputDate, startOfWeekDay);

    expect(result.start).toEqual(expectedStart);
    expect(result.end).toEqual(expectedEnd);
  });

  it('start and end date are the same when date is the first day of week', () => {
    const inputDate = new Date(2025, 10, 30); // Sunday
    const startOfWeekDay = 0; // Sunday
    const expectedStart = new Date(2025, 10, 30, 0, 0, 0, 0);
    const expectedEnd = new Date(2025, 11, 6, 23, 59, 59, 999); // End of the week (Saturday)

    const result = getWeekRange(inputDate, startOfWeekDay);

    expect(result.start).toEqual(expectedStart);
    expect(result.end).toEqual(expectedEnd);
  });
});

// Callers pass local dates (parseDbDateStr, new Date(y, m, d)); expectations use
// local constructors so they hold in every TZ the suite runs under (Berlin, LA, Tokyo).
describe('getWeekRange with local dates (#12035)', () => {
  const expectRange = (
    input: Date,
    firstDayOfWeek: number,
    start: [number, number, number],
    end: [number, number, number],
  ): void => {
    const result = getWeekRange(input, firstDayOfWeek);
    expect(result.start).toEqual(new Date(start[0], start[1], start[2], 0, 0, 0, 0));
    expect(result.end).toEqual(new Date(end[0], end[1], end[2], 23, 59, 59, 999));
  };

  it('keeps a Monday in its own week when the week starts on Monday', () => {
    // Mon 24 Nov 2025 → week Mon 24 – Sun 30 Nov
    expectRange(new Date(2025, 10, 24), 1, [2025, 10, 24], [2025, 10, 30]);
  });

  it('keeps a Sunday in its own week when the week starts on Sunday', () => {
    // Sun 30 Nov 2025 → week Sun 30 Nov – Sat 6 Dec
    expectRange(new Date(2025, 10, 30), 0, [2025, 10, 30], [2025, 11, 6]);
  });

  it('puts a Sunday at the end of a Monday-start week', () => {
    // Sun 30 Nov 2025 → week Mon 24 – Sun 30 Nov
    expectRange(new Date(2025, 10, 30), 1, [2025, 10, 24], [2025, 10, 30]);
  });

  it('uses the local day for a late-evening time', () => {
    // Sun 30 Nov 2025 23:30 local is still Sunday → week Mon 24 – Sun 30 Nov
    expectRange(new Date(2025, 10, 30, 23, 30), 1, [2025, 10, 24], [2025, 10, 30]);
  });

  it('spans the EU spring-forward Sunday (29 Mar 2026)', () => {
    expectRange(new Date(2026, 2, 29), 1, [2026, 2, 23], [2026, 2, 29]);
    expectRange(new Date(2026, 2, 30), 1, [2026, 2, 30], [2026, 3, 5]);
  });

  it('spans the US spring-forward Sunday (8 Mar 2026)', () => {
    expectRange(new Date(2026, 2, 8), 0, [2026, 2, 8], [2026, 2, 14]);
    expectRange(new Date(2026, 2, 14), 0, [2026, 2, 8], [2026, 2, 14]);
  });

  it('spans the EU and US fall-back Sundays (25 Oct / 1 Nov 2026)', () => {
    expectRange(new Date(2026, 9, 26), 1, [2026, 9, 26], [2026, 10, 1]);
    expectRange(new Date(2026, 10, 1), 0, [2026, 10, 1], [2026, 10, 7]);
  });
});
